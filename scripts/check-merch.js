const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const { once } = require("node:events");
const { PGlite } = require("@electric-sql/pglite");

const fixtureToken = "local-merch-fixture";
const checkoutRoot = "/api/merch";
const adminRoot = "/api/backoffice/merch";

async function main() {
  Object.assign(process.env, {
    HFC_SKIP_LOCAL_ENV: "1", HFC_MERCH_MP_COLLECTOR_ID: "12345", BACKOFFICE_PASSWORD: fixtureToken,
    PUBLIC_BASE_URL: "https://test.hondafest.invalid", MERCADOPAGO_NOTIFICATION_URL: "",
    MERCADOPAGO_ACCESS_TOKEN: "APP_USR-merch-fixture", MERCADOPAGO_WEBHOOK_SECRET: fixtureToken,
    MERCADOPAGO_CHECKOUTPRO_ACCESS_TOKEN: "APP_USR-legacy-fixture",
    MERCADOPAGO_USE_SANDBOX: "0"
  });
  const stage = new PGlite();
  await stage.exec("create role anon; create role authenticated;");
  const migration = await fs.readFile("supabase/migrations/20261207152225_hfc_merch_store.sql", "utf8");
  await stage.exec(migration);
  assert.equal((await stage.query("select has_table_privilege('anon','hfc_merch_orders','SELECT') as allowed")).rows[0].allowed, false);
  const query = async (sql, params) => {
    const result = await stage.query(sql, params);
    return { rows: result.rows, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  const storage = require("../server/lib/storage");
  storage.storageMode = () => "postgres";
  storage.getPostgresPool = () => ({ query, connect: async () => ({ query, release() {} }) });
  const app = require("../server");
  const payments = new Map();
  let preferenceBody;
  let preferenceCount = 0;
  let failPreference = false;
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    const target = new URL(url);
    if (target.hostname === "127.0.0.1") return originalFetch(url, options);
    assert.equal(target.origin, "https://api.mercadopago.com");
    assert.equal(options.headers.Authorization, "Bearer APP_USR-merch-fixture");
    if (target.pathname === "/users/me") return Response.json({ id: 12345 });
    if (target.pathname === "/checkout/preferences") {
      preferenceCount++;
      preferenceBody = JSON.parse(options.body);
      if (failPreference) return Response.json({ message: "Fixture failure" }, { status: 500 });
      return Response.json({ id: "fixture", init_point: "https://www.mercadopago.cl/checkout/merch-fixture" });
    }
    const payment = payments.get(target.pathname.split("/").pop());
    assert.ok(payment, target.pathname);
    return Response.json(payment);
  };

  const browserFixture = process.argv.includes("--serve");
  const listener = app.listen(browserFixture ? 4378 : 0, "127.0.0.1");
  await once(listener, "listening");
  const origin = `http://127.0.0.1:${listener.address().port}`;
  async function api(path, { method = "GET", token, body, status = 200, headers = {} } = {}) {
    if (body !== undefined) headers["content-type"] = "application/json";
    if (token) headers["x-admin-token"] = token;
    const response = await fetch(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal(response.status, status, `${method} ${path}: ${await response.clone().text()}`);
    return response.json();
  }
  const admin = (path = "", options = {}) => api(adminRoot + path, { ...options, token: fixtureToken });
  const product = { sku: "HFC-POL-M", name: "Polera Racing", variant: "M", category: "Poleras", description: "Estampado al frente, corte regular.", stock: 2, price: 15990, published: true };
  const buyer = { name: "Cliente de prueba", email: "cliente@example.invalid", phone: "+56911111111", address: "Calle de prueba 123", district: "Santiago", region: "Metropolitana" };
  const makeOrder = () => ({ id: crypto.randomUUID(), acceptedDelivery: true, customer: buyer, items: [{ sku: product.sku, quantity: 1, price: 1 }] });
  async function notify(id, paymentId, status = "approved", adjustments = {}) {
    payments.set(paymentId, {
      id: paymentId, status, external_reference: `merch_${id}`, collector_id: 12345,
      currency_id: "CLP", transaction_amount: 18980, ...adjustments
    });
    const ts = Math.floor(Date.now() / 1000);
    const requestId = "fixture-notification";
    const signature = crypto.createHmac("sha256", fixtureToken).update(`id:${paymentId};request-id:${requestId};ts:${ts};`).digest("hex");
    return api(`/api/webhooks/mercadopago/merch?type=payment&data.id=${paymentId}`, {
      method: "POST", headers: { "x-request-id": requestId, "x-signature": `ts=${ts},v1=${signature}` }
    });
  }

  try {
    assert.equal((await fetch(origin + "/tienda")).status, 200);
    assert.equal((await fetch(origin + "/backoffice-hfc/merch")).status, 200);
    await api(adminRoot, { status: 401 });
    assert.equal((await api(checkoutRoot + "/catalog")).salesOpen, false);
    await admin("/products", { method: "POST", body: product, status: 201 });
    await admin("/products", { method: "POST", body: { ...product, sku: "HFC-POL-L", variant: "L", published: false }, status: 201 });
    assert.equal((await api(checkoutRoot + "/catalog")).products.length, 1);
    const snapshot = (await admin()).products.find(({ sku }) => sku === product.sku);
    const updated = { ...product, previousStock: snapshot.stock, updatedAt: snapshot.updated_at };
    await admin(`/products/${product.sku}`, { method: "PUT", body: updated });
    await admin(`/products/${product.sku}`, { method: "PUT", body: updated, status: 409 });
    await admin("/settings", { method: "PUT", body: { salesOpen: true, shipping: null }, status: 409 });
    await admin("/settings", { method: "PUT", body: { salesOpen: true, shipping: 2990 } });
    if (browserFixture) {
      console.log(`Merch fixture listening at ${origin}`);
      await once(listener, "close");
      return;
    }
    const order = makeOrder();
    failPreference = true;
    await api(checkoutRoot + "/orders", { method: "POST", body: order, status: 502 });
    assert.equal((await api(checkoutRoot + "/catalog")).products[0].stock, 2);
    failPreference = false;
    await api(checkoutRoot + "/orders", { method: "POST", body: order, status: 201 });
    await api(checkoutRoot + "/orders", { method: "POST", body: order, status: 201 });
    assert.equal(preferenceCount, 2);
    assert.equal(preferenceBody.items[0].unit_price, 15990);
    assert.equal(preferenceBody.items[1].unit_price, 2990);
    assert.equal(preferenceBody.expires, true);
    assert.equal(preferenceBody.notification_url, "https://test.hondafest.invalid/api/webhooks/mercadopago/merch");
    assert.match(preferenceBody.back_urls.success, /\/tienda\?payment=success&order=merch_/);
    assert.equal((await api(checkoutRoot + "/catalog")).products[0].stock, 1);
    const orderPath = `${checkoutRoot}/orders/${order.id}`;
    const awaiting = (await api(orderPath)).order;
    assert.equal(awaiting.status, "pending");
    assert.equal(awaiting.customer, undefined);
    await api("/api/webhooks/mercadopago/merch?type=payment&data.id=991", { method: "POST", status: 401 });
    await notify(order.id, "991", "approved", { collector_id: 999 });
    assert.equal((await api(orderPath)).order.status, "pending");
    await notify(order.id, "991");
    await notify(order.id, "991");
    assert.equal((await api(orderPath)).order.status, "paid");
    await admin(`/orders/${order.id}`, { method: "PATCH", body: { from: "paid", status: "packing" } });
    await admin(`/orders/${order.id}`, { method: "PATCH", body: { from: "packing", status: "shipped", tracking: "BLUE-123" } });
    await admin(`/orders/${order.id}`, { method: "PATCH", body: { from: "shipped", status: "delivered" } });
    assert.equal((await api(orderPath)).order.tracking, "BLUE-123");

    const second = makeOrder();
    await api(checkoutRoot + "/orders", { method: "POST", body: second, status: 201 });
    await api(checkoutRoot + "/orders", { method: "POST", body: makeOrder(), status: 409 });
    await stage.query("update hfc_merch_orders set hold_until=now()-interval '1 second' where id=$1", [second.id]);
    assert.equal((await api(checkoutRoot + "/catalog")).products[0].stock, 1);
    await notify(second.id, "992");
    assert.equal((await api(`${checkoutRoot}/orders/${second.id}`)).order.status, "review");
    const third = makeOrder();
    await api(checkoutRoot + "/orders", { method: "POST", body: third, status: 201 });
    await notify(third.id, "993");
    await notify(third.id, "993", "refunded", { transaction_amount_refunded: 18980 });
    await notify(third.id, "993", "refunded", { transaction_amount_refunded: 18980 });
    assert.equal((await api(checkoutRoot + "/catalog")).products[0].stock, 1);
    assert.equal((await api(`${checkoutRoot}/orders/${third.id}`)).order.status, "refunded");
    console.log("Merch OK: access, publishing, stock, payment retry, signed notifications, dispatch, expiry and refunds.");
  } finally {
    listener.close();
    global.fetch = originalFetch;
    await stage.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
