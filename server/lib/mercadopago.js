const crypto = require("crypto");

const MERCADOPAGO_API_BASE = "https://api.mercadopago.com";

function cleanEnv(name) {
  const value = String(process.env[name] || "").trim();
  return value === "\"\"" || value === "''" ? "" : value;
}

function envFlag(name) {
  return /^(1|true|yes|si|sí)$/i.test(cleanEnv(name));
}

function mercadoPagoApiAccessToken() {
  return cleanEnv("MERCADOPAGO_ACCESS_TOKEN");
}

function mercadoPagoCheckoutProAccessToken() {
  return cleanEnv("MERCADOPAGO_CHECKOUTPRO_ACCESS_TOKEN") || mercadoPagoApiAccessToken();
}

function mercadoPagoApiConfigured() {
  return Boolean(cleanEnv("MERCADOPAGO_ACCESS_TOKEN"));
}

function mercadoPagoCheckoutProConfigured() {
  return Boolean(mercadoPagoCheckoutProAccessToken());
}

function mercadoPagoConfigured() {
  return mercadoPagoApiConfigured() || mercadoPagoCheckoutProConfigured();
}

function mercadoPagoPublicKey() {
  return cleanEnv("MERCADOPAGO_PUBLIC_KEY");
}

function mercadoPagoCheckoutProPublicKey() {
  return cleanEnv("MERCADOPAGO_CHECKOUTPRO_PUBLIC_KEY");
}

function mercadoPagoCheckoutProPrimary() {
  return mercadoPagoCheckoutProConfigured() && envFlag("MERCADOPAGO_CHECKOUTPRO_PRIMARY");
}

function mercadoPagoInternalCheckoutEnabled() {
  if (mercadoPagoCheckoutProPrimary()) return false;
  if (!mercadoPagoApiConfigured() || !mercadoPagoPublicKey()) return false;
  if (/^(0|false|no)$/i.test(cleanEnv("MERCADOPAGO_INTERNAL_CHECKOUT"))) return false;
  return true;
}

function mercadoPagoWebhookSignatureConfigured() {
  return Boolean(cleanEnv("MERCADOPAGO_WEBHOOK_SECRET"));
}

function getBaseUrl(req) {
  if (process.env.PUBLIC_BASE_URL) {
    return process.env.PUBLIC_BASE_URL.replace(/\/$/, "");
  }

  return `${req.protocol}://${req.get("host")}`;
}

async function verifyMerchCollector(collector) {
  const token = mercadoPagoApiAccessToken();
  if (!/^APP_USR-/i.test(token)) return false;
  try {
    const response = await fetch(`${MERCADOPAGO_API_BASE}/users/me`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000)
    });
    return response.ok && String((await response.json()).id) === collector;
  } catch {
    return false;
  }
}

async function createPreference({ req, order, user, event, ticketType }) {
  const activeOnly = order.kind === "merch" || order.kind === "photo";
  const accessToken = activeOnly ? mercadoPagoApiAccessToken() : mercadoPagoCheckoutProAccessToken();
  if (!accessToken) {
    return {
      mode: "demo",
      checkoutUrl: `/?checkout=demo&order=${order.id}`,
      preferenceId: null
    };
  }

  const baseUrl = getBaseUrl(req);
  const notificationUrl =
    cleanEnv("MERCADOPAGO_NOTIFICATION_URL") || `${baseUrl}/api/webhooks/mercadopago`;
  const items = order.items?.length
    ? order.items.map((item) => ({
        id: item.passLevelId || item.ticketTypeId || item.id,
        title: order.kind === "merch" ? item.productName : `${item.productName || item.ticketTypeName} - ${item.eventName}`,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unitPrice,
        currency_id: "CLP"
      }))
    : [
        {
          id: ticketType.id,
          title: `${ticketType.name} - ${event.name}`,
          description: ticketType.description,
          quantity: order.quantity,
          unit_price: ticketType.price,
          currency_id: "CLP"
        }
      ];

  const returnPath = String(order.returnPath || "/carrito").startsWith("/") ? order.returnPath : "/carrito";
  const body = {
    items,
    payer: {
      name: user.name,
      email: user.email
    },
    external_reference: order.id,
    back_urls: {
      success: `${baseUrl}${returnPath}?payment=success&order=${order.id}`,
      failure: `${baseUrl}${returnPath}?payment=failure&order=${order.id}`,
      pending: `${baseUrl}${returnPath}?payment=pending&order=${order.id}`
    },
    notification_url: notificationUrl,
    auto_return: "approved",
    metadata: {
      event_id: event?.id || order.items?.[0]?.eventId,
      ticket_type_id: ticketType?.id || order.items?.[0]?.ticketTypeId,
      product_kind: order.kind || "ticket",
      pass_level_id: order.passLevelId || undefined,
      user_id: user.id
    }
  };

  if (cleanEnv("MERCADOPAGO_STATEMENT_DESCRIPTOR")) {
    body.statement_descriptor = cleanEnv("MERCADOPAGO_STATEMENT_DESCRIPTOR");
  }

  if (cleanEnv("MERCADOPAGO_BINARY_MODE")) {
    body.binary_mode = envFlag("MERCADOPAGO_BINARY_MODE");
  }

  if (order.kind === "photo") body.notification_url = `${baseUrl}/api/webhooks/mercadopago/photos`;
  if (order.kind === "merch") {
    body.binary_mode = true;
    body.notification_url = baseUrl + "/api/webhooks/mercadopago/merch";
    body.expires = true;
    body.expiration_date_from = order.checkoutStartsAt;
    body.expiration_date_to = order.checkoutExpiresAt;
  }

  const response = await fetch(`${MERCADOPAGO_API_BASE}/checkout/preferences`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(body),
    ...(activeOnly ? { signal: AbortSignal.timeout(10000) } : {})
  });

  const payload = await response.json();
  if (!response.ok) {
    const detail = payload?.message || payload?.error || "No se pudo crear la preferencia";
    throw new Error(`Mercado Pago: ${detail}`);
  }

  return {
    mode: "mercadopago",
    checkoutUrl: envFlag("MERCADOPAGO_USE_SANDBOX")
      ? payload.sandbox_init_point || payload.init_point
      : payload.init_point || payload.sandbox_init_point,
    preferenceId: payload.id
  };
}

async function readPaymentResource(paymentId, suffix, { activeOnly = false } = {}) {
  const accessToken = activeOnly ? mercadoPagoApiAccessToken() : mercadoPagoCheckoutProPrimary()
    ? mercadoPagoCheckoutProAccessToken()
    : mercadoPagoApiAccessToken() || mercadoPagoCheckoutProAccessToken();
  if (!accessToken) {
    throw new Error("Mercado Pago no esta configurado");
  }

  const response = await fetch(`${MERCADOPAGO_API_BASE}/v1/payments/${encodeURIComponent(paymentId)}${suffix}`, {
    headers: {
      Authorization: `Bearer ${accessToken}`
    }
  });

  const payload = await response.json();
  if (!response.ok) {
    const detail = payload?.message || payload?.error || "No se pudo consultar el pago";
    throw new Error(`Mercado Pago: ${detail}`);
  }

  return payload;
}

const getPayment = (paymentId, options) => readPaymentResource(paymentId, "", options);
const getPaymentRefunds = (paymentId) => readPaymentResource(paymentId, "/refunds");

function definedObject(value) {
  if (Array.isArray(value)) {
    return value.map(definedObject).filter((item) => item !== undefined);
  }

  if (!value || typeof value !== "object") {
    return value === undefined || value === "" ? undefined : value;
  }

  const entries = Object.entries(value)
    .map(([key, item]) => [key, definedObject(item)])
    .filter(([, item]) => item !== undefined);

  return entries.length ? Object.fromEntries(entries) : undefined;
}

function paymentNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

async function createCardPayment({ req, order, user, formData = {}, idempotencyKey }) {
  const accessToken = mercadoPagoApiAccessToken();
  if (!accessToken) {
    throw new Error("Mercado Pago no esta configurado");
  }

  const token = cleanValue(formData.token);
  const paymentMethodId = cleanValue(formData.payment_method_id || formData.paymentMethodId);
  const installments = paymentNumber(formData.installments, 1);
  const payer = formData.payer || {};
  const identification = payer.identification || {};

  if (!token || !paymentMethodId) {
    const error = new Error("Faltan datos seguros de Mercado Pago para procesar el pago");
    error.status = 400;
    throw error;
  }

  const baseUrl = getBaseUrl(req);
  const notificationUrl =
    cleanEnv("MERCADOPAGO_NOTIFICATION_URL") || `${baseUrl}/api/webhooks/mercadopago`;
  const externalReference = order.id;
  const body = definedObject({
    token,
    transaction_amount: paymentNumber(order.total),
    installments,
    payment_method_id: paymentMethodId,
    issuer_id: cleanValue(formData.issuer_id || formData.issuerId),
    description: `${order.kind === "special_pass" ? "Pase HFC 2026" : "Honda Fest Chile"} - orden ${order.id}`,
    external_reference: externalReference,
    notification_url: notificationUrl,
    binary_mode: cleanEnv("MERCADOPAGO_BINARY_MODE") ? envFlag("MERCADOPAGO_BINARY_MODE") : undefined,
    statement_descriptor: cleanEnv("MERCADOPAGO_STATEMENT_DESCRIPTOR"),
    payer: {
      email: cleanValue(payer.email || formData.cardholderEmail || user.email),
      identification: {
        type: cleanValue(identification.type || formData.identificationType),
        number: cleanValue(identification.number || formData.identificationNumber)
      }
    },
    metadata: {
      order_id: order.id,
      user_id: user.id,
      source: "hfc_internal_checkout"
    },
    additional_info: {
      items: (order.items || []).map((item) => ({
        id: item.passLevelId || item.ticketTypeId || item.id,
        title: `${item.productName || item.ticketTypeName} - ${item.eventName}`,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unitPrice
      }))
    }
  });

  const response = await fetch(`${MERCADOPAGO_API_BASE}/v1/payments`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
      "X-Idempotency-Key":
        cleanValue(idempotencyKey) ||
        crypto.createHash("sha256").update(`${order.id}:${token}`).digest("hex")
    },
    body: JSON.stringify(body)
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const detail =
      payload?.message ||
      payload?.error ||
      payload?.cause?.[0]?.description ||
      "No se pudo crear el pago";
    const error = new Error(`Mercado Pago: ${detail}`);
    error.status = response.status >= 400 && response.status < 500 ? 400 : 502;
    error.payload = payload;
    throw error;
  }

  return payload;
}

function cleanValue(value) {
  return String(value || "").trim();
}

function parseSignatureHeader(value = "") {
  return String(value)
    .split(",")
    .map((part) => part.trim().split("="))
    .reduce((parts, [key, ...valueParts]) => {
      if (key && valueParts.length) {
        parts[key.trim()] = valueParts.join("=").trim();
      }
      return parts;
    }, {});
}

function safeHexCompare(a, b) {
  const first = Buffer.from(String(a || "").toLowerCase(), "hex");
  const second = Buffer.from(String(b || "").toLowerCase(), "hex");
  return first.length === second.length && crypto.timingSafeEqual(first, second);
}

function extractPaymentId(req) {
  const directId =
    req.query?.["data.id"] ||
    req.query?.id ||
    req.body?.data?.id ||
    req.body?.id ||
    "";

  if (directId) return String(directId);

  const resource = String(req.body?.resource || req.query?.resource || "");
  const match = resource.match(/\/payments\/([^/?#]+)/i);
  return match ? match[1] : "";
}

function parseWebhookNotification(req) {
  const topic =
    req.query?.type ||
    req.query?.topic ||
    req.body?.type ||
    req.body?.topic ||
    "";

  return {
    topic: String(topic),
    paymentId: extractPaymentId(req)
  };
}

function verifyWebhookSignature(req) {
  const secret = cleanEnv("MERCADOPAGO_WEBHOOK_SECRET");
  if (!secret) {
    return { checked: false, valid: true };
  }

  const signature = parseSignatureHeader(req.get("x-signature"));
  const requestId = String(req.get("x-request-id") || "");
  const dataId = extractPaymentId(req);

  if (!signature.ts || !signature.v1 || !requestId || !dataId) {
    return {
      checked: true,
      valid: false,
      reason: "Firma Mercado Pago incompleta"
    };
  }

  const manifest = `id:${dataId};request-id:${requestId};ts:${signature.ts};`;
  const expected = crypto.createHmac("sha256", secret).update(manifest).digest("hex");

  return {
    checked: true,
    valid: safeHexCompare(expected, signature.v1),
    reason: "Firma Mercado Pago invalida"
  };
}

function mercadoPagoRuntimeStatus(req) {
  const configured = mercadoPagoConfigured();
  const checkoutProPrimary = mercadoPagoCheckoutProPrimary();
  const baseUrl = req ? getBaseUrl(req) : cleanEnv("PUBLIC_BASE_URL");
  const notificationUrl =
    cleanEnv("MERCADOPAGO_NOTIFICATION_URL") ||
    (baseUrl ? `${String(baseUrl).replace(/\/$/, "")}/api/webhooks/mercadopago` : "");

  return {
    configured,
    merchAccessTokenConfigured: mercadoPagoApiConfigured(),
    mode: configured ? (mercadoPagoInternalCheckoutEnabled() ? "mercadopago_api" : "mercadopago") : "demo",
    publicKeyConfigured: Boolean(mercadoPagoPublicKey()),
    checkoutProConfigured: mercadoPagoCheckoutProConfigured(),
    checkoutProPublicKeyConfigured: Boolean(mercadoPagoCheckoutProPublicKey()),
    checkoutProPrimary,
    internalCheckoutConfigured: mercadoPagoInternalCheckoutEnabled(),
    webhookSignatureConfigured: mercadoPagoWebhookSignatureConfigured(),
    notificationUrlConfigured: Boolean(notificationUrl),
    notificationUrlLooksPublic:
      Boolean(notificationUrl) && /^https:\/\//i.test(notificationUrl) && !/localhost|127\.0\.0\.1/i.test(notificationUrl),
    sandbox: envFlag("MERCADOPAGO_USE_SANDBOX")
  };
}

module.exports = {
  createCardPayment,
  createPreference,
  getPayment,
  getPaymentRefunds,
  mercadoPagoConfigured,
  mercadoPagoInternalCheckoutEnabled,
  mercadoPagoPublicKey,
  mercadoPagoRuntimeStatus,
  mercadoPagoWebhookSignatureConfigured,
  parseWebhookNotification,
  verifyWebhookSignature,
  verifyMerchCollector
};
