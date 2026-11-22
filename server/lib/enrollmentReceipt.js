const crypto = require("node:crypto");

function enrollmentReceiptHash(token) {
  return token ? crypto.createHash("sha256").update(String(token).trim()).digest("hex") : "";
}

function preserveEnrollmentReceipt(order) {
  if (order.enrollmentToken) order.enrollmentReceiptTokenHash = enrollmentReceiptHash(order.enrollmentToken);
}

function findEnrollmentReceipt(state, token) {
  if (!/^enroll_[a-f0-9]{48}$/.test(String(token || "").trim())) return null;
  const hash = enrollmentReceiptHash(token);
  return (state.orders || []).find((order) => {
    if (order.status !== "paid" || order.profileRequired || order.enrollmentTokenStatus !== "consumed" ||
        !order.enrollmentTokenConsumedAt || order.fulfillmentStatus !== "fulfilled" ||
        order.cancellationReason || order.eventId === "japon-fest-chile-2026" ||
        (order.items || []).some((item) => item.eventId === "japon-fest-chile-2026")) return false;
    const saved = order.enrollmentReceiptTokenHash;
    return typeof saved === "string" && /^[a-f0-9]{64}$/.test(saved) &&
      crypto.timingSafeEqual(Buffer.from(saved, "hex"), Buffer.from(hash, "hex"));
  }) || null;
}

module.exports = { enrollmentReceiptHash, preserveEnrollmentReceipt, findEnrollmentReceipt };
