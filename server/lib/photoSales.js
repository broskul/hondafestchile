const crypto = require("node:crypto");
const catalogue = require("../config/photos-huachalalume.json");

const price = 1000;
const photos = new Map(catalogue.map(([id, width, height, sha256, bytes]) => [id, { id, width, height, sha256, bytes }]));
const type = "photo_checkout";
const orderPattern = /^photo_[a-f0-9]{32}$/;
const tokenPattern = /^[a-f0-9]{64}$/;
const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");
const environment = (name) => String(process.env[name] || "").trim();

function configuration() {
  const bucket = environment("PHOTO_SALE_R2_BUCKET");
  const endpoint = environment("PHOTO_SALE_R2_ENDPOINT");
  const accessKeyId = environment("PHOTO_SALE_R2_ACCESS_KEY_ID");
  const secret = environment("PHOTO_SALE_R2_SECRET_ACCESS_KEY");
  const collector = environment("PHOTO_SALE_MP_COLLECTOR_ID");
  const publicBuckets = ["hondafestchile", ...["cloudflare_s3_bucket", "CLOUDFLARE_R2_BUCKET", "R2_BUCKET_NAME"].map(environment)];
  const r2 = /^https:\/\/[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/i.test(endpoint) &&
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) && !publicBuckets.includes(bucket) &&
    accessKeyId && secret ? { endpoint, bucket, accessKeyId, secret } : null;
  const previews = environment("PHOTO_SALE_PREVIEWS_BASE_URL").replace(/\/$/, "") ||
    "https://pub-a4778145aed5476ca3ad2d9e9ca35aa3.r2.dev/hfc-web/photos/huachalalume-2026/previews";
  const base = /^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9_-]+)*$/i.test(previews) ? previews : "";
  // Viewing the public album does not require (or imply) checkout approval.
  const enabled = environment("PHOTO_SALE_ENABLED") === "true" &&
    environment("PHOTO_SALE_VERIFIED") === "huachalalume-2026" && bucket === "hondafestchile-photo-originals";
  return { r2, previews: base, collector, enabled };
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function isPhotoOrder(id) {
  return orderPattern.test(id || "");
}

function findOrder(state, id) {
  return state.settings.find((row) => row.id === id && row.type === type);
}

function privateOrder(state, req) {
  const token = req.get("x-photo-access") || "";
  const order = isPhotoOrder(req.params.orderId) && tokenPattern.test(token) && findOrder(state, req.params.orderId);
  if (!order?.tokenHash || !tokenPattern.test(order.tokenHash) ||
    !crypto.timingSafeEqual(Buffer.from(sha(token), "hex"), Buffer.from(order.tokenHash, "hex"))) {
    fail(404, "No encontramos esta compra.");
  }
  return order;
}

function receipt(order) {
  return { id: order.id, total: order.total, status: order.status, photos: order.photoIds };
}

function assertPayment(order, payment) {
  if (!/^\d+$/.test(String(payment?.id || "")) || payment.external_reference !== order.id ||
    payment.live_mode !== true || payment.currency_id !== "CLP" ||
    Number(payment.transaction_amount) !== order.total || String(payment.collector_id) !== order.collector) {
    fail(409, "Mercado Pago no confirmó esta compra.");
  }
}

function applyPayment(order, payment) {
  assertPayment(order, payment);
  const id = String(payment.id);
  if (order.paymentId && order.paymentId !== id) return;
  if (order.status === "revoked") return;
  if (["refunded", "charged_back"].includes(payment.status) || Number(payment.transaction_amount_refunded || 0) > 0) {
    order.paymentId = id;
    order.status = "revoked";
  } else if (payment.status === "approved" && (!payment.status_detail || payment.status_detail === "accredited")) {
    order.paymentId = id;
    order.status = "paid";
    order.paidAt ||= payment.date_approved || new Date().toISOString();
  }
}

function registerPhotoSales(app, deps) {
  const { readState, updateState, requireCheckoutStorage, storageMode, createPreference, getPayment,
    mercadoPagoReady, verifyMerchant, downloadOriginal, getConfig = configuration } = deps;
  const salesOpen = (config) => Boolean(config.enabled && config.previews && config.r2 && /^\d+$/.test(config.collector) &&
    /^https:\/\/[a-z0-9.-]+\/?$/i.test(environment("PUBLIC_BASE_URL")) && storageMode() === "postgres" && mercadoPagoReady());
  const route = (work) => async (req, res, next) => {
    res.set("Cache-Control", "private, no-store").set("Referrer-Policy", "no-referrer");
    try { await work(req, res); } catch (e) { next(e); }
  };

  async function reconcile(payment) {
    if (!isPhotoOrder(payment.external_reference)) return false;
    await updateState((state) => {
      const order = findOrder(state, payment.external_reference);
      if (order) applyPayment(order, payment);
    });
    return true;
  }

  app.get("/api/photos/catalog", route(async (req, res) => {
    const config = getConfig();
    res.json({ enabled: salesOpen(config), price, photos: config.previews ? [...photos.values()].map(({ id, width, height }) =>
      ({ id, width, height, preview: `${config.previews}/${id}.jpg` })) : [] });
  }));

  app.post("/api/photos/orders", route(async (req, res) => {
    const config = getConfig();
    if (!salesOpen(config)) fail(503, "La venta de fotos todavía no está disponible.");
    await requireCheckoutStorage();
    const ids = req.body?.photoIds;
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!Array.isArray(ids) || ids.length < 1 || ids.length > 20 ||
      new Set(ids).size !== ids.length || !ids.every((id) => photos.has(id))) fail(400, "Elige entre 1 y 20 fotos del álbum.");
    if (email.length > 254 || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(email)) fail(400, "Ingresa un correo válido.");
    if (!await verifyMerchant(config.collector)) fail(503, "No pudimos verificar la cuenta de cobro.");
    const token = crypto.randomBytes(32).toString("hex");
    const order = {
      id: "photo_" + crypto.randomBytes(16).toString("hex"), type, status: "created", tokenHash: sha(token),
      photoIds: ids, total: ids.length * price, collector: config.collector, createdAt: new Date().toISOString()
    };
    await updateState((state) => state.settings.push(order));
    const preference = await createPreference({
      req, user: { id: order.id, name: "Comprador Honda Fest", email },
      order: {
        id: order.id, kind: "photo", returnPath: "/fotos",
        items: ids.map((id) => ({ id, productName: "Foto original", eventName: "Huachalalume 2026",
          description: id, unitPrice: price, quantity: 1 }))
      }
    }).catch(() => fail(502, "No pudimos iniciar Mercado Pago."));
    const checkout = new URL(preference.checkoutUrl || "https://invalid.example");
    if (preference.mode !== "mercadopago" || checkout.protocol !== "https:" ||
      !/^(www\.)?mercadopago\.(cl|com)$/.test(checkout.hostname)) fail(502, "No pudimos iniciar Mercado Pago.");
    res.status(201).json({ order: receipt(order), token, checkoutUrl: checkout.toString() });
  }));

  app.get("/api/photos/orders/:orderId", route(async (req, res) => {
    res.json({ order: receipt(privateOrder(await readState(), req)) });
  }));

  app.post("/api/photos/orders/:orderId/sync", route(async (req, res) => {
    const order = privateOrder(await readState(), req);
    const id = String(req.body?.paymentId || "");
    if (!/^\d{1,24}$/.test(id)) fail(400, "No se encontró el comprobante del pago.");
    if (order.paymentId && id !== order.paymentId) fail(409, "Este pago no corresponde a tu compra.");
    const payment = await getPayment(id);
    assertPayment(order, payment);
    await reconcile(payment);
    res.json({ order: receipt(privateOrder(await readState(), req)) });
  }));

  app.get("/api/photos/orders/:orderId/download/:photoId", route(async (req, res) => {
    const order = privateOrder(await readState(), req);
    const photo = photos.get(req.params.photoId);
    if (!photo || !order.photoIds.includes(photo.id)) fail(404, "Esta foto no está en tu compra.");
    if (order.status !== "paid" || !order.paymentId) fail(403, "Tu compra todavía no permite descargas.");
    const payment = await getPayment(order.paymentId);
    assertPayment(order, payment);
    if (String(payment.id) !== order.paymentId || payment.status !== "approved" ||
      (payment.status_detail && payment.status_detail !== "accredited") || Number(payment.transaction_amount_refunded || 0) > 0) {
      await reconcile(payment);
      fail(403, "No pudimos confirmar el acceso a esta descarga.");
    }
    const config = getConfig();
    if (!config.r2) fail(503, "La descarga todavía no está disponible.");
    const bytes = await downloadOriginal(config.r2, photo);
    if (bytes?.length !== photo.bytes || sha(bytes) !== photo.sha256 ||
      bytes[0] !== 0xff || bytes[1] !== 0xd8) fail(502, "No pudimos verificar el archivo original.");
    res.set("X-Content-Type-Options", "nosniff").attachment(`${photo.id}.jpg`).type("image/jpeg").send(bytes);
  }));

  return { reconcile };
}

module.exports = { registerPhotoSales };
