const closeAt = Date.parse("2026-12-26T03:00:00Z");
const account = {
  holder: "ENFASIS EVENTOS SpA",
  rut: "78.500.819-7",
  bank: "Mercado Pago",
  type: "Cuenta Vista",
  number: "1042779219",
  email: "hondafestchile@prof3sional.com",
  closes: "viernes 25 de diciembre a las 23:59 (hora de Chile)"
};

function eligibleTransferOrder(order) {
  const payment = order?.payment;
  return !(order?.status !== "payment_failed" ||
      (order.kind && !["ticket", "special_pass"].includes(order.kind)) ||
      order.refundedAmount || order.mercadoPagoRefund ||
      payment?.provider !== "mercadopago" || !/^\d+$/.test(String(payment.paymentId)) ||
      !["rejected", "cancelled"].includes(payment.status) ||
      !Number.isSafeInteger(order.total) || order.total <= 0);
}

function transferFallback(order, now = Date.now()) {
  if (now >= closeAt || !eligibleTransferOrder(order)) return null;
  return { ...account, amount: order.total };
}

const receiptSize = 2 * 1024 * 1024;
const receiptFormats = {
  "image/jpeg": { extension: "jpg", magic: Buffer.from([0xff, 0xd8, 0xff]) },
  "image/png": { extension: "png", magic: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  "application/pdf": { extension: "pdf", magic: Buffer.from("%PDF-") }
};

function receiptFile(type, bytes) {
  const format = Object.hasOwn(receiptFormats, type) ? receiptFormats[type] : null;
  if (!format || !Buffer.isBuffer(bytes) || bytes.length <= format.magic.length || bytes.length > receiptSize ||
      !bytes.subarray(0, format.magic.length).equals(format.magic)) return null;
  return format.extension;
}

function validateTransferMovement(order, movement, now = Date.now()) {
  if (!eligibleTransferOrder(order) || order.kind !== "special_pass" || !movement ||
      !/^\d{8,24}$/.test(movement.reference) ||
      movement.reference === String(order.payment.paymentId) ||
      !Number.isSafeInteger(movement.amount) || movement.amount !== order.total ||
      typeof movement.creditedAt !== "string" || !/(Z|[+-]\d{2}:\d{2})$/.test(movement.creditedAt)) return false;
  const creditTime = Date.parse(movement.creditedAt);
  const orderTime = Date.parse(order.createdAt);
  return Number.isFinite(orderTime) && Number.isFinite(creditTime) &&
    creditTime >= orderTime && creditTime < closeAt && creditTime <= now;
}

module.exports = { transferFallback, receiptSize, receiptFile, validateTransferMovement };
