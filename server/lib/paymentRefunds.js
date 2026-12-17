const saturday = "hfc-2026-sabado-drag-day";

function isRefundNotification(payment) {
  return payment.status === "refunded" ||
    ["refunded", "partially_refunded"].includes(payment.status_detail) ||
    Number(payment.transaction_amount_refunded) > 0 ||
    (Array.isArray(payment.refunds) && payment.refunds.length > 0);
}

function approvedRefunds(payment, rows) {
  const id = String(payment.id || "");
  if (!/^\d+$/.test(id) || payment.live_mode !== true || payment.currency_id !== "CLP" ||
    !payment.date_approved || !Number.isSafeInteger(payment.transaction_amount) ||
    payment.transaction_amount <= 0 || !Array.isArray(rows)) return null;
  const approved = new Map();
  for (const refund of rows) {
    if (refund.status !== "approved") continue;
    const ref = String(refund.id || "");
    if (!/^\d+$/.test(ref) || (refund.payment_id != null && String(refund.payment_id) !== id) ||
      !Number.isSafeInteger(refund.amount) || refund.amount <= 0) return null;
    if (approved.has(ref) && approved.get(ref).amount !== refund.amount) return null;
    approved.set(ref, { id: ref, amount: refund.amount });
  }
  const refunds = [...approved.values()].sort((a, b) => a.id.localeCompare(b.id));
  const amount = refunds.reduce((sum, row) => sum + row.amount, 0);
  if (!amount || amount > payment.transaction_amount ||
    amount !== Number(payment.transaction_amount_refunded)) return null;
  return { refunds, amount };
}

function saturdayAllocation(state, order, refunds) {
  const request = order.saturdayRefund;
  if (!request || !["requested", "review", "refunded"].includes(request.status) ||
    !/^HFC-R-[A-F0-9]{16}$/.test(request.folio || "") ||
    order.partialRefund || order.refunds?.length) return null;
  const matching = refunds.filter((refund) => refund.amount === request.amount &&
    (request.refundId == null || String(request.refundId) === refund.id));
  if (matching.length !== 1) return null;
  const lines = (order.items || []).filter((item) => item.eventId === saturday &&
    item.productKind !== "special_pass" && item.entryType !== "guest");
  if (lines.reduce((sum, line) => sum + Number(line.quantity), 0) !== request.quantity ||
    lines.reduce((sum, line) => sum + Number(line.total), 0) !== request.amount) return null;
  const refundId = matching[0].id;
  const tickets = state.tickets.filter((ticket) => ticket.orderId === order.id && ticket.eventId === saturday);
  if (!tickets.length || tickets.length !== request.quantity || tickets.some((ticket) =>
    ticket.validatedAt || !(ticket.status === "valid" ||
      (ticket.status === "cancelled" && String(ticket.refundId) === refundId)))) return null;
  return { refundId, tickets };
}

function reconcileOrderRefund(state, payment, rows, { upsert, summarize, revokePasses }) {
  const order = state.orders.find((candidate) => candidate.id === payment.external_reference);
  if (!order || order.status === "cancelled_refunded") return { order, ignored: true };
  const snapshot = approvedRefunds(payment, rows);
  if (String(order.payment?.paymentId) !== String(payment.id) ||
    order.payment?.provider !== "mercadopago" || Number(order.total) !== payment.transaction_amount) {
    return { order, ignored: true };
  }
  if (!snapshot) return { order, ignored: true, pending: payment.status === "refunded" ||
    payment.status_detail === "partially_refunded" || Number(payment.transaction_amount_refunded) > 0 };
  const { refunds, amount } = snapshot;
  const full = amount === payment.transaction_amount;
  if (full && payment.status !== "refunded") return { order, ignored: true, pending: true };
  if (Number(order.mercadoPagoRefund?.amount || 0) > amount) return { order, ignored: true };
  const otherApproved = (state.payments || []).find((record) =>
    record.orderId === order.id && record.provider === "mercadopago" &&
    String(record.paymentId) !== String(payment.id) && record.status === "approved");
  const allocation = !full && !otherApproved ? saturdayAllocation(state, order, refunds) : null;
  const reason = "payment_refunded";
  const now = new Date().toISOString();
  const cancel = (ticket, refundId) => {
    if (ticket.status === "cancelled") return;
    Object.assign(ticket, { status: "cancelled", cancellationReason: reason, cancelledAt: now, updatedAt: now });
    if (refundId) ticket.refundId = refundId;
  };
  const status = otherApproved || (!full && (!allocation || amount !== order.saturdayRefund.amount))
    ? "requires_review" : full ? "full" : "allocated_partial";
  const record = { amount, refunds, status };
  const prior = order.mercadoPagoRefund;
  if (prior?.amount === amount && prior.status === status && prior.refunds?.length === refunds.length &&
    refunds.every((refund) => prior.refunds.some((row) => row.id === refund.id && row.amount === refund.amount))) {
    return { order, ignored: true };
  }
  order.mercadoPagoRefund = record;
  order.updatedAt = now;
  if (full && !otherApproved) {
    const providerPayment = upsert(state, order);
    order.payment = summarize(providerPayment, order.payment);
    for (const ticket of state.tickets) if (ticket.orderId === order.id) cancel(ticket);
    revokePasses(state, order, "refunded");
    Object.assign(order, {
      status: "cancelled_refunded", fulfillmentStatus: "cancelled_refunded", cancellationReason: reason,
      cancelledAt: now, refundedAt: now, refundStatus: "approved", refundedAmount: amount,
      remainingPaidAmount: 0, remainingQuantity: 0, profileRequired: false,
      enrollmentToken: null, enrollmentTokenStatus: "revoked", enrollmentReceiptTokenHash: null
    });
  } else if (full) {
    upsert(state, order);
    order.payment = summarize(otherApproved, order.payment);
    order.status = "paid";
  } else if (!otherApproved) {
    if (payment.status === "approved" && order.status === "payment_failed") order.status = "paid";
    order.refundedAmount = Math.max(Number(order.refundedAmount || 0), amount);
    order.remainingPaidAmount = Math.max(0, order.total - order.refundedAmount);
    if (allocation) {
      for (const ticket of allocation.tickets) cancel(ticket, allocation.refundId);
      order.remainingQuantity = state.tickets.filter((ticket) => ticket.orderId === order.id && ticket.status !== "cancelled").length;
    }
  }
  return { order, ignored: false };
}

module.exports = { isRefundNotification, reconcileOrderRefund };
