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

function transferFallback(order, now = Date.now()) {
  const payment = order?.payment;
  if (now >= closeAt || order?.status !== "payment_failed" ||
      (order.kind && !["ticket", "special_pass"].includes(order.kind)) ||
      order.refundedAmount || order.mercadoPagoRefund ||
      payment?.provider !== "mercadopago" || !/^\d+$/.test(String(payment.paymentId)) ||
      !["rejected", "cancelled"].includes(payment.status) ||
      !Number.isSafeInteger(order.total) || order.total <= 0) return null;
  return { ...account, amount: order.total };
}

module.exports = { transferFallback };
