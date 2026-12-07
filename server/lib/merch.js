const PRODUCTS = "public.hfc_merch_products";
const ORDERS = "public.hfc_merch_orders";
const SETTINGS = "public.hfc_merch_settings";
const productFields = "sku, name, category, variant, description, price, stock, published, photo is not null as has_photo, updated_at::text";
const orderFields = "id, customer, items, shipping, total, status, tracking, payment_id, payment_note, created_at";
const nextStatus = { paid: "packing", packing: "shipped", shipped: "delivered" };
const orderStatuses = new Set(["pending", "expired", "review", "paid", "packing", "shipped", "delivered", "refunded"]);
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const skuPattern = /^[A-Z0-9][A-Z0-9._-]{0,39}$/;

function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

function field(value, length, required = true) {
  const result = typeof value === "string" ? value.trim() : "";
  requireValue((!required || result) && result.length <= length, "Completa los campos con valores válidos.");
  return result;
}

function integer(value, min, max) {
  requireValue(Number.isInteger(value) && value >= min && value <= max, "Ingresa un número válido.");
  return value;
}

function image(value) {
  const match = typeof value === "string" && /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  requireValue(match && match[2].length % 4 === 0, "Sube una foto JPG, PNG o WebP.");
  const [, type, encoded] = match;
  const bytes = Buffer.from(encoded, "base64");
  const png = bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  const jpeg = bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  requireValue(bytes.length <= 650000 && { "image/jpeg": jpeg, "image/png": png, "image/webp": webp }[type],
    "La foto debe ser válida y pesar hasta 650 KB.");
  return [type, bytes];
}

function carts(items) {
  requireValue(Array.isArray(items) && items.length > 0 && items.length <= 20, "Revisa tu carrito.");
  const totals = new Map();
  for (const item of items) {
    requireValue(typeof item?.sku === "string" && skuPattern.test(item.sku), "Producto inválido.");
    totals.set(item.sku, integer((totals.get(item.sku) || 0) + integer(item.quantity, 1, 10), 1, 10));
  }
  return totals;
}

function customer(body) {
  const result = {
    name: field(body?.name, 100),
    email: field(body?.email, 150).toLowerCase(),
    phone: field(body?.phone, 24),
    address: field(body?.address, 180),
    district: field(body?.district, 80),
    region: field(body?.region, 80)
  };
  requireValue(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email), "Correo inválido.");
  requireValue(/^\+?[\d ()-]{8,24}$/.test(result.phone) && result.phone.replace(/\D/g, "").length >= 8,
    "Teléfono inválido.");
  return result;
}

function registerMerch(app, { getPool, createPreference, paymentSetup, verifyMerchant, requireAdmin }) {
  function database() {
    const pool = getPool();
    requireValue(pool, "La tienda aún no está habilitada.", 503);
    return pool;
  }

  async function transaction(run) {
    const client = await database().connect();
    try {
      await client.query("begin");
      const value = await run(client);
      await client.query("commit");
      return value;
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  function route(method, path, handler, admin = false) {
    app[method](path, async (req, res, next) => {
      try {
        res.set("Cache-Control", "no-store");
        if (admin) requireAdmin(req);
        await handler(req, res);
      } catch (error) {
        if (error.code === "42P01") return res.status(503).json({ message: "La tienda aún no está habilitada." });
        if (error.code === "23505") return res.status(409).json({ message: "El SKU ya existe." });
        if (error.status) return res.status(error.status).json({ message: error.message });
        next(error);
      }
    });
  }

  async function adjustStock(client, changes) {
    for (const sku of [...changes.keys()].sort()) {
      const amount = changes.get(sku);
      await client.query(`update ${PRODUCTS} set stock = stock + $2 where sku = $1`, [sku, amount]);
    }
  }

  async function expireHolds() {
    const db = database();
    const due = await db.query(`select 1 from ${ORDERS} where status = 'pending' and hold_until <= now() limit 1`);
    if (!due.rowCount) return;
    await transaction(async (client) => {
      const { rows } = await client.query(`
        update ${ORDERS} set status = 'expired'
        where id in (
          select id from ${ORDERS} where status = 'pending' and hold_until <= now()
          order by hold_until, id limit 50 for update skip locked
        ) returning items
      `);
      const stock = new Map();
      for (const order of rows) {
        for (const item of order.items) stock.set(item.sku, (stock.get(item.sku) || 0) + item.quantity);
      }
      await adjustStock(client, stock);
    });
  }

  route("get", "/api/merch/catalog", async (req, res) => {
    await expireHolds();
    const db = database();
    const [products, settings] = await Promise.all([
      db.query(`select ${productFields} from ${PRODUCTS} where published order by category, name, variant, sku`),
      db.query(`select shipping_price, sales_open from ${SETTINGS} where id = 1`)
    ]);
    const config = settings.rows[0];
    const ready = paymentSetup(req);
    res.json({
      products: products.rows,
      shipping: config.shipping_price,
      salesOpen: config.sales_open && config.shipping_price !== null && Boolean(ready)
    });
  });

  route("get", "/api/merch/photos/:sku", async (req, res) => {
    const { rows } = await database().query(
      `select photo, photo_type from ${PRODUCTS} where sku = $1 and published and photo is not null`,
      [req.params.sku]
    );
    if (!rows.length) return res.sendStatus(404);
    res.set("X-Content-Type-Options", "nosniff").type(rows[0].photo_type).send(rows[0].photo);
  });

  route("post", "/api/merch/orders", async (req, res) => {
    const { id, items, acceptedDelivery } = req.body || {};
    requireValue(typeof id === "string" && uuid.test(id), "Identificador de compra inválido.");
    requireValue(acceptedDelivery === true, "Confirma la política de entrega.");
    const buyer = customer(req.body.customer);
    const quantities = carts(items);
    const merchant = paymentSetup(req);
    requireValue(merchant && await verifyMerchant(merchant), "El pago todavía no está disponible.", 503);
    await expireHolds();
    const checkoutUrl = await transaction(async (client) => {
      const { rows: [config] } = await client.query(`select * from ${SETTINGS} where id = 1 for share`);
      requireValue(config.sales_open && config.shipping_price !== null, "La tienda aún no recibe pedidos.", 409);
      // Serialize retries for this cart before reserving stock or opening a preference.
      await client.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [id]);
      const { rows: [previous] } = await client.query(`select checkout_url, status, hold_until, customer, items from ${ORDERS} where id = $1`, [id]);
      if (previous) {
        requireValue(previous.status === "pending" && new Date(previous.hold_until).getTime() > Date.now() + 20 * 60000,
          "Esta orden ya no admite pagos. Revisa su estado.", 409);
        requireValue(Object.keys(buyer).every((key) => previous.customer[key] === buyer[key]) &&
          previous.items.length === quantities.size &&
          previous.items.every((item) => quantities.get(item.sku) === item.quantity),
        "Ya existe una orden para este intento. Revisa su estado antes de cambiar los datos.", 409);
        return previous.checkout_url;
      }
      const { rows } = await client.query(`
        select sku, name, variant, price, stock, published from ${PRODUCTS}
        where sku = any($1::text[]) order by sku collate "C" for update
      `, [[...quantities.keys()]]);
      requireValue(rows.length === quantities.size && rows.every((row) =>
        row.published && row.stock >= quantities.get(row.sku)), "Cambió el stock. Revisa tu carrito.", 409);
      const lines = rows.map((row) => ({
        sku: row.sku, name: row.name, variant: row.variant, price: row.price, quantity: quantities.get(row.sku)
      }));
      const shipping = config.shipping_price;
      const total = lines.reduce((sum, item) => sum + item.price * item.quantity, shipping);
      requireValue(total <= 10000000, "El pedido supera el monto máximo permitido.");
      const now = Date.now();
      const holdUntil = new Date(now + 45 * 60000).toISOString();
      await adjustStock(client, new Map([...quantities].map(([sku, qty]) => [sku, -qty])));
      const paymentItems = lines.map((line) => ({
        id: line.sku, productName: [line.name, line.variant].filter(Boolean).join(" · "),
        quantity: line.quantity, unitPrice: line.price
      }));
      if (shipping) paymentItems.push({ id: "shipping", productName: "Despacho Blue Express", quantity: 1, unitPrice: shipping });
      let preference;
      try {
        preference = await createPreference({ req, user: buyer, order: {
          id: `merch_${id}`, kind: "merch", returnPath: "/tienda", items: paymentItems,
          checkoutStartsAt: new Date(now - 60000).toISOString(),
          checkoutExpiresAt: new Date(now + 25 * 60000).toISOString()
        } });
      } catch {
        requireValue(false, "Mercado Pago no respondió. Puedes reintentar.", 502);
      }
      requireValue(preference.mode === "mercadopago" && /^https:\/\//i.test(preference.checkoutUrl || ""),
        "No se pudo iniciar el pago.", 502);
      await client.query(`
        insert into ${ORDERS} (id, customer, items, shipping, total, checkout_url, hold_until)
        values ($1, $2, $3, $4, $5, $6, $7)
      `, [id, buyer, JSON.stringify(lines), shipping, total, preference.checkoutUrl, holdUntil]);
      return preference.checkoutUrl;
    });
    res.status(201).json({ checkoutUrl });
  });

  route("get", "/api/merch/orders/:id", async (req, res) => {
    requireValue(uuid.test(req.params.id), "Pedido no encontrado.", 404);
    const { rows: [order] } = await database().query(`
      select id, total, tracking,
        case when status = 'pending' and hold_until > now() + interval '20 minutes' then checkout_url end as retry_checkout,
        case when status = 'pending' and hold_until <= now() then 'expired' else status end as status
      from ${ORDERS} where id = $1
    `, [req.params.id]);
    requireValue(order, "Pedido no encontrado.", 404);
    res.json({ order });
  });

  route("get", "/api/backoffice/merch", async (req, res) => {
    await expireHolds();
    const db = database();
    const page = integer(Number(req.query.page ?? 1), 1, 100000);
    const status = req.query.status || null;
    requireValue(status === null || orderStatuses.has(status), "Estado de pedido inválido.");
    const pageSize = 30;
    const [products, orders, settings] = await Promise.all([
      db.query(`select ${productFields} from ${PRODUCTS} order by name, variant, sku`),
      db.query(`select ${orderFields} from ${ORDERS} where ($1::text is null or status=$1)
        order by created_at desc, id desc limit $2 offset $3`, [status, pageSize + 1, (page - 1) * pageSize]),
      db.query(`select shipping_price, sales_open from ${SETTINGS} where id = 1`)
    ]);
    res.json({
      products: products.rows, orders: orders.rows.slice(0, pageSize), page, hasMore: orders.rows.length > pageSize,
      settings: settings.rows[0], paymentReady: Boolean(paymentSetup(req))
    });
  }, true);

  async function saveProduct(req, res, editing) {
    const body = req.body || {};
    const sku = field(editing ? req.params.sku : body.sku, 40).toUpperCase();
    requireValue(skuPattern.test(sku), "El SKU admite letras, números, punto, guion y guion bajo.");
    const values = [
      sku, field(body.name, 100), field(body.category, 50), field(body.variant, 50, false),
      field(body.description, 800, false), integer(body.price, 1, 10000000),
      integer(body.stock, 0, 100000), body.published === true
    ];
    const photo = body.photo ? image(body.photo) : [null, null];
    const db = database();
    if (!editing) {
      await db.query(`
        insert into ${PRODUCTS}(sku, name, category, variant, description, price, stock, published, photo_type, photo)
        values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
      `, [...values, ...photo]);
      return res.status(201).json({ sku });
    }
    const { rowCount } = await db.query(`
      update ${PRODUCTS} set name=$2, category=$3, variant=$4, description=$5, price=$6, stock=$7, published=$8,
        photo_type=case when $11 then null else coalesce($9,photo_type) end,
        photo=case when $11 then null else coalesce($10,photo) end, updated_at=now()
      where sku=$1 and stock=$12 and updated_at=$13::timestamptz
    `, [...values, ...photo, body.removePhoto === true, integer(body.previousStock, 0, 100000), field(body.updatedAt, 70)]);
    requireValue(rowCount, "El producto o su stock cambió. Actualiza el panel y vuelve a editar.", 409);
    res.json({ sku });
  }

  route("post", "/api/backoffice/merch/products", (req, res) => saveProduct(req, res, false), true);
  route("put", "/api/backoffice/merch/products/:sku", (req, res) => saveProduct(req, res, true), true);

  route("put", "/api/backoffice/merch/settings", async (req, res) => {
    const open = req.body?.salesOpen === true;
    const shipping = req.body?.shipping === null ? null : integer(req.body?.shipping, 0, 100000);
    if (open) {
      const merchant = paymentSetup(req);
      requireValue(shipping !== null && merchant && await verifyMerchant(merchant),
        "Antes de abrir, configura la tarifa y confirma la cuenta de Mercado Pago.", 409);
    }
    await database().query(`update ${SETTINGS} set shipping_price=$1, sales_open=$2 where id=1`, [shipping, open]);
    res.json({ ok: true });
  }, true);

  route("patch", "/api/backoffice/merch/orders/:id", async (req, res) => {
    requireValue(uuid.test(req.params.id), "Pedido no encontrado.", 404);
    const from = field(req.body?.from, 16);
    const to = nextStatus[from];
    requireValue(to && req.body?.status === to, "Cambio de estado inválido.");
    const tracking = to === "shipped" ? field(req.body?.tracking, 40) : null;
    requireValue(!tracking || /^[A-Za-z0-9-]+$/.test(tracking), "Código de seguimiento inválido.");
    const { rowCount } = await database().query(`
      update ${ORDERS} set status=$2, tracking=coalesce($3,tracking)
      where id=$1 and status=$4 and payment_note is null
    `, [req.params.id, to, tracking, from]);
    requireValue(rowCount, "El pedido cambió o tiene una incidencia de pago. Actualiza el panel.", 409);
    res.json({ ok: true });
  }, true);

  return { async reconcile(payment, req) {
    const reference = String(payment.external_reference || "");
    if (!reference.startsWith("merch_")) return false;
    const id = reference.slice(6);
    const merchant = paymentSetup(req, { forWebhook: true });
    if (!uuid.test(id) || !merchant || String(payment.collector_id) !== merchant || !payment.id) return true;
    if (!["approved", "refunded", "charged_back", "in_mediation"].includes(payment.status)) return true;
    await transaction(async (client) => {
      const { rows: [order] } = await client.query(`select * from ${ORDERS} where id=$1 for update`, [id]);
      if (!order) return;
      if (payment.currency_id !== "CLP" || Number(payment.transaction_amount) !== order.total) {
        await client.query(`update ${ORDERS} set payment_note=$2 where id=$1`, [id, "El monto o la moneda no coincide. Revisar en Mercado Pago."]);
        return;
      }
      const paymentId = String(payment.id);
      if (order.payment_id && order.payment_id !== paymentId) {
        await client.query(`update ${ORDERS} set payment_note=$2 where id=$1`, [id, "Segundo pago detectado. Revisar en Mercado Pago."]);
        return;
      }
      if (payment.status === "approved" && !order.payment_id) {
        const inHold = order.status === "pending";
        await client.query(`update ${ORDERS} set status=$2, payment_id=$3, payment_note=$4 where id=$1`,
          [id, inHold ? "paid" : "review", paymentId, inHold ? null : "Pago tardío. Confirmar stock o reembolsar en Mercado Pago."]);
        return;
      }
      if (payment.status !== "approved" && order.status !== "refunded") {
        if (payment.status === "refunded" && Number(payment.transaction_amount_refunded) === order.total) {
          if (["pending", "paid", "packing"].includes(order.status)) {
            await adjustStock(client, new Map(order.items.map((item) => [item.sku, item.quantity])));
          }
          await client.query(`update ${ORDERS} set status='refunded', payment_id=$2 where id=$1`, [id, paymentId]);
        } else {
          await client.query(`update ${ORDERS} set payment_note=$2 where id=$1`, [id, "Incidencia de pago. Revisar en Mercado Pago."]);
        }
      }
    });
    return true;
  } };
}

module.exports = { registerMerch };
