const assert = require("node:assert/strict");
const { enrollmentReceiptHash, preserveEnrollmentReceipt, findEnrollmentReceipt } = require("../server/lib/enrollmentReceipt");
const token = "enroll_" + "a".repeat(48);
const order = { id: "test", status: "paid", profileRequired: false, fulfillmentStatus: "fulfilled",
  enrollmentToken: token, enrollmentTokenStatus: "consumed", enrollmentTokenConsumedAt: "2026-11-22" };
preserveEnrollmentReceipt(order);
order.enrollmentToken = null;
assert.equal(order.enrollmentReceiptTokenHash, enrollmentReceiptHash(token));
assert.equal(findEnrollmentReceipt({ orders: [order] }, token), order);
for (const patch of [{ status: "cancelled_refunded" }, { profileRequired: true },
  { enrollmentTokenStatus: "revoked" }, { enrollmentTokenConsumedAt: null },
  { fulfillmentStatus: "profile_pending" }, { eventId: "japon-fest-chile-2026" },
  { items: [{ eventId: "japon-fest-chile-2026" }] }, { cancellationReason: "refund" },
  { enrollmentReceiptTokenHash: "bad" }]) {
  assert.equal(findEnrollmentReceipt({ orders: [{ ...order, ...patch }] }, token), null);
}
assert.equal(findEnrollmentReceipt({ orders: [order] }, token + "b"), null);
assert.equal(findEnrollmentReceipt({ orders: [order] }, "enroll_" + "b".repeat(48)), null);
const fs = require("node:fs");
const source = fs.readFileSync(require.resolve("../server/index.js"), "utf8");
const route = source.slice(source.indexOf('app.get("/api/enrollment/:token",'), source.indexOf('app.post("/api/enrollment/orders/'));
assert.ok(route.includes('private, no-store'));
assert.ok(!route.includes("updateState") && !route.includes("completeOrderPayment"));
assert.ok(route.includes('specialPasses: issued.specialPasses.filter'));
async function checkRoute() {
  const vm = require("node:vm");
  let handler;
  const context = {
    app: { get: (_path, fn) => { handler = fn; } },
    readState: async () => ({ orders: [order] }),
    findOrderByEnrollmentToken: () => null,
    findEnrollmentReceipt,
    orderIsCancelledOrRefunded: () => false,
    publicEnrollmentOrder: () => ({ user: { email: "private@example.invalid" }, invoice: { secret: true },
      tickets: [{ id: "keep", status: "valid" }, { id: "cancel", status: "cancelled" }],
      specialPasses: [{ id: "pass", status: "valid" }, { id: "revoked", status: "revoked" }] })
  };
  vm.runInNewContext(route, context);
  let result, error;
  const res = { set() {}, json(value) { result = value; } };
  await handler({ params: { token } }, res, (value) => { error = value; });
  assert.equal(error, undefined);
  assert.equal(result.readOnly, true);
  assert.equal(result.tickets.length, 1);
  assert.equal(result.specialPasses.length, 1);
  assert.equal(result.user, undefined);
  assert.equal(result.invoice, undefined);
  assert.equal(result.enrollmentUrl, undefined);
  order.status = "cancelled_refunded";
  result = null;
  await handler({ params: { token } }, res, (value) => { error = value; });
  assert.equal(error.status, 404);
  assert.equal(result, null);
  order.status = "paid";
  console.log("PASS: receipt hash, actual GET handler, private-data omission, cancelled-product filtering, revoked/JFC isolation; no writes or issuance");
}
checkRoute().catch((error) => { console.error(error); process.exitCode = 1; });
