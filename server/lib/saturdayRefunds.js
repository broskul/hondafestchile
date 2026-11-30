const { createHash, randomBytes } = require("node:crypto");

const saturday = "hfc-2026-sabado-drag-day";
const hash = (value) => createHash("sha256").update(value).digest("hex");

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function offer(state, order) {
  if (order.kind === "special_pass" || order.status !== "paid" || order.payment?.status !== "approved" ||
      !/^\d+$/.test(String(order.payment.paymentId || "")) || order.refundStatus ||
      Number(order.refundedAmount || 0) || order.partialRefund || order.refunds?.length) return null;

  const lines = (order.items || []).filter((item) => item.eventId === saturday &&
    item.productKind !== "special_pass" && item.entryType !== "guest");
  if (!lines.length || lines.some((item) => !Number.isSafeInteger(Number(item.quantity)) ||
    Number(item.quantity) <= 0 || !Number.isSafeInteger(Number(item.total)) || Number(item.total) <= 0)) return null;
  const quantity = lines.reduce((sum, item) => sum + Number(item.quantity), 0);
  const amount = lines.reduce((sum, item) => sum + Number(item.total), 0);
  if (amount > Number(order.total)) return null;
  const issued = state.tickets.filter((ticket) => ticket.orderId === order.id);
  const satTickets = issued.filter((ticket) => ticket.eventId === saturday);
  if (issued.length && (satTickets.length !== quantity || satTickets.some((ticket) => ticket.status !== "valid"))) return null;
  if (!issued.length && order.fulfillmentStatus !== "profile_pending" && !order.profileRequired) return null;
  return { quantity, amount };
}

function statusFor(order, state) {
  const record = order.saturdayRefund;
  if (!record) return null;
  const { quantity, amount, status, folio, requestedAt, refundedAt, refundId } = record;
  const current = status === "offered" ? offer(state, order) : null;
  return {
    quantity, amount, status: status === "offered" && (!current || current.quantity !== quantity || current.amount !== amount)
      ? "unavailable" : status,
    folio, requestedAt, refundedAt, refundId
  };
}

function registerSaturdayRefunds(app, { readState, updateState, requireAdmin, baseUrl, getPayment, getPaymentRefunds, sendMail }) {
  const api = (handler, admin = false) => async (req, res, next) => {
    res.set("Cache-Control", "private, no-store").set("Referrer-Policy", "no-referrer");
    try {
      if (admin) requireAdmin(req);
      res.json({ ok: true, ...(await handler(req)) });
    } catch (error) {
      next(error);
    }
  };
  const publicOrder = (state, req) => {
    const token = req.get("x-refund-token") || "";
    if (!/^[a-f0-9]{64}$/.test(token)) fail(404, "Este enlace no está disponible.");
    const tokenHash = hash(token);
    const order = state.orders.find((row) => row.saturdayRefund?.tokenHash === tokenHash);
    if (!order || !(Date.parse(order.saturdayRefund.expiresAt) > Date.now())) fail(404, "Este enlace no está disponible.");
    return order;
  };
  app.get("/api/compensacion/sabado", api(async (req) => {
    const state = await readState();
    return { request: statusFor(publicOrder(state, req), state) };
  }));
  app.post("/api/compensacion/sabado", api(async (req) => {
    if (req.body.confirm !== true) fail(400, "Confirma la solicitud antes de continuar.");
    return updateState((state) => {
      const order = publicOrder(state, req);
      const record = order.saturdayRefund;
      const view = statusFor(order, state);
      if (view.status === "unavailable") fail(409, "Esta orden requiere revisión de Ticketera.");
      if (record.status === "offered") {
        record.status = "requested";
        record.folio = "HFC-R-" + randomBytes(8).toString("hex").toUpperCase();
        record.requestedAt = new Date().toISOString();
      }
      return { request: statusFor(order, state) };
    });
  }));
  app.get("/api/backoffice/compensacion/sabado", api(async () => {
    const state = await readState();
    return { orders: state.orders.flatMap((order) => {
      const eligible = offer(state, order);
      if (!eligible && !order.saturdayRefund) return [];
      return [{ orderId: order.id, paymentId: order.payment?.paymentId,
        offer: eligible, request: statusFor(order, state), mailStatus: order.saturdayRefund?.mailStatus || null }];
    }) };
  }, true));
  app.post("/api/backoffice/compensacion/sabado/enlaces", api(async (req) => {
    if (!Array.isArray(req.body.orderIds) || req.body.orderIds.length < 1 || req.body.orderIds.length > 50 ||
      !req.body.orderIds.every((id) => /^order_[a-f0-9]+$/.test(id))) fail(400, "Selecciona las órdenes revisadas.");
    const ids = new Set(req.body.orderIds);
    const root = baseUrl(req);
    return updateState((state) => {
      const plan = state.orders.filter((order) => ids.has(order.id)).map((order) => ({
        order, eligible: offer(state, order), email: state.users.find((user) => user.id === order.userId)?.email
      }));
      if (plan.length !== ids.size || plan.some(({ order, eligible, email }) => !eligible || order.saturdayRefund ||
        !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email || ""))) fail(409, "Hay órdenes no elegibles o ya invitadas.");
      return { links: plan.map(({ order, eligible, email }) => {
        const token = randomBytes(32).toString("hex");
        order.saturdayRefund = { ...eligible, status: "offered", tokenHash: hash(token),
          expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() };
        return { orderId: order.id, email, ...eligible, url: root + "/compensacion#token=" + token };
      }) };
    });
  }, true));
  app.post("/api/backoffice/compensacion/sabado/:orderId/revision", api(async (req) =>
    updateState((state) => {
      const order = state.orders.find((row) => row.id === req.params.orderId);
      if (!["requested", "review"].includes(order?.saturdayRefund?.status)) fail(409, "No hay una solicitud para revisar.");
      order.saturdayRefund.status = "review";
      order.saturdayRefund.reviewedAt ||= new Date().toISOString();
      return { request: statusFor(order, state) };
    }), true));
  app.post("/api/backoffice/compensacion/sabado/:orderId/verificar", api(async (req) => {
    const refundId = String(req.body.refundId || "");
    if (!/^\d+$/.test(refundId)) fail(400, "Indica la referencia de reembolso de Mercado Pago.");
    const state = await readState();
    const order = state.orders.find((row) => row.id === req.params.orderId);
    if (!["requested", "review"].includes(order?.saturdayRefund?.status)) fail(409, "No hay una solicitud pendiente.");
    const paymentId = order.payment?.paymentId;
    if (!/^\d+$/.test(String(paymentId || ""))) fail(409, "No hay un pago de Mercado Pago conciliado.");
    const [payment, refunds] = await Promise.all([getPayment(paymentId), getPaymentRefunds(paymentId)]);
    const refund = Array.isArray(refunds) && refunds.find((row) => String(row.id) === refundId);
    if (payment.external_reference !== order.id || payment.currency_id !== "CLP" || payment.live_mode !== true ||
      refund?.status !== "approved" || Number(refund.amount) !== order.saturdayRefund.amount) {
      fail(409, "Mercado Pago no confirma la referencia por el monto exacto de esta solicitud.");
    }
    const result = await updateState((fresh) => {
      const current = fresh.orders.find((row) => row.id === order.id);
      const record = current?.saturdayRefund;
      if (!record || !["requested", "review"].includes(record.status) || record.amount !== Number(refund.amount) ||
        String(current.payment?.paymentId) !== String(paymentId)) fail(409, "La solicitud cambió durante la revisión.");
      record.status = "refunded";
      record.refundId = refundId;
      record.refundedAt = new Date().toISOString();
      const email = fresh.users.find((user) => user.id === current.userId)?.email;
      record.mailStatus = email ? "attempting" : "no_address";
      return { email, request: statusFor(current, fresh), mailStatus: record.mailStatus };
    });
    if (!result.email) return result;
    let mailStatus = "unconfirmed";
    try {
      const sent = await sendMail({
        to: result.email,
        subject: "Honda Fest Chile | Reembolso confirmado",
        text: `Hola,\n\nMercado Pago aprobó el reembolso de $${result.request.amount.toLocaleString("es-CL")} CLP por tus entradas del Sábado Drag Day.\n\nFolio: ${result.request.folio}\nReferencia de Mercado Pago: ${refundId}\n\nEl plazo para verlo reflejado depende de tu medio de pago.\n\nEquipo de Ticketera\nHonda Fest Chile`
      });
      if (sent.delivered) mailStatus = "accepted";
    } catch { /* Do not repeat an ambiguous provider result. */ }
    await updateState((fresh) => {
      fresh.orders.find((row) => row.id === order.id).saturdayRefund.mailStatus = mailStatus;
    });
    return { request: result.request, mailStatus };
  }, true));
}

module.exports = { registerSaturdayRefunds };
