const crypto = require("crypto");
const { registerMerch } = require("./lib/merch");
const { registerPhotoSales } = require("./lib/photoSales");
const { preserveEnrollmentReceipt, findEnrollmentReceipt } = require("./lib/enrollmentReceipt");
const { registerSaturdayRefunds } = require("./lib/saturdayRefunds");
const { isRefundNotification, reconcileOrderRefund } = require("./lib/paymentRefunds");
const { passParticipation } = require("./lib/passParticipation");
const { numberedPassTickets, accountDrawTickets } = require("./lib/drawNumbers");
const { createDrawAccess, drawAccessUser } = require("./lib/drawAccess");
const { transferFallback, receiptSize, receiptFile, validateTransferMovement } = require("./lib/transferFallback");
const dotenv = require("dotenv");
dotenv.config();
if (!/^(1|true|yes)$/i.test(String(process.env.HFC_SKIP_LOCAL_ENV || ""))) {
  dotenv.config({ path: ".env.local", override: true });
}
const express = require("express");
const fs = require("fs");
const path = require("path");
const QRCode = require("qrcode");

const {
  events: defaultEvents,
  ticketTypes: defaultTicketTypes,
  findEvent: findDefaultEvent,
  findTicketType: findDefaultTicketType
} = require("./config/catalog");
const {
  SPECIAL_PASS_PRIVACY_SHA256,
  SPECIAL_PASS_RULES_SHA256,
  SPECIAL_PASS_RULES_VERSION,
  SPECIAL_PASS_SETTING_ID,
  findSpecialPassLevel,
  normalizeSpecialPassConfig,
  specialPassConfigFromState
} = require("./config/specialPasses");
const { findTemplate, mergeTemplates, normalizeTemplate, renderTemplate, renderPassParticipationEmail, renderPaymentStatusEmail } = require("./lib/emailTemplates");
const { mailProviderStatus, sendMail, sendTicketEmail, sendVerificationEmail, smtpConfigured } = require("./lib/mailer");
const {
  createCardPayment,
  createPreference,
  getPayment,
  getPaymentRefunds,
  mercadoPagoConfigured,
  mercadoPagoInternalCheckoutEnabled,
  mercadoPagoPublicKey,
  mercadoPagoRuntimeStatus,
  parseWebhookNotification,
  verifyWebhookSignature,
  verifyMerchCollector
} = require("./lib/mercadopago");
const {
  automaticInvoiceIssuanceEnabled,
  issueBoleta,
  openFacturaConfigured,
  openFacturaRuntimeStatus
} = require("./lib/openfactura");
const { cleanRut, formatRut, validateRut } = require("./lib/rut");
const {
  checkoutStorageReady,
  getPostgresPool,
  lastSupabaseWarning,
  readState,
  specialPassStorageReady,
  storageMode,
  supabaseConfigured,
  updateState,
  verifyCheckoutStorage,
  writeState
} = require("./lib/storage");

const app = express();
const port = Number(process.env.PORT || 3000);

app.use(express.json({ limit: "1mb" }));
app.use(
  express.static(path.join(process.cwd(), "public"), {
    setHeaders(res, filePath) {
      if (path.extname(filePath).toLowerCase() === ".avif") {
        res.setHeader("Content-Type", "image/avif");
      }
    }
  })
);

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(10).toString("hex")}`;
}

function normalizeEmail(email = "") {
  return String(email).trim().toLowerCase();
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || "").trim());
}

function normalizePhone(phone = "") {
  return String(phone || "").replace(/[^\d+]/g, "");
}

function normalizeLicensePlate(value = "") {
  return String(value || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, " ");
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const TICKETING_SETTING_ID = "ticketing_config";
const DEFAULT_EVENT_ID = defaultEvents[0]?.id || "honda-fest-chile-2026";
const TICKET_VAT_RATE = 0.19;
const TICKET_SERVICE_CHARGE_RATE = 0.08;
const TICKET_TOTAL_FACTOR = (1 + TICKET_VAT_RATE) * (1 + TICKET_SERVICE_CHARGE_RATE);
const JAPAN_FEST_2026_EVENT_ID = "japon-fest-chile-2026";
const JAPAN_FEST_CANCELLATION_REASON = "event_cancelled_refunded";
const TICKET_ENTRY_TYPES = new Set(["attendee", "pilot", "guest"]);
const TICKET_ENTRY_TYPE_LABELS = {
  attendee: "Asistente",
  pilot: "Piloto",
  guest: "Invitado"
};
const DATA_TERMS_VERSION = "datos-personales-cl-2026-12";

function roundCurrency(value) {
  return Math.max(0, Math.round(Number(value || 0)));
}

function onlineSalesStatus() {
  return {
    enabled: true,
    availableAt: null,
    availableAtLabel: null,
    message: "La venta online está habilitada."
  };
}

function requireOnlineSalesOpen() {
  const sales = onlineSalesStatus();
  if (sales.enabled) return;
  const error = new Error(sales.message);
  error.status = 503;
  error.code = "online_sales_temporarily_paused";
  throw error;
}

function normalizedServiceChargeRate(...candidates) {
  for (const candidate of candidates) {
    const value = Number(candidate);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return TICKET_SERVICE_CHARGE_RATE;
}

function ticketPricingFromNet(netPrice, serviceChargeRate = TICKET_SERVICE_CHARGE_RATE) {
  const net = roundCurrency(netPrice);
  const chargeRate = normalizedServiceChargeRate(serviceChargeRate);
  const netWithVat = roundCurrency(net * (1 + TICKET_VAT_RATE));
  const netWithServiceCharge = roundCurrency(net * (1 + chargeRate));
  const serviceCharge = roundCurrency(netWithVat * chargeRate);
  const total = roundCurrency(netWithVat + serviceCharge);
  return {
    netPrice: net,
    netWithVat,
    netWithServiceCharge,
    serviceCharge,
    total,
    vatRate: TICKET_VAT_RATE,
    serviceChargeRate: chargeRate
  };
}

function inferNetPriceFromGross(grossPrice) {
  return roundCurrency(Number(grossPrice || 0) / TICKET_TOTAL_FACTOR);
}

function explicitNetPrice(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeTicketEntryType(value) {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const aliases = {
    assistant: "attendee",
    asistencia: "attendee",
    asistente: "attendee",
    attendee: "attendee",
    general: "attendee",
    pilot: "pilot",
    piloto: "pilot",
    driver: "pilot",
    guest: "guest",
    invitado: "guest",
    invitada: "guest",
    cortesia: "guest"
  };
  const entryType = aliases[normalized] || normalized;
  return TICKET_ENTRY_TYPES.has(entryType) ? entryType : "attendee";
}

function defaultTicketPhases(ticket) {
  const pricing = ticketPricingFromNet(
    explicitNetPrice(ticket.netPrice) ?? inferNetPriceFromGross(ticket.price),
    ticket.serviceChargeRate ?? ticket.pricing?.serviceChargeRate
  );
  return [
    {
      id: "preventa",
      name: "Preventa",
      kind: "preventa",
      price: pricing.total,
      netPrice: pricing.netPrice,
      pricing,
      quota: null,
      startsAt: "",
      endsAt: "",
      perOrderLimit: ticket.maxQuantity,
      enabled: false,
      sortOrder: 10
    },
    {
      id: "general",
      name: "Venta general",
      kind: "general",
      price: pricing.total,
      netPrice: pricing.netPrice,
      pricing,
      quota: null,
      startsAt: "",
      endsAt: "",
      perOrderLimit: ticket.maxQuantity,
      enabled: true,
      sortOrder: 20
    },
    {
      id: "puerta",
      name: "Puerta",
      kind: "puerta",
      price: pricing.total,
      netPrice: pricing.netPrice,
      pricing,
      quota: null,
      startsAt: "",
      endsAt: "",
      perOrderLimit: ticket.maxQuantity,
      enabled: false,
      sortOrder: 30
    }
  ];
}

function defaultTicketingConfig() {
  return {
    events: clone(defaultEvents),
    ticketTypes: defaultTicketTypes.map((ticket) => ({
      ...clone(ticket),
      active: true,
      phases: Array.isArray(ticket.phases) && ticket.phases.length ? clone(ticket.phases) : defaultTicketPhases(ticket)
    }))
  };
}

function normalizePhase(phase = {}, ticket = {}, index = 0) {
  const fallbackId = ["preventa", "general", "puerta"][index] || `fase-${index + 1}`;
  const idValue = String(phase.id || phase.kind || fallbackId)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  const kind = String(phase.kind || idValue || fallbackId).trim().toLowerCase();
  const rawPrice = Number.isFinite(Number(phase.price)) ? Number(phase.price) : Number(ticket.price || 0);
  const netPrice =
    explicitNetPrice(phase.netPrice ?? phase.basePrice ?? phase.priceNet) ??
    inferNetPriceFromGross(rawPrice);
  const serviceChargeRate = normalizedServiceChargeRate(
    phase.serviceChargeRate,
    phase.pricing?.serviceChargeRate,
    ticket.serviceChargeRate,
    ticket.pricing?.serviceChargeRate
  );
  const pricing = ticketPricingFromNet(netPrice, serviceChargeRate);
  const quota = phase.quota === "" || phase.quota === null || phase.quota === undefined ? null : Number(phase.quota);
  const perOrderLimit =
    phase.perOrderLimit === "" || phase.perOrderLimit === null || phase.perOrderLimit === undefined
      ? Number(ticket.maxQuantity || 1)
      : Number(phase.perOrderLimit);

  return {
    id: idValue || fallbackId,
    name: String(phase.name || phase.label || fallbackId).trim(),
    kind,
    price: pricing.total,
    netPrice: pricing.netPrice,
    serviceChargeRate,
    pricing,
    quota: Number.isFinite(quota) && quota > 0 ? Math.floor(quota) : null,
    startsAt: String(phase.startsAt || phase.startAt || "").trim(),
    endsAt: String(phase.endsAt || phase.endAt || "").trim(),
    perOrderLimit: Number.isFinite(perOrderLimit) && perOrderLimit > 0 ? Math.floor(perOrderLimit) : 1,
    enabled: phase.enabled !== false,
    sortOrder: Number(phase.sortOrder || (index + 1) * 10)
  };
}

function normalizeTicket(ticket = {}) {
  const idValue = String(ticket.id || ticket.name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  const base = defaultTicketTypes.find((candidate) => candidate.id === idValue) || {};
  const rawPrice = Math.max(0, Math.round(Number(ticket.price ?? base.price ?? 0)));
  const serviceChargeRate = normalizedServiceChargeRate(
    ticket.serviceChargeRate,
    ticket.pricing?.serviceChargeRate,
    base.serviceChargeRate,
    base.pricing?.serviceChargeRate
  );
  const pricing = ticketPricingFromNet(
    explicitNetPrice(ticket.netPrice) ?? inferNetPriceFromGross(rawPrice),
    serviceChargeRate
  );
  const normalized = {
    ...base,
    ...ticket,
    id: idValue || base.id || id("ticket-type"),
    name: String(ticket.name || base.name || "Entrada").trim(),
    description: String(ticket.description || base.description || "").trim(),
    parkingNote: String(ticket.parkingNote ?? base.parkingNote ?? "").trim(),
    price: pricing.total,
    netPrice: pricing.netPrice,
    serviceChargeRate,
    pricing,
    entryType: normalizeTicketEntryType(ticket.entryType || ticket.ticketType || ticket.kind || base.entryType),
    entryTypeLabel:
      TICKET_ENTRY_TYPE_LABELS[
        normalizeTicketEntryType(ticket.entryType || ticket.ticketType || ticket.kind || base.entryType)
      ],
    maxQuantity: Math.max(1, Math.floor(Number(ticket.maxQuantity ?? base.maxQuantity ?? 1))),
    active: ticket.active !== false,
    eventIds: Array.isArray(ticket.eventIds) ? ticket.eventIds.map(String).filter(Boolean) : []
  };
  const phases = Array.isArray(ticket.phases) && ticket.phases.length ? ticket.phases : defaultTicketPhases(normalized);
  normalized.phases = phases.map((phase, index) => normalizePhase(phase, normalized, index));
  return normalized;
}

function normalizeEvent(event = {}) {
  const idValue = String(event.id || event.name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  const base = defaultEvents.find((candidate) => candidate.id === idValue) || {};
  return {
    ...base,
    ...event,
    id: idValue || base.id || id("event"),
    name: String(event.name || base.name || "Honda Fest Chile").trim(),
    eyebrow: String(event.eyebrow || base.eyebrow || "Evento").trim(),
    dateLabel: String(event.dateLabel || base.dateLabel || "").trim(),
    venue: String(event.venue || base.venue || "").trim(),
    city: String(event.city || base.city || "Chile").trim(),
    summary: String(event.summary || base.summary || "").trim(),
    highlights: Array.isArray(event.highlights) ? event.highlights : base.highlights || [],
    accent: String(event.accent || base.accent || "honda").trim(),
    eventDate: String(event.eventDate || "").trim(),
    active: event.active !== false
  };
}

const SPANISH_MONTH_INDEX = {
  enero: 0,
  febrero: 1,
  marzo: 2,
  abril: 3,
  mayo: 4,
  junio: 5,
  julio: 6,
  agosto: 7,
  septiembre: 8,
  setiembre: 8,
  octubre: 9,
  noviembre: 10,
  diciembre: 11
};

function dateFromEventLabel(value = "") {
  const normalized = String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const match = normalized.match(/\b(\d{1,2})(?:\s*(?:y|al|-)\s*\d{1,2})?\s+de\s+([a-z]+)\s+de\s+(\d{4})\b/);
  if (!match) return null;
  const day = Number(match[1]);
  const month = SPANISH_MONTH_INDEX[match[2]];
  const year = Number(match[3]);
  if (!Number.isInteger(day) || month === undefined || !Number.isInteger(year)) return null;
  return Date.UTC(year, month, day);
}

function eventSortValue(event) {
  const explicitDate = Date.parse(event.eventDate || "");
  if (Number.isFinite(explicitDate)) return explicitDate;
  const labelDate = dateFromEventLabel(event.dateLabel);
  return Number.isFinite(labelDate) ? labelDate : Number.MAX_SAFE_INTEGER;
}

function sortEventsByDate(events) {
  return events
    .map((event, index) => ({ event, index, sortValue: eventSortValue(event) }))
    .sort((left, right) => left.sortValue - right.sortValue || left.index - right.index)
    .map(({ event }) => event);
}

function normalizeTicketingConfig(config = {}) {
  const defaults = defaultTicketingConfig();
  const hasEvents = Object.prototype.hasOwnProperty.call(config, "events");
  const hasTicketTypes = Object.prototype.hasOwnProperty.call(config, "ticketTypes");
  const events = hasEvents && Array.isArray(config.events) ? config.events : defaults.events;
  const ticketTypes = hasTicketTypes && Array.isArray(config.ticketTypes) ? config.ticketTypes : defaults.ticketTypes;

  return {
    events: sortEventsByDate(events.map(normalizeEvent).filter((event) => event.active !== false)),
    ticketTypes: ticketTypes.map(normalizeTicket).filter((ticket) => ticket.active !== false)
  };
}

function isLegacyHondaFest2026Preventa(config = {}) {
  const ticketIds = Array.isArray(config.ticketTypes)
    ? config.ticketTypes.map((ticket) => String(ticket?.id || "").trim()).filter(Boolean)
    : [];
  return ticketIds.length === 1 && ticketIds[0] === "ticket-honda-fest-preventa-2026";
}

function ticketingConfig(state) {
  const record = (state.settings || []).find(
    (candidate) => candidate.id === TICKETING_SETTING_ID || candidate.type === "ticketing"
  );
  const source = record?.payload || record || defaultTicketingConfig();

  // Replace only the exact retired Honda Fest 2026 presale configuration.
  // Future backoffice saves bypass this compatibility migration naturally.
  if (isLegacyHondaFest2026Preventa(source)) return normalizeTicketingConfig(defaultTicketingConfig());

  return normalizeTicketingConfig(source);
}

function hasTicketingSetting(state) {
  return (state.settings || []).some((candidate) => candidate.id === TICKETING_SETTING_ID || candidate.type === "ticketing");
}

const HFC_EVENT_DATE_UPDATES = {
  "hfc-2026-sabado-drag-day": {
    dateLabel: "Sábado 28 de noviembre de 2026",
    eventDate: "2026-11-28T09:00:00-03:00",
    highlight: "Sábado 28 de noviembre"
  },
  "hfc-2026-domingo-track-day": {
    dateLabel: "Domingo 29 de noviembre de 2026",
    eventDate: "2026-11-29T09:00:00-03:00",
    highlight: "Domingo 29 de noviembre"
  }
};

const HFC_PREVENTA_ENDS_AT = {
  "hfc-2026-sabado-galeria": "2026-11-28T00:00:00-03:00",
  "hfc-2026-sabado-parque-cerrado": "2026-11-28T00:00:00-03:00",
  "hfc-2026-domingo-galeria": "2026-11-29T00:00:00-03:00",
  "hfc-2026-domingo-parque-cerrado": "2026-11-29T00:00:00-03:00"
};

function hfcDateCorrection(ticketing) {
  const changes = [];
  const events = ticketing.events.map((event) => {
    const update = HFC_EVENT_DATE_UPDATES[event.id];
    if (!update) return event;
    const highlights = Array.isArray(event.highlights)
      ? event.highlights.map((highlight) =>
          /^(Sábado|Domingo) \d{1,2} de noviembre$/i.test(highlight) ? update.highlight : highlight
        )
      : event.highlights;
    const corrected = { ...event, dateLabel: update.dateLabel, eventDate: update.eventDate, highlights };
    if (JSON.stringify(corrected) !== JSON.stringify(event)) changes.push(`event:${event.id}`);
    return corrected;
  });
  const ticketTypes = ticketing.ticketTypes.map((ticket) => {
    const endsAt = HFC_PREVENTA_ENDS_AT[ticket.id];
    if (!endsAt) return ticket;
    const phases = (ticket.phases || []).map((phase) => {
      if (String(phase.id || phase.kind).toLowerCase() !== "preventa") return phase;
      return { ...phase, endsAt };
    });
    const corrected = { ...ticket, phases };
    if (JSON.stringify(corrected) !== JSON.stringify(ticket)) changes.push(`ticket:${ticket.id}`);
    return corrected;
  });
  return { ticketing: { ...ticketing, events, ticketTypes }, changes };
}

function hfcSpecialPassDateCorrection(config) {
  const corrected = {
    ...config,
    eventDate: "2026-11-29",
    eventDateLabel: "29 de noviembre de 2026",
    drawDate: "2026-12-25",
    drawDateLabel: "25 de diciembre de 2026",
    drawMode: "Modalidad por confirmar"
  };
  return {
    specialPass: corrected,
    changed:
      corrected.eventDate !== config.eventDate ||
      corrected.eventDateLabel !== config.eventDateLabel ||
      corrected.drawDate !== config.drawDate ||
      corrected.drawDateLabel !== config.drawDateLabel ||
      corrected.drawMode !== config.drawMode
  };
}

function upsertSetting(state, setting) {
  const now = new Date().toISOString();
  const record = {
    id: setting.id,
    type: setting.type,
    payload: setting.payload,
    createdAt: setting.createdAt || now,
    updatedAt: now
  };
  const index = (state.settings || []).findIndex((candidate) => candidate.id === record.id);
  if (!state.settings) state.settings = [];
  if (index >= 0) state.settings[index] = { ...state.settings[index], ...record };
  else state.settings.push(record);
  return record;
}

function findEvent(state, eventId) {
  const event = ticketingConfig(state).events.find((candidate) => candidate.id === eventId);
  return event || (hasTicketingSetting(state) ? null : findDefaultEvent(eventId));
}

function findTicketType(state, ticketTypeId) {
  const ticket = ticketingConfig(state).ticketTypes.find((candidate) => candidate.id === ticketTypeId);
  return ticket || (hasTicketingSetting(state) ? null : findDefaultTicketType(ticketTypeId));
}

function phaseDateActive(phase, now = new Date()) {
  const start = phase.startsAt ? new Date(phase.startsAt) : null;
  const end = phase.endsAt ? new Date(phase.endsAt) : null;
  if (start && !Number.isNaN(start.getTime()) && now < start) return false;
  if (end && !Number.isNaN(end.getTime()) && now > end) return false;
  return true;
}

function chileDateKey(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Santiago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  })
    .formatToParts(date)
    .reduce((acc, part) => {
      acc[part.type] = part.value;
      return acc;
    }, {});
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function eventDateKey(event) {
  const value = String(event?.eventDate || "").trim();
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : "";
}

function isEventDay(event, now = new Date()) {
  const key = eventDateKey(event);
  return Boolean(key && key === chileDateKey(now));
}

function ticketAvailableForEvent(ticket, eventId) {
  return !Array.isArray(ticket.eventIds) || !ticket.eventIds.length || ticket.eventIds.includes(eventId);
}

function orderCountsForPhase(state, eventId, ticketTypeId, phaseId, paidOnly = false) {
  const now = new Date();
  return (state.orders || []).reduce((sum, order) => {
    if (paidOnly) {
      if (order.status !== "paid") return sum;
    } else if (!orderReservesInventory(order, now)) {
      return sum;
    }
    return (
      sum +
      getOrderItems(order, state).reduce((itemSum, item) => {
        if (item.eventId !== eventId || item.ticketTypeId !== ticketTypeId) return itemSum;
        if ((item.salePhaseId || "general") !== phaseId) return itemSum;
        return itemSum + Number(item.quantity || 0);
      }, 0)
    );
  }, 0);
}

function envPositiveNumber(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function checkoutHoldMinutes() {
  return envPositiveNumber("CHECKOUT_HOLD_MINUTES", 45);
}

function pendingPaymentHoldMinutes() {
  return envPositiveNumber("PAYMENT_PENDING_HOLD_MINUTES", 24 * 60);
}

function orderReferenceDate(order, fields = ["updatedAt", "createdAt"]) {
  for (const field of fields) {
    const date = new Date(order?.[field] || "");
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

function minutesSince(date, now = new Date()) {
  if (!date) return Infinity;
  return (now.getTime() - date.getTime()) / 60000;
}

function orderHoldExpired(order, now = new Date()) {
  if (order?.status === "created") {
    return minutesSince(orderReferenceDate(order, ["createdAt", "updatedAt"]), now) > checkoutHoldMinutes();
  }
  if (order?.status === "payment_pending" || order?.status === "payment_review") {
    return minutesSince(orderReferenceDate(order), now) > pendingPaymentHoldMinutes();
  }
  return false;
}

function orderReservesInventory(order, now = new Date()) {
  if (order?.status === "paid") return true;
  if (!["created", "payment_pending", "payment_review"].includes(order?.status)) return false;
  return !orderHoldExpired(order, now);
}

function expireStaleCheckoutOrdersInState(state, now = new Date()) {
  let expired = 0;
  if (!state.audit) state.audit = [];
  for (const order of state.orders || []) {
    if (!orderHoldExpired(order, now)) continue;
    order.previousStatus = order.previousStatus || order.status;
    order.status = "payment_expired";
    order.paymentStatus = order.paymentStatus || "expired";
    order.fulfillmentStatus = order.fulfillmentStatus || "not_started";
    order.expiredAt = order.expiredAt || now.toISOString();
    order.updatedAt = now.toISOString();
    state.audit.push({
      id: id("audit"),
      type: "checkout_order_expired",
      orderId: order.id,
      previousStatus: order.previousStatus,
      createdAt: order.expiredAt
    });
    expired += 1;
  }
  return expired;
}

async function readStateWithCheckoutMaintenance() {
  const state = await readState();
  if (!(state.orders || []).some((order) => orderHoldExpired(order))) {
    return { state, expiredOrders: 0 };
  }
  let maintainedState = state;
  let expiredOrders = 0;
  await updateState((currentState) => {
    expiredOrders = expireStaleCheckoutOrdersInState(currentState);
    maintainedState = currentState;
  });
  return { state: maintainedState, expiredOrders };
}

function phaseWithAvailability(state, event, ticket, phase, now = new Date()) {
  if (!phase || phase.enabled === false) return null;
  const kind = String(phase.kind || phase.id || "").toLowerCase();
  if (kind === "puerta") {
    if (!isEventDay(event, now)) return null;
  } else if (!phaseDateActive(phase, now)) {
    return null;
  }

  const reserved = orderCountsForPhase(state, event.id, ticket.id, phase.id, false);
  const remaining = phase.quota ? Math.max(0, phase.quota - reserved) : null;
  if (remaining === 0) return null;

  return {
    ...phase,
    reserved,
    sold: orderCountsForPhase(state, event.id, ticket.id, phase.id, true),
    remaining,
    maxQuantity: Math.max(1, Math.min(ticket.maxQuantity, phase.perOrderLimit, remaining || phase.perOrderLimit))
  };
}

function activePhaseForTicket(state, eventOrId, ticket, now = new Date()) {
  const event = typeof eventOrId === "string" ? findEvent(state, eventOrId) : eventOrId;
  if (!onlineSalesStatus(now).enabled) return null;
  if (!event || !ticketAvailableForEvent(ticket, event.id)) return null;
  if (normalizeTicketEntryType(ticket.entryType) === "guest") return null;

  const phases = (ticket.phases || []).sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
  const phasesByKind = (kind) => phases.filter((phase) => String(phase.kind || phase.id || "").toLowerCase() === kind);
  const firstAvailable = (candidates) => {
    for (const phase of candidates) {
      const available = phaseWithAvailability(state, event, ticket, phase, now);
      if (available) return available;
    }
    return null;
  };

  const doorPhase = isEventDay(event, now) ? firstAvailable(phasesByKind("puerta")) : null;
  if (doorPhase) return doorPhase;

  const presalePhase = firstAvailable(phasesByKind("preventa"));
  if (presalePhase) return presalePhase;

  const generalPhase = firstAvailable(phasesByKind("general"));
  if (generalPhase) return generalPhase;

  for (const phase of phases.filter((candidate) => {
    const kind = String(candidate.kind || candidate.id || "").toLowerCase();
    return !["preventa", "general", "puerta"].includes(kind);
  })) {
    const available = phaseWithAvailability(state, event, ticket, phase, now);
    if (available) return available;
  }

  return null;
}

function catalogForClient(state) {
  const config = ticketingConfig(state);
  const visibleEvents = config.events.filter((event) => event.visible !== false);
  const visibleTickets = config.ticketTypes.filter((ticket) => ticket.visible !== false);
  const primaryEventId = visibleEvents[0]?.id || DEFAULT_EVENT_ID;
  return {
    sales: onlineSalesStatus(),
    events: visibleEvents,
    ticketTypes: visibleTickets.map((ticket) => {
      const availabilityByEvent = Object.fromEntries(
        visibleEvents.map((event) => {
          const phase = activePhaseForTicket(state, event, ticket);
          const pricing = phase?.pricing || ticket.pricing || ticketPricingFromNet(phase?.netPrice ?? ticket.netPrice ?? 0);
          return [
            event.id,
            {
              price: pricing.total,
              netPrice: pricing.netPrice,
              pricing,
              maxQuantity: phase?.maxQuantity ?? ticket.maxQuantity,
              salePhaseId: phase?.id || null,
              salePhaseName: phase?.name || "No disponible",
              salePhaseKind: phase?.kind || null,
              saleRemaining: phase?.remaining,
              available: Boolean(phase)
            }
          ];
        })
      );
      const ticketPrimaryEventId = Array.isArray(ticket.eventIds) && ticket.eventIds.length ? ticket.eventIds[0] : primaryEventId;
      const primary = availabilityByEvent[ticketPrimaryEventId] || availabilityByEvent[primaryEventId] || Object.values(availabilityByEvent)[0] || null;
      return {
        ...ticket,
        price: primary?.price ?? ticket.price,
        netPrice: primary?.netPrice ?? ticket.netPrice,
        pricing: primary?.pricing ?? ticket.pricing,
        maxQuantity: primary?.maxQuantity ?? ticket.maxQuantity,
        salePhaseId: primary?.salePhaseId || null,
        salePhaseName: primary?.salePhaseName || "No disponible",
        salePhaseKind: primary?.salePhaseKind || null,
        saleRemaining: primary?.saleRemaining,
        available: Boolean(primary?.available),
        availabilityByEvent
      };
    })
  };
}

function salesBi(state) {
  const config = ticketingConfig(state);
  const eventsById = new Map(config.events.map((event) => [event.id, event]));
  const ticketsById = new Map(config.ticketTypes.map((ticket) => [ticket.id, ticket]));
  const byEvent = new Map();
  const byTicket = new Map();
  const byPhase = new Map();

  for (const order of state.orders || []) {
    const isPaid = order.status === "paid";
    const items = getOrderItems(order, state);
    for (const item of items) {
      const quantity = Number(item.quantity || 0);
      const total = isPaid ? Number(item.total || 0) : 0;
      const eventKey = item.eventId || "sin-evento";
      const ticketKey = item.ticketTypeId || "sin-entrada";
      const phaseKey = item.salePhaseId || "general";
      const eventRow = byEvent.get(eventKey) || {
        id: eventKey,
        name: eventsById.get(eventKey)?.name || item.eventName || eventKey,
        sold: 0,
        revenue: 0,
        guests: 0
      };
      const ticketRow = byTicket.get(ticketKey) || {
        id: ticketKey,
        name: ticketsById.get(ticketKey)?.name || item.ticketTypeName || ticketKey,
        sold: 0,
        revenue: 0,
        guests: 0
      };
      const phaseRow = byPhase.get(phaseKey) || {
        id: phaseKey,
        name: item.salePhaseName || phaseKey,
        sold: 0,
        revenue: 0,
        guests: 0
      };
      if (isPaid) {
        eventRow.sold += quantity;
        eventRow.revenue += total;
        ticketRow.sold += quantity;
        ticketRow.revenue += total;
        phaseRow.sold += quantity;
        phaseRow.revenue += total;
      }
      if (order.source === "guest" || item.salePhaseKind === "guest") {
        eventRow.guests += quantity;
        ticketRow.guests += quantity;
        phaseRow.guests += quantity;
      }
      byEvent.set(eventKey, eventRow);
      byTicket.set(ticketKey, ticketRow);
      byPhase.set(phaseKey, phaseRow);
    }
  }

  return {
    byEvent: Array.from(byEvent.values()).sort((a, b) => b.sold - a.sold),
    byTicket: Array.from(byTicket.values()).sort((a, b) => b.sold - a.sold),
    byPhase: Array.from(byPhase.values()).sort((a, b) => b.sold - a.sold)
  };
}

const emailDomainFixes = {
  "gmeil.com": "gmail.com",
  "gmial.com": "gmail.com",
  "gmail.con": "gmail.com",
  "gmail.cl": "gmail.com",
  "hotmial.com": "hotmail.com",
  "hotmil.com": "hotmail.com",
  "hotmail.con": "hotmail.com",
  "outlok.com": "outlook.com",
  "outlook.con": "outlook.com",
  "yaho.com": "yahoo.com"
};

function emailSuggestion(email) {
  const normalized = normalizeEmail(email).replace(/\s+/g, "");
  const [local, domain] = normalized.split("@");
  if (!local || !domain) {
    return { email: normalized, valid: false, suggestion: normalized, reason: "Formato incompleto" };
  }
  const suggestedDomain = emailDomainFixes[domain] || domain;
  const suggestion = `${local.replace(/[^\w.+-]/g, "")}@${suggestedDomain}`;
  return {
    email: normalized,
    valid: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(suggestion),
    suggestion: suggestion !== normalized ? suggestion : "",
    reason: suggestion !== normalized ? `Dominio sugerido: ${suggestedDomain}` : ""
  };
}

function parseCsvRows(csvText = "") {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < csvText.length; index += 1) {
    const char = csvText[index];
    const next = csvText[index + 1];
    if (char === '"' && quoted && next === '"') {
      value += '"';
      index += 1;
      continue;
    }
    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (char === "," && !quoted) {
      row.push(value);
      value = "";
      continue;
    }
    if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && next === "\n") index += 1;
      row.push(value);
      value = "";
      if (row.some((cell) => String(cell).trim())) rows.push(row);
      row = [];
      continue;
    }
    value += char;
  }

  row.push(value);
  if (row.some((cell) => String(cell).trim())) rows.push(row);
  return rows;
}

function contactsFromCsv(csvText = "", source = "csv") {
  const rows = parseCsvRows(csvText);
  if (!rows.length) return [];
  const headers = rows[0].map((header) => String(header || "").trim().toLowerCase());
  const emailIndex = headers.findIndex((header) => ["email", "correo", "mail", "e-mail"].includes(header));
  const nameIndex = headers.findIndex((header) => ["name", "nombre", "cliente", "contacto"].includes(header));
  const phoneIndex = headers.findIndex((header) => ["phone", "telefono", "teléfono", "celular"].includes(header));
  const rutIndex = headers.findIndex((header) => ["rut", "run"].includes(header));
  const startIndex = emailIndex >= 0 || nameIndex >= 0 ? 1 : 0;

  return rows.slice(startIndex).map((row, index) => {
    const fallbackEmail = row.find((cell) => String(cell).includes("@")) || "";
    const rawEmail = emailIndex >= 0 ? row[emailIndex] : fallbackEmail;
    const suggestion = emailSuggestion(rawEmail);
    const now = new Date().toISOString();
    return {
      id: id("contact"),
      name: String(nameIndex >= 0 ? row[nameIndex] : row[0] || "").trim() || `Contacto ${index + 1}`,
      email: suggestion.email,
      correctedEmail: suggestion.suggestion || "",
      emailSuggestion: suggestion,
      phone: String(phoneIndex >= 0 ? row[phoneIndex] : "").trim(),
      rut: String(rutIndex >= 0 ? row[rutIndex] : "").trim(),
      source,
      createdAt: now,
      updatedAt: now
    };
  });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.pbkdf2Sync(password, salt, 120000, 64, "sha512").toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  const [salt, hash] = String(stored || "").split(":");
  if (!salt || !hash) return false;
  const candidate = crypto.pbkdf2Sync(password, salt, 120000, 64, "sha512").toString("hex");
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(candidate, "hex"));
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    rut: user.rut,
    phone: user.phone,
    club: user.club,
    vehicle: user.vehicle,
    licensePlate: user.licensePlate || "",
    profileComplete: userProfileComplete(user),
    profileStatus: user.profileStatus || (userProfileComplete(user) ? "complete" : "pending"),
    emailVerified: Boolean(user.emailVerified)
  };
}

function publicOrder(order) {
  if (!order) return null;
  return {
    id: order.id,
    kind: order.kind || "ticket",
    productName: order.productName || null,
    passLevelId: order.passLevelId || null,
    pistonCount: Number(order.pistonCount || 0),
    notEntryAcceptedAt: order.notEntryAcceptedAt || null,
    specialPassRulesAcceptedAt: order.specialPassRulesAcceptedAt || null,
    specialPassRulesVersion: order.specialPassRulesVersion || null,
    specialPassPrivacyAcceptedAt: order.specialPassPrivacyAcceptedAt || null,
    specialPassPrivacyVersion: order.specialPassPrivacyVersion || null,
    eventId: order.eventId,
    ticketTypeId: order.ticketTypeId,
    items: order.items || [],
    quantity: order.quantity,
    total: order.total,
    status: order.status,
    source: order.source || "online",
    salePhaseName: order.salePhaseName || null,
    salePhaseKind: order.salePhaseKind || null,
    paymentMode: order.paymentMode,
    paymentStatus: order.payment?.status || null,
    paymentProvider: order.payment?.provider || null,
    paymentId: order.payment?.paymentId || null,
    ...(!orderIsCancelledOrRefunded(order) && order.status === "payment_failed" ? { transfer: transferFallback(order) } : {}),
    checkoutUrl: order.checkoutUrl,
    invoiceStatus: order.invoiceStatus,
    invoiceError: order.invoiceError || null,
    fulfillmentStatus: order.fulfillmentStatus || null,
    profileRequired: Boolean(order.profileRequired),
    requiresPilotInfo: Boolean(order.requiresPilotInfo),
    enrollmentEmailStatus: order.enrollmentEmailStatus || null,
    enrollmentEmailSentAt: order.enrollmentEmailSentAt || null,
    expiredAt: order.expiredAt || null,
    createdAt: order.createdAt,
    updatedAt: order.updatedAt || null
  };
}

function maskedPersonName(value) {
  return String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0)}${"*".repeat(Math.min(Math.max(part.length - 1, 2), 5))}`)
    .join(" ");
}

function publicTicket(ticket, req) {
  if (!ticket) return null;
  const verifyUrl = `${baseUrl(req)}/validar?code=${encodeURIComponent(ticket.code)}`;
  return {
    id: ticket.id,
    orderId: ticket.orderId,
    eventId: ticket.eventId,
    ticketTypeId: ticket.ticketTypeId,
    eventName: ticket.eventName,
    ticketTypeName: ticket.ticketTypeName,
    entryType: normalizeTicketEntryType(ticket.entryType),
    entryTypeLabel: TICKET_ENTRY_TYPE_LABELS[normalizeTicketEntryType(ticket.entryType)],
    salePhaseName: ticket.salePhaseName || null,
    salePhaseKind: ticket.salePhaseKind || null,
    code: ticket.code,
    holderName: ticket.holderName,
    holderRut: ticket.holderRut,
    holderLicensePlate: ticket.holderLicensePlate || "",
    holderVehicle: ticket.holderVehicle || "",
    holderClub: ticket.holderClub || "",
    status: ticket.status,
    validatedAt: ticket.validatedAt || null,
    createdAt: ticket.createdAt,
    verifyUrl,
    qrUrl: `/api/tickets/${encodeURIComponent(ticket.code)}/qr.svg`
  };
}

function publicTicketValidation(ticket, req, includePrivate = false) {
  const result = publicTicket(ticket, req);
  if (!result || includePrivate) return result;
  return {
    id: result.id,
    code: result.code,
    eventName: result.eventName,
    ticketTypeName: result.ticketTypeName,
    entryType: result.entryType,
    entryTypeLabel: result.entryTypeLabel,
    holderName: maskedPersonName(result.holderName),
    status: result.status,
    validatedAt: result.validatedAt,
    verifyUrl: result.verifyUrl
  };
}

function publicSpecialPass(pass, req) {
  if (!pass) return null;
  const verifyUrl = `${baseUrl(req)}/validar-pase?code=${encodeURIComponent(pass.code)}`;
  return {
    id: pass.id,
    orderId: pass.orderId,
    userId: pass.userId,
    campaignId: pass.campaignId,
    eventId: pass.eventId,
    eventName: pass.eventName,
    eventDateLabel: pass.eventDateLabel,
    code: pass.code,
    passName: pass.passName,
    levelId: pass.levelId,
    levelName: pass.levelName,
    pistonCount: Number(pass.pistonCount || 0),
    holderName: pass.holderName,
    holderRut: pass.holderRut,
    holderPhone: pass.holderPhone,
    physicalFormat: pass.physicalFormat,
    notEntryLabel: pass.notEntryLabel,
    status: pass.status,
    pickupStatus: pass.pickupStatus || "pending",
    pickedUpAt: pass.pickedUpAt || null,
    accessStatus: pass.accessStatus || "not_checked_in",
    checkedInAt: pass.checkedInAt || null,
    drawEntryCodes: pass.drawEntryCodes || [],
    createdAt: pass.createdAt,
    updatedAt: pass.updatedAt || null,
    verifyUrl,
    qrUrl: `/api/special-passes/${encodeURIComponent(pass.code)}/qr.svg`
  };
}

function publicSpecialPassesForOrder(state, orderId, req) {
  return (state.specialPasses || [])
    .filter((pass) => pass.orderId === orderId)
    .map((pass) => publicSpecialPass(pass, req));
}

function publicSpecialPassValidation(pass, req, includePrivate = false) {
  const result = publicSpecialPass(pass, req);
  if (!result) return result;
  if (includePrivate) {
    return {
      ...result,
      entryValidationStatus: pass.entryValidationStatus || "unverified",
      entryValidatedAt: pass.entryValidatedAt || null,
      attendanceStatus: pass.attendanceStatus || "not_present",
      automobileEligibilityStatus: pass.automobileEligibilityStatus || "eligible",
      onsiteEligibilityStatus: pass.onsiteEligibilityStatus || "not_eligible"
    };
  }
  return {
    id: result.id,
    code: result.code,
    eventName: result.eventName,
    eventDateLabel: result.eventDateLabel,
    passName: result.passName,
    levelName: result.levelName,
    pistonCount: result.pistonCount,
    holderName: maskedPersonName(result.holderName),
    physicalFormat: result.physicalFormat,
    notEntryLabel: result.notEntryLabel,
    status: result.status,
    pickupStatus: result.pickupStatus,
    pickedUpAt: result.pickedUpAt,
    accessStatus: result.accessStatus,
    checkedInAt: result.checkedInAt,
    verifyUrl: result.verifyUrl,
    qrUrl: result.qrUrl
  };
}

function invoiceLooksDemo(invoice) {
  if (!invoice) return false;
  return (
    invoice.mode === "demo" ||
    String(invoice.id || "").startsWith("dte_demo_") ||
    String(invoice.folio || "").startsWith("DEMO-") ||
    String(invoice.providerId || "").startsWith("OF-DEMO-")
  );
}

function baseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  }
  return `${req.protocol}://${req.get("host")}`;
}

function configuredBaseUrl(req = null) {
  if (req) return baseUrl(req);
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  }
  return `http://localhost:${port}`;
}

function enrollmentUrlForToken(reqOrBase, token) {
  const base = typeof reqOrBase === "string" ? reqOrBase : configuredBaseUrl(reqOrBase);
  return `${base.replace(/\/$/, "")}/enrolamiento?token=${encodeURIComponent(token)}`;
}

function enrollmentQrUrlForToken(reqOrBase, token) {
  const base = typeof reqOrBase === "string" ? reqOrBase : configuredBaseUrl(reqOrBase);
  return `${base.replace(/\/$/, "")}/api/enrollment/${encodeURIComponent(token)}/qr.svg`;
}

function enrollmentLinks(order, reqOrBase) {
  if (!order?.enrollmentToken) return {};
  return {
    enrollmentUrl: enrollmentUrlForToken(reqOrBase, order.enrollmentToken),
    enrollmentQrUrl: enrollmentQrUrlForToken(reqOrBase, order.enrollmentToken)
  };
}

function assetBaseUrl() {
  const base =
    process.env.R2_PUBLIC_BASE_URL ||
    process.env.PUBLIC_R2_BASE_URL ||
    process.env.R2_ASSET_BASE_URL ||
    "";
  return String(base).trim().replace(/\/$/, "");
}

function encodeR2Key(key) {
  return key
    .split("/")
    .map((part) => encodeURIComponent(part))
    .join("/");
}

function loadAllowedAssetKeys() {
  const keys = new Set();
  const manifestPath = path.join(process.cwd(), "HFC_R2_upload_ready", "_manifest.json");

  try {
    const rows = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    keys.add("_README.txt");
    keys.add("_manifest.csv");
    keys.add("_manifest.json");
    for (const row of rows) {
      if (row.r2_key) keys.add(row.r2_key);
      if (row.metadata_key) keys.add(row.metadata_key);
    }
  } catch {
    // The manifest exists locally during development. In production, the route
    // can still serve known public keys when R2_PUBLIC_BASE_URL is configured.
  }

  return keys;
}

const allowedAssetKeys = loadAllowedAssetKeys();

function r2CredentialsConfigured() {
  return Boolean(
    (process.env.CLOUDFLARE_S3_DEFAULT || process.env.CLOUDFLARE_S3_API) &&
      (process.env.cloudflare_s3_bucket || process.env.CLOUDFLARE_R2_BUCKET || process.env.R2_BUCKET_NAME) &&
      process.env.CLOUDFLARE_S3_ACCESS_KEY_ID &&
      process.env.CLOUDFLARE_S3_SECRET_ACCESS_KEY
  );
}

function hmac(key, value, encoding) {
  return crypto.createHmac("sha256", key).update(value, "utf8").digest(encoding);
}

function r2SigningKey(secret, dateStamp) {
  const dateKey = hmac(`AWS4${secret}`, dateStamp);
  const regionKey = hmac(dateKey, "auto");
  const serviceKey = hmac(regionKey, "s3");
  return hmac(serviceKey, "aws4_request");
}

function signedR2Headers(method, key, payloadHash, config = {
  endpoint: String(process.env.CLOUDFLARE_S3_DEFAULT || process.env.CLOUDFLARE_S3_API || "").replace(/\/$/, ""),
  bucket: process.env.cloudflare_s3_bucket || process.env.CLOUDFLARE_R2_BUCKET || process.env.R2_BUCKET_NAME,
  secret: process.env.CLOUDFLARE_S3_SECRET_ACCESS_KEY,
  accessKeyId: process.env.CLOUDFLARE_S3_ACCESS_KEY_ID
}) {
  const { endpoint, bucket, secret, accessKeyId } = config;
  const url = new URL(`${endpoint}/${encodeURIComponent(bucket)}/${encodeR2Key(key)}`);
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const headers = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate
  };
  const canonicalHeaders = Object.keys(headers)
    .sort()
    .map((header) => `${header}:${headers[header]}\n`)
    .join("");
  const signedHeaders = Object.keys(headers).sort().join(";");
  const canonicalRequest = [method, url.pathname, "", canonicalHeaders, signedHeaders, payloadHash].join("\n");
  const credentialScope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    crypto.createHash("sha256").update(canonicalRequest).digest("hex")
  ].join("\n");
  const signature = crypto
    .createHmac("sha256", r2SigningKey(secret, dateStamp))
    .update(stringToSign, "utf8")
    .digest("hex");

  return {
    url: url.toString(),
    headers: {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
    }
  };
}

async function proxyR2Object(req, res, key) {
  const emptyPayloadHash = crypto.createHash("sha256").update("").digest("hex");
  const signed = signedR2Headers("GET", key, emptyPayloadHash);
  const response = await fetch(signed.url, {
    headers: signed.headers
  });

  if (!response.ok) {
    res.status(response.status).type("text/plain").send("No se pudo leer el recurso");
    return;
  }

  const contentType = response.headers.get("content-type");
  if (contentType) res.type(contentType);
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.send(Buffer.from(await response.arrayBuffer()));
}

async function proxyPublicAssetObject(res, key) {
  const publicBase = assetBaseUrl();
  if (!publicBase) return false;

  const response = await fetch(`${publicBase}/${encodeR2Key(key)}`);
  if (!response.ok) {
    res.status(response.status).type("text/plain").send("No se pudo leer el recurso");
    return true;
  }

  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("Content-Type", response.headers.get("content-type") || "application/octet-stream");
  res.send(Buffer.from(await response.arrayBuffer()));
  return true;
}

function requireString(body, field, label) {
  const value = String(body[field] || "").trim();
  if (!value) {
    const error = new Error(`${label} es obligatorio`);
    error.status = 400;
    throw error;
  }
  return value;
}

function bearerToken(req) {
  return String(req.headers.authorization || "").replace(/^Bearer\s+/i, "").trim();
}

function currentSessionFromRequest(req, state, type = null) {
  const token = bearerToken(req);
  if (!token) return null;
  const now = Date.now();
  return (
    (state.sessions || []).find((session) => {
      if (!safeEqualString(session.token, token)) return false;
      if (type && session.type !== type) return false;
      if (session.expiresAt && Date.parse(session.expiresAt) <= now) return false;
      return true;
    }) || null
  );
}

function accountUserFromRequest(req, state) {
  const session = currentSessionFromRequest(req, state, "account");
  return session ? state.users.find((candidate) => candidate.id === session.userId) || null : null;
}

function authorizeOrderAccess(req, state, order) {
  if (adminAuthorized(req)) return { type: "admin" };
  const session = currentSessionFromRequest(req, state, "account");
  if (session && session.userId === order?.userId) return { type: "account", session };
  const checkoutToken = String(req.headers["x-checkout-token"] || "");
  if (checkoutToken && order?.kind === "special_pass" && state.sessions.some((candidate) =>
    candidate.type === "special_pass_checkout" && candidate.orderId === order.id &&
    candidate.userId === order.userId && Date.parse(candidate.expiresAt) > Date.now() &&
    safeEqualString(candidate.token, checkoutToken)
  )) return { type: "checkout" };
  const enrollmentToken = String(
    req.body?.enrollmentToken || req.query?.enrollmentToken || req.headers["x-enrollment-token"] || ""
  ).trim();
  if (enrollmentToken && enrollmentTokenIsActive(order) && safeEqualString(enrollmentToken, order.enrollmentToken)) {
    return { type: "enrollment" };
  }
  const error = new Error("No autorizado para consultar esta orden");
  error.status = 401;
  throw error;
}

function findUserByEmailRut(state, email, rutInput) {
  return state.users.find(
    (candidate) => candidate.email === email && cleanRut(candidate.rut) === cleanRut(rutInput)
  );
}

function findUserByRutContact(state, rutInput, contactInput) {
  const normalizedRut = cleanRut(rutInput);
  if (!normalizedRut) return null;
  const email = normalizeEmail(contactInput);
  const phone = normalizePhone(contactInput);
  return state.users.find((candidate) => {
    if (cleanRut(candidate.rut) !== normalizedRut) return false;
    const emails = [candidate.email, ...(candidate.emailAliases || [])].map(normalizeEmail).filter(Boolean);
    if (validEmail(email) && emails.includes(email)) return true;
    return phone && normalizePhone(candidate.phone) === phone;
  });
}

function findUserByEmail(state, email) {
  return state.users.find((candidate) => candidate.email === email);
}

function findUserByRut(state, rutInput) {
  const normalizedRut = cleanRut(rutInput);
  if (!normalizedRut) return null;
  return state.users.find((candidate) => cleanRut(candidate.rut) === normalizedRut);
}

function userProfileComplete(user) {
  const hasRequiredData = Boolean(
    user &&
      String(user.name || "").trim() &&
      validateRut(user.rut || "") &&
      String(user.phone || "").trim()
  );
  if (!hasRequiredData) return false;
  return !(user?.profileStatus === "pending" && user?.namePending);
}

function pilotProfileComplete(user) {
  return Boolean(
    userProfileComplete(user) &&
      normalizeLicensePlate(user.licensePlate || user.patent || user.plate).trim() &&
      String(user.vehicle || "").trim() &&
      String(user.club || "").trim()
  );
}

function orderItemsRequirePilotInfo(items = [], state = null) {
  return items.some((item) => {
    const ticketType = state && item.ticketTypeId ? findTicketType(state, item.ticketTypeId) : null;
    return normalizeTicketEntryType(item.entryType || item.ticketEntryType || ticketType?.entryType) === "pilot";
  });
}

function orderRequiresPilotInfo(order, state = null) {
  if (!order) return false;
  return orderItemsRequirePilotInfo(getOrderItems(order, state), state);
}

function userProfileCompleteForItems(user, items = [], state = null) {
  if (orderItemsRequirePilotInfo(items, state)) return pilotProfileComplete(user);
  return userProfileComplete(user);
}

function userProfileCompleteForOrder(user, order, state = null) {
  if (orderRequiresPilotInfo(order, state)) return pilotProfileComplete(user);
  return userProfileComplete(user);
}

function nameFromEmail(email) {
  const local = String(email || "").split("@")[0] || "Asistente";
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ") || "Asistente";
}

function secureToken(prefix) {
  return `${prefix}_${crypto.randomBytes(24).toString("hex")}`;
}

function safeEqualString(left, right) {
  if (!left || !right) return false;
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function ensureEnrollmentToken(order) {
  if (!order.enrollmentToken || order.enrollmentTokenConsumedAt) {
    order.enrollmentToken = secureToken("enroll");
    order.enrollmentTokenCreatedAt = new Date().toISOString();
    order.enrollmentTokenConsumedAt = null;
    order.enrollmentTokenStatus = "active";
  }
  return order.enrollmentToken;
}

function enrollmentTokenIsActive(order) {
  return Boolean(
    order?.enrollmentToken &&
      !order.enrollmentTokenConsumedAt &&
      order.status === "paid" &&
      order.profileRequired &&
      order.cancellationReason !== JAPAN_FEST_CANCELLATION_REASON &&
      order.enrollmentTokenStatus !== "revoked"
  );
}

function findOrderByEnrollmentToken(state, token) {
  const normalized = String(token || "").trim();
  if (!normalized) return null;
  return (
    state.orders.find(
      (order) =>
        !orderIncludesJapanFest2026(order, state) &&
        enrollmentTokenIsActive(order) &&
        safeEqualString(order.enrollmentToken, normalized)
    ) || null
  );
}

function publicEnrollmentOrder({ state, order, req, includeLinks = true }) {
  const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;
  const requiresPilotInfo = orderRequiresPilotInfo(order, state);
  const tickets = order
    ? state.tickets.filter((ticket) => ticket.orderId === order.id).map((ticket) => publicTicket(ticket, req))
    : [];
  const specialPasses = order
    ? (state.specialPasses || [])
        .filter((pass) => pass.orderId === order.id)
        .map((pass) => publicSpecialPass(pass, req))
    : [];

  return {
    order: publicOrder(order ? { ...order, requiresPilotInfo } : order),
    user: publicUser(user),
    tickets,
    specialPasses,
    requiresPilotInfo,
    invoice: order ? state.invoices.find((invoice) => invoice.orderId === order.id) || null : null,
    ...(includeLinks ? enrollmentLinks(order, req) : {})
  };
}

function checkoutIdentityFromBody(body = {}, fallbackUser = null, options = {}) {
  const email = normalizeEmail(body.email || fallbackUser?.email || "");
  const rutInput = String(body.rut || fallbackUser?.rut || "").trim();
  const phone = String(body.phone || fallbackUser?.phone || "").trim();

  if (!validEmail(email)) {
    const error = new Error("El correo no tiene un formato valido");
    error.status = 400;
    throw error;
  }

  if (rutInput && !validateRut(rutInput)) {
    const error = new Error("El RUT no es valido");
    error.status = 400;
    throw error;
  }

  if (!rutInput && !options.rutOptional) {
    const error = new Error("El RUT es obligatorio");
    error.status = 400;
    throw error;
  }

  if (normalizePhone(phone).length < 8) {
    const error = new Error("Ingresa un telefono valido para recuperar tu cuenta si el correo falla");
    error.status = 400;
    throw error;
  }

  if (!body.termsAccepted && !fallbackUser?.termsAcceptedAt) {
    const error = new Error("Debes aceptar los terminos de uso de datos personales para continuar");
    error.status = 400;
    throw error;
  }

  return {
    email,
    rut: rutInput ? formatRut(rutInput) : "",
    normalizedRut: cleanRut(rutInput),
    phone,
    emailSuggestion: emailSuggestion(email)
  };
}

function upsertCheckoutUser(state, identity, body = {}, sessionUser = null, options = {}) {
  const now = new Date().toISOString();
  const rutOwner = findUserByRut(state, identity.rut);
  const emailOwner = findUserByEmail(state, identity.email);
  const contactOwner = findUserByRutContact(state, identity.rut, identity.phone);
  const existingIdentity = rutOwner || emailOwner || contactOwner;

  // A matching guest can buy another Pass, but cannot change the account or sign in.
  if (!sessionUser && options.allowPassRepurchase) {
    const matched = state.users.filter((candidate) =>
      cleanRut(candidate.rut) === identity.normalizedRut ||
      [candidate.email, ...(candidate.emailAliases || [])].some((email) => normalizeEmail(email) === identity.email)
    );
    const holder = matched[0];
    if (matched.length === 1 && cleanRut(holder.rut) === identity.normalizedRut && normalizeEmail(holder.email) === identity.email) {
      return holder;
    }
    if (matched.length) {
      const error = new Error("El RUT y el correo no coinciden con los datos del titular. Revisa los datos o ingresa a Mi Pit Lane.");
      error.status = 409;
      throw error;
    }
  }

  // A RUT, email address or phone number is an identifier, not proof of
  // account ownership. Anonymous checkout must never adopt an existing user or
  // mint a session that exposes their prior orders.
  if (!sessionUser && existingIdentity) {
    const error = new Error("Ya existe una cuenta con esos datos. Ingresa a Mi Pit Lane antes de continuar la compra.");
    error.status = 409;
    error.code = "account_session_required";
    throw error;
  }

  const existing = sessionUser;

  if (existing) {
    if (rutOwner && rutOwner.id !== existing.id) {
      const error = new Error("Ese RUT ya está asociado a otra cuenta");
      error.status = 409;
      throw error;
    }
    if (emailOwner && emailOwner.id !== existing.id) {
      const error = new Error("Ese correo ya esta asociado a otra cuenta. Ingresa con tu RUT y telefono o revisa el correo.");
      error.status = 409;
      throw error;
    }
    if (existing.email && normalizeEmail(existing.email) !== identity.email) {
      const error = new Error("El correo del checkout debe coincidir con la cuenta autenticada");
      error.status = 409;
      throw error;
    }
    if (existing.rut && cleanRut(existing.rut) !== identity.normalizedRut) {
      const error = new Error("El RUT del checkout debe coincidir con la cuenta autenticada");
      error.status = 409;
      throw error;
    }
    if (
      !sessionUser &&
      emailOwner &&
      identity.normalizedRut &&
      cleanRut(emailOwner.rut) &&
      cleanRut(emailOwner.rut) !== identity.normalizedRut
    ) {
      const error = new Error("Ese correo existe con otro RUT. Usa el RUT correcto o recupera con telefono.");
      error.status = 409;
      throw error;
    }
    existing.email = identity.email;
    if (identity.rut) existing.rut = identity.rut;
    existing.phone = identity.phone;
    if (String(body.name || "").trim()) {
      existing.name = String(body.name).trim();
      existing.namePending = false;
    }
    existing.emailVerified = true;
    existing.emailVerificationMode = existing.emailVerificationMode || "checkout_inline";
    existing.termsAcceptedAt = existing.termsAcceptedAt || now;
    existing.termsAcceptedVersion = existing.termsAcceptedVersion || DATA_TERMS_VERSION;
    existing.termsAcceptedSource = existing.termsAcceptedSource || "checkout";
    existing.profileStatus = userProfileComplete(existing) ? "complete" : "pending";
    existing.updatedAt = now;
    return existing;
  }

  const user = {
    id: id("user"),
    name: String(body.name || "").trim() || nameFromEmail(identity.email),
    namePending: !String(body.name || "").trim(),
    email: identity.email,
    emailAliases: [],
    rut: identity.rut,
    phone: identity.phone,
    club: "",
    vehicle: "",
    licensePlate: "",
    interests: [],
    emailVerified: true,
    emailVerificationMode: "checkout_inline",
    profileStatus: "pending",
    source: "checkout_fast",
    termsAcceptedAt: now,
    termsAcceptedVersion: DATA_TERMS_VERSION,
    termsAcceptedSource: "checkout",
    createdAt: now,
    updatedAt: now
  };

  state.users.push(user);
  state.audit.push({
    id: id("audit"),
    type: "checkout_user_created",
    userId: user.id,
    email: identity.email,
    rut: identity.rut,
    createdAt: now
  });

  return user;
}

function buildOrderItems(state, itemsInput) {
  if (!Array.isArray(itemsInput) || !itemsInput.length) {
    const error = new Error("El carrito esta vacio");
    error.status = 400;
    throw error;
  }

  return itemsInput.map((item, index) => {
    const event = findEvent(state, item.eventId);
    const ticketType = findTicketType(state, item.ticketTypeId);
    const quantity = Number(item.quantity || 1);

    if (!event || !ticketType) {
      const error = new Error("Evento o entrada no disponible");
      error.status = 400;
      throw error;
    }

    if (!ticketAvailableForEvent(ticketType, event.id)) {
      const error = new Error("La entrada no esta disponible para este evento");
      error.status = 400;
      throw error;
    }

    const entryType = normalizeTicketEntryType(ticketType.entryType);
    if (entryType === "guest") {
      const error = new Error("Las entradas de invitado se emiten desde el backoffice");
      error.status = 400;
      throw error;
    }

    const phase = activePhaseForTicket(state, event.id, ticketType);
    if (!phase) {
      const error = new Error(`${ticketType.name} no tiene una etapa de venta activa`);
      error.status = 409;
      throw error;
    }

    if (!Number.isInteger(quantity) || quantity < 1 || quantity > phase.maxQuantity) {
      const remainingText = phase.remaining === null ? "" : ` Quedan ${phase.remaining} en ${phase.name}.`;
      const error = new Error(
        `La cantidad permitida para ${ticketType.name} en ${phase.name} es 1 a ${phase.maxQuantity}.${remainingText}`
      );
      error.status = 400;
      throw error;
    }

    return {
      id: id(`line${index + 1}`),
      eventId: event.id,
      eventName: event.name,
      ticketTypeId: ticketType.id,
      ticketTypeName: ticketType.name,
      entryType,
      entryTypeLabel: TICKET_ENTRY_TYPE_LABELS[entryType],
      description: ticketType.description,
      salePhaseId: phase.id,
      salePhaseName: phase.name,
      salePhaseKind: phase.kind,
      quantity,
      netPrice: phase.netPrice,
      pricing: phase.pricing,
      unitPrice: phase.price,
      total: phase.price * quantity
    };
  });
}

function getOrderItems(order, state = null) {
  if (order.items?.length) {
    return order.items.map((item) => {
      if (item.productKind === "special_pass" || order.kind === "special_pass") {
        return { ...item, productKind: "special_pass", entryType: null, entryTypeLabel: null };
      }
      const ticketType = state && item.ticketTypeId ? findTicketType(state, item.ticketTypeId) : null;
      const entryType = normalizeTicketEntryType(item.entryType || item.ticketEntryType || ticketType?.entryType);
      return {
        ...item,
        entryType,
        entryTypeLabel: TICKET_ENTRY_TYPE_LABELS[entryType]
      };
    });
  }

  const event = state ? findEvent(state, order.eventId) : findDefaultEvent(order.eventId);
  const ticketType = state ? findTicketType(state, order.ticketTypeId) : findDefaultTicketType(order.ticketTypeId);
  if (!event || !ticketType) return [];
  const entryType = normalizeTicketEntryType(order.entryType || ticketType.entryType);

  return [
    {
      id: id("line"),
      eventId: event.id,
      eventName: event.name,
      ticketTypeId: ticketType.id,
      ticketTypeName: ticketType.name,
      entryType,
      entryTypeLabel: TICKET_ENTRY_TYPE_LABELS[entryType],
      description: ticketType.description,
      salePhaseId: order.salePhaseId || "general",
      salePhaseName: order.salePhaseName || "Venta general",
      salePhaseKind: order.salePhaseKind || "general",
      quantity: order.quantity,
      unitPrice: ticketType.price,
      total: order.total
    }
  ];
}

function isJapanFest2026EventId(eventId) {
  return String(eventId || "").trim() === JAPAN_FEST_2026_EVENT_ID;
}

function orderIncludesJapanFest2026(order, state = null) {
  if (!order) return false;
  if (isJapanFest2026EventId(order.eventId)) return true;
  return getOrderItems(order, state).some((item) => isJapanFest2026EventId(item.eventId));
}

function orderHasCancelledRefundStatus(order) {
  return Boolean(
    order &&
      (order.cancellationReason === JAPAN_FEST_CANCELLATION_REASON ||
        order.status === "cancelled_refunded" ||
        order.fulfillmentStatus === "cancelled_refunded")
  );
}

function orderIsCancelledOrRefunded(order, state = null) {
  return orderHasCancelledRefundStatus(order) || orderIncludesJapanFest2026(order, state);
}

function cancelledJapanFestOrderError() {
  const error = new Error("La orden corresponde a Japon Fest Chile 2026, un evento cancelado y reembolsado.");
  error.status = 409;
  error.code = "event_cancelled_refunded";
  return error;
}

function maskEmailForAudit(email = "") {
  const normalized = normalizeEmail(email);
  const [local = "", domain = ""] = normalized.split("@");
  if (!local || !domain) return "";
  return `${local.slice(0, 2)}${local.length > 2 ? "***" : ""}@${domain}`;
}

function japanFestCancellationAudit(state) {
  const orders = (state.orders || []).filter((order) => orderIncludesJapanFest2026(order, state));
  const orderIds = new Set(orders.map((order) => order.id));
  const tickets = (state.tickets || []).filter(
    (ticket) => orderIds.has(ticket.orderId) || isJapanFest2026EventId(ticket.eventId)
  );
  const emailLogs = (state.emailLogs || []).filter((entry) => orderIds.has(entry.orderId));
  const group = (entries, key) =>
    Object.entries(
      entries.reduce((summary, entry) => {
        const value = String(entry[key] || "unknown");
        summary[value] = (summary[value] || 0) + 1;
        return summary;
      }, {})
    )
      .map(([value, count]) => ({ value, count }))
      .sort((a, b) => a.value.localeCompare(b.value));

  return {
    eventId: JAPAN_FEST_2026_EVENT_ID,
    orders: orders.length,
    ordersByStatus: group(orders, "status"),
    ordersWithProfilePending: orders.filter((order) => order.profileRequired).length,
    ordersWithActiveEnrollmentToken: orders.filter((order) => enrollmentTokenIsActive(order)).length,
    tickets: tickets.length,
    ticketsByStatus: group(tickets, "status"),
    emailLogs: {
      total: emailLogs.length,
      byType: group(emailLogs, "type"),
      byStatus: group(emailLogs, "status"),
      recent: emailLogs
        .slice()
        .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")))
        .slice(0, 40)
        .map((entry) => ({
          orderId: entry.orderId,
          type: entry.type || "unknown",
          status: entry.status || "unknown",
          sentAt: entry.createdAt || null,
          recipient: maskEmailForAudit(entry.to)
        }))
    }
  };
}

function cancelAndRefundJapanFestOrders(state, now = new Date().toISOString()) {
  const orders = (state.orders || []).filter((order) => orderIncludesJapanFest2026(order, state));
  const orderIds = new Set(orders.map((order) => order.id));
  let ordersChanged = 0;
  let tokensRevoked = 0;
  let ticketsCancelled = 0;

  for (const order of orders) {
    const needsCancellation =
      order.status !== "cancelled_refunded" ||
      order.fulfillmentStatus !== "cancelled_refunded" ||
      order.profileRequired ||
      order.requiresPilotInfo ||
      order.cancellationReason !== JAPAN_FEST_CANCELLATION_REASON ||
      order.enrollmentEmailStatus !== "suppressed" ||
      Boolean(order.enrollmentToken);

    if (!needsCancellation) continue;

    if (order.enrollmentToken) tokensRevoked += 1;
    order.status = "cancelled_refunded";
    order.fulfillmentStatus = "cancelled_refunded";
    order.profileRequired = false;
    order.requiresPilotInfo = false;
    order.cancellationReason = JAPAN_FEST_CANCELLATION_REASON;
    order.cancelledAt = order.cancelledAt || now;
    order.refundedAt = order.refundedAt || now;
    order.enrollmentToken = null;
    order.enrollmentTokenStatus = "revoked";
    order.enrollmentTokenRevokedAt = order.enrollmentTokenRevokedAt || now;
    order.enrollmentEmailStatus = "suppressed";
    order.enrollmentEmailSuppressedAt = order.enrollmentEmailSuppressedAt || now;
    order.enrollmentEmailSuppressionReason = JAPAN_FEST_CANCELLATION_REASON;
    order.updatedAt = now;
    ordersChanged += 1;
    state.audit.push({
      id: id("audit"),
      type: "japan_fest_order_cancelled_refunded",
      orderId: order.id,
      eventId: JAPAN_FEST_2026_EVENT_ID,
      reason: JAPAN_FEST_CANCELLATION_REASON,
      createdAt: now
    });
  }

  for (const ticket of state.tickets || []) {
    if (!orderIds.has(ticket.orderId) && !isJapanFest2026EventId(ticket.eventId)) continue;
    if (ticket.status === "cancelled") continue;
    ticket.status = "cancelled";
    ticket.cancelledAt = ticket.cancelledAt || now;
    ticket.cancellationReason = JAPAN_FEST_CANCELLATION_REASON;
    ticket.updatedAt = now;
    ticketsCancelled += 1;
  }

  if (ticketsCancelled) {
    state.audit.push({
      id: id("audit"),
      type: "japan_fest_tickets_cancelled",
      eventId: JAPAN_FEST_2026_EVENT_ID,
      count: ticketsCancelled,
      reason: JAPAN_FEST_CANCELLATION_REASON,
      createdAt: now
    });
  }

  return { ordersFound: orders.length, ordersChanged, tokensRevoked, ticketsCancelled };
}

function createTickets({ order, user, items }) {
  const tickets = [];

  for (const item of items) {
    const entryType = normalizeTicketEntryType(item.entryType);
    const isPilot = entryType === "pilot";
    for (let index = 0; index < item.quantity; index += 1) {
      tickets.push({
        id: id("ticket"),
        orderId: order.id,
        lineItemId: item.id,
        userId: user.id,
        eventId: item.eventId,
        ticketTypeId: item.ticketTypeId,
        eventName: item.eventName,
        ticketTypeName: item.ticketTypeName,
        entryType,
        entryTypeLabel: TICKET_ENTRY_TYPE_LABELS[entryType],
        salePhaseId: item.salePhaseId,
        salePhaseName: item.salePhaseName,
        salePhaseKind: item.salePhaseKind,
        code: `HFC-${new Date().getFullYear()}-${crypto.randomBytes(4).toString("hex").toUpperCase()}-${index + 1}`,
        holderName: user.name,
        holderRut: user.rut,
        holderLicensePlate: isPilot ? normalizeLicensePlate(user.licensePlate || user.patent || user.plate) : "",
        holderVehicle: isPilot ? String(user.vehicle || "").trim() : "",
        holderClub: isPilot ? String(user.club || "").trim() : "",
        status: "valid",
        createdAt: new Date().toISOString()
      });
    }
  }

  return tickets;
}

function createSpecialPass({ order, user, item, config }) {
  const now = new Date().toISOString();
  const pistonCount = Number(item.pistonCount || order.pistonCount || 0);
  const stableDigest = crypto
    .createHash("sha256")
    .update(`${config.campaignId}:${order.id}`)
    .digest("hex");
  const code = `HFC-PASE-${new Date().getFullYear()}-${stableDigest.slice(0, 10).toUpperCase()}`;
  const drawEntryCodes = Array.from({ length: pistonCount }, (_, index) =>
    `${code}-P${String(index + 1).padStart(2, "0")}`
  );
  return {
    id: `pass_${stableDigest.slice(0, 20)}`,
    orderId: order.id,
    lineItemId: item.id,
    userId: user.id,
    campaignId: config.campaignId,
    eventId: config.eventId,
    eventName: config.eventName,
    eventDate: config.eventDate,
    eventDateLabel: config.eventDateLabel,
    code,
    passName: config.name,
    levelId: item.passLevelId,
    levelName: item.ticketTypeName || item.productName,
    pistonCount,
    holderName: user.name,
    holderRut: user.rut,
    holderPhone: user.phone,
    holderEmail: user.email,
    physicalFormat: config.physicalFormat,
    notEntryLabel: config.notEntryLabel,
    status: "valid",
    pickupStatus: "pending",
    pickedUpAt: null,
    accessStatus: "not_checked_in",
    checkedInAt: null,
    entryValidationStatus: "unverified",
    attendanceStatus: "not_present",
    automobileEligibilityStatus: "eligible",
    onsiteEligibilityStatus: "not_eligible",
    rulesAcceptedAt: order.specialPassRulesAcceptedAt || null,
    rulesVersion: order.specialPassRulesVersion || config.rulesVersion,
    rulesHash: order.specialPassRulesHash || null,
    privacyAcceptedAt: order.specialPassPrivacyAcceptedAt || null,
    privacyTermsVersion: order.specialPassPrivacyVersion || DATA_TERMS_VERSION,
    privacyTermsHash: order.specialPassPrivacyHash || SPECIAL_PASS_PRIVACY_SHA256,
    notEntryAcceptedAt: order.notEntryAcceptedAt || null,
    presenceConditionsAcceptedAt: order.specialPassRulesAcceptedAt || null,
    drawEntryCodes,
    pistons: drawEntryCodes.map((pistonCode, index) => ({
      code: pistonCode,
      ordinal: index + 1,
      holderRut: user.rut,
      holderRutNormalized: cleanRut(user.rut),
      status: "active",
      automobileEligible: true,
      onsiteEligible: false,
      issuedAt: now
    })),
    createdAt: now,
    updatedAt: now
  };
}

function envFlag(name) {
  return /^(1|true|yes|si|sí)$/i.test(String(process.env[name] || "").trim());
}

function specialPassSalesGateEnabled() {
  return envFlag("SPECIAL_PASS_SALES_ENABLED");
}

function specialPassRulesDocumentHash() {
  return SPECIAL_PASS_RULES_SHA256;
}

function nonProductionDemoFlag(name) {
  const productionRuntime = Boolean(process.env.VERCEL || process.env.NODE_ENV === "production");
  return !productionRuntime && envFlag(name);
}

function assertMailDelivery(result) {
  if (result?.delivered === true || nonProductionDemoFlag("HFC_ALLOW_DEMO_EMAIL")) return result;
  const error = new Error("No hay un proveedor de correo transaccional habilitado");
  error.status = 503;
  error.code = "transactional_email_unavailable";
  throw error;
}

function specialPassActivation(config) {
  const storageReady = specialPassStorageReady();
  const runtimeEnabled = specialPassSalesGateEnabled();
  const configurationEnabled = config?.active === true;
  const rulesPublished =
    config?.rulesPublished === true &&
    config?.rulesVersion === SPECIAL_PASS_RULES_VERSION &&
    config?.rulesHash === SPECIAL_PASS_RULES_SHA256;
  const mailReady = mailProviderStatus().provider !== "demo" || nonProductionDemoFlag("HFC_ALLOW_DEMO_EMAIL");
  const paymentStatus = mercadoPagoRuntimeStatus();
  const paymentReady =
    (paymentStatus.configured &&
      paymentStatus.sandbox !== true &&
      paymentStatus.webhookSignatureConfigured === true &&
      paymentStatus.notificationUrlLooksPublic === true) ||
    nonProductionDemoFlag("HFC_ALLOW_DEMO_PAYMENT");
  return {
    active: Boolean(runtimeEnabled && configurationEnabled && rulesPublished && storageReady && mailReady && paymentReady),
    runtimeEnabled,
    configurationEnabled,
    rulesPublished,
    storageReady,
    mailReady,
    paymentReady
  };
}

function requireSpecialPassOrderActivation(state, order) {
  if (!(order?.kind === "special_pass" || Number(order?.pistonCount || 0) > 0)) return;
  const activation = specialPassActivation(specialPassConfigFromState(state));
  if (activation.active) return;
  const error = new Error("La venta de Pases fue pausada antes de iniciar el pago");
  error.status = 409;
  error.code = "special_pass_sales_paused";
  throw error;
}

function normalizedPaymentData(paymentData = {}) {
  const raw = paymentData.raw || {};
  return {
    provider: paymentData.provider || "mercadopago",
    paymentId: paymentData.paymentId || raw.id || null,
    status: paymentData.status || raw.status || "approved",
    statusDetail: paymentData.statusDetail || raw.status_detail || null,
    paymentType: paymentData.paymentType || raw.payment_type_id || null,
    preferenceId: paymentData.preferenceId || raw.preference_id || null,
    externalReference: paymentData.externalReference || raw.external_reference || null,
    merchantOrderId: paymentData.merchantOrderId || raw.order?.id || raw.merchant_order_id || null,
    transactionAmount: Number(paymentData.transactionAmount || raw.transaction_amount || 0),
    currency: String(paymentData.currency || raw.currency_id || "").trim().toUpperCase() || null,
    paidAt: paymentData.paidAt || raw.date_approved || null,
    raw: paymentData.raw || null
  };
}

function paymentRecordId(provider, paymentId) {
  if (!paymentId) return id("payment");
  const safePaymentId = String(paymentId).replace(/[^a-zA-Z0-9_-]/g, "_");
  return `${provider}_payment_${safePaymentId}`;
}

function upsertPaymentRecord(state, order, paymentData) {
  const payment = normalizedPaymentData(paymentData);
  const now = new Date().toISOString();
  const provider = String(payment.provider || order.paymentMode || "mercadopago");
  const paymentId = payment.paymentId ? String(payment.paymentId) : null;
  const existingIndex = state.payments.findIndex(
    (candidate) =>
      paymentId &&
      ((candidate.provider === provider && String(candidate.paymentId || "") === paymentId) ||
        candidate.id === paymentRecordId(provider, paymentId))
  );
  const existing = existingIndex >= 0 ? state.payments[existingIndex] : null;

  const record = {
    id: existing?.id || paymentRecordId(provider, paymentId),
    orderId: order.id,
    provider,
    paymentId,
    status: String(payment.status || "unknown"),
    statusDetail: payment.statusDetail,
    paymentType: payment.paymentType,
    preferenceId: payment.preferenceId || order.preferenceId || null,
    externalReference: payment.externalReference || order.id,
    merchantOrderId: payment.merchantOrderId,
    amount: payment.transactionAmount || order.total,
    currency: payment.currency || "CLP",
    paidAt: payment.paidAt,
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };

  if (envFlag("MERCADOPAGO_STORE_RAW_PAYLOADS") && payment.raw) {
    record.raw = payment.raw;
  }

  if (existingIndex >= 0) {
    state.payments[existingIndex] = {
      ...existing,
      ...record
    };
  } else {
    state.payments.push(record);
  }

  return record;
}

function orderPaymentSummary(paymentRecord, fallback = {}) {
  return {
    status: paymentRecord.status,
    provider: paymentRecord.provider,
    paymentId: paymentRecord.paymentId,
    statusDetail: paymentRecord.statusDetail,
    paymentType: paymentRecord.paymentType,
    preferenceId: paymentRecord.preferenceId,
    externalReference: paymentRecord.externalReference || fallback.externalReference || null,
    amount: Number(paymentRecord.amount || fallback.amount || 0),
    currency: paymentRecord.currency || fallback.currency || "CLP",
    paidAt: paymentRecord.paidAt || fallback.paidAt || null,
    updatedAt: paymentRecord.updatedAt
  };
}

function assertPaymentMatchesOrder(order, paymentData = {}, { allowPersistedPayment = false } = {}) {
  const payment = normalizedPaymentData(paymentData);
  if (String(payment.provider || "").toLowerCase() === "demo") return;
  const matchesPersistedPayment =
    allowPersistedPayment &&
    order.status === "paid" &&
    payment.paymentId &&
    order.payment?.paymentId &&
    String(payment.paymentId) === String(order.payment.paymentId) &&
    String(payment.provider || "") === String(order.payment.provider || "");
  if (matchesPersistedPayment) return;

  if (!payment.externalReference || String(payment.externalReference) !== String(order.id)) {
    const error = new Error("La referencia del pago no corresponde a la orden");
    error.status = 409;
    throw error;
  }

  if (!Number.isFinite(payment.transactionAmount) || Math.round(payment.transactionAmount) !== Math.round(order.total)) {
    const error = new Error("El monto confirmado por el medio de pago no coincide con la orden");
    error.status = 409;
    throw error;
  }

  if (payment.currency && payment.currency !== "CLP") {
    const error = new Error("La moneda confirmada por el medio de pago no corresponde a CLP");
    error.status = 409;
    throw error;
  }

  if (order.preferenceId && payment.preferenceId && String(order.preferenceId) !== String(payment.preferenceId)) {
    const error = new Error("La preferencia de pago no corresponde a la orden");
    error.status = 409;
    throw error;
  }
}

function approvedPaymentRecordsForOrder(state, order) {
  return (state.payments || [])
    .filter((payment) => payment.orderId === order.id && String(payment.status || "").toLowerCase() === "approved")
    .sort((a, b) => String(a.paidAt || a.createdAt || "").localeCompare(String(b.paidAt || b.createdAt || "")));
}

function canonicalApprovedPayment(state, order) {
  const approved = approvedPaymentRecordsForOrder(state, order);
  if (!approved.length) return null;
  return (
    approved.find(
      (payment) =>
        order.payment?.paymentId &&
        String(payment.paymentId || "") === String(order.payment.paymentId) &&
        String(payment.provider || "") === String(order.payment.provider || "")
    ) || approved[0]
  );
}

function revokeSpecialPassesForOrder(state, order, paymentStatus) {
  const now = new Date().toISOString();
  let revoked = 0;
  for (const pass of state.specialPasses || []) {
    if (pass.orderId !== order.id || pass.status !== "valid") continue;
    pass.status = "revoked";
    pass.revokedAt = pass.revokedAt || now;
    pass.revokedReason = `payment_${paymentStatus}`;
    pass.automobileEligibilityStatus = "revoked";
    pass.onsiteEligibilityStatus = "revoked";
    pass.pistons = (pass.pistons || []).map((piston) => ({
      ...piston,
      status: "voided",
      voidedAt: piston.voidedAt || now,
      voidedReason: `payment_${paymentStatus}`,
      automobileEligible: false,
      onsiteEligible: false
    }));
    pass.updatedAt = now;
    revoked += 1;
  }
  if (revoked) {
    order.fulfillmentStatus = "revoked";
    state.audit.push({
      id: id("audit"),
      type: "special_pass_pistons_revoked",
      orderId: order.id,
      paymentStatus,
      revokedPasses: revoked,
      createdAt: now
    });
  }
  return revoked;
}

function orderStatusForPaymentStatus(status) {
  const normalized = String(status || "").toLowerCase();
  if (normalized === "approved") return "paid";
  if (["pending", "in_process", "authorized"].includes(normalized)) return "payment_pending";
  if (normalized === "refunded") return "payment_review";
  if (["rejected", "cancelled", "charged_back"].includes(normalized)) return "payment_failed";
  return "payment_review";
}

function checkoutReturnStatus(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z_ -]/g, "")
    .replace(/\s+/g, "_");
}

function checkoutReturnIsFailed(status) {
  return [
    "failure",
    "failed",
    "rejected",
    "cancelled",
    "canceled",
    "cancelled_by_user",
    "canceled_by_user"
  ].includes(checkoutReturnStatus(status));
}

function checkoutReturnIsPending(status) {
  return ["success", "approved", "pending", "in_process", "authorized", "null"].includes(checkoutReturnStatus(status));
}

function retryCheckoutUrl(order, req = null) {
  const root = (process.env.PUBLIC_BASE_URL ||
    (process.env.VERCEL_ENV === "production" ? "https://www.hondafestchile.cl" : configuredBaseUrl(req))).replace(/\/$/, "");
  if (order?.kind === "special_pass") return root + "/pases-especiales#comprar";
  return order?.checkoutUrl || root + "/carrito";
}

function supportWhatsappUrl(order = null) {
  const eventName = orderEventName(order);
  const message = order?.id
    ? `Hola Pablo, necesito ayuda con mi compra o entrada ${eventName}. Orden ${order.id}.`
    : `Hola Pablo, necesito ayuda con mi compra o entrada ${eventName}.`;
  return `https://wa.me/56975766596?text=${encodeURIComponent(message)}`;
}

function paymentModeForClient() {
  if (mercadoPagoInternalCheckoutEnabled()) return "mercadopago_api";
  return mercadoPagoConfigured() ? "mercadopago" : "demo";
}

function paymentDataFromMercadoPago(payment) {
  return {
    provider: "mercadopago",
    paymentId: String(payment.id || ""),
    status: payment.status,
    statusDetail: payment.status_detail,
    paymentType: payment.payment_type_id,
    preferenceId: payment.preference_id,
    externalReference: payment.external_reference,
    merchantOrderId: payment.order?.id || payment.merchant_order_id,
    transactionAmount: payment.transaction_amount,
    currency: payment.currency_id,
    paidAt: payment.date_approved,
    raw: payment
  };
}

function paymentRutFromFormData(formData = {}) {
  const payer = formData.payer || {};
  const identification = payer.identification || {};
  const number = String(identification.number || formData.identificationNumber || "").trim();
  return validateRut(number) ? formatRut(number) : "";
}

async function attachPaymentRutToOrderUser(orderId, formData = {}) {
  const paymentRut = paymentRutFromFormData(formData);
  if (!paymentRut) return null;

  await updateState((state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;
    if (!order || !user) return;

    order.paymentRut = paymentRut;
    if (!user.rut) {
      user.rut = paymentRut;
      user.updatedAt = new Date().toISOString();
      return;
    }

    if (cleanRut(user.rut) !== cleanRut(paymentRut)) {
      order.paymentRutMismatch = true;
      order.accountRut = user.rut;
    }
  });

  return paymentRut;
}

async function requireCheckoutStorage() {
  await verifyCheckoutStorage();
  if (checkoutStorageReady()) return;
  const error = new Error(lastSupabaseWarning() || "Configura Supabase en Vercel antes de activar ventas con Mercado Pago");
  error.status = 503;
  throw error;
}

async function syncMercadoPagoRefund(payment) {
  const refunds = await getPaymentRefunds(payment.id);
  const result = await updateState((state) => reconcileOrderRefund(state, payment, refunds, {
    upsert: (snapshot, order) => upsertPaymentRecord(snapshot, order, paymentDataFromMercadoPago(payment)),
    summarize: orderPaymentSummary,
    revokePasses: revokeSpecialPassesForOrder
  }));
  if (result.pending) {
    throw Object.assign(new Error("Mercado Pago todavía no confirma el detalle del reembolso"), { status: 503 });
  }
  return result;
}

async function updateOrderPaymentStatus(orderId, paymentData = {}, { notify = false } = {}) {
  if (paymentData.raw && isRefundNotification(paymentData.raw)) return syncMercadoPagoRefund(paymentData.raw);
  let result;
  let notice;
  await updateState((state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }

    if (orderIsCancelledOrRefunded(order, state)) {
      state.audit.push({
        id: id("audit"),
        type: "payment_status_ignored_for_cancelled_event",
        orderId: order.id,
        eventId: JAPAN_FEST_2026_EVENT_ID,
        status: paymentData.status || null,
        createdAt: new Date().toISOString()
      });
      result = { order, payment: order.payment || null, ignored: true };
      return;
    }

    if (String(paymentData.paymentId || "").startsWith("checkout_return_") && order.payment?.paymentId &&
      !String(order.payment.paymentId).startsWith("checkout_return_")) {
      result = { order, payment: order.payment, ignored: true };
      return;
    }

    assertPaymentMatchesOrder(order, paymentData, { allowPersistedPayment: true });
    const paymentRecord = upsertPaymentRecord(state, order, paymentData);
    const normalizedPaymentStatus = String(paymentRecord.status || "").toLowerCase();
    const isReversal = ["refunded", "charged_back"].includes(normalizedPaymentStatus);
    const remainingApprovedPayment = canonicalApprovedPayment(state, order);
    const reversesPaidOrder = order.status === "paid" && isReversal && !remainingApprovedPayment;
    if (isReversal && remainingApprovedPayment) {
      order.status = "paid";
      order.payment = orderPaymentSummary(remainingApprovedPayment, order.payment);
      order.updatedAt = new Date().toISOString();
    } else if (order.status !== "paid" || reversesPaidOrder) {
      order.status = orderStatusForPaymentStatus(paymentRecord.status);
      order.payment = orderPaymentSummary(paymentRecord, order.payment);
      order.updatedAt = new Date().toISOString();
    }
    if (reversesPaidOrder && (order.kind === "special_pass" || Number(order.pistonCount || 0) > 0)) {
      revokeSpecialPassesForOrder(state, order, normalizedPaymentStatus);
    }

    state.audit.push({
      id: id("audit"),
      type: "payment_status_updated",
      orderId: order.id,
      paymentId: paymentRecord.paymentId,
      status: paymentRecord.status,
      createdAt: new Date().toISOString()
    });

    if (notify) notice = claimPaymentStatusNotice(state, order, paymentRecord);
    result = { order, payment: paymentRecord };
  });

  if (notice) await sendPaymentStatusNotice(notice);
  return result;
}

async function completeOrderPayment(orderId, paymentData = {}, { verifiedTransfer = null } = {}) {
  let state;
  let order;
  let user;
  let items;
  let firstItem;
  let event;
  let isSpecialPassOrder;
  let passConfig;
  let ticketType;
  let tickets;
  let specialPasses;
  let invoice;
  let profileReady = false;
  let shouldIssueInvoice = false;
  let invoiceError = null;

  // Payment status, fulfillment and Pistón issuance are one serialized
  // read-modify-write transaction in PostgreSQL. Duplicate webhooks therefore
  // cannot write a stale whole-state snapshot over another paid order.
  await updateState((currentState) => {
    state = currentState;
    order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }

    user = state.users.find((candidate) => candidate.id === order.userId);
    items = getOrderItems(order, state);
    firstItem = items[0];
    event = firstItem ? findEvent(state, firstItem.eventId) : null;
    isSpecialPassOrder = order.kind === "special_pass" || firstItem?.productKind === "special_pass";
    passConfig = specialPassConfigFromState(state);
    ticketType = firstItem ? findTicketType(state, firstItem.ticketTypeId) : null;
    if (!user || !items.length) {
      const error = new Error("Orden incompleta");
      error.status = 409;
      throw error;
    }
    if (orderIsCancelledOrRefunded(order, state)) throw cancelledJapanFestOrderError();
    if (verifiedTransfer) {
      if (!validateTransferMovement(order, verifiedTransfer) ||
          String(order.payment.paymentId) !== verifiedTransfer.rejectedPaymentId ||
          (state.orders || []).some((row) => row.transferSettlement?.reference === verifiedTransfer.reference) ||
          (state.payments || []).some((row) => String(row.paymentId) === verifiedTransfer.reference ||
            (row.orderId === order.id && row.status === "approved")) ||
          (state.settings || []).some((row) => row.id === "hfc-2026-automobile-panel-result") ||
          !validEmail(user.email) || !userProfileCompleteForItems(user, items, state)) {
        throw Object.assign(new Error("Orden, titular o abono requiere conciliación manual"), { status: 409 });
      }
      order.transferSettlement = { ...verifiedTransfer, verifiedAt: new Date().toISOString(), source: "mercadopago_activity" };
      state.audit.push({
        id: id("audit"), type: "transfer_settlement_confirmed", orderId,
        paymentId: verifiedTransfer.reference, amount: verifiedTransfer.amount, createdAt: order.transferSettlement.verifiedAt
      });
    }
    if (order.mercadoPagoRefund?.status === "requires_review" &&
      !state.tickets.some((ticket) => ticket.orderId === order.id) &&
      !state.specialPasses.some((pass) => pass.orderId === order.id)) {
      throw Object.assign(new Error("Ticketera debe revisar el reembolso antes de emitir esta compra"), { status: 409 });
    }

    assertPaymentMatchesOrder(order, {
      ...paymentData,
      status: paymentData.status || "approved"
    }, { allowPersistedPayment: true });

    tickets = state.tickets.filter((ticket) => ticket.orderId === order.id);
    specialPasses = (state.specialPasses || []).filter((pass) => pass.orderId === order.id);
    invoice = state.invoices.find((candidate) => candidate.orderId === order.id);
    const paymentRecord = upsertPaymentRecord(state, order, {
      ...paymentData,
      status: paymentData.status || "approved"
    });
    const requiresPilotInfo = orderItemsRequirePilotInfo(items, state);
    profileReady = userProfileCompleteForItems(user, items, state);

    if (!profileReady) {
      ensureEnrollmentToken(order);
      order.status = "paid";
      order.payment = orderPaymentSummary(paymentRecord, {
        paidAt: new Date().toISOString()
      });
      order.profileRequired = true;
      order.requiresPilotInfo = requiresPilotInfo;
      order.fulfillmentStatus = "profile_pending";
      order.invoiceStatus = "profile_pending";
      order.enrollmentEmailStatus = order.enrollmentEmailSentAt ? "sent" : "pending";
      order.updatedAt = new Date().toISOString();
      return;
    }

    if (order.status !== "paid") {
      order.status = "paid";
      order.payment = orderPaymentSummary(paymentRecord, {
        paidAt: new Date().toISOString()
      });
      order.invoiceStatus = "pending";
    } else {
      const canonicalPayment = canonicalApprovedPayment(state, order) || paymentRecord;
      order.payment = orderPaymentSummary(canonicalPayment, order.payment);
    }
    order.profileRequired = false;
    order.requiresPilotInfo = requiresPilotInfo;
    order.fulfillmentStatus = "fulfilled";

    if (isSpecialPassOrder) {
      if (!specialPasses.length) {
        specialPasses = [createSpecialPass({ order, user, item: firstItem, config: passConfig })];
        state.specialPasses.push(...specialPasses);
      }
    } else if (!tickets.length) {
      tickets = createTickets({ order, user, items });
      state.tickets.push(...tickets);
    }
    if (!invoice && automaticInvoiceIssuanceEnabled()) {
      const issueStartedAt = Date.parse(order.invoiceIssueStartedAt || "");
      const issueClaimIsStale = !Number.isFinite(issueStartedAt) || Date.now() - issueStartedAt > 10 * 60 * 1000;
      if (order.invoiceStatus !== "issuing" || issueClaimIsStale) {
        order.invoiceStatus = "issuing";
        order.invoiceIssueStartedAt = new Date().toISOString();
        shouldIssueInvoice = true;
      }
    }
    order.updatedAt = new Date().toISOString();
  });

  if (!profileReady) {
    const emailResult = order.enrollmentEmailSentAt
      ? { ok: true, skipped: true, ...enrollmentLinks(order, configuredBaseUrl()) }
      : await sendEnrollmentInvitationEmail({ orderId: order.id });
    state = await readState();
    const freshOrder = state.orders.find((candidate) => candidate.id === order.id) || order;
    return {
      order: freshOrder,
      user,
      event,
      ticketType,
      tickets: [],
      specialPasses: [],
      invoice: null,
      profileRequired: true,
      enrollmentEmail: emailResult,
      ...enrollmentLinks(freshOrder, configuredBaseUrl())
    };
  }

  if (shouldIssueInvoice) {
    try {
      invoice = await issueBoleta({ order, user, event, ticketType, tickets, items });
      await updateState((nextState) => {
        const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
        const existingInvoice = nextState.invoices.find((candidate) => candidate.orderId === order.id);
        if (!existingInvoice) nextState.invoices.push(invoice);
        else invoice = existingInvoice;
        if (freshOrder) {
          freshOrder.invoiceStatus = "issued";
          freshOrder.invoiceIssueStartedAt = null;
          freshOrder.updatedAt = new Date().toISOString();
        }
      });
    } catch (error) {
      invoiceError = error.message;
      await updateState((nextState) => {
        const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
        if (freshOrder) {
          freshOrder.invoiceStatus = "failed";
          freshOrder.invoiceIssueStartedAt = null;
          freshOrder.invoiceError = invoiceError;
          freshOrder.updatedAt = new Date().toISOString();
        }
        nextState.audit.push({
          id: id("audit"),
          type: "invoice_issue_failed",
          orderId: order.id,
          error: invoiceError,
          createdAt: new Date().toISOString()
        });
      });
    }
  } else if (!invoice && !automaticInvoiceIssuanceEnabled()) {
    const queueReason = "Emision automatica de DTE desactivada";
    await updateState((nextState) => {
      const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
      const changed =
        freshOrder &&
        (freshOrder.invoiceStatus !== "pending" || freshOrder.invoicePendingReason !== "automatic_issue_disabled");
      if (freshOrder) {
        freshOrder.invoiceStatus = "pending";
        freshOrder.invoiceIssueStartedAt = null;
        freshOrder.invoiceError = null;
        freshOrder.invoicePendingReason = "automatic_issue_disabled";
        freshOrder.updatedAt = new Date().toISOString();
      }
      if (changed) {
        nextState.audit.push({
          id: id("audit"),
          type: "invoice_queued",
          orderId: order.id,
          reason: queueReason,
          createdAt: new Date().toISOString()
        });
      }
    });
  }

  state = await readState();
  const finalOrder = state.orders.find((candidate) => candidate.id === order.id) || order;
  let maySendTicketEmail = !finalOrder.ticketEmailSentAt;
  if (maySendTicketEmail && finalOrder.transferSettlement) {
    maySendTicketEmail = await updateState((nextState) => {
      const fresh = nextState.orders.find((candidate) => candidate.id === order.id);
      if (!fresh || fresh.ticketEmailSentAt || fresh.transferTicketEmailAttemptedAt) return false;
      fresh.transferTicketEmailAttemptedAt = new Date().toISOString();
      return true;
    });
  }
  if (maySendTicketEmail) {
    if (isSpecialPassOrder) {
      await sendSpecialPassIssuedEmail({
        user,
        order: finalOrder,
        pass: specialPasses[0],
        invoice,
        config: passConfig,
        req: null,
        requireDrawTickets: Boolean(finalOrder.transferSettlement)
      });
    } else {
      await sendTicketEmail({
        user,
        order: finalOrder,
        event,
        ticketType,
        tickets,
        invoice,
        template: findTemplate(state.emailTemplates, "payment"),
        baseUrl: process.env.PUBLIC_BASE_URL ? process.env.PUBLIC_BASE_URL.replace(/\/$/, "") : ""
      });
    }
    await updateState((nextState) => {
      const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
      if (!freshOrder) return;
      freshOrder.ticketEmailSentAt = new Date().toISOString();
      freshOrder.updatedAt = freshOrder.ticketEmailSentAt;
    });
  }
  state = await readState();
  return {
    order: state.orders.find((candidate) => candidate.id === order.id) || finalOrder,
    user,
    event,
    ticketType,
    tickets,
    specialPasses,
    invoice,
    invoiceError
  };
}

async function resendOrderEmail(orderId, { emailTo = "" } = {}) {
  const state = await readState();
  const order = state.orders.find((candidate) => candidate.id === orderId);
  if (!order) {
    const error = new Error("Orden no encontrada");
    error.status = 404;
    throw error;
  }

  const user = state.users.find((candidate) => candidate.id === order.userId);
  const items = getOrderItems(order, state);
  const firstItem = items[0];
  const event = firstItem ? findEvent(state, firstItem.eventId) : null;
  const ticketType = firstItem ? findTicketType(state, firstItem.ticketTypeId) : null;
  const tickets = state.tickets.filter((ticket) => ticket.orderId === order.id);
  const specialPasses = (state.specialPasses || []).filter((pass) => pass.orderId === order.id);
  const invoice = state.invoices.find((candidate) => candidate.orderId === order.id);

  if (!user || (!tickets.length && !specialPasses.length)) {
    const error = new Error("La orden aún no tiene productos emitidos");
    error.status = 409;
    throw error;
  }

  const recipientEmail = normalizeEmail(emailTo);
  if (recipientEmail && !validEmail(recipientEmail)) {
    const error = new Error("El correo tecnico para prueba no tiene un formato valido");
    error.status = 400;
    throw error;
  }

  if (specialPasses.length) {
    await sendSpecialPassIssuedEmail({
      user,
      order,
      pass: specialPasses[0],
      invoice,
      config: specialPassConfigFromState(state),
      to: recipientEmail || undefined
    });
  } else {
    await sendTicketEmail({
      user,
      order,
      event,
      ticketType,
      tickets,
      invoice,
      template: findTemplate(state.emailTemplates, "payment"),
      baseUrl: process.env.PUBLIC_BASE_URL ? process.env.PUBLIC_BASE_URL.replace(/\/$/, "") : "",
      to: recipientEmail || undefined
    });
  }

  await updateState((nextState) => {
    const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
    if (freshOrder && !recipientEmail) {
      freshOrder.ticketEmailSentAt = new Date().toISOString();
      freshOrder.updatedAt = freshOrder.ticketEmailSentAt;
    }
    nextState.emailLogs.push({
      id: id("email"),
      type: "resend_order",
      orderId: order.id,
      userId: user.id,
      to: recipientEmail || user.email,
      originalTo: recipientEmail ? user.email : undefined,
      createdAt: new Date().toISOString()
    });
  });

  return { order, user, tickets, specialPasses, invoice };
}

function existingProfileMissingFields(user, items = [], state = null) {
  const missing = [];
  if (!String(user?.name || "").trim()) missing.push("nombre");
  if (!validateRut(user?.rut || "")) missing.push("RUT");
  if (!String(user?.phone || "").trim()) missing.push("telefono");

  if (orderItemsRequirePilotInfo(items, state)) {
    if (!normalizeLicensePlate(user?.licensePlate || user?.patent || user?.plate).trim()) missing.push("patente");
    if (!String(user?.vehicle || "").trim()) missing.push("auto");
    if (!String(user?.club || "").trim()) missing.push("club");
  }

  return missing;
}

async function completeOrderProfileFromExistingData(orderId) {
  let paymentForFulfillment = null;

  await updateState((state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }
    if (orderIsCancelledOrRefunded(order, state)) {
      throw cancelledJapanFestOrderError();
    }
    if (order.status !== "paid" || !order.profileRequired) {
      const error = new Error("La orden no esta pendiente de perfil");
      error.status = 409;
      throw error;
    }

    const user = state.users.find((candidate) => candidate.id === order.userId);
    const items = getOrderItems(order, state);
    const missing = existingProfileMissingFields(user, items, state);
    if (!user || missing.length) {
      const error = new Error(`Faltan datos para cerrar el perfil: ${missing.join(", ")}`);
      error.status = 409;
      throw error;
    }

    const now = new Date().toISOString();
    user.namePending = false;
    user.emailVerified = true;
    user.profileStatus = "complete";
    user.profileCompletedAt = user.profileCompletedAt || now;
    user.updatedAt = now;
    order.profileRequired = false;
    order.requiresPilotInfo = orderItemsRequirePilotInfo(items, state);
    order.enrollmentCompletedAt = order.enrollmentCompletedAt || now;
    order.enrollmentCompletedBy = "backoffice_existing_profile";
    preserveEnrollmentReceipt(order);
    order.enrollmentTokenConsumedAt = now;
    order.enrollmentTokenStatus = "consumed";
    order.enrollmentToken = null;
    order.updatedAt = now;
    paymentForFulfillment = order.payment || {
      provider: order.paymentMode || "mercadopago",
      paymentId: order.paymentId || null,
      status: "approved"
    };
    state.audit.push({
      id: id("audit"),
      type: "checkout_profile_completed_from_existing_data",
      orderId: order.id,
      userId: user.id,
      createdAt: now
    });
  });

  return completeOrderPayment(orderId, {
    provider: paymentForFulfillment?.provider || "mercadopago",
    paymentId: paymentForFulfillment?.paymentId || null,
    status: "approved",
    statusDetail: paymentForFulfillment?.statusDetail || "backoffice_existing_profile"
  });
}

async function reissueOrderDte({
  orderId,
  req = null,
  resendEmail = true,
  force = false,
  emailTo = "",
  issueMissingDte = false
}) {
  if (!openFacturaConfigured()) {
    const error = new Error("OpenFactura no esta configurado; no se emitira otro DTE demo");
    error.status = 503;
    throw error;
  }

  let state = await readState();
  let order = state.orders.find((candidate) => candidate.id === orderId);
  if (!order) {
    const error = new Error("Orden no encontrada");
    error.status = 404;
    throw error;
  }
  if (orderIsCancelledOrRefunded(order, state)) {
    throw cancelledJapanFestOrderError();
  }

  if (order.status !== "paid") {
    const error = new Error("Solo se puede emitir DTE para ordenes pagadas");
    error.status = 409;
    throw error;
  }

  const user = state.users.find((candidate) => candidate.id === order.userId);
  const items = getOrderItems(order, state);
  const firstItem = items[0];
  const event = firstItem ? findEvent(state, firstItem.eventId) : null;
  const ticketType = firstItem ? findTicketType(state, firstItem.ticketTypeId) : null;
  const tickets = state.tickets.filter((ticket) => ticket.orderId === order.id);
  const currentInvoice = state.invoices.find((candidate) => candidate.orderId === order.id) || null;

  if (!user || !items.length || !event || !ticketType) {
    const error = new Error("La orden no tiene datos suficientes para emitir DTE");
    error.status = 409;
    throw error;
  }

  if (!tickets.length) {
    const error = new Error("La orden aun no tiene tickets emitidos; completa el enrolamiento antes de emitir DTE");
    error.status = 409;
    throw error;
  }

  const recipientEmail = normalizeEmail(emailTo);
  if (recipientEmail && !validEmail(recipientEmail)) {
    const error = new Error("El correo tecnico para prueba no tiene un formato valido");
    error.status = 400;
    throw error;
  }

  const sendDteEmail = async ({ invoice: invoiceForEmail, tickets: ticketsForEmail, type }) => {
    const emailState = await readState();
    const template = findTemplate(emailState.emailTemplates, "payment");
    try {
      const emailResult = await sendTicketEmail({
        user,
        order,
        event,
        ticketType,
        tickets: ticketsForEmail,
        invoice: invoiceForEmail,
        template,
        baseUrl: configuredBaseUrl(req),
        to: recipientEmail || undefined
      });
      await updateState((nextState) => {
        const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
        if (freshOrder && !recipientEmail) {
          freshOrder.ticketEmailSentAt = new Date().toISOString();
          freshOrder.updatedAt = freshOrder.ticketEmailSentAt;
        }
        logEmailResult(nextState, {
          type,
          templateId: template?.id || "payment",
          to: recipientEmail || user.email,
          originalTo: recipientEmail ? user.email : undefined,
          userId: user.id,
          orderId: order.id,
          status: "sent",
          mode: emailResult.mode,
          subject: `Tus entradas para ${orderEventName(order, event)}`
        });
      });
      return emailResult;
    } catch (error) {
      await updateState((nextState) => {
        logEmailResult(nextState, {
          type,
          templateId: template?.id || "payment",
          to: recipientEmail || user.email,
          originalTo: recipientEmail ? user.email : undefined,
          userId: user.id,
          orderId: order.id,
          status: "failed",
          error: error.message
        });
      });
      return { ok: false, message: error.message };
    }
  };

  if (currentInvoice && !invoiceLooksDemo(currentInvoice)) {
    const emailResult = resendEmail
      ? await sendDteEmail({ invoice: currentInvoice, tickets, type: "dte_existing_resent" })
      : null;
    return {
      skipped: true,
      reason: "already_real_invoice",
      order,
      user,
      tickets,
      invoice: currentInvoice,
      email: emailResult
    };
  }

  if (!issueMissingDte) {
    return {
      skipped: true,
      reason: currentInvoice ? "demo_invoice_requires_manual_confirmation" : "missing_invoice_requires_manual_confirmation",
      order,
      user,
      tickets,
      invoice: currentInvoice,
      email: null
    };
  }

  const invoice = await issueBoleta({ order, user, event, ticketType, tickets, items });
  if (invoiceLooksDemo(invoice)) {
    const error = new Error("OpenFactura respondio en modo demo; revisa las credenciales antes de reemitir");
    error.status = 503;
    throw error;
  }

  await updateState((nextState) => {
    const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
    if (freshOrder) {
      freshOrder.invoiceStatus = "issued";
      freshOrder.invoiceError = null;
      freshOrder.updatedAt = new Date().toISOString();
    }

    const invoiceIndex = nextState.invoices.findIndex((candidate) => candidate.orderId === order.id);
    const replacedInvoice = currentInvoice
      ? {
          id: currentInvoice.id,
          providerId: currentInvoice.providerId,
          folio: currentInvoice.folio,
          mode: currentInvoice.mode,
          createdAt: currentInvoice.createdAt
        }
      : null;
    if (invoiceIndex >= 0) {
      nextState.invoices[invoiceIndex] = {
        ...invoice,
        replacedInvoice,
        updatedAt: new Date().toISOString()
      };
    } else {
      nextState.invoices.push(invoice);
    }

    nextState.audit.push({
      id: id("audit"),
      type: "dte_reissued",
      orderId: order.id,
      invoiceId: invoice.id,
      previousInvoiceId: currentInvoice?.id || null,
      createdAt: new Date().toISOString()
    });
  });

  state = await readState();
  order = state.orders.find((candidate) => candidate.id === orderId) || order;
  const savedInvoice = state.invoices.find((candidate) => candidate.orderId === order.id) || invoice;
  const savedTickets = state.tickets.filter((ticket) => ticket.orderId === order.id);
  let emailResult = null;

  if (resendEmail) {
    emailResult = await sendDteEmail({ invoice: savedInvoice, tickets: savedTickets, type: "dte_reissued" });
  }

  return {
    skipped: false,
    order,
    user,
    tickets: savedTickets,
    invoice: savedInvoice,
    email: emailResult
  };
}

function orderEventName(order, event) {
  if (order?.items?.length === 1) return order.items[0].eventName || event?.name || "Honda Fest Chile";
  const eventNames = Array.from(
    new Set((order?.items || []).map((item) => String(item.eventName || "").trim()).filter(Boolean))
  );
  if (eventNames.length === 1) return eventNames[0];
  if (eventNames.length > 1) return eventNames.join(" y ");
  return event?.name || "Honda Fest Chile";
}

function htmlEscape(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    };
    return entities[char];
  });
}

function formatCurrencyLabel(value) {
  return new Intl.NumberFormat("es-CL", {
    style: "currency",
    currency: "CLP",
    maximumFractionDigits: 0
  }).format(value || 0);
}

function orderItemsTemplateRows(items = []) {
  const normalizedItems = items.length ? items : [];
  const text = normalizedItems
    .map((item) => `- ${item.ticketTypeName || item.description || "Producto"} x ${item.quantity || 1}: ${formatCurrencyLabel(item.total || 0)}`)
    .join("\n");
  const html = normalizedItems
    .map(
      (item) =>
        `<tr><td style="padding:12px;border-bottom:1px solid #eeeeee;color:#333;">${htmlEscape(item.ticketTypeName || item.description || "Producto")}<br><span style="font-size:13px;color:#777;">${htmlEscape(item.eventName || "")}</span></td><td style="padding:12px;border-bottom:1px solid #eeeeee;color:#333;">${htmlEscape(item.quantity || 1)}</td><td style="padding:12px;border-bottom:1px solid #eeeeee;color:#333;">${htmlEscape(formatCurrencyLabel(item.total || 0))}</td></tr>`
    )
    .join("");
  return {
    text,
    html
  };
}

function replaceLegacyEnrollmentPlaceholders(value = "") {
  return String(value)
    .replace(/\[Nombre del Cliente\]/g, "{{name}}")
    .replace(/\[Tabla\]/g, "{{order_items_html}}")
    .replace(/https:\/\/www\.hondafestchile\.cl\/mipedido\?token=\[token\]/g, "{{enroll_url}}")
    .replace(/\[token\]/g, "{{enroll_url}}");
}

function enrollmentTemplateForEmail(template) {
  const normalized = normalizeTemplate(template || { id: "enrollment_invitation" });
  const sourceHtml = replaceLegacyEnrollmentPlaceholders(normalized.html);
  const hasOrderTable = /order_items_html|<th[^>]*>\s*Producto\s*<\/th>|Producto<\/th>/i.test(sourceHtml);
  const base = hasOrderTable ? normalized : normalizeTemplate({ id: "enrollment_invitation" });

  return {
    ...base,
    subject: replaceLegacyEnrollmentPlaceholders(base.subject),
    text: replaceLegacyEnrollmentPlaceholders(base.text),
    html: replaceLegacyEnrollmentPlaceholders(base.html)
  };
}

async function sendEnrollmentInvitationEmail({ orderId, req = null, force = false }) {
  let skippedOrder = null;
  await updateState((state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }
    if (orderIsCancelledOrRefunded(order, state)) throw cancelledJapanFestOrderError();
    if (!state.users.some((candidate) => candidate.id === order.userId)) {
      const error = new Error("Usuario no encontrado para enviar enrolamiento");
      error.status = 409;
      throw error;
    }
    ensureEnrollmentToken(order);
    if (!force && order.enrollmentEmailSentAt) skippedOrder = { ...order };
  });
  if (skippedOrder) {
    return { ok: true, skipped: true, ...enrollmentLinks(skippedOrder, configuredBaseUrl(req)) };
  }

  const state = await readState();
  const order = state.orders.find((candidate) => candidate.id === orderId);
  const user = state.users.find((candidate) => candidate.id === order.userId);
  const items = getOrderItems(order, state);
  const firstItem = items[0];
  const event = firstItem ? findEvent(state, firstItem.eventId) : null;
  const isSpecialPassOrder = order.kind === "special_pass" || firstItem?.productKind === "special_pass";
  const passConfig = specialPassConfigFromState(state);

  const base = configuredBaseUrl(req);
  const links = enrollmentLinks(order, base);
  const itemRows = orderItemsTemplateRows(items);
  const variables = {
    name: user.name || nameFromEmail(user.email),
    email: user.email,
    event_name: orderEventName(order, event),
    order_id: order.id,
    order_total: order.total,
    order_total_label: formatCurrencyLabel(order.total || 0),
    order_items_text: itemRows.text,
    order_items_html: itemRows.html,
    enroll_url: links.enrollmentUrl,
    enrollment_url: links.enrollmentUrl,
    cta_url: links.enrollmentUrl,
    button_url: links.enrollmentUrl,
    enroll_qr_url: links.enrollmentQrUrl,
    enrollment_qr_url: links.enrollmentQrUrl,
    qr_url: links.enrollmentQrUrl
  };
  if (isSpecialPassOrder) {
    variables.pass_name = firstItem?.ticketTypeName || passConfig.name;
    variables.piston_count = Number(firstItem?.pistonCount || order.pistonCount || 0);
    variables.piston_label = variables.piston_count === 1 ? "Pistón" : "Pistones";
    variables.not_entry_label = passConfig.notEntryLabel;
    variables.pickup_event_day = passConfig.pickup.eventDay;
    variables.pickup_pre_event = passConfig.pickup.preEvent;
  }
  const template = isSpecialPassOrder
    ? normalizeTemplate(findTemplate(state.emailTemplates, "special_pass_enrollment"))
    : enrollmentTemplateForEmail(findTemplate(state.emailTemplates, "enrollment_invitation"));
  const rendered = renderTemplate(template, variables);
  if (!rendered.text.includes(links.enrollmentUrl)) {
    rendered.text = `${rendered.text}\nAbrir formulario: ${links.enrollmentUrl}`.trim();
  }
  if (!rendered.text.includes(links.enrollmentQrUrl)) {
    rendered.text = `${rendered.text}\nQR: ${links.enrollmentQrUrl}`.trim();
  }
  if (!rendered.html.includes(links.enrollmentUrl) || !rendered.html.includes(links.enrollmentQrUrl)) {
    rendered.html = `${rendered.html}
      <div style="font-family:Arial,sans-serif;line-height:1.5;color:#121212;margin-top:18px">
        <p><a href="${links.enrollmentUrl}" style="display:inline-block;background:#d71920;color:#fff;padding:12px 18px;text-decoration:none;border-radius:6px">Completar datos</a></p>
        <p><img src="${links.enrollmentQrUrl}" alt="QR para completar datos" width="180" /></p>
      </div>`;
  }

  try {
    const result = assertMailDelivery(await sendMail({
      to: user.email,
      subject: rendered.subject,
      text: rendered.text,
      html: rendered.html
    }));

    await updateState((nextState) => {
      const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
      if (freshOrder) {
        freshOrder.enrollmentEmailSentAt = new Date().toISOString();
        freshOrder.enrollmentEmailStatus = "sent";
        freshOrder.enrollmentEmailError = null;
        freshOrder.updatedAt = freshOrder.enrollmentEmailSentAt;
      }
      logEmailResult(nextState, {
        type: isSpecialPassOrder ? "special_pass_enrollment" : "enrollment_invitation",
        templateId: template.id,
        to: user.email,
        userId: user.id,
        orderId: order.id,
        status: "sent",
        mode: result.mode,
        subject: rendered.subject
      });
    });

    return { ok: true, mode: result.mode, ...links };
  } catch (error) {
    await updateState((nextState) => {
      const freshOrder = nextState.orders.find((candidate) => candidate.id === order.id);
      if (freshOrder) {
        freshOrder.enrollmentEmailStatus = "failed";
        freshOrder.enrollmentEmailError = error.message;
        freshOrder.updatedAt = new Date().toISOString();
      }
      logEmailResult(nextState, {
        type: isSpecialPassOrder ? "special_pass_enrollment" : "enrollment_invitation",
        templateId: template.id,
        to: user.email,
        userId: user.id,
        orderId: order.id,
        status: "failed",
        error: error.message,
        subject: rendered.subject
      });
    });

    return { ok: false, message: error.message, ...links };
  }
}

async function sendSpecialPassIssuedEmail({ user, order, pass, config, req = null, to = "", requireDrawTickets = false }) {
  if (!user || !order || !pass) {
    const error = new Error("El Pase aun no está listo para enviar");
    error.status = 409;
    throw error;
  }
  const recipient = normalizeEmail(to) || user.email;
  const isBuyer = normalizeEmail(recipient) === normalizeEmail(user.email);
  const participation = isBuyer ? passParticipation(pass, order) : { status: "pending", tickets: [] };
  const numbering = participation.status === "registered" && storageMode() === "postgres"
    ? await numberedPassTickets(getPostgresPool(), { passId: pass.id, orderId: order.id, eligibleCodes: participation.tickets })
    : null;
  let drawToken = "";
  if (numbering && pass.userId === user.id && order.userId === user.id) {
    await updateState((state) => {
      const owner = state.users.find((candidate) => candidate.id === user.id && normalizeEmail(candidate.email) === normalizeEmail(recipient));
      if (!owner) return;
      const access = createDrawAccess(owner);
      state.sessions.push(access.session);
      drawToken = access.token;
    });
  }
  if (requireDrawTickets && !drawToken) {
    throw Object.assign(new Error("Compra registrada. Conciliar los boletos antes de enviar un correo."), { status: 409 });
  }
  const rendered = renderPassParticipationEmail({
    name: user.name || nameFromEmail(user.email),
    baseUrl: configuredBaseUrl(req),
    drawDate: config.drawDateLabel,
    participation,
    numbering: drawToken ? numbering : null,
    drawToken
  });
  const result = assertMailDelivery(
    await sendMail({ to: recipient, subject: rendered.subject, text: rendered.text, html: rendered.html })
  );
  await updateState((nextState) => {
    logEmailResult(nextState, {
      type: "special_pass_issued",
      templateId: "special_pass_issued",
      to: recipient,
      userId: user.id,
      orderId: order.id,
      specialPassId: pass.id,
      status: "sent",
      mode: result.mode,
      subject: rendered.subject
    });
  });
  return result;
}

function profilePendingReminderHours() {
  return envPositiveNumber("PROFILE_PENDING_REMINDER_HOURS", 24);
}

function profilePendingReminderDue(state, order, now = new Date()) {
  if (order?.status !== "paid" || !order.profileRequired || orderIsCancelledOrRefunded(order, state)) return false;
  const lastSent = orderReferenceDate(order, ["enrollmentEmailSentAt", "enrollmentReminderSentAt"]);
  return !lastSent || minutesSince(lastSent, now) >= profilePendingReminderHours() * 60;
}

async function sendDueProfilePendingEnrollmentReminders({ req = null } = {}) {
  const state = await readState();
  const now = new Date();
  const candidates = (state.orders || [])
    .filter((order) => profilePendingReminderDue(state, order, now))
    .slice(0, envPositiveNumber("PROFILE_PENDING_REMINDER_BATCH", 5));
  const results = [];

  for (const order of candidates) {
    try {
      const result = await sendEnrollmentInvitationEmail({ orderId: order.id, req, force: true });
      results.push({ orderId: order.id, ok: result.ok, mode: result.mode || null, message: result.message || null });
    } catch (error) {
      results.push({ orderId: order.id, ok: false, message: error.message });
    }
  }

  return {
    sent: results.filter((result) => result.ok).length,
    failed: results.filter((result) => !result.ok).length,
    results
  };
}

function claimPaymentStatusNotice(state, order, payment) {
  // The caller holds the Postgres state-write lock. Claim before contacting the mail provider.
  if (storageMode() !== "postgres" || payment.provider !== "mercadopago" || !payment.paymentId ||
    order.paymentRetryEmailSentAt || order.paymentRetryEmailStatus || order.paymentRetryEmailReservedAt ||
    orderIsCancelledOrRefunded(order, state) || order.refundedAmount || order.mercadoPagoRefund?.amount) return;

  let kind;
  if (order.status === "payment_pending" && ["pending", "in_process", "authorized"].includes(payment.status)) kind = "pending";
  if (order.status === "payment_failed" && ["rejected", "cancelled"].includes(payment.status)) kind = payment.status;
  if (!kind) return;

  const user = state.users.find((candidate) => candidate.id === order.userId);
  if (!validEmail(user?.email)) return;
  const items = getOrderItems(order, state);
  const event = items[0] ? findEvent(state, items[0].eventId) : null;
  const mail = renderPaymentStatusEmail({
    name: user.name || nameFromEmail(user.email),
    event: orderEventName(order, event),
    orderId: order.id,
    itemRows: orderItemsTemplateRows(items),
    kind,
    transfer: transferFallback(order),
    retryUrl: retryCheckoutUrl(order),
    whatsappUrl: supportWhatsappUrl(order)
  });

  const reservedAt = new Date().toISOString();
  order.paymentRetryEmailReservedAt = reservedAt;
  order.paymentRetryEmailStatus = "reserved";
  return { orderId: order.id, userId: user.id, to: user.email, kind, reservedAt, mail };
}

async function sendPaymentStatusNotice({ orderId, userId, to, kind, reservedAt, mail }) {
  let result, deliveryError;
  try {
    result = assertMailDelivery(await sendMail({ to, ...mail }));
  } catch (error) {
    // Failure to receive an acknowledgement does not prove the message was not accepted.
    deliveryError = error;
  }

  try {
    await updateState((state) => {
      const order = state.orders.find((candidate) => candidate.id === orderId);
      if (!order || order.paymentRetryEmailReservedAt !== reservedAt || order.paymentRetryEmailStatus !== "reserved") return;
      const now = new Date().toISOString();
      order.paymentRetryEmailStatus = deliveryError ? "uncertain" : "sent";
      order.paymentRetryEmailError = deliveryError ? "Entrega no confirmada; conciliar en Enviados." : null;
      if (!deliveryError) order.paymentRetryEmailSentAt = now;
      order.updatedAt = now;
      logEmailResult(state, {
        type: "payment_failed_retry",
        templateId: "payment_failed_retry",
        to, userId, orderId,
        status: order.paymentRetryEmailStatus,
        paymentNotice: kind,
        ...(deliveryError ? { error: order.paymentRetryEmailError } : { mode: result.mode }),
        subject: mail.subject
      });
    });
  } catch (error) {
    console.error("Registro de aviso de pago:", orderId, error.code || error.name);
  }
}

app.get("/api/health", async (req, res) => {
  if (process.env.VERCEL && supabaseConfigured()) {
    await verifyCheckoutStorage().catch(() => {});
  }

  res.json({
    ok: true,
    storage: {
      mode: storageMode(),
      supabase: supabaseConfigured(),
      checkoutReady: checkoutStorageReady(),
      warning: lastSupabaseWarning()
    },
    integrations: {
      smtp: smtpConfigured(),
      email: mailProviderStatus(),
      mercadoPago: mercadoPagoConfigured(),
      mercadoPagoDetails: mercadoPagoRuntimeStatus(req),
      openFactura: openFacturaConfigured() && automaticInvoiceIssuanceEnabled(),
      openFacturaDetails: openFacturaRuntimeStatus()
    }
  });
});

app.get("/api/catalog", async (req, res, next) => {
  try {
    const { state } = await readStateWithCheckoutMaintenance();
    const mercadoPagoDetails = mercadoPagoRuntimeStatus(req);
    const testMode = Boolean(mercadoPagoDetails.sandbox);
    res.json({
      ...catalogForClient(state),
      integrations: {
        paymentMode: paymentModeForClient(),
        mercadoPagoPublicKey: mercadoPagoInternalCheckoutEnabled() ? mercadoPagoPublicKey() : null,
        checkoutStorageReady: checkoutStorageReady(),
        testMode,
        testModeMessage: testMode
          ? "Sitio en modo prueba: no estas comprando entradas reales. Usa solo tarjetas de prueba."
          : ""
      }
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/special-passes/catalog", async (req, res, next) => {
  try {
    const state = await readState();
    const config = specialPassConfigFromState(state);
    const sales = onlineSalesStatus();
    const activation = specialPassActivation(config);
    const purchasable = sales.enabled && activation.active;
    const mercadoPagoDetails = mercadoPagoRuntimeStatus(req);
    res.json({
      ok: true,
      specialPass: {
        ...config,
        active: purchasable,
        unavailableMessage: purchasable
          ? ""
          : sales.enabled
            ? "Los Pases estarán disponibles próximamente. Por ahora puedes conocer sus niveles y beneficios."
            : sales.message
      },
      sales,
      integrations: {
        paymentMode: paymentModeForClient(),
        mercadoPagoPublicKey: mercadoPagoInternalCheckoutEnabled() ? mercadoPagoPublicKey() : null,
        checkoutStorageReady: checkoutStorageReady(),
        testMode: Boolean(mercadoPagoDetails.sandbox),
        testModeMessage: mercadoPagoDetails.sandbox
          ? "Sitio en modo prueba: el Pase y el pago son de demostración."
          : "",
        activationReady: purchasable
      }
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/special-passes/orders", async (req, res, next) => {
  try {
    requireOnlineSalesOpen();
    await requireCheckoutStorage();
    if (req.body.termsAccepted !== true) {
      const error = new Error("Debes aceptar expresamente el uso de datos para el Upgrade y sus sorteos");
      error.status = 400;
      throw error;
    }
    if (!req.body.notEntryAccepted) {
      const error = new Error("Debes confirmar que el Pase no es válido como entrada");
      error.status = 400;
      throw error;
    }
    if (!req.body.rulesAccepted) {
      const error = new Error("Debes aceptar las bases del Upgrade y sus sorteos");
      error.status = 400;
      throw error;
    }

    const { state: initialState } = await readStateWithCheckoutMaintenance();
    const config = specialPassConfigFromState(initialState);
    const activation = specialPassActivation(config);
    if (!activation.storageReady) {
      const error = new Error("Los Pases estarán disponibles próximamente");
      error.status = 503;
      throw error;
    }
    if (!activation.active) {
      const error = new Error("La venta de Pases no está disponible");
      error.status = 409;
      throw error;
    }
    if (String(req.body.rulesVersion || "") !== config.rulesVersion) {
      const error = new Error("Las bases fueron actualizadas. Revísalas y vuelve a aceptarlas antes de pagar");
      error.status = 409;
      throw error;
    }
    const level = findSpecialPassLevel(config, requireString(req.body, "levelId", "Nivel del pase"));
    if (!level) {
      const error = new Error("El Pase seleccionado no está disponible");
      error.status = 400;
      throw error;
    }

    const sessionUser = accountUserFromRequest(req, initialState);
    requireString(req.body, "name", "Nombre del titular");
    const identity = checkoutIdentityFromBody(req.body, sessionUser, { rutOptional: false });
    const freshUser = await updateState((state) => {
      const freshSessionUser = sessionUser
        ? state.users.find((candidate) => candidate.id === sessionUser.id) || null
        : null;
      return upsertCheckoutUser(state, identity, req.body, freshSessionUser, { allowPassRepurchase: true });
    });

    const items = [
      {
        id: id("passline"),
        productKind: "special_pass",
        eventId: config.eventId,
        eventName: config.eventName,
        ticketTypeId: null,
        ticketTypeName: level.name,
        productName: level.name,
        description: `${config.physicalFormat}. ${level.pistons} ${level.pistons === 1 ? "Pistón" : "Pistones"}. ${config.notEntryLabel}.`,
        passLevelId: level.id,
        pistonCount: level.pistons,
        quantity: 1,
        unitPrice: level.price,
        total: level.price
      }
    ];
    const acceptedAt = new Date().toISOString();
    const rulesAcceptance = {
      acceptedAt,
      version: config.rulesVersion,
      hash: specialPassRulesDocumentHash(),
      url: "/bases-sorteo"
    };
    const { order, preference } = await createOrderFromItems({
      req,
      user: freshUser,
      items,
      state: initialState,
      kind: "special_pass",
      returnPath: "/pases-especiales",
      acceptedAt,
      specialPassAcceptance: rulesAcceptance
    });
    const checkoutSession = {
      id: id("session"),
      token: secureToken("checkout"),
      type: "special_pass_checkout",
      userId: freshUser.id,
      orderId: order.id,
      createdAt: acceptedAt,
      expiresAt: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
    };
    await updateState((nextState) => {
      nextState.sessions.push(checkoutSession);
      nextState.audit.push({
        id: id("audit"),
        type: "special_pass_not_entry_notice_accepted",
        orderId: order.id,
        userId: freshUser.id,
        levelId: level.id,
        pistonCount: level.pistons,
        createdAt: acceptedAt
      });
      nextState.audit.push({
        id: id("audit"),
        type: "special_pass_rules_accepted",
        orderId: order.id,
        userId: freshUser.id,
        rulesVersion: rulesAcceptance.version,
        rulesHash: rulesAcceptance.hash,
        createdAt: acceptedAt
      });
    });

    res.status(201).json({
      ok: true,
      order: publicOrder(order),
      checkoutToken: checkoutSession.token,
      checkoutUrl: preference.checkoutUrl,
      paymentMode: preference.mode,
      testMode: Boolean(mercadoPagoRuntimeStatus(req).sandbox),
      mercadoPagoPublicKey: mercadoPagoInternalCheckoutEnabled() ? mercadoPagoPublicKey() : null
    });
  } catch (error) {
    next(error);
  }
});

app.get("/media/*", async (req, res, next) => {
  try {
    const key = String(req.params[0] || "").replace(/^\/+/, "");

    if (!key || key.includes("..") || key.includes("\\")) {
      res.status(400).type("text/plain").send("Recurso invalido");
      return;
    }

    if (allowedAssetKeys.size && !allowedAssetKeys.has(key)) {
      res.status(404).type("text/plain").send("Recurso no encontrado");
      return;
    }

    const publicBase = assetBaseUrl();
    if (publicBase) {
      res.redirect(302, `${publicBase}/${encodeR2Key(key)}`);
      return;
    }

    const localRoot = path.resolve(process.cwd(), "HFC_R2_upload_ready");
    const localFile = path.resolve(localRoot, ...key.split("/"));
    if (localFile.startsWith(localRoot) && fs.existsSync(localFile)) {
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      res.sendFile(localFile);
      return;
    }

    if (r2CredentialsConfigured()) {
      await proxyR2Object(req, res, key);
      return;
    }

    res.status(404).type("text/plain").send("Configura R2_PUBLIC_BASE_URL para servir imagenes publicas");
  } catch (error) {
    next(error);
  }
});

app.get("/media-source/*", async (req, res, next) => {
  try {
    const key = String(req.params[0] || "").replace(/^\/+/, "");

    if (!key || key.includes("..") || key.includes("\\")) {
      res.status(400).type("text/plain").send("Recurso invalido");
      return;
    }

    if (allowedAssetKeys.size && !allowedAssetKeys.has(key)) {
      res.status(404).type("text/plain").send("Recurso no encontrado");
      return;
    }

    const localRoot = path.resolve(process.cwd(), "HFC_R2_upload_ready");
    const localFile = path.resolve(localRoot, ...key.split("/"));
    if (localFile.startsWith(localRoot) && fs.existsSync(localFile)) {
      res.set("Cache-Control", "public, max-age=31536000, immutable");
      res.sendFile(localFile);
      return;
    }

    if (await proxyPublicAssetObject(res, key)) return;

    if (r2CredentialsConfigured()) {
      await proxyR2Object(req, res, key);
      return;
    }

    res.status(404).type("text/plain").send("Configura R2_PUBLIC_BASE_URL para servir imagenes publicas");
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/register", async (req, res, next) => {
  try {
    const name = requireString(req.body, "name", "Nombre");
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    const rutInput = requireString(req.body, "rut", "RUT");
    const phone = requireString(req.body, "phone", "Telefono");
    const password = requireString(req.body, "password", "Password");

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const error = new Error("El correo no tiene un formato valido");
      error.status = 400;
      throw error;
    }

    if (!validateRut(rutInput)) {
      const error = new Error("El RUT no es valido");
      error.status = 400;
      throw error;
    }

    if (password.length < 8) {
      const error = new Error("El password debe tener al menos 8 caracteres");
      error.status = 400;
      throw error;
    }

    if (!req.body.termsAccepted) {
      const error = new Error("Debes aceptar los terminos de uso de datos personales para crear tu cuenta");
      error.status = 400;
      throw error;
    }

    const formattedRut = formatRut(rutInput);
    const normalizedRut = cleanRut(rutInput);
    const verificationToken = id("verify");
    const now = new Date().toISOString();
    let createdUser;

    await updateState((state) => {
      const existing = state.users.find(
        (user) => user.email === email || cleanRut(user.rut) === normalizedRut
      );

      if (existing) {
        const error = new Error("Ya existe un registro con ese correo o RUT");
        error.status = 409;
        throw error;
      }

      createdUser = {
        id: id("user"),
        name,
        namePending: false,
        email,
        rut: formattedRut,
        phone,
        club: String(req.body.club || "").trim(),
        vehicle: String(req.body.vehicle || "").trim(),
        licensePlate: normalizeLicensePlate(req.body.licensePlate),
        interests: Array.isArray(req.body.interests) ? req.body.interests : [],
        passwordHash: hashPassword(password),
        emailVerified: false,
        profileStatus: "complete",
        verificationToken,
        verificationSentAt: now,
        termsAcceptedAt: now,
        termsAcceptedVersion: DATA_TERMS_VERSION,
        termsAcceptedSource: "register",
        createdAt: now,
        updatedAt: now
      };

      state.users.push(createdUser);
      state.audit.push({ type: "user_registered", userId: createdUser.id, createdAt: now });
    });

    const verificationUrl = `${baseUrl(req)}/api/auth/verify?token=${verificationToken}`;
    const mailResult = await sendVerificationEmail({ user: createdUser, verificationUrl });

    res.status(201).json({
      ok: true,
      user: publicUser(createdUser),
      verificationRequired: true,
      devVerificationUrl: mailResult.mode === "demo" ? verificationUrl : undefined
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  try {
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    const password = requireString(req.body, "password", "Password");
    const state = await readState();
    const user = state.users.find((candidate) => candidate.email === email);

    if (!user || !verifyPassword(password, user.passwordHash)) {
      const error = new Error("Correo o password incorrecto");
      error.status = 401;
      throw error;
    }

    const session = {
      id: id("session"),
      token: id("token"),
      userId: user.id,
      createdAt: new Date().toISOString()
    };

    await updateState((nextState) => {
      nextState.sessions.push(session);
    });

    res.json({ ok: true, user: publicUser(user), token: session.token });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/me", async (req, res, next) => {
  try {
    const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (!token) {
      res.status(401).json({ ok: false, message: "Sesion requerida" });
      return;
    }

    const state = await readState();
    const session = state.sessions.find((candidate) => candidate.token === token);
    const user = session ? state.users.find((candidate) => candidate.id === session.userId) : null;

    if (!user) {
      res.status(401).json({ ok: false, message: "Sesion invalida" });
      return;
    }

    res.json({ ok: true, user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/auth/verify", async (req, res, next) => {
  try {
    const token = String(req.query.token || "");
    let verifiedUser;

    await updateState((state) => {
      verifiedUser = state.users.find((user) => user.verificationToken === token);
      if (!verifiedUser) {
        const error = new Error("Token de verificacion invalido");
        error.status = 404;
        throw error;
      }

      verifiedUser.emailVerified = true;
      verifiedUser.verificationToken = null;
      verifiedUser.verifiedAt = new Date().toISOString();
      verifiedUser.updatedAt = verifiedUser.verifiedAt;
      state.audit.push({
        type: "email_verified",
        userId: verifiedUser.id,
        createdAt: verifiedUser.verifiedAt
      });
    });

    res.redirect(`/?verified=1&email=${encodeURIComponent(verifiedUser.email)}`);
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/resend-verification", async (req, res, next) => {
  try {
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    let user;
    await updateState((state) => {
      user = state.users.find((candidate) => candidate.email === email);
      if (!user) {
        const error = new Error("No encontramos ese registro");
        error.status = 404;
        throw error;
      }
      if (user.emailVerified) return;
      user.verificationToken = id("verify");
      user.verificationSentAt = new Date().toISOString();
      user.updatedAt = user.verificationSentAt;
    });

    if (user.emailVerified) {
      res.json({ ok: true, user: publicUser(user), alreadyVerified: true });
      return;
    }

    const verificationUrl = `${baseUrl(req)}/api/auth/verify?token=${user.verificationToken}`;
    const mailResult = await sendVerificationEmail({ user, verificationUrl });

    res.json({
      ok: true,
      user: publicUser(user),
      devVerificationUrl: mailResult.mode === "demo" ? verificationUrl : undefined
    });
  } catch (error) {
    next(error);
  }
});

async function createOrderFromItems({
  req,
  user,
  items,
  state,
  kind = "ticket",
  returnPath = "/carrito",
  acceptedAt = null,
  specialPassAcceptance = null
}) {
  const now = new Date().toISOString();
  const total = items.reduce((sum, item) => sum + item.total, 0);
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const firstItem = items[0];
  const event = findEvent(state, firstItem.eventId);
  const ticketType = findTicketType(state, firstItem.ticketTypeId);
  const requiresPilotInfo = kind === "ticket" && orderItemsRequirePilotInfo(items, state);

  const order = {
    id: id("order"),
    kind,
    productName: firstItem.ticketTypeName,
    passLevelId: firstItem.passLevelId || null,
    pistonCount: Number(firstItem.pistonCount || 0),
    returnPath,
    notEntryAcceptedAt: kind === "special_pass" ? acceptedAt || now : null,
    specialPassRulesAcceptedAt: kind === "special_pass" ? specialPassAcceptance?.acceptedAt || null : null,
    specialPassRulesVersion: kind === "special_pass" ? specialPassAcceptance?.version || null : null,
    specialPassRulesHash: kind === "special_pass" ? specialPassAcceptance?.hash || null : null,
    specialPassRulesUrl: kind === "special_pass" ? specialPassAcceptance?.url || null : null,
    specialPassPrivacyAcceptedAt: kind === "special_pass" ? acceptedAt || null : null,
    specialPassPrivacyVersion: kind === "special_pass" ? DATA_TERMS_VERSION : null,
    specialPassPrivacyHash: kind === "special_pass" ? SPECIAL_PASS_PRIVACY_SHA256 : null,
    userId: user.id,
    eventId: firstItem.eventId,
    ticketTypeId: firstItem.ticketTypeId,
    salePhaseId: firstItem.salePhaseId,
    salePhaseName: firstItem.salePhaseName,
    salePhaseKind: firstItem.salePhaseKind,
    items,
    quantity,
    unitPrice: firstItem.unitPrice,
    total,
    status: "created",
    paymentMode: paymentModeForClient(),
    invoiceStatus: "not_started",
    fulfillmentStatus: "not_started",
    profileRequired: !userProfileCompleteForItems(user, items, state),
    requiresPilotInfo,
    source: user.source === "checkout_fast" ? "checkout_fast" : "registered",
    createdAt: now,
    updatedAt: now
  };

  let preference = {
    mode: order.paymentMode,
    checkoutUrl: null,
    preferenceId: null
  };

  if (order.paymentMode === "mercadopago") {
    preference = await createPreference({ req, order, user, event, ticketType });
    order.checkoutUrl = preference.checkoutUrl;
    order.preferenceId = preference.preferenceId;
    order.paymentMode = preference.mode;
  }

  await updateState((nextState) => {
    nextState.orders.push(order);
    nextState.audit.push({
      id: id("audit"),
      type: "order_created",
      orderId: order.id,
      createdAt: order.createdAt
    });
  });

  return { order, preference };
}

app.post("/api/orders", async (req, res, next) => {
  try {
    requireOnlineSalesOpen();
    const eventId = requireString(req.body, "eventId", "Evento");
    const ticketTypeId = requireString(req.body, "ticketTypeId", "Entrada");
    const quantity = Number(req.body.quantity || 1);

    await requireCheckoutStorage();

    const { state: initialState } = await readStateWithCheckoutMaintenance();
    const sessionUser = accountUserFromRequest(req, initialState);
    const identity = checkoutIdentityFromBody(req.body, sessionUser, {
      rutOptional: mercadoPagoInternalCheckoutEnabled()
    });

    const user = await updateState((state) => {
      const freshSessionUser = sessionUser ? state.users.find((candidate) => candidate.id === sessionUser.id) || null : null;
      return upsertCheckoutUser(state, identity, req.body, freshSessionUser);
    });

    const state = await readState();
    const items = buildOrderItems(state, [{ eventId, ticketTypeId, quantity }]);
    const freshUser = state.users.find((candidate) => candidate.id === user.id);
    const { order, preference } = await createOrderFromItems({ req, user: freshUser, items, state });
    const accountSession = createAccountSessionRecord(freshUser);
    await updateState((nextState) => {
      nextState.sessions.push(accountSession);
    });

    res.status(201).json({
      ok: true,
      order: publicOrder(order),
      user: publicUser(freshUser),
      accountToken: accountSession.token,
      checkoutUrl: preference.checkoutUrl,
      paymentMode: preference.mode,
      mercadoPagoPublicKey: mercadoPagoInternalCheckoutEnabled() ? mercadoPagoPublicKey() : null
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/from-cart", async (req, res, next) => {
  try {
    requireOnlineSalesOpen();
    await requireCheckoutStorage();

    const { state: initialState } = await readStateWithCheckoutMaintenance();
    const sessionUser = accountUserFromRequest(req, initialState);
    const identity = checkoutIdentityFromBody(req.body, sessionUser, {
      rutOptional: mercadoPagoInternalCheckoutEnabled()
    });

    const user = await updateState((state) => {
      const freshSessionUser = sessionUser ? state.users.find((candidate) => candidate.id === sessionUser.id) || null : null;
      return upsertCheckoutUser(state, identity, req.body, freshSessionUser);
    });

    const state = await readState();
    const items = buildOrderItems(state, req.body.items);
    const freshUser = state.users.find((candidate) => candidate.id === user.id);
    const { order, preference } = await createOrderFromItems({ req, user: freshUser, items, state });
    const accountSession = createAccountSessionRecord(freshUser);
    await updateState((nextState) => {
      nextState.sessions.push(accountSession);
    });

    res.status(201).json({
      ok: true,
      order: publicOrder(order),
      user: publicUser(freshUser),
      accountToken: accountSession.token,
      checkoutUrl: preference.checkoutUrl,
      paymentMode: preference.mode,
      mercadoPagoPublicKey: mercadoPagoInternalCheckoutEnabled() ? mercadoPagoPublicKey() : null
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderId/transfer-receipt",
  express.raw({ limit: receiptSize, type: ["image/jpeg", "image/png", "application/pdf"] }), async (req, res, next) => {
    res.set("Cache-Control", "private, no-store");
    try {
      if (storageMode() !== "postgres" || !mailProviderStatus().msGraph) {
        return res.status(503).json({ message: "La carga no está disponible. Usa el correo de comprobantes." });
      }
      const type = req.get("content-type")?.split(";")[0].toLowerCase() || "";
      const extension = receiptFile(type, req.body);
      if (!extension) {
        return res.status(415).json({ message: "Adjunta una imagen PNG/JPG o un PDF de hasta 2 MB." });
      }

      const receipt = await updateState((state) => {
        const order = state.orders.find((candidate) => candidate.id === req.params.orderId);
        if (!order) throw Object.assign(new Error("Orden no disponible"), { status: 404 });
        const access = authorizeOrderAccess(req, state, order);
        if (!["account", "checkout"].includes(access.type)) {
          throw Object.assign(new Error("La carga requiere la sesión de esta compra"), { status: 401 });
        }
        if (order.transferReceipt) return { existing: true, status: order.transferReceipt.status };
        const transfer = transferFallback(order);
        if (!transfer || orderIsCancelledOrRefunded(order, state) || !/^order_[a-f0-9]{20}$/.test(order.id)) {
          throw Object.assign(new Error("Esta orden no admite comprobantes por transferencia"), { status: 409 });
        }
        const record = { status: "attempting", receivedAt: new Date().toISOString(), rejectedPaymentId: order.payment.paymentId };
        order.transferReceipt = record;
        return { orderId: order.id, receivedAt: record.receivedAt, transfer };
      });
      if (receipt.existing) return res.status(202).json({ status: receipt.status });

      let status = "unconfirmed";
      try {
        const result = await sendMail({
          to: receipt.transfer.email,
          subject: `[HFC web] Comprobante ${receipt.orderId}`,
          text: [
            "Archivo recibido directamente desde la sesión de la compra.",
            `Orden vinculada por el servidor: ${receipt.orderId}`,
            `Monto esperado: CLP ${receipt.transfer.amount}`,
            "El archivo no acredita un abono. Revisar Mercado Pago antes de cambiar la venta."
          ].join("\n"),
          attachments: [{ filename: `comprobante.${extension}`, contentType: type, content: req.body }]
        });
        if (result.delivered === true && result.mode === "ms-graph") status = "accepted";
      } catch { /* A lost acknowledgement must not cause a second delivery. */ }
      await updateState((state) => {
        const record = state.orders.find((order) => order.id === receipt.orderId)?.transferReceipt;
        if (record?.receivedAt === receipt.receivedAt) record.status = status;
      });
      return res.status(202).json({ status });
    } catch (error) {
      next(error);
    }
  });

app.post("/api/backoffice/transferencias/:orderId/confirmar", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    requireAdmin(req);
    if (storageMode() !== "postgres" || !mailProviderStatus().msGraph) {
      throw Object.assign(new Error("Conciliación no disponible"), { status: 503 });
    }
    const { reference, amount, creditedAt, verifiedInMercadoPago } = req.body || {};
    const movement = { reference, amount, creditedAt };
    const state = await readState();
    const order = state.orders.find((row) => row.id === req.params.orderId);
    if (typeof reference === "string" && order?.transferSettlement?.reference === reference && order.status === "paid") {
      return res.json({ ok: true, alreadyRegistered: true, emailSent: Boolean(order.ticketEmailSentAt) });
    }
    if (verifiedInMercadoPago !== true || typeof reference !== "string" ||
        !validateTransferMovement(order, movement) || orderIsCancelledOrRefunded(order, state)) {
      throw Object.assign(new Error("Falta un abono conciliado con la orden"), { status: 409 });
    }
    const original = await getPayment(order.payment.paymentId);
    if (String(original.id) !== String(order.payment.paymentId) ||
        String(original.collector_id) !== "3656712806" || original.live_mode !== true ||
        original.external_reference !== order.id || original.transaction_amount !== order.total ||
        original.currency_id !== "CLP" || !["rejected", "cancelled"].includes(original.status) || isRefundNotification(original)) {
      throw Object.assign(new Error("El cobro original cambió o no coincide"), { status: 409 });
    }
    const { rows: [availability] } = await getPostgresPool().query(`
      select exists(select 1 from public.hfc_draw_numbering where prize_id = 'hfc-2026-automobile')
        and not exists(select 1 from public.hfc_draw_results where prize_id = 'hfc-2026-automobile') as available
    `);
    if (!availability?.available) {
      throw Object.assign(new Error("La numeración del sorteo no está disponible"), { status: 409 });
    }
    const result = await completeOrderPayment(order.id, {
      provider: "mercadopago_transfer", paymentId: reference, status: "approved",
      statusDetail: "verified_wallet_credit", transactionAmount: amount, currency: "CLP",
      paidAt: new Date(creditedAt).toISOString(), externalReference: order.id
    }, {
      verifiedTransfer: { ...movement, rejectedPaymentId: String(order.payment.paymentId) }
    });
    res.json({ ok: true, orderId: order.id, emailSent: Boolean(result.order.ticketEmailSentAt) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/orders/:orderId", async (req, res, next) => {
  try {
    const state = await readState();
    const order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;
    const tickets = state.tickets
      .filter((ticket) => ticket.orderId === req.params.orderId)
      .map((ticket) => publicTicket(ticket, req));
    const specialPasses = publicSpecialPassesForOrder(state, req.params.orderId, req);
    const invoice = state.invoices.find((candidate) => candidate.orderId === req.params.orderId);

    if (!order) {
      res.status(404).json({ ok: false, message: "Orden no encontrada" });
      return;
    }
    const access = authorizeOrderAccess(req, state, order);

    res.json({ ok: true, order: publicOrder(order), user: access.type === "checkout" ? null : publicUser(user), tickets, specialPasses, invoice });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderId/checkout-return", async (req, res, next) => {
  try {
    await requireCheckoutStorage();

    const rawStatus =
      req.body.payment ||
      req.body.status ||
      req.body.collectionStatus ||
      req.body.collection_status ||
      req.query.payment ||
      req.query.status ||
      req.query.collection_status ||
      "";
    const normalizedStatus = checkoutReturnStatus(rawStatus);
    let state = await readState();
    let order = state.orders.find((candidate) => candidate.id === req.params.orderId);

    if (!order) {
      res.status(404).json({ ok: false, message: "Orden no encontrada" });
      return;
    }
    const access = authorizeOrderAccess(req, state, order);

    if (order.status !== "paid" && checkoutReturnIsFailed(normalizedStatus)) {
      await updateOrderPaymentStatus(order.id, {
        provider: "mercadopago",
        paymentId: `checkout_return_${order.id}`,
        status: normalizedStatus === "failure" || normalizedStatus === "failed" ? "cancelled" : normalizedStatus,
        statusDetail: "checkout_return_without_payment_id",
        preferenceId: order.preferenceId,
        externalReference: order.id,
        transactionAmount: order.total
      });
    } else if (
      order.status === "created" &&
      checkoutReturnIsPending(normalizedStatus) &&
      normalizedStatus !== "approved"
    ) {
      await updateOrderPaymentStatus(order.id, {
        provider: "mercadopago",
        paymentId: `checkout_return_${order.id}`,
        status: "pending",
        statusDetail: "checkout_return_waiting_confirmation",
        preferenceId: order.preferenceId,
        externalReference: order.id,
        transactionAmount: order.total
      });
    }

    state = await readState();
    order = state.orders.find((candidate) => candidate.id === req.params.orderId) || order;
    const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;
    const tickets = state.tickets
      .filter((ticket) => ticket.orderId === req.params.orderId)
      .map((ticket) => publicTicket(ticket, req));
    const specialPasses = publicSpecialPassesForOrder(state, req.params.orderId, req);
    const invoice = state.invoices.find((candidate) => candidate.orderId === req.params.orderId) || null;

    res.json({
      ok: true,
      order: publicOrder(order),
      user: access.type === "checkout" ? null : publicUser(user),
      tickets,
      specialPasses,
      invoice,
      retryUrl: retryCheckoutUrl(order, req),
      whatsappUrl: supportWhatsappUrl(order),
      paymentReturnStatus: normalizedStatus,
      ...(access.type !== "checkout" && order?.status === "paid" && order?.profileRequired ? enrollmentLinks(order, req) : {})
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderId/sync-payment", async (req, res, next) => {
  try {
    await requireCheckoutStorage();
    const paymentId =
      String(req.body.paymentId || req.body.payment_id || req.body.collection_id || req.query.payment_id || "").trim();
    if (!paymentId || paymentId === "null") {
      const error = new Error("Mercado Pago no entrego identificador de pago");
      error.status = 400;
      throw error;
    }

    const accessState = await readState();
    const accessOrder = accessState.orders.find((candidate) => candidate.id === req.params.orderId);
    if (!accessOrder) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }
    const access = authorizeOrderAccess(req, accessState, accessOrder);

    const payment = await getPayment(paymentId);
    if (String(payment.external_reference || "") !== String(req.params.orderId)) {
      const error = new Error("El pago no corresponde a esta orden");
      error.status = 409;
      throw error;
    }

    const paymentData = paymentDataFromMercadoPago(payment);
    const result =
      payment.status === "approved" && !isRefundNotification(payment)
        ? await completeOrderPayment(req.params.orderId, { ...paymentData, status: "approved" })
        : await updateOrderPaymentStatus(req.params.orderId, paymentData, { notify: true });
    const state = await readState();
    const order = state.orders.find((candidate) => candidate.id === req.params.orderId) || result.order;
    const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;
    const tickets = state.tickets
      .filter((ticket) => ticket.orderId === req.params.orderId)
      .map((ticket) => publicTicket(ticket, req));
    const specialPasses = publicSpecialPassesForOrder(state, req.params.orderId, req);
    const invoice = state.invoices.find((candidate) => candidate.orderId === req.params.orderId) || null;

    res.json({
      ok: true,
      order: publicOrder(order),
      user: access.type === "checkout" ? null : publicUser(user),
      tickets,
      specialPasses,
      invoice,
      payment: {
        id: payment.id,
        status: payment.status,
        statusDetail: payment.status_detail
      },
      ...(access.type !== "checkout" && order?.profileRequired ? enrollmentLinks(order, req) : {})
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderId/pay", async (req, res, next) => {
  try {
    if (!mercadoPagoInternalCheckoutEnabled()) {
      const error = new Error("Checkout interno de Mercado Pago no esta configurado");
      error.status = 503;
      throw error;
    }

    await requireCheckoutStorage();

    const state = await readState();
    const order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    const user = order ? state.users.find((candidate) => candidate.id === order.userId) : null;

    if (!order || !user) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }
    const access = authorizeOrderAccess(req, state, order);

    if (order.status === "paid") {
      const tickets = state.tickets
        .filter((ticket) => ticket.orderId === order.id)
        .map((ticket) => publicTicket(ticket, req));
      const specialPasses = publicSpecialPassesForOrder(state, order.id, req);
      const invoice = state.invoices.find((candidate) => candidate.orderId === order.id);
      res.json({
        ok: true,
        order: publicOrder(order),
        user: access.type === "checkout" ? null : publicUser(user),
        tickets,
        specialPasses,
        invoice,
        ...(access.type !== "checkout" && order.profileRequired ? enrollmentLinks(order, req) : {})
      });
      return;
    }

    requireSpecialPassOrderActivation(state, order);

    if (order.status !== "created" && !String(order.status || "").startsWith("payment_")) {
      const error = new Error("La orden no esta disponible para pago");
      error.status = 409;
      throw error;
    }

    requireOnlineSalesOpen();

    const formData = req.body.formData || req.body;
    const payment = await createCardPayment({
      req,
      order,
      user,
      formData,
      idempotencyKey: req.get("x-idempotency-key") || req.body.idempotencyKey
    });
    const paymentData = paymentDataFromMercadoPago(payment);
    await attachPaymentRutToOrderUser(order.id, formData);

    if (payment.status === "approved" && !isRefundNotification(payment)) {
      const result = await completeOrderPayment(order.id, paymentData);
      res.json({
        ok: true,
        order: publicOrder(result.order),
        user: access.type === "checkout" ? null : publicUser(result.user),
        tickets: result.tickets.map((ticket) => publicTicket(ticket, req)),
        specialPasses: (result.specialPasses || []).map((pass) => publicSpecialPass(pass, req)),
        invoice: result.invoice,
        payment: {
          id: payment.id,
          status: payment.status,
          statusDetail: payment.status_detail
        },
        ...(access.type !== "checkout" && result.order.profileRequired ? enrollmentLinks(result.order, req) : {})
      });
      return;
    }

    const result = await updateOrderPaymentStatus(order.id, paymentData, { notify: true });
    const currentState = await readState();
    const currentUser = currentState.users.find((candidate) => candidate.id === result.order.userId);
    res.json({
      ok: true,
      order: publicOrder(result.order),
      user: access.type === "checkout" ? null : publicUser(currentUser),
      tickets: [],
      specialPasses: [],
      invoice: null,
      payment: {
        id: payment.id,
        status: payment.status,
        statusDetail: payment.status_detail
      }
    });
  } catch (error) {
    next(error);
  }
});

function enrollmentPortalCredentials() {
  return {
    username: String(process.env.ENROLLMENT_PORTAL_USER || "admin").trim(),
    password: String(
      process.env.ENROLLMENT_PORTAL_PASSWORD ||
        process.env.BACKOFFICE_PASSWORD ||
        process.env.BACKOFFICE_TOKEN ||
        ""
    ).trim()
  };
}

function currentEnrollmentPortalSession(req, state) {
  return currentSessionFromRequest(req, state, "enrollment_portal");
}

function requireEnrollmentPortalSession(req, state) {
  const session = currentEnrollmentPortalSession(req, state);
  if (!session) {
    const error = new Error("Sesion privada requerida");
    error.status = 401;
    throw error;
  }
  return session;
}

function authorizeEnrollmentAccess(req, state, order) {
  const token = String(req.body.enrollmentToken || req.query.enrollmentToken || req.headers["x-enrollment-token"] || "").trim();
  if (token && enrollmentTokenIsActive(order) && safeEqualString(token, order.enrollmentToken)) {
    return { type: "token" };
  }

  const session = currentEnrollmentPortalSession(req, state);
  if (session) return { type: "portal", session };

  const error = new Error("Token de enrolamiento o sesion privada requerida");
  error.status = 401;
  throw error;
}

async function completeEnrollmentProfile(req, orderId) {
  const email = normalizeEmail(requireString(req.body, "email", "Correo"));
  const name = requireString(req.body, "name", "Nombre");
  const rutInput = requireString(req.body, "rut", "RUT");
  const phone = requireString(req.body, "phone", "Telefono");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    const error = new Error("El correo no tiene un formato valido");
    error.status = 400;
    throw error;
  }

  if (!validateRut(rutInput)) {
    const error = new Error("El RUT no es valido");
    error.status = 400;
    throw error;
  }

  let paymentForFulfillment = null;
  let enrollmentAccessType = null;

  await updateState((state) => {
    const order = state.orders.find((candidate) => candidate.id === orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }

    if (order.status !== "paid") {
      const error = new Error("La orden aun no tiene pago confirmado");
      error.status = 409;
      throw error;
    }

    const access = authorizeEnrollmentAccess(req, state, order);
    enrollmentAccessType = access.type;
    const user = state.users.find((candidate) => candidate.id === order.userId);
    if (!user || user.email !== email) {
      const error = new Error("El correo no coincide con la orden");
      error.status = 403;
      throw error;
    }

    const items = getOrderItems(order, state);
    const requiresPilotInfo = orderItemsRequirePilotInfo(items, state);
    const licensePlate = requiresPilotInfo ? normalizeLicensePlate(requireString(req.body, "licensePlate", "Patente")) : "";
    const vehicle = requiresPilotInfo ? requireString(req.body, "vehicle", "Auto") : "";
    const club = requiresPilotInfo ? requireString(req.body, "club", "Club") : "";

    const normalizedRut = cleanRut(rutInput);
    const rutOwner = state.users.find(
      (candidate) => candidate.id !== user.id && cleanRut(candidate.rut) === normalizedRut
    );
    if (rutOwner) {
      const error = new Error("Ese RUT ya esta asociado a otro registro");
      error.status = 409;
      throw error;
    }

    const now = new Date().toISOString();
    user.name = name;
    user.rut = formatRut(rutInput);
    user.phone = phone;
    if (requiresPilotInfo) {
      user.licensePlate = licensePlate;
      user.vehicle = vehicle;
      user.club = club;
    }
    user.namePending = false;
    user.emailVerified = true;
    user.profileStatus = "complete";
    user.profileCompletedAt = user.profileCompletedAt || now;
    user.updatedAt = now;

    const itemById = new Map(items.map((item) => [item.id, item]));
    state.tickets
      .filter((ticket) => ticket.orderId === order.id)
      .forEach((ticket) => {
        const item = itemById.get(ticket.lineItemId) || items.find((candidate) => candidate.ticketTypeId === ticket.ticketTypeId);
        const entryType = normalizeTicketEntryType(ticket.entryType || item?.entryType);
        ticket.holderName = user.name;
        ticket.holderRut = user.rut;
        ticket.entryType = entryType;
        ticket.entryTypeLabel = TICKET_ENTRY_TYPE_LABELS[entryType];
        ticket.holderLicensePlate = entryType === "pilot" ? user.licensePlate : "";
        ticket.holderVehicle = entryType === "pilot" ? user.vehicle : "";
        ticket.holderClub = entryType === "pilot" ? user.club : "";
        ticket.updatedAt = now;
      });
    (state.specialPasses || [])
      .filter((pass) => pass.orderId === order.id)
      .forEach((pass) => {
        pass.holderName = user.name;
        pass.holderRut = user.rut;
        pass.holderPhone = user.phone;
        pass.updatedAt = now;
      });

    // Preserve the secure link until fulfillment has completed. A DTE provider
    // outage must never strand a paid buyer after they submit their profile.
    order.profileRequired = true;
    order.requiresPilotInfo = requiresPilotInfo;
    order.enrollmentProfileSubmittedAt = now;
    order.updatedAt = now;
    paymentForFulfillment = order.payment || {
      provider: order.paymentMode || "mercadopago",
      paymentId: null,
      status: "approved"
    };

    state.audit.push({
      id: id("audit"),
      type: "checkout_profile_submitted",
      orderId: order.id,
      userId: user.id,
      source: access.type,
      createdAt: now
    });
  });

  const state = await readState();
  const order = state.orders.find((candidate) => candidate.id === orderId);
  if (!order || order.status !== "paid") {
    return { order, profileCompleted: true };
  }

  const result = await completeOrderPayment(orderId, {
    provider: paymentForFulfillment?.provider || order.paymentMode || "mercadopago",
    paymentId: paymentForFulfillment?.paymentId || null,
    status: "approved",
    statusDetail: paymentForFulfillment?.statusDetail || null
  });

  await updateState((nextState) => {
    const freshOrder = nextState.orders.find((candidate) => candidate.id === orderId);
    if (!freshOrder || freshOrder.status !== "paid" || freshOrder.profileRequired) return;

    const now = new Date().toISOString();
    const completedNow = !freshOrder.enrollmentCompletedAt;
    freshOrder.enrollmentCompletedAt = freshOrder.enrollmentCompletedAt || now;
    freshOrder.enrollmentCompletedBy = freshOrder.enrollmentCompletedBy || enrollmentAccessType || "token";
    preserveEnrollmentReceipt(freshOrder);
    freshOrder.enrollmentTokenConsumedAt = freshOrder.enrollmentTokenConsumedAt || now;
    freshOrder.enrollmentTokenStatus = "consumed";
    freshOrder.enrollmentToken = null;
    freshOrder.updatedAt = now;

    if (completedNow) {
      nextState.audit.push({
        id: id("audit"),
        type: "checkout_profile_completed",
        orderId: freshOrder.id,
        userId: freshOrder.userId,
        source: enrollmentAccessType || "token",
        createdAt: now
      });
    }
  });

  return {
    ...result,
    profileCompleted: true
  };
}

app.post("/api/orders/:orderId/profile", async (req, res, next) => {
  try {
    const result = await completeEnrollmentProfile(req, req.params.orderId);
    res.json({
      ok: true,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: (result.tickets || []).map((ticket) => publicTicket(ticket, req)),
      specialPasses: (result.specialPasses || []).map((pass) => publicSpecialPass(pass, req)),
      invoice: result.invoice,
      profileCompleted: true
    });
  } catch (error) {
    next(error);
  }
});

async function accountOrdersForUser(state, user, req) {
  const orders = state.orders
    .filter((order) => order.userId === user.id)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
    .map((order) => ({
      ...publicOrder(order),
      tickets: state.tickets
        .filter((ticket) => ticket.orderId === order.id)
        .map((ticket) => publicTicket(ticket, req)),
      specialPasses: (state.specialPasses || [])
        .filter((pass) => pass.orderId === order.id && pass.userId === user.id)
        .map((pass) => ({ ...publicSpecialPass(pass, req), participation: passParticipation(pass, order) })),
      invoice: state.invoices.find((invoice) => invoice.orderId === order.id) || null,
      ...(order.profileRequired ? enrollmentLinks(order, req) : {})
    }));
  const passes = orders.flatMap((order) => order.specialPasses);
  const eligible = passes.filter((pass) => pass.participation.status === "registered");
  let numbered = new Map();
  if (eligible.length && storageMode() === "postgres") {
    try {
      numbered = await accountDrawTickets(getPostgresPool(), user.id, eligible);
    } catch (error) {
      console.error("Numeración Mi Pit Lane:", error.code || error.name);
    }
  }
  for (const pass of passes) {
    const numbers = numbered.get(pass.id);
    pass.participation = numbers
      ? { status: "registered", ...numbers, drawDate: specialPassConfigFromState(state).drawDateLabel }
      : { status: pass.participation.status === "inactive" ? "inactive" : "pending" };
  }
  return orders;
}

function createAccountSessionRecord(user) {
  const now = new Date();
  return {
    id: id("session"),
    token: secureToken("account"),
    type: "account",
    userId: user.id,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 1000 * 60 * 60 * 24 * 30).toISOString()
  };
}

app.post("/api/account/access", async (req, res, next) => {
  try {
    const rutInput = requireString(req.body, "rut", "RUT");
    const contact = requireString(req.body, "contact", "Correo o telefono");

    if (!validateRut(rutInput)) {
      const error = new Error("El RUT no es valido");
      error.status = 400;
      throw error;
    }

    let state = await readState();
    const user = findUserByRutContact(state, rutInput, contact);
    if (!user) {
      res.status(202).json({
        ok: true,
        message: "Si los datos coinciden, recibirás un enlace de acceso en el correo registrado."
      });
      return;
    }

    const lastSentAt = Date.parse(user.accountAccessEmailSentAt || "");
    if (Number.isFinite(lastSentAt) && Date.now() - lastSentAt < 60 * 1000) {
      res.status(202).json({
        ok: true,
        message: "Si los datos coinciden, recibirás un enlace de acceso en el correo registrado."
      });
      return;
    }
    const session = createAccountSessionRecord(user);
    await updateState((nextState) => {
      nextState.sessions.push(session);
      const freshUser = nextState.users.find((candidate) => candidate.id === user.id);
      if (freshUser) freshUser.accountAccessEmailSentAt = session.createdAt;
      nextState.audit.push({
        id: id("audit"),
        type: "account_access_link_requested",
        userId: user.id,
        createdAt: session.createdAt
      });
    });

    const accessUrl = `${baseUrl(req)}/mi-pit-lane#access_token=${encodeURIComponent(session.token)}`;
    try {
      const delivery = assertMailDelivery(
        await sendMail({
          to: user.email,
          subject: "Tu enlace seguro para Mi Pit Lane",
          text: `Hola ${user.name || ""}. Abre este enlace para ver tus compras Honda Fest: ${accessUrl}\nEl enlace es personal y no debes compartirlo.`,
          html: `<div style="font-family:Arial,sans-serif;line-height:1.55;color:#17191f"><h1 style="font-size:22px">Acceso a Mi Pit Lane</h1><p>Hola ${htmlEscape(user.name || "")}.</p><p>Usa el siguiente botón para ver tus compras, entradas y Pases:</p><p><a href="${htmlEscape(accessUrl)}" style="display:inline-block;background:#d71920;color:#fff;padding:12px 18px;text-decoration:none;border-radius:6px">Abrir Mi Pit Lane</a></p><p style="font-size:13px;color:#6b7280">Este enlace es personal. No lo compartas.</p></div>`
        })
      );
      await updateState((nextState) => {
        logEmailResult(nextState, {
          type: "account_access_link",
          to: user.email,
          userId: user.id,
          status: "sent",
          mode: delivery.mode,
          subject: "Tu enlace seguro para Mi Pit Lane"
        });
      });
    } catch (error) {
      await updateState((nextState) => {
        nextState.sessions = nextState.sessions.filter((candidate) => candidate.id !== session.id);
        const freshUser = nextState.users.find((candidate) => candidate.id === user.id);
        if (freshUser?.accountAccessEmailSentAt === session.createdAt) freshUser.accountAccessEmailSentAt = null;
        logEmailResult(nextState, {
          type: "account_access_link",
          to: user.email,
          userId: user.id,
          status: "failed",
          error: error.message,
          subject: "Tu enlace seguro para Mi Pit Lane"
        });
      });
      throw error;
    }

    res.status(202).json({
      ok: true,
      message: "Si los datos coinciden, recibirás un enlace de acceso en el correo registrado."
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/account/pit-lane", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const state = await readState();
    const user = accountUserFromRequest(req, state);
    if (!user) {
      const error = new Error("Sesion requerida");
      error.status = 401;
      throw error;
    }

    res.json({
      ok: true,
      user: publicUser(user),
      orders: await accountOrdersForUser(state, user, req)
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/account/draw-tickets", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const token = bearerToken(req);
    const unauthorized = () => res.status(401).json({ message: "El enlace ya no está disponible." });
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return unauthorized();
    const state = await readState();
    const user = drawAccessUser(state, token);
    if (!user) return unauthorized();
    const paid = new Map(state.orders.filter((order) => order.userId === user.id && order.status === "paid")
      .map((order) => [order.id, order]));
    const passes = (state.specialPasses || []).filter((pass) => pass.userId === user.id && paid.has(pass.orderId))
      .map((pass) => ({ ...pass, participation: passParticipation(pass, paid.get(pass.orderId)) }))
      .filter((pass) => pass.participation.status === "registered");
    if (storageMode() !== "postgres") return res.status(503).json({ message: "No pudimos cargar tus boletos." });
    const numbered = await accountDrawTickets(getPostgresPool(), user.id, passes);
    const drawDate = specialPassConfigFromState(state).drawDateLabel;
    return res.json({ draws: [...numbered.values()].map((numbers) => ({ ...numbers, drawDate, status: "registered" })) });
  } catch (error) {
    next(error);
  }
});

app.get("/api/users/purchases", async (req, res, next) => {
  try {
    res.set("Cache-Control", "private, no-store");
    const state = await readState();
    const user = accountUserFromRequest(req, state);
    if (!user) {
      const error = new Error("Sesion requerida");
      error.status = 401;
      throw error;
    }

    res.json({ ok: true, user: publicUser(user), orders: await accountOrdersForUser(state, user, req) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/enrollment/login", async (req, res, next) => {
  try {
    const username = String(req.body.username || req.body.user || "").trim();
    const password = requireString(req.body, "password", "Password");
    const expected = enrollmentPortalCredentials();

    if (!expected.password) {
      const error = new Error("Portal privado sin credenciales configuradas");
      error.status = 503;
      throw error;
    }

    if (username !== expected.username || !safeEqualString(password, expected.password)) {
      const error = new Error("Usuario o password incorrecto");
      error.status = 401;
      throw error;
    }

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 1000 * 60 * 60 * 12).toISOString();
    const session = {
      id: id("enroll_session"),
      token: secureToken("portal"),
      type: "enrollment_portal",
      role: "enrollment_admin",
      createdAt: now.toISOString(),
      expiresAt
    };

    await updateState((state) => {
      if (!state.sessions) state.sessions = [];
      state.sessions = state.sessions.filter((item) => !item.expiresAt || Date.parse(item.expiresAt) > Date.now());
      state.sessions.push(session);
      state.audit.push({
        id: id("audit"),
        type: "enrollment_portal_login",
        createdAt: session.createdAt
      });
    });

    res.json({ ok: true, token: session.token, expiresAt, username: expected.username });
  } catch (error) {
    next(error);
  }
});

app.get("/api/enrollment/portal/orders", async (req, res, next) => {
  try {
    let state = await readState();
    requireEnrollmentPortalSession(req, state);
    const needsTokens = state.orders.some(
      (order) =>
        order.status === "paid" &&
        order.profileRequired &&
        !orderIsCancelledOrRefunded(order, state) &&
        !order.enrollmentToken
    );

    if (needsTokens) {
      await updateState((currentState) => {
        currentState.orders
          .filter(
            (order) =>
              order.status === "paid" &&
              order.profileRequired &&
              !orderIsCancelledOrRefunded(order, currentState)
          )
          .forEach((order) => ensureEnrollmentToken(order));
      });
      state = await readState();
    }

    res.json({
      ok: true,
      orders: state.orders
        .filter((order) => order.status === "paid" && order.profileRequired && !orderIsCancelledOrRefunded(order, state))
        .sort((a, b) => String(b.updatedAt || b.createdAt).localeCompare(String(a.updatedAt || a.createdAt)))
        .map((order) => publicEnrollmentOrder({ state, order, req }))
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/enrollment/portal/orders/:orderId/send-link", async (req, res, next) => {
  try {
    const state = await readState();
    requireEnrollmentPortalSession(req, state);
    const order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    if (!order || order.status !== "paid" || !order.profileRequired || orderIsCancelledOrRefunded(order, state)) {
      const error = new Error("Orden pendiente de enrolamiento no encontrada");
      error.status = 404;
      throw error;
    }

    const result = await sendEnrollmentInvitationEmail({ orderId: order.id, req, force: true });
    res.json({ ok: result.ok, message: result.message, ...result });
  } catch (error) {
    next(error);
  }
});

app.get("/api/enrollment/:token/qr.svg", async (req, res, next) => {
  try {
    const state = await readState();
    const order = findOrderByEnrollmentToken(state, req.params.token);
    if (!order) {
      res.status(404).type("text/plain").send("Token de enrolamiento no encontrado");
      return;
    }

    const svg = await QRCode.toString(enrollmentUrlForToken(req, order.enrollmentToken), {
      type: "svg",
      margin: 1,
      width: 220
    });

    res.type("image/svg+xml").send(svg);
  } catch (error) {
    next(error);
  }
});

app.get("/api/enrollment/:token", async (req, res, next) => {
  try {
    const state = await readState();
    const order = findOrderByEnrollmentToken(state, req.params.token);
    res.set("Cache-Control", "private, no-store");
    res.set("Referrer-Policy", "no-referrer");
    if (!order) {
      const completed = findEnrollmentReceipt(state, req.params.token);
      if (completed && !orderIsCancelledOrRefunded(completed, state)) {
        const issued = publicEnrollmentOrder({ state, order: completed, req, includeLinks: false });
        res.json({ ok: true, readOnly: true, profileCompleted: true,
          order: { id: completed.id, kind: completed.kind || "ticket", profileRequired: false },
          tickets: issued.tickets.filter((ticket) => ["valid", "checked_in"].includes(ticket.status)),
          specialPasses: issued.specialPasses.filter((pass) => pass.status === "valid") });
        return;
      }
      const error = new Error("Token de enrolamiento invalido");
      error.status = 404;
      throw error;
    }

    res.json({ ok: true, ...publicEnrollmentOrder({ state, order, req }) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/enrollment/orders/:orderId/profile", async (req, res, next) => {
  try {
    const result = await completeEnrollmentProfile(req, req.params.orderId);
    res.json({
      ok: true,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: (result.tickets || []).map((ticket) => publicTicket(ticket, req)),
      specialPasses: (result.specialPasses || []).map((pass) => publicSpecialPass(pass, req)),
      invoice: result.invoice,
      profileCompleted: true
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/tickets/:code/qr.svg", async (req, res, next) => {
  try {
    const state = await readState();
    const ticket = state.tickets.find((candidate) => candidate.code === req.params.code);
    if (!ticket) {
      res.status(404).type("text/plain").send("Ticket no encontrado");
      return;
    }

    const svg = await QRCode.toString(`${baseUrl(req)}/validar?code=${encodeURIComponent(ticket.code)}`, {
      type: "svg",
      margin: 1,
      width: 220
    });

    res.type("image/svg+xml").send(svg);
  } catch (error) {
    next(error);
  }
});

app.post("/api/tickets/validate", async (req, res, next) => {
  try {
    const code = String(req.body.code || req.query.code || "").trim();
    const action = String(req.body.action || "lookup").trim().toLowerCase();
    if (!code) {
      const error = new Error("Codigo de ticket requerido");
      error.status = 400;
      throw error;
    }
    if (!["lookup", "checkin"].includes(action)) {
      const error = new Error("Acción de validación no reconocida");
      error.status = 400;
      throw error;
    }
    if (action === "checkin") requireAdmin(req);
    const canOperate = adminAuthorized(req);

    let result;
    await updateState((state) => {
      const ticket = state.tickets.find((candidate) => candidate.code === code);
      if (!ticket) {
        const error = new Error("Ticket no encontrado");
        error.status = 404;
        throw error;
      }

      const order = state.orders.find((candidate) => candidate.id === ticket.orderId);
      const user = state.users.find((candidate) => candidate.id === ticket.userId);

      if (action === "checkin" && ticket.status === "valid") {
        ticket.status = "checked_in";
        ticket.validatedAt = new Date().toISOString();
        ticket.updatedAt = ticket.validatedAt;
        state.audit.push({
          id: id("audit"),
          type: "ticket_checked_in",
          ticketId: ticket.id,
          orderId: ticket.orderId,
          createdAt: ticket.validatedAt
        });
      }

      result = {
        ticket,
        order,
        user
      };
    });

    res.json({
      ok: true,
      ticket: publicTicketValidation(result.ticket, req, canOperate),
      order: canOperate ? publicOrder(result.order) : undefined,
      user: canOperate ? publicUser(result.user) : undefined,
      canOperate
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/special-passes/:code/qr.svg", async (req, res, next) => {
  try {
    const state = await readState();
    const pass = (state.specialPasses || []).find((candidate) => candidate.code === req.params.code);
    if (!pass) {
      res.status(404).type("text/plain").send("Pase no encontrado");
      return;
    }
    const svg = await QRCode.toString(`${baseUrl(req)}/validar-pase?code=${encodeURIComponent(pass.code)}`, {
      type: "svg",
      margin: 1,
      width: 240,
      color: { dark: "#111111", light: "#ffffff" }
    });
    res.type("image/svg+xml").send(svg);
  } catch (error) {
    next(error);
  }
});

app.post("/api/special-passes/validate", async (req, res, next) => {
  try {
    const code = String(req.body.code || req.query.code || "").trim().toUpperCase();
    const action = String(req.body.action || "lookup").trim().toLowerCase();
    if (!code) {
      const error = new Error("Código de Pase requerido");
      error.status = 400;
      throw error;
    }
    if (!["lookup", "pickup", "verify_entry", "checkin", "pickup_and_checkin"].includes(action)) {
      const error = new Error("Acción de validación no reconocida");
      error.status = 400;
      throw error;
    }

    if (action === "lookup") {
      const state = await readState();
      const pass = (state.specialPasses || []).find((candidate) => String(candidate.code).toUpperCase() === code);
      if (!pass) {
        const error = new Error("Pase no encontrado");
        error.status = 404;
        throw error;
      }
      const order = state.orders.find((candidate) => candidate.id === pass.orderId);
      const canOperate = adminAuthorized(req);
      res.json({
        ok: true,
        pass: publicSpecialPassValidation(pass, req, canOperate),
        order: canOperate ? publicOrder(order) : undefined,
        canOperate
      });
      return;
    }

    requireAdmin(req);
    let result;
    await updateState((state) => {
      const pass = (state.specialPasses || []).find((candidate) => String(candidate.code).toUpperCase() === code);
      if (!pass) {
        const error = new Error("Pase no encontrado");
        error.status = 404;
        throw error;
      }
      if (pass.status !== "valid") {
        const error = new Error("El Pase no está vigente");
        error.status = 409;
        throw error;
      }

      const now = new Date().toISOString();
      const changes = [];
      if (action === "verify_entry" && pass.entryValidationStatus !== "valid") {
        pass.entryValidationStatus = "valid";
        pass.entryValidatedAt = now;
        changes.push("special_pass_entry_verified");
      }
      if ((action === "pickup" || action === "pickup_and_checkin") && pass.pickupStatus !== "picked_up") {
        pass.pickupStatus = "picked_up";
        pass.pickedUpAt = now;
        changes.push("special_pass_picked_up");
      }
      if ((action === "checkin" || action === "pickup_and_checkin") && pass.entryValidationStatus !== "valid") {
        const error = new Error("Primero debes verificar una entrada HFC válida para registrar el acceso especial");
        error.status = 409;
        throw error;
      }
      if (action === "checkin" && pass.pickupStatus !== "picked_up") {
        const error = new Error("El Pase debe retirarse antes de registrar el acceso");
        error.status = 409;
        throw error;
      }
      if ((action === "checkin" || action === "pickup_and_checkin") && pass.accessStatus !== "checked_in") {
        pass.accessStatus = "checked_in";
        pass.checkedInAt = now;
        pass.attendanceStatus = "present";
        pass.onsiteEligibilityStatus = "eligible";
        pass.pistons = (pass.pistons || []).map((piston) => ({
          ...piston,
          onsiteEligible: piston.status === "active",
          checkedInAt: piston.checkedInAt || now
        }));
        changes.push("special_pass_checked_in");
      }
      pass.updatedAt = now;
      changes.forEach((type) => {
        state.audit.push({ id: id("audit"), type, specialPassId: pass.id, orderId: pass.orderId, createdAt: now });
      });
      result = {
        pass,
        order: state.orders.find((candidate) => candidate.id === pass.orderId),
        user: state.users.find((candidate) => candidate.id === pass.userId),
        changed: changes.length > 0
      };
    });

    res.json({
      ok: true,
      changed: result.changed,
      pass: publicSpecialPassValidation(result.pass, req, true),
      order: publicOrder(result.order),
      user: publicUser(result.user),
      canOperate: true
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/orders/:orderId/simulate-payment", async (req, res, next) => {
  try {
    requireOnlineSalesOpen();
    if ((process.env.VERCEL || process.env.NODE_ENV === "production") && !envFlag("HFC_ALLOW_DEMO_PAYMENT")) {
      const error = new Error("Pago demo no disponible");
      error.status = 404;
      throw error;
    }
    const state = await readState();
    const order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    if (!order) {
      const error = new Error("Orden no encontrada");
      error.status = 404;
      throw error;
    }
    authorizeOrderAccess(req, state, order);
    requireSpecialPassOrderActivation(state, order);
    const result = await completeOrderPayment(req.params.orderId, {
      provider: "demo",
      paymentId: id("payment_demo")
    });

    res.json({
      ok: true,
      order: publicOrder(result.order),
      tickets: result.tickets.map((ticket) => publicTicket(ticket, req)),
      specialPasses: (result.specialPasses || []).map((pass) => publicSpecialPass(pass, req)),
      invoice: result.invoice,
      ...(result.order.profileRequired ? enrollmentLinks(result.order, req) : {})
    });
  } catch (error) {
    next(error);
  }
});

function adminAuthorized(req) {
  const submitted = String(req.headers["x-admin-token"] || "");
  const configured = process.env.BACKOFFICE_PASSWORD || process.env.BACKOFFICE_TOKEN || "";
  return Boolean(configured && submitted === configured);
}

function requireAdmin(req) {
  if (!adminAuthorized(req)) {
    const error = new Error("Backoffice no autorizado");
    error.status = 401;
    throw error;
  }
}

function publicContact(contact) {
  const suggestion = emailSuggestion(contact.correctedEmail || contact.email);
  return {
    id: contact.id,
    name: contact.name,
    email: contact.email,
    correctedEmail: contact.correctedEmail || "",
    effectiveEmail: contact.correctedEmail || contact.email,
    phone: contact.phone || "",
    rut: contact.rut || "",
    source: contact.source || "",
    emailSuggestion: contact.emailSuggestion || suggestion,
    createdAt: contact.createdAt,
    updatedAt: contact.updatedAt
  };
}

function publicAdminUser(user, state) {
  const orders = (state.orders || []).filter((order) => order.userId === user.id);
  const tickets = (state.tickets || []).filter((ticket) => ticket.userId === user.id);
  return {
    ...publicUser(user),
    source: user.source || "web",
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    emailSuggestion: emailSuggestion(user.email),
    orders: orders.length,
    tickets: tickets.length
  };
}

function logEmailResult(state, entry) {
  if (!state.emailLogs) state.emailLogs = [];
  state.emailLogs.push({
    id: id("email"),
    ...entry,
    createdAt: new Date().toISOString()
  });
}

function audienceFromRequest(state, body = {}) {
  const target = String(body.target || "selected").trim();
  const explicitEmails = String(body.emails || "")
    .split(/[\n,;]/)
    .map((email) => normalizeEmail(email))
    .filter(Boolean)
    .map((email) => ({ id: email, name: email.split("@")[0], email, kind: "manual" }));

  if (target === "users_all") {
    return (state.users || []).map((user) => ({ ...user, email: user.email, kind: "user" })).filter((user) => user.email);
  }

  if (target === "users_unverified") {
    return (state.users || [])
      .filter((user) => !user.emailVerified)
      .map((user) => ({ ...user, email: user.email, kind: "user" }))
      .filter((user) => user.email);
  }

  if (target === "contacts_all") {
    return (state.contacts || [])
      .map((contact) => ({
        ...contact,
        email: contact.correctedEmail || contact.email,
        kind: "contact"
      }))
      .filter((contact) => contact.email);
  }

  if (target === "selected_users" && Array.isArray(body.ids)) {
    const ids = new Set(body.ids);
    return (state.users || [])
      .filter((user) => ids.has(user.id))
      .map((user) => ({ ...user, email: user.email, kind: "user" }))
      .filter((user) => user.email);
  }

  return explicitEmails;
}

async function sendCampaignBatch({ req, state, body }) {
  const template = findTemplate(state.emailTemplates, body.templateId || body.templateType || "marketing");
  const recipients = audienceFromRequest(state, body);
  const base = baseUrl(req);
  const unique = new Map();
  for (const recipient of recipients) {
    const email = normalizeEmail(recipient.email);
    if (email) unique.set(email, { ...recipient, email });
  }

  const results = [];
  for (const recipient of unique.values()) {
    const variables = {
      name: recipient.name || recipient.email,
      email: recipient.email,
      event_name: body.eventName || "Honda Fest Chile",
      enroll_url: `${base}/ticketera`,
      cta_url: body.ctaUrl || `${base}/ticketera`,
      campaign_title: body.subject || body.campaignTitle || template.subject || "Honda Fest Chile",
      campaign_body: body.body || body.campaignBody || ""
    };
    const rendered = renderTemplate(
      {
        ...template,
        subject: body.subject || template.subject,
        text: body.text || template.text,
        html: body.html || template.html
      },
      variables
    );

    try {
      const result = await sendMail({
        to: recipient.email,
        subject: rendered.subject,
        text: rendered.text,
        html: rendered.html
      });
      logEmailResult(state, {
        type: body.templateId || body.templateType || template.type,
        templateId: template.id,
        to: recipient.email,
        recipientId: recipient.id,
        recipientKind: recipient.kind,
        status: "sent",
        mode: result.mode,
        subject: rendered.subject
      });
      results.push({ email: recipient.email, ok: true, mode: result.mode });
    } catch (error) {
      logEmailResult(state, {
        type: body.templateId || body.templateType || template.type,
        templateId: template.id,
        to: recipient.email,
        recipientId: recipient.id,
        recipientKind: recipient.kind,
        status: "failed",
        error: error.message,
        subject: rendered.subject
      });
      results.push({ email: recipient.email, ok: false, message: error.message });
    }
  }

  return results;
}

app.get("/api/backoffice/summary", async (req, res, next) => {
  try {
    requireAdmin(req);
    const { state, expiredOrders } = await readStateWithCheckoutMaintenance();
    const reminderSummary = {
      sent: 0,
      failed: 0,
      pending: state.orders.filter((order) => profilePendingReminderDue(state, order)).length
    };
    const paidOrders = state.orders.filter((order) => order.status === "paid");
    const revenue = paidOrders.reduce((sum, order) => sum + Number(order.total || 0), 0);
    const currentSpecialPassConfig = specialPassConfigFromState(state);

    const orders = state.orders
      .slice()
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((order) => {
        const user = state.users.find((candidate) => candidate.id === order.userId);
        return {
          ...publicOrder(order),
          user: publicUser(user),
          tickets: state.tickets
            .filter((ticket) => ticket.orderId === order.id)
            .map((ticket) => publicTicket(ticket, req)),
          specialPasses: publicSpecialPassesForOrder(state, order.id, req),
          invoice: state.invoices.find((invoice) => invoice.orderId === order.id) || null
        };
      });

    res.json({
      ok: true,
      summary: {
        orders: state.orders.length,
        paidOrders: paidOrders.length,
        revenue,
        tickets: state.tickets.length,
        guestTickets: state.tickets.filter((ticket) => ticket.salePhaseKind === "guest").length,
        checkedInTickets: state.tickets.filter((ticket) => ticket.status === "checked_in").length,
        specialPasses: (state.specialPasses || []).length,
        pickedUpSpecialPasses: (state.specialPasses || []).filter((pass) => pass.pickupStatus === "picked_up").length,
        checkedInSpecialPasses: (state.specialPasses || []).filter((pass) => pass.accessStatus === "checked_in").length,
        pistonsIssued: (state.specialPasses || []).reduce((sum, pass) => sum + Number(pass.pistonCount || 0), 0),
        pistonsActive: (state.specialPasses || []).reduce(
          (sum, pass) => sum + (pass.pistons || []).filter((piston) => piston.status === "active").length,
          0
        ),
        users: state.users.length,
        enrolados: state.users.filter((user) => user.emailVerified).length,
        contacts: (state.contacts || []).length,
        expiredOrders,
        enrollmentRemindersSent: reminderSummary.sent,
        enrollmentRemindersPending: reminderSummary.pending
      },
      bi: salesBi(state),
      ticketing: ticketingConfig(state),
      specialPassConfig: currentSpecialPassConfig,
      specialPassActivation: specialPassActivation(currentSpecialPassConfig),
      orders,
      tickets: state.tickets.map((ticket) => publicTicket(ticket, req)),
      specialPasses: (state.specialPasses || []).map((pass) => publicSpecialPass(pass, req)),
      users: state.users.map((user) => publicAdminUser(user, state)),
      contacts: (state.contacts || []).map(publicContact),
      emailTemplates: mergeTemplates(state.emailTemplates || []),
      invoices: state.invoices,
      emailLogs: (state.emailLogs || []).slice(-200).reverse(),
      storage: {
        mode: storageMode(),
        supabase: supabaseConfigured(),
        warning: lastSupabaseWarning()
      },
      integrations: {
        email: mailProviderStatus()
      }
    });
  } catch (error) {
    next(error);
  }
});

app.get("/api/backoffice/japon-fest-cancellation/audit", async (req, res, next) => {
  try {
    requireAdmin(req);
    const state = await readState();
    res.json({ ok: true, generatedAt: new Date().toISOString(), audit: japanFestCancellationAudit(state) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/japon-fest-cancellation/repair", async (req, res, next) => {
  try {
    requireAdmin(req);
    const apply = req.body?.apply === true;
    const before = japanFestCancellationAudit(await readState());
    if (!apply) {
      res.json({ ok: true, applied: false, before });
      return;
    }

    let repair;
    await updateState((state) => {
      repair = cancelAndRefundJapanFestOrders(state);
    });
    const after = japanFestCancellationAudit(await readState());
    res.json({ ok: true, applied: true, repair, before, after });
  } catch (error) {
    next(error);
  }
});

app.put("/api/backoffice/special-passes/config", async (req, res, next) => {
  try {
    requireAdmin(req);
    let saved;
    await updateState((state) => {
      const payload = normalizeSpecialPassConfig(req.body.specialPass || req.body);
      const current = specialPassConfigFromState(state);
      const increasesExposure =
        (payload.active && !current.active) ||
        (payload.rulesPublished && !current.rulesPublished) ||
        (payload.active && payload.rulesPublished && payload.rulesVersion !== current.rulesVersion);
      if (increasesExposure && req.body.activationConfirmed !== true) {
        const error = new Error("La activación requiere confirmación administrativa expresa de bases revisadas");
        error.status = 400;
        throw error;
      }
      if (payload.rulesPublished && req.body.activationConfirmed === true) {
        payload.rulesHash = SPECIAL_PASS_RULES_SHA256;
      }
      saved = upsertSetting(state, {
        id: SPECIAL_PASS_SETTING_ID,
        type: "special_pass",
        payload
      });
      state.audit.push({
        id: id("audit"),
        type: "special_pass_config_updated",
        settingId: saved.id,
        createdAt: saved.updatedAt
      });
    });
    res.json({ ok: true, specialPass: saved.payload });
  } catch (error) {
    next(error);
  }
});

app.get("/api/backoffice/special-passes/export.csv", async (req, res, next) => {
  try {
    requireAdmin(req);
    const state = await readState();
    const quote = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const header = [
      "codigo_pase",
      "codigo_piston",
      "estado_piston",
      "elegible_automovil",
      "elegible_premios_presenciales",
      "cantidad_pistones",
      "nivel",
      "titular",
      "rut",
      "correo",
      "telefono",
      "orden",
      "version_bases",
      "validacion_entrada",
      "retiro",
      "acceso"
    ];
    const rows = (state.specialPasses || []).flatMap((pass) => {
      const user = state.users.find((candidate) => candidate.id === pass.userId) || {};
      const pistons = pass.pistons?.length
        ? pass.pistons
        : (pass.drawEntryCodes?.length ? pass.drawEntryCodes : [""]).map((code, index) => ({
            code,
            ordinal: index + 1,
            status: pass.status === "valid" ? "active" : "voided",
            automobileEligible: pass.status === "valid",
            onsiteEligible: pass.status === "valid" && pass.accessStatus === "checked_in"
          }));
      return pistons.map((piston) => [
        pass.code,
        piston.code,
        piston.status,
        piston.automobileEligible ? "si" : "no",
        piston.onsiteEligible ? "si" : "no",
        pass.pistonCount,
        pass.levelName,
        pass.holderName,
        pass.holderRut,
        user.email,
        pass.holderPhone || user.phone,
        pass.orderId,
        pass.rulesVersion || "",
        pass.entryValidationStatus || "unverified",
        pass.pickupStatus || "pending",
        pass.accessStatus || "not_checked_in"
      ]);
    });
    const csv = `\ufeff${[header, ...rows].map((row) => row.map(quote).join(";")).join("\r\n")}`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="pases-especiales-pistones-hfc-2026.csv"');
    res.send(csv);
  } catch (error) {
    next(error);
  }
});

app.put("/api/backoffice/ticketing", async (req, res, next) => {
  try {
    requireAdmin(req);
    let saved;
    await updateState((state) => {
      const payload = normalizeTicketingConfig(req.body.ticketing || req.body);
      saved = upsertSetting(state, {
        id: TICKETING_SETTING_ID,
        type: "ticketing",
        payload
      });
      state.audit.push({
        id: id("audit"),
        type: "ticketing_config_updated",
        settingId: saved.id,
        createdAt: saved.updatedAt
      });
    });
    res.json({ ok: true, ticketing: saved.payload });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/hfc-event-dates", async (req, res, next) => {
  try {
    requireAdmin(req);
    const apply = req.body?.apply === true;
    let result;
    const correct = (state) => {
      const ticketingSetting = (state.settings || []).find(
        (candidate) => candidate.id === TICKETING_SETTING_ID || candidate.type === "ticketing"
      );
      const specialPassSetting = (state.settings || []).find(
        (candidate) => candidate.id === SPECIAL_PASS_SETTING_ID || candidate.type === "special_pass"
      );
      const ticketingCorrection = hfcDateCorrection(ticketingConfig(state));
      const specialPassCorrection = hfcSpecialPassDateCorrection(specialPassConfigFromState(state));
      return { ticketingSetting, specialPassSetting, ticketingCorrection, specialPassCorrection };
    };

    if (!apply) {
      result = correct(await readState());
    } else {
      await updateState((state) => {
        result = correct(state);
        const now = new Date().toISOString();
        if (result.ticketingSetting && result.ticketingCorrection.changes.length) {
          upsertSetting(state, {
            id: result.ticketingSetting.id,
            type: "ticketing",
            payload: result.ticketingCorrection.ticketing
          });
          state.audit.push({ id: id("audit"), type: "hfc_event_dates_corrected", createdAt: now });
        }
        if (result.specialPassSetting && result.specialPassCorrection.changed) {
          upsertSetting(state, {
            id: result.specialPassSetting.id,
            type: "special_pass",
            payload: result.specialPassCorrection.specialPass
          });
          state.audit.push({ id: id("audit"), type: "hfc_special_pass_dates_corrected", createdAt: now });
        }
      });
    }

    res.json({
      ok: true,
      applied: apply,
      ticketingSettingFound: Boolean(result.ticketingSetting),
      ticketingChanges: result.ticketingCorrection.changes,
      specialPassSettingFound: Boolean(result.specialPassSetting),
      specialPassChanged: result.specialPassCorrection.changed
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/guests", async (req, res, next) => {
  try {
    requireAdmin(req);
    const name = requireString(req.body, "name", "Nombre");
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    const eventId = requireString(req.body, "eventId", "Evento");
    const ticketTypeId = requireString(req.body, "ticketTypeId", "Entrada");
    const quantity = Math.max(1, Math.min(20, Number(req.body.quantity || 1)));
    const rutInput = String(req.body.rut || "").trim();

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const error = new Error("El correo no tiene un formato valido");
      error.status = 400;
      throw error;
    }

    if (rutInput && !validateRut(rutInput)) {
      const error = new Error("El RUT del invitado no es valido");
      error.status = 400;
      throw error;
    }

    let result;
    await updateState((state) => {
      const event = findEvent(state, eventId);
      const ticketType = findTicketType(state, ticketTypeId);
      if (!event || !ticketType) {
        const error = new Error("Evento o entrada no disponible");
        error.status = 400;
        throw error;
      }

      if (!ticketAvailableForEvent(ticketType, event.id)) {
        const error = new Error("La entrada no esta disponible para este evento");
        error.status = 400;
        throw error;
      }

      const now = new Date().toISOString();
      let user = state.users.find((candidate) => candidate.email === email);
      if (!user) {
        user = {
          id: id("user"),
          name,
          email,
          rut: rutInput ? formatRut(rutInput) : null,
          phone: String(req.body.phone || "").trim(),
          club: "Invitado",
          vehicle: "",
          licensePlate: "",
          interests: [],
          passwordHash: "",
          source: "guest",
          emailVerified: true,
          verificationToken: null,
          createdAt: now,
          updatedAt: now
        };
        state.users.push(user);
      } else {
        user.name = name || user.name;
        user.rut = rutInput ? formatRut(rutInput) : user.rut;
        user.source = user.source || "guest";
        user.emailVerified = true;
        user.updatedAt = now;
      }

      const items = [
        {
          id: id("line"),
          eventId: event.id,
          eventName: event.name,
          ticketTypeId: ticketType.id,
          ticketTypeName: ticketType.name,
          entryType: "guest",
          entryTypeLabel: TICKET_ENTRY_TYPE_LABELS.guest,
          description: ticketType.description,
          salePhaseId: "guest",
          salePhaseName: "Invitado",
          salePhaseKind: "guest",
          quantity,
          unitPrice: 0,
          total: 0
        }
      ];
      const order = {
        id: id("guest_order"),
        userId: user.id,
        eventId: event.id,
        ticketTypeId: ticketType.id,
        salePhaseId: "guest",
        salePhaseName: "Invitado",
        salePhaseKind: "guest",
        items,
        quantity,
        unitPrice: 0,
        total: 0,
        status: "paid",
        source: "guest",
        paymentMode: "guest",
        invoiceStatus: "not_required",
        profileRequired: false,
        requiresPilotInfo: false,
        note: String(req.body.note || "").trim(),
        createdAt: now,
        updatedAt: now
      };
      const tickets = createTickets({ order, user, items });
      state.orders.push(order);
      state.tickets.push(...tickets);
      state.audit.push({
        id: id("audit"),
        type: "guest_tickets_created",
        orderId: order.id,
        userId: user.id,
        quantity,
        createdAt: now
      });
      result = { user, order, tickets, event, ticketType };
    });

    if (req.body.sendEmail !== false) {
      const state = await readState();
      await sendTicketEmail({
        user: result.user,
        order: result.order,
        event: result.event,
        ticketType: result.ticketType,
        tickets: result.tickets,
        invoice: null,
        template: findTemplate(state.emailTemplates, "ticket_after_enrollment"),
        baseUrl: baseUrl(req)
      });
      await updateState((state) => {
        logEmailResult(state, {
          type: "ticket_after_enrollment",
          templateId: "ticket_after_enrollment",
          to: result.user.email,
          userId: result.user.id,
          orderId: result.order.id,
          status: "sent"
        });
      });
    }

    res.status(201).json({
      ok: true,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: result.tickets.map((ticket) => publicTicket(ticket, req))
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/contacts/import", async (req, res, next) => {
  try {
    requireAdmin(req);
    const contacts = contactsFromCsv(req.body.csv || req.body.text || "", req.body.source || "csv");
    let imported = 0;
    await updateState((state) => {
      if (!state.contacts) state.contacts = [];
      for (const contact of contacts) {
        const existing = state.contacts.find(
          (candidate) =>
            normalizeEmail(candidate.email) === contact.email ||
            normalizeEmail(candidate.correctedEmail) === contact.email
        );
        if (existing) {
          Object.assign(existing, {
            ...contact,
            id: existing.id,
            createdAt: existing.createdAt,
            updatedAt: new Date().toISOString()
          });
        } else {
          state.contacts.push(contact);
        }
        imported += 1;
      }
      state.audit.push({
        id: id("audit"),
        type: "contacts_imported",
        count: imported,
        source: req.body.source || "csv",
        createdAt: new Date().toISOString()
      });
    });
    const state = await readState();
    res.json({ ok: true, imported, contacts: (state.contacts || []).map(publicContact) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/backoffice/contacts/:contactId/email", async (req, res, next) => {
  try {
    requireAdmin(req);
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    let contact;
    await updateState((state) => {
      contact = (state.contacts || []).find((candidate) => candidate.id === req.params.contactId);
      if (!contact) {
        const error = new Error("Contacto no encontrado");
        error.status = 404;
        throw error;
      }
      contact.correctedEmail = email;
      contact.emailSuggestion = emailSuggestion(email);
      contact.updatedAt = new Date().toISOString();
      state.audit.push({
        id: id("audit"),
        type: "contact_email_corrected",
        contactId: contact.id,
        email,
        createdAt: contact.updatedAt
      });
    });
    res.json({ ok: true, contact: publicContact(contact) });
  } catch (error) {
    next(error);
  }
});

app.patch("/api/backoffice/users/:userId/email", async (req, res, next) => {
  try {
    requireAdmin(req);
    const email = normalizeEmail(requireString(req.body, "email", "Correo"));
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      const error = new Error("El correo no tiene un formato valido");
      error.status = 400;
      throw error;
    }

    let user;
    await updateState((state) => {
      user = state.users.find((candidate) => candidate.id === req.params.userId);
      if (!user) {
        const error = new Error("Usuario no encontrado");
        error.status = 404;
        throw error;
      }
      const duplicate = state.users.find((candidate) => candidate.id !== user.id && candidate.email === email);
      if (duplicate) {
        const error = new Error("Ya existe otro enrolado con ese correo");
        error.status = 409;
        throw error;
      }
      user.previousEmail = user.email;
      user.email = email;
      user.emailVerified = false;
      user.verificationToken = id("verify");
      user.verificationSentAt = new Date().toISOString();
      user.updatedAt = user.verificationSentAt;
      state.audit.push({
        id: id("audit"),
        type: "user_email_corrected",
        userId: user.id,
        previousEmail: user.previousEmail,
        email,
        createdAt: user.updatedAt
      });
    });

    if (req.body.resend !== false) {
      const verificationUrl = `${baseUrl(req)}/api/auth/verify?token=${user.verificationToken}`;
      await sendVerificationEmail({ user, verificationUrl });
      await updateState((state) => {
        logEmailResult(state, {
          type: "verification_after_email_correction",
          to: user.email,
          userId: user.id,
          status: "sent"
        });
      });
    }

    const state = await readState();
    res.json({ ok: true, user: publicAdminUser(user, state) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/users/:userId/resend-verification", async (req, res, next) => {
  try {
    requireAdmin(req);
    let user;
    await updateState((state) => {
      user = state.users.find((candidate) => candidate.id === req.params.userId);
      if (!user) {
        const error = new Error("Usuario no encontrado");
        error.status = 404;
        throw error;
      }
      user.verificationToken = id("verify");
      user.verificationSentAt = new Date().toISOString();
      user.updatedAt = user.verificationSentAt;
    });
    const verificationUrl = `${baseUrl(req)}/api/auth/verify?token=${user.verificationToken}`;
    await sendVerificationEmail({ user, verificationUrl });
    await updateState((state) => {
      logEmailResult(state, {
        type: "resend_verification",
        to: user.email,
        userId: user.id,
        status: "sent"
      });
    });
    res.json({ ok: true, user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/email/send", async (req, res, next) => {
  try {
    requireAdmin(req);
    // Network I/O must not run while the PostgreSQL state transaction holds
    // the global write lock. Collect logs in a snapshot, send outside the
    // transaction, then append only the resulting audit records atomically.
    const campaignState = await readState();
    const previousLogCount = (campaignState.emailLogs || []).length;
    const results = await sendCampaignBatch({ req, state: campaignState, body: req.body });
    const campaignLogs = (campaignState.emailLogs || []).slice(previousLogCount);
    await updateState((state) => {
      const knownIds = new Set((state.emailLogs || []).map((entry) => entry.id));
      campaignLogs.forEach((entry) => {
        if (!knownIds.has(entry.id)) state.emailLogs.push(entry);
      });
    });
    res.json({
      ok: true,
      sent: results.filter((result) => result.ok).length,
      failed: results.filter((result) => !result.ok).length,
      results
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/reissue-demo-dtes", async (req, res, next) => {
  try {
    requireAdmin(req);
    const state = await readState();
    const candidates = state.orders
      .filter((order) => order.status === "paid")
      .filter((order) => {
        const invoice = state.invoices.find((candidate) => candidate.orderId === order.id);
        return invoiceLooksDemo(invoice);
      })
      .filter((order) => state.tickets.some((ticket) => ticket.orderId === order.id));

    const results = [];
    for (const order of candidates) {
      try {
        const result = await reissueOrderDte({
          orderId: order.id,
          req,
          resendEmail: req.body.resendEmail !== false,
          force: true,
          emailTo: req.body.emailTo || "",
          issueMissingDte: req.body.issueMissingDte === true
        });
        results.push({
          orderId: order.id,
          ok: true,
          skipped: result.skipped,
          folio: result.invoice?.folio || null,
          providerId: result.invoice?.providerId || null,
          pdfUrl: result.invoice?.pdfUrl || null,
          email: result.email
        });
      } catch (error) {
        results.push({ orderId: order.id, ok: false, message: error.message });
      }
    }

    res.json({
      ok: true,
      processed: results.length,
      issued: results.filter((result) => result.ok && !result.skipped).length,
      failed: results.filter((result) => !result.ok).length,
      results
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/expire-stale", async (req, res, next) => {
  try {
    requireAdmin(req);
    const { expiredOrders } = await readStateWithCheckoutMaintenance();
    res.json({ ok: true, expiredOrders });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/:orderId/reissue-dte", async (req, res, next) => {
  try {
    requireAdmin(req);
    const result = await reissueOrderDte({
      orderId: req.params.orderId,
      req,
      resendEmail: req.body.resendEmail !== false,
      force: Boolean(req.body.force),
      emailTo: req.body.emailTo || "",
      issueMissingDte: req.body.issueMissingDte === true
    });
    res.json({
      ok: true,
      skipped: result.skipped,
      reason: result.reason,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: result.tickets.map((ticket) => publicTicket(ticket, req)),
      invoice: result.invoice,
      email: result.email
    });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/:orderId/resend-enrollment", async (req, res, next) => {
  try {
    requireAdmin(req);
    const reopen = req.body?.reopen === true;
    let state = await readState();
    let order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    if (!order || order.status !== "paid" || (!order.profileRequired && !reopen)) {
      const error = new Error("Orden pendiente de enrolamiento no encontrada");
      error.status = 404;
      throw error;
    }

    if (reopen && !order.profileRequired) {
      const now = new Date().toISOString();
      await updateState((nextState) => {
        const freshOrder = nextState.orders.find((candidate) => candidate.id === req.params.orderId);
        if (!freshOrder || freshOrder.status !== "paid" || freshOrder.profileRequired) return;

        freshOrder.profileRequired = true;
        freshOrder.fulfillmentStatus = "profile_pending";
        freshOrder.enrollmentToken = null;
        freshOrder.enrollmentTokenCreatedAt = null;
        freshOrder.enrollmentTokenConsumedAt = null;
        freshOrder.enrollmentTokenStatus = "reopened";
        freshOrder.enrollmentEmailSentAt = null;
        freshOrder.enrollmentEmailStatus = "pending";
        freshOrder.enrollmentEmailError = null;
        freshOrder.enrollmentReopenedAt = now;
        freshOrder.enrollmentReopenReason = "backoffice_recovery";
        freshOrder.ticketEmailSentAt = null;
        freshOrder.updatedAt = now;
        nextState.audit.push({
          id: id("audit"),
          type: "enrollment_reopened",
          orderId: freshOrder.id,
          reason: "backoffice_recovery",
          createdAt: now
        });
      });
      state = await readState();
      order = state.orders.find((candidate) => candidate.id === req.params.orderId);
    }

    const result = await sendEnrollmentInvitationEmail({ orderId: order.id, req, force: true });
    res.json({ ok: result.ok, message: result.message, ...result });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/:orderId/complete-profile", async (req, res, next) => {
  try {
    requireAdmin(req);
    const result = await completeOrderProfileFromExistingData(req.params.orderId);
    res.json({
      ok: true,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: result.tickets.map((ticket) => publicTicket(ticket, req)),
      invoice: result.invoice
    });
  } catch (error) {
    next(error);
  }
});

app.put("/api/backoffice/email-templates/:templateId", async (req, res, next) => {
  try {
    requireAdmin(req);
    let template;
    await updateState((state) => {
      if (!state.emailTemplates) state.emailTemplates = [];
      template = normalizeTemplate({
        id: req.params.templateId,
        type: req.body.type || req.params.templateId,
        name: req.body.name,
        subject: req.body.subject,
        text: req.body.text,
        html: req.body.html
      });
      const index = state.emailTemplates.findIndex((candidate) => candidate.id === template.id);
      if (index >= 0) state.emailTemplates[index] = { ...state.emailTemplates[index], ...template };
      else state.emailTemplates.push(template);
      state.audit.push({
        id: id("audit"),
        type: "email_template_updated",
        templateId: template.id,
        createdAt: new Date().toISOString()
      });
    });
    res.json({ ok: true, template });
  } catch (error) {
    next(error);
  }
});

app.post("/api/backoffice/orders/:orderId/resend", async (req, res, next) => {
  try {
    requireAdmin(req);
    const result = await resendOrderEmail(req.params.orderId, { emailTo: req.body.emailTo || "" });
    res.json({
      ok: true,
      order: publicOrder(result.order),
      user: publicUser(result.user),
      tickets: result.tickets.map((ticket) => publicTicket(ticket, req))
    });
  } catch (error) {
    next(error);
  }
});

const photoSales = registerPhotoSales(app, {
  readState, updateState, requireCheckoutStorage, storageMode, createPreference,
  getPayment: (paymentId) => getPayment(paymentId, { activeOnly: true }),
  verifyMerchant: verifyMerchCollector,
  mercadoPagoReady() {
    const status = mercadoPagoRuntimeStatus();
    return status.merchAccessTokenConfigured && status.webhookSignatureConfigured && !status.sandbox;
  },
  async downloadOriginal(config, photo) {
    const hash = crypto.createHash("sha256").update("").digest("hex");
    const signed = signedR2Headers("GET", `originals-private/${photo.id}.jpg`, hash, config);
    try {
      const response = await fetch(signed.url, {
        headers: signed.headers, redirect: "error", signal: AbortSignal.timeout(12000)
      });
      if (!response.ok || photo.bytes > 4_000_000 ||
        Number(response.headers.get("content-length")) !== photo.bytes ||
        response.headers.get("content-encoding")) {
        await response.body?.cancel();
        return null;
      }
      return Buffer.from(await response.arrayBuffer());
    } catch {
      return null;
    }
  }
});

const merch = registerMerch(app, {
  getPool: () => storageMode() === "postgres" ? getPostgresPool() : null,
  createPreference,
  verifyMerchant: verifyMerchCollector,
  requireAdmin,
  paymentSetup(req, { forWebhook = false } = {}) {
    const collector = String(process.env.HFC_MERCH_MP_COLLECTOR_ID || "").trim();
    const status = mercadoPagoRuntimeStatus(req);
    const publicBase = String(process.env.PUBLIC_BASE_URL || "").trim();
    const ready = status.merchAccessTokenConfigured && status.webhookSignatureConfigured &&
      (forWebhook || (/^https:\/\/[^/\s]+\/?$/i.test(publicBase) && !status.sandbox));
    return ready && /^\d+$/.test(collector) ? collector : null;
  }
});

app.post(["/api/webhooks/mercadopago", "/api/webhooks/mercadopago/merch", "/api/webhooks/mercadopago/photos"], async (req, res, next) => {
  const merchOnly = req.path.endsWith("/merch");
  const photosOnly = req.path.endsWith("/photos");
  try {
    const signature = verifyWebhookSignature(req);
    if (!signature.valid || ((merchOnly || photosOnly) && !signature.checked)) {
      res.status(401).json({ ok: false, message: signature.reason || "Webhook no autorizado" });
      return;
    }

    const { topic, paymentId } = parseWebhookNotification(req);

    if (!paymentId || !String(topic).includes("payment")) {
      res.json({ ok: true, ignored: true });
      return;
    }

    const payment = await getPayment(paymentId, { activeOnly: merchOnly || photosOnly });
    if (photosOnly) {
      const matched = await photoSales.reconcile(payment);
      res.json({ ok: true, ignored: !matched });
      return;
    }
    if (!payment.external_reference) {
      res.json({ ok: true, ignored: true, reason: "missing_external_reference" });
      return;
    }

    if (await merch.reconcile(payment, req)) {
      res.json({ ok: true });
      return;
    }

    if (merchOnly) {
      res.json({ ok: true, ignored: true });
      return;
    }

    if (isRefundNotification(payment)) {
      await syncMercadoPagoRefund(payment);
      res.json({ ok: true });
      return;
    }
    const paymentData = paymentDataFromMercadoPago(payment);

    if (payment.status === "approved") {
      await completeOrderPayment(payment.external_reference, {
        ...paymentData,
        status: "approved"
      });
    } else {
      await updateOrderPaymentStatus(payment.external_reference, paymentData, { notify: true });
    }

    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

require("./lib/draw").registerDraw(app);
registerSaturdayRefunds(app, { readState, updateState, requireAdmin, baseUrl, getPayment, getPaymentRefunds, sendMail });

app.get("/compensacion", (req, res) => {
  res.set("Cache-Control", "private, no-store").set("Referrer-Policy", "no-referrer");
  res.sendFile(path.join(process.cwd(), "public", "compensacion.html"));
});

const pageRoutes = {
  "/fotos": "fotos.html",
  "/tienda": "merch.html",
  "/backoffice-hfc/merch": "merch-admin.html",
  "/ticketera": "ticketera.html",
  "/pases-especiales": "pases-especiales.html",
  "/bases-sorteo": "bases-sorteo.html",
  "/bases-sorteo-honda": "bases-sorteo-honda.html",
  "/sorteo": "sorteo.html",
  "/carrito": "carrito.html",
  "/mi-pit-lane": "mi-pit-lane.html",
  "/mis-compras": "mis-compras.html",
  "/terminos-datos-personales": "terminos-datos-personales.html",
  "/validar": "validar.html",
  "/validar-pase": "validar-pase.html",
  "/enrolamiento": "enrolamiento.html",
  "/backoffice-hfc": "backoffice.html"
};

for (const [route, file] of Object.entries(pageRoutes)) {
  app.get(route, (req, res) => {
    res.sendFile(path.join(process.cwd(), "public", file));
  });
}

app.get("*", (req, res) => {
  res.sendFile(path.join(process.cwd(), "public", "index.html"));
});

app.use((error, req, res, next) => {
  if ((error.status || 500) >= 500 && error.code !== "online_sales_temporarily_paused") console.error(error);
  res.status(error.status || 500).json({
    ok: false,
    message: error.message || "Error interno"
  });
});

if (require.main === module) {
  app.listen(port, () => {
    console.log(`Honda Fest Chile listo en http://localhost:${port}`);
  });
}

module.exports = app;
