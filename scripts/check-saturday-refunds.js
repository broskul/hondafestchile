const assert = require("node:assert/strict");
const express = require("express");
const path = require("node:path");
const { registerSaturdayRefunds } = require("../server/lib/saturdayRefunds");

const saturday = "hfc-2026-sabado-drag-day";
const sunday = "hfc-2026-domingo-track-day";
const orderId = "order_ab12";
const state = {
  orders: [{
    id: orderId, userId: "user_test", status: "paid", total: 26988,
    payment: { status: "approved", paymentId: "1234" },
    items: [{ eventId: saturday, quantity: 2, total: 17992 }, { eventId: sunday, quantity: 1, total: 8996 }]
  }, {
    id: "order_de34", userId: "user_test", status: "paid", total: 8996,
    payment: { status: "approved", paymentId: "1235" },
    items: [{ eventId: saturday, quantity: 1, total: 8996 }]
  }],
  users: [{ id: "user_test", email: "buyer@example.invalid" }],
  tickets: [saturday, saturday, sunday].map((eventId) => ({ orderId, eventId, status: "valid" }))
    .concat({ orderId: "order_de34", eventId: sunday, status: "valid" })
};
const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, "../public")));
let sent = 0;
let upstreamApproved = false;
let base;
registerSaturdayRefunds(app, {
  readState: async () => state,
  updateState: async (edit) => edit(state),
  requireAdmin: (req) => {
    if (req.get("x-admin-token") !== "fixture-admin") throw Object.assign(new Error("Denied"), { status: 401 });
  },
  baseUrl: () => base,
  getPayment: async () => ({ external_reference: orderId, currency_id: "CLP", live_mode: true }),
  getPaymentRefunds: async () => upstreamApproved ? [{ id: "4321", status: "approved", amount: 17992 }] : [],
  sendMail: async ({ to }) => { assert.equal(to, "buyer@example.invalid"); sent++; return { delivered: true }; }
});
app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));

async function main() {
  require("./check-payment-refunds").checkPaymentRefunds();
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  const root = "/api/backoffice/compensacion/sabado";
  const buyer = "/api/compensacion/sabado";
  const admin = { "x-admin-token": "fixture-admin" };
  async function call(route, headers, body) {
    const r = await fetch(base + route, { headers: { ...headers, "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    return { status: r.status, data: await r.json() };
  }
  try {
    assert.equal((await call(root)).status, 401);
    assert.equal((await call(root + "/enlaces", admin, { orderIds: ["order_de34"] })).status, 409);
    assert.equal((await call(buyer)).status, 404);
    const issued = await call(root + "/enlaces", admin, { orderIds: [orderId] });
    assert.equal(issued.status, 200);
    const link = new URL(issued.data.links[0].url);
    const raw = new URLSearchParams(link.hash.slice(1)).get("token");
    const headers = { "x-refund-token": raw };
    assert.equal((await call(root + "/enlaces", admin, { orderIds: [orderId] })).status, 409);
    const before = await call(buyer, headers);
    assert.deepEqual(before.data.request, { quantity: 2, amount: 17992, status: "offered" });
    assert.ok(!JSON.stringify(state).includes(raw));
    assert.equal((await call(buyer, headers, { confirm: false })).status, 400);
    const [first, second] = await Promise.all([call(buyer, headers, { confirm: true }), call(buyer, headers, { confirm: true })]);
    assert.equal(first.data.request.status, "requested");
    assert.match(first.data.request.folio, /^HFC-R-[A-F0-9]{16}$/);
    assert.equal(second.data.request.folio, first.data.request.folio);
    assert.equal((await call(root + "/" + orderId + "/revision", admin, {})).data.request.status, "review");
    const verify = root + "/" + orderId + "/verificar";
    assert.equal((await call(verify, admin, { refundId: "4321" })).status, 409);
    assert.equal(sent, 0);
    upstreamApproved = true;
    assert.equal((await call(verify, admin, { refundId: "4321" })).data.mailStatus, "accepted");
    assert.equal((await call(verify, admin, { refundId: "4321" })).status, 409);
    assert.equal(sent, 1);
    assert.equal((await call(buyer, headers)).data.request.refundId, "4321");
    assert.equal(state.tickets[2].status, "valid");
    if (process.env.HFC_REFUND_BROWSER === "1") {
      const { chromium } = require("playwright");
      const browser = await chromium.launch({ channel: "msedge" });
      try {
        for (const width of [360, 1200]) {
          const page = await browser.newPage({ viewport: { width, height: 800 } });
          await page.goto(base + "/compensacion.html" + link.hash);
          await page.getByText("Mercado Pago aprobó el reembolso.").waitFor();
          assert.equal(await page.getByRole("button", { name: "Confirmar solicitud" }).count(), 0);
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
          await page.screenshot({ path: path.join(process.env.TEMP, `hfc-refund-${width}.png`) });
        }
      } finally { await browser.close(); }
    }
    state.orders[0].saturdayRefund.expiresAt = "2000-01-01";
    assert.equal((await call(buyer, headers)).status, 404);
    await require("./check-payment-refunds").checkRefundWebhook();
    console.log("Compensacion: token, orden mixta, reintentos y confirmacion verificados.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
