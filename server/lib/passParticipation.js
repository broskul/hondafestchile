function passParticipation(pass, order) {
  if (order.status !== "paid" || pass.status !== "valid" ||
      (pass.automobileEligibilityStatus && pass.automobileEligibilityStatus !== "eligible")) {
    return { status: "inactive", tickets: [] };
  }
  if (order.mercadoPagoRefund?.status === "requires_review") return { status: "pending", tickets: [] };
  const tickets = [...new Set((pass.pistons || [])
    .filter((piston) => ["active", "valid"].includes(piston.status) && piston.automobileEligible === true)
    .map((piston) => piston.code)
    .filter((code) => typeof code === "string" && code.trim().length))];
  return { status: tickets.length ? "registered" : "pending", tickets };
}

module.exports = { passParticipation };
