const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
process.env.HFC_SKIP_LOCAL_ENV = "1";
process.env.BACKOFFICE_PASSWORD = "fixture-admin";
process.env.OPENFACTURA_AUTO_ISSUE = "false";
const storage = require("../server/lib/storage");
const mp = require("../server/lib/mercadopago");
const mailer = require("../server/lib/mailer");
const transfer = require("../server/lib/transferFallback");
require("../server/lib/drawNumbers").numberedPassTickets = async (_db, { eligibleCodes }) => ({
  folio: "HFC-HONDA-2026", numbers: eligibleCodes.map((_, i) => 100 + i)
});
const realTransferFallback = transfer.transferFallback;
transfer.transferFallback = (order) => realTransferFallback(order, Date.parse("2026-12-24T12:00:00Z"));

const orders = ["reject", "pending", "return", "uncertain", "legacy", "reversal"].map((kind) => ({
  id: kind === "reject" ? "order_1234567890abcdef1234" : "order_" + kind,
  status: "created", kind: "special_pass", userId: "user_fixture",
  createdAt: "2026-12-23T11:30:00Z", pistonCount: 9,
  total: 25000, checkoutUrl: "https://checkout.example.invalid/stale",
  items: [{ ticketTypeName: "Pase de 9 Pistones", eventName: "Honda Fest Chile", quantity: 1, total: 25000 }],
  ...(kind === "legacy" ? { paymentRetryEmailSentAt: "2026-12-19T00:00:00Z" } : {})
}));
const state = {
  orders, payments: [], audit: [], specialPasses: [], tickets: [], invoices: [], settings: [],
  users: [{ id: "user_fixture", email: "owner@example.invalid", name: "Titular <prueba>", rut: "12.345.678-5", phone: "+56911111111" }],
  sessions: [{ token: "fixture-session", type: "account", userId: "user_fixture" },
    { token: "unrelated-session", type: "account", userId: "user_other" }],
  emailLogs: [], emailTemplates: [{ id: "payment_failed_retry", subject: "Compra pendiente antigua" }]
};
const payments = new Map();
function fixturePayment(order, id, status) {
  payments.set(String(id), {
    id, external_reference: order.id, transaction_amount: 25000, currency_id: "CLP", status, live_mode: true, collector_id: 3656712806
  });
}
fixturePayment(orders[0], 101, "rejected");
fixturePayment(orders[1], 102, "in_process");
fixturePayment(orders[3], 103, "cancelled");
fixturePayment(orders[4], 104, "rejected");
fixturePayment(orders[5], 105, "charged_back");
const messages = [];
const uploads = [];
let enterMail, releaseMail;
const firstAtProvider = new Promise((resolve) => { enterMail = resolve; });
const firstRelease = new Promise((resolve) => { releaseMail = resolve; });

// Snapshot reads and a serialized transaction queue, like the state-write lock.
let queue = Promise.resolve();
storage.readState = async () => structuredClone(state);
storage.storageMode = () => "postgres";
storage.verifyCheckoutStorage = async () => {};
storage.checkoutStorageReady = () => true;
storage.getPostgresPool = () => ({ query: async () => ({ rows: [{ available: true }] }) });
storage.updateState = (callback) => {
  const write = queue.then(() => callback(state));
  queue = write.catch(() => {});
  return write;
};
mp.verifyWebhookSignature = () => ({ valid: true, checked: true });
mp.getPayment = async (id) => structuredClone(payments.get(String(id)));
mailer.mailProviderStatus = () => ({ msGraph: true, provider: "ms-graph" });
mailer.sendMail = async (mail) => {
  if (mail.attachments?.length) {
    uploads.push(mail);
    assert.equal(orders[0].transferReceipt.status, "attempting");
    await wait(60);
    return { delivered: true, mode: "ms-graph" };
  }
  messages.push(mail);
  if (mail.text.includes(orders[0].id)) {
    assert.equal(orders[0].paymentRetryEmailStatus, "reserved");
    enterMail();
    await firstRelease;
  }
  if (mail.text.includes(orders[3].id)) throw new Error("Fixture: lost acknowledgement");
  return { delivered: true, mode: "fixture" };
};
const app = require("../server/index");

async function main() {
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  process.env.PUBLIC_BASE_URL = root;
  const post = (path, body) => fetch(root + path, {
    method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fixture-session" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000)
  });
  const hook = (id) => post("/api/webhooks/mercadopago?type=payment&data.id=" + id, { type: "payment", data: { id } });
  try {
    const first = hook(101);
    await Promise.race([firstAtProvider, first.then(async (r) => { throw Error("No notice: " + r.status + " " + await r.text()); }), wait(5000).then(() => { throw Error("No notice"); })]);
    const sync = await post("/api/orders/" + orders[0].id + "/sync-payment", { paymentId: 101 });
    assert.equal(sync.status, 200);
    assert.equal(messages.length, 1);
    releaseMail();
    assert.equal((await first).status, 200);
    assert.equal(orders[0].paymentRetryEmailStatus, "sent");
    const rejected = messages[0];
    assert.match(rejected.subject, /pago fue rechazado/);
    assert.match(rejected.html, /Titular &lt;prueba&gt;/);
    assert(rejected.html.includes(`href="${root}/pases-especiales#comprar"`));
    assert(!rejected.html.includes("/carrito") && !rejected.html.includes("stale"));
    assert.match(rejected.html, /1042779219/);
    assert.match(rejected.text, /hondafestchile@prof3sional\.com/);
    assert.equal((await sync.json()).order.transfer.amount, 25000);
    assert.equal(realTransferFallback(orders[0], Date.parse("2026-12-26T02:59:59Z")).amount, 25000);
    assert.equal(realTransferFallback(orders[0], Date.parse("2026-12-26T03:00:00Z")), null);
    const receipt = (auth, body, type = "image/png") => fetch(root + "/api/orders/" + orders[0].id + "/transfer-receipt", {
      method: "POST", headers: { Authorization: `Bearer ${auth}`, "Content-Type": type }, body
    });
    const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff]);
    assert.equal((await receipt("unrelated-session", image)).status, 401);
    assert.equal((await receipt("fixture-session", Buffer.from("not an image"))).status, 415);
    const concurrent = await Promise.all([receipt("fixture-session", image), receipt("fixture-session", image)]);
    assert(concurrent.every((r) => r.status === 202));
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].subject, "[HFC web] Comprobante " + orders[0].id);
    assert.equal(uploads[0].to, "hondafestchile@prof3sional.com");
    assert.equal(orders[0].status, "payment_failed");
    assert.equal(orders[0].transferReceipt.status, "accepted");

    assert.equal((await post("/api/orders/" + orders[0].id + "/checkout-return", { status: "failure" })).status, 200);
    assert.equal(orders[0].payment.status, "rejected");
    const unconfirmed = await post("/api/orders/" + orders[2].id + "/checkout-return", { status: "failure" });
    assert.equal(unconfirmed.status, 200);
    assert.equal((await unconfirmed.json()).order.transfer, null);
    assert.equal(messages.length, 1);
    assert.equal((await hook(102)).status, 200);
    const pending = messages[1];
    assert.match(pending.subject, /pago está pendiente/);
    assert.match(pending.html, /no vuelvas a pagar/);
    assert(!pending.html.includes("Intentar nuevamente"));
    assert(!pending.html.includes("1042779219"));
    fixturePayment(orders[1], 102, "rejected");
    assert.equal((await hook(102)).status, 200);
    assert.equal(messages.length, 2);

    delete process.env.PUBLIC_BASE_URL;
    process.env.VERCEL_ENV = "production";
    assert.equal((await hook(103)).status, 200);
    delete process.env.VERCEL_ENV;
    process.env.PUBLIC_BASE_URL = root;
    assert.equal(orders[3].paymentRetryEmailStatus, "uncertain");
    assert.equal((await hook(103)).status, 200);
    assert.equal((await hook(104)).status, 200);
    assert.equal((await hook(105)).status, 200);
    assert.equal(messages.length, 3);
    assert.match(messages[2].subject, /pago fue cancelado/);
    assert(messages[2].html.includes('href="https://www.hondafestchile.cl/pases-especiales#comprar"'));

    const verifyTransfer = (order, body, admin = true) => fetch(root + "/api/backoffice/transferencias/" + order.id + "/confirmar", {
      method: "POST", headers: { "Content-Type": "application/json", "x-admin-token": admin ? "fixture-admin" : "" },
      body: JSON.stringify(body)
    });
    const movement = { reference: "112233445566", amount: 25000, creditedAt: "2026-12-23T12:00:00Z", verifiedInMercadoPago: true };
    assert.equal((await verifyTransfer(orders[0], movement, false)).status, 401);
    assert.equal((await verifyTransfer(orders[0], { ...movement, amount: 24999 })).status, 409);
    const complete = await verifyTransfer(orders[0], movement);
    assert.equal(complete.status, 200);
    assert.equal((await complete.json()).emailSent, true);
    assert.equal(orders[0].status, "paid");
    assert.equal(state.specialPasses.length, 1);
    assert.equal(state.specialPasses[0].pistons.length, 9);
    assert.equal(messages.length, 4);
    assert.match(messages[3].html, /#boletos=/);
    assert.match(messages[3].text, /Boleto N.º 100/);
    assert.equal((await (await verifyTransfer(orders[0], movement)).json()).alreadyRegistered, true);
    assert.equal((await verifyTransfer(orders[4], movement)).status, 409);
    assert.equal(messages.length, 4);

    if (process.env.HFC_PAYMENT_BROWSER) {
      const browser = await require("playwright").chromium.launch();
      try {
        const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
        await page.route("**/*", (route) => route.request().url().startsWith(root) ? route.continue() : route.abort());
        await page.setContent(rejected.html);
        await page.getByRole("link", { name: "Intentar nuevamente" }).click();
        assert.equal(page.url(), root + "/pases-especiales#comprar");
        assert.equal(await page.locator("#comprar").count(), 1);
      } finally { await browser.close(); }
    }
    console.log("Avisos: rechazado, pendiente, cancelado, reintento de Pistones, concurrencia y acuse incierto verificados.");
  } finally {
    releaseMail();
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => { console.error(error.stack); process.exitCode = 1; });
