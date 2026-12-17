const assert = require("node:assert/strict");
const { isRefundNotification, reconcileOrderRefund } = require("../server/lib/paymentRefunds");

function checkPaymentRefunds() {
  const saturday = "hfc-2026-sabado-drag-day";
  const sunday = "hfc-2026-domingo-track-day";
  const id = "order_test";
  const payment = {
    id: 111, external_reference: id, live_mode: true, currency_id: "CLP", status: "approved",
    date_approved: "2026-11-27T20:00:00Z", status_detail: "partially_refunded",
    transaction_amount: 26988, transaction_amount_refunded: 17992
  };
  const refund = { id: 222, payment_id: 111, status: "approved", amount: 17992 };
  const makeState = () => ({
    orders: [{
      id, status: "paid", total: 26988, payment: { provider: "mercadopago", paymentId: "111", status: "approved" },
      items: [{ eventId: saturday, quantity: 2, total: 17992 }, { eventId: sunday, quantity: 1, total: 8996 }],
      saturdayRefund: { status: "requested", amount: 17992, quantity: 2, folio: "HFC-R-0123456789ABCDEF" }
    }],
    payments: [],
    tickets: [saturday, saturday, sunday].map((eventId) => ({ orderId: id, eventId, status: "valid" }))
      .concat({ orderId: "order_other", eventId: saturday, status: "valid" })
  });
  const apply = (state, p = payment, rows = [refund]) => reconcileOrderRefund(state, p, rows, {
    upsert: () => ({ status: p.status }), summarize: (record, previous) => ({ ...previous, ...record }),
    revokePasses: () => {}
  });
  assert(isRefundNotification(payment));
  assert(isRefundNotification({ status: "refunded" }));
  assert(!isRefundNotification({ status: "rejected" }));
  const state = makeState();
  assert(apply(state, payment, [{ ...refund, status: "pending" }]).pending);
  assert(apply(state, { ...payment, id: 999 }).ignored);
  assert.equal(state.orders[0].status, "paid");
  assert(apply(state, { ...payment, live_mode: false }).ignored);
  assert.equal(apply(state).ignored, false);
  assert.equal(state.orders[0].status, "paid");
  assert.equal(state.orders[0].mercadoPagoRefund.status, "allocated_partial");
  assert.equal(state.orders[0].saturdayRefund.status, "requested");
  assert.equal(state.orders[0].remainingQuantity, 1);
  assert.deepEqual(state.tickets.map((t) => t.status), ["cancelled", "cancelled", "valid", "valid"]);
  const snapshot = structuredClone(state);
  assert(apply(state, payment, [refund, refund]).ignored);
  assert.deepEqual(state, snapshot);
  const full = { ...payment, status: "refunded", transaction_amount_refunded: 26988 };
  const refunds = [refund, { ...refund, id: 333, amount: 8996 }];
  assert(apply(state, full).pending);
  assert.equal(apply(state, full, refunds).ignored, false);
  assert.equal(state.orders[0].status, "cancelled_refunded");
  assert.equal(state.orders[0].enrollmentTokenStatus, "revoked");
  assert.deepEqual(state.tickets.map((t) => t.status), ["cancelled", "cancelled", "cancelled", "valid"]);
  assert(apply(state, full, [...refunds].reverse()).ignored);
  const uncertain = makeState();
  delete uncertain.orders[0].saturdayRefund;
  apply(uncertain);
  assert.equal(uncertain.orders[0].mercadoPagoRefund.status, "requires_review");
  assert(uncertain.tickets.every((t) => t.status === "valid"));
  const used = makeState();
  used.tickets[0].validatedAt = "2026-11-28T13:00:00Z";
  apply(used);
  assert(used.tickets.every((t) => t.status === "valid"));
  const duplicate = makeState();
  duplicate.payments.push({ orderId: id, provider: "mercadopago", paymentId: "666", status: "approved" });
  apply(duplicate, full, refunds);
  assert.equal(duplicate.orders[0].payment.paymentId, "666");
  assert(duplicate.tickets.every((t) => t.status === "valid"));
  console.log("Reembolsos: totales, parciales, identidad del pago e idempotencia verificados.");
}

async function checkRefundWebhook() {
  process.env.HFC_SKIP_LOCAL_ENV = "1";
  const storage = require("../server/lib/storage");
  const mp = require("../server/lib/mercadopago");
  const mailer = require("../server/lib/mailer");
  const order = { id: "order_webhook", status: "paid", total: 8996, userId: "user_webhook",
    payment: { provider: "mercadopago", paymentId: "123", status: "approved" } };
  const state = {
    orders: [order], payments: [], specialPasses: [], audit: [], emailTemplates: [], emailLogs: [],
    users: [{ id: order.userId, email: "buyer@example.invalid" }],
    tickets: [{ orderId: order.id, status: "valid" }]
  };
  let mails = 0;
  let refundReads = 0;
  let partial = true;
  storage.updateState = async (change) => change(state);
  storage.readState = async () => state;
  mp.verifyWebhookSignature = (req) => ({ valid: req.get("x-test-fixture") === "true", checked: true });
  mp.getPayment = async () => ({
    id: 123, external_reference: order.id, live_mode: true, currency_id: "CLP", status: partial ? "approved" : "refunded",
    status_detail: partial ? "partially_refunded" : "refunded", transaction_amount: 8996,
    transaction_amount_refunded: partial ? 4000 : 8996,
    date_approved: "2026-11-27T20:00:00Z"
  });
  mp.getPaymentRefunds = async () => {
    refundReads++;
    const first = { id: 456, payment_id: 123, amount: 4000, status: "approved" };
    return partial ? [first] : [first, { ...first, id: 457, amount: 4996 }];
  };
  mailer.sendMail = async () => { mails++; throw new Error("Unexpected email"); };
  const app = require("../server/index");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  try {
    const endpoint = `http://127.0.0.1:${server.address().port}/api/webhooks/mercadopago?data.id=123&type=payment`;
    const notify = (signed) => fetch(endpoint, {
      method: "POST", headers: { "content-type": "application/json", "x-test-fixture": String(signed) },
      body: JSON.stringify({ type: "payment", data: { id: "123" } })
    });
    assert.equal((await notify(false)).status, 401);
    assert.equal(refundReads, 0);
    assert.equal((await notify(true)).status, 200);
    assert.equal(order.status, "paid");
    assert.equal(order.mercadoPagoRefund.status, "requires_review");
    assert.equal(state.tickets[0].status, "valid");
    partial = false;
    assert.equal((await notify(true)).status, 200);
    assert.equal(order.status, "cancelled_refunded");
    assert.equal(state.tickets[0].status, "cancelled");
    const before = structuredClone(state);
    assert.equal((await notify(true)).status, 200);
    assert.deepEqual(state, before);
    assert.equal(mails, 0);
    console.log("Webhook HTTP: devuelve 200, cierra la orden y no reenvia correos.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

module.exports = { checkPaymentRefunds, checkRefundWebhook };
