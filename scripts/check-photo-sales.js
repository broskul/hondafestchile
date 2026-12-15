const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const { registerPhotoSales } = require("../server/lib/photoSales");
const catalogue = require("../server/config/photos-huachalalume.json");

async function exercise() {
  const album = path.resolve(process.argv[2] || "R:/Entregables-Codex/HFC-2026-Huachalalume-Parte-1");
  process.env.PUBLIC_BASE_URL = "https://www.hondafestchile.cl";
  const app = express();
  app.use(express.json());
  app.use(express.static("public"));
  app.use("/marked", express.static(path.join(album, "previews")));
  app.get("/fotos", (_, res) => res.sendFile(path.resolve("public/fotos.html")));
  const state = { settings: [], orders: [], tickets: [] };
  let enabled = false;
  let merchantOK = true;
  let isOriginal = true;
  let payment;
  let preferenceCalls = 0;
  const { reconcile } = registerPhotoSales(app, {
    readState: async () => state,
    updateState: async (mutator) => mutator(state),
    storageMode: () => "postgres",
    requireCheckoutStorage: async () => {},
    mercadoPagoReady: () => true,
    verifyMerchant: async () => merchantOK,
    getPayment: async () => payment,
    getConfig: () => ({ enabled, collector: "3656712806", r2: {}, previews: "/marked" }),
    createPreference: async ({ order }) => {
      preferenceCalls++;
      assert.equal(order.kind, "photo");
      assert.equal(order.returnPath, "/fotos");
      assert(order.items.every((item) => item.unitPrice === 1000));
      return { mode: "mercadopago", checkoutUrl: "https://www.mercadopago.cl/checkout/v1/redirect?pref_id=mock" };
    },
    downloadOriginal: async (_, photo) => fs.promises.readFile(path.join(album,
      isOriginal ? "originals-private" : "previews", `${photo.id}.jpg`))
  });
  app.use((error, req, res, next) => res.status(error.status || 500).json({ message: error.message }));
  if (process.argv.includes("--preview")) {
    const port = Number(process.env.HFC_PHOTO_PREVIEW_PORT || 3118);
    app.listen(port, "127.0.0.1", () => console.log(`Photo preview: http://127.0.0.1:${port}/fotos`));
    return;
  }
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  try {
    const call = (url, options) => fetch(origin + url, options);
    const [photo, second, third] = catalogue;
    const makeOrder = (...ids) => call("/api/photos/orders", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "qa@example.com", price: 1, photoIds: ids })
    });
    const catalogResponse = await (await call("/api/photos/catalog")).json();
    assert.equal(catalogResponse.enabled, false);
    assert.equal(catalogResponse.photos.length, 73);
    assert.equal(new Set(catalogResponse.photos.map(({ id }) => id)).size, 73);
    assert.deepEqual(Object.keys(catalogResponse.photos[0]), ["id", "width", "height", "preview"]);
    for (const [id, , , sha, bytes] of catalogue) {
      const original = fs.readFileSync(path.join(album, "originals-private", `${id}.jpg`));
      const marked = fs.readFileSync(path.join(album, "previews", `${id}.jpg`));
      assert.equal(original.length, bytes);
      assert.equal(crypto.createHash("sha256").update(original).digest("hex"), sha);
      assert(!original.equals(marked));
    }
    assert.equal((await makeOrder(photo[0])).status, 503);
    enabled = true;
    merchantOK = false;
    assert.equal((await makeOrder(photo[0])).status, 503);
    merchantOK = true;
    assert.equal((await makeOrder(photo[0], photo[0])).status, 400);
    assert.equal((await makeOrder("unknown")).status, 400);
    assert.equal(preferenceCalls, 0);
    const created = await makeOrder(photo[0], second[0]);
    assert.equal(created.status, 201);
    const { order, token } = await created.json();
    assert.equal(order.total, 2000);
    assert(!JSON.stringify(state).includes(token));
    const headers = { "x-photo-access": token };
    const url = `/api/photos/orders/${order.id}`;
    const asset = `${url}/download/${photo[0]}`;
    assert.equal((await call(url)).status, 404);
    assert.equal((await call(url, { headers: { "x-photo-access": "a".repeat(64) } })).status, 404);
    assert.equal((await call(asset, { headers })).status, 403);
    const approved = { id: 12345, external_reference: order.id, live_mode: true, currency_id: "CLP",
      transaction_amount: 2000, collector_id: 3656712806, status: "approved", status_detail: "accredited" };
    assert.equal(await reconcile({ ...approved, external_reference: "order_ticket" }), false);
    for (const mismatch of [{ live_mode: false }, { currency_id: "USD" },
      { transaction_amount: 1000 }, { collector_id: 1 }]) {
      await assert.rejects(reconcile({ ...approved, ...mismatch }), { status: 409 });
    }
    payment = { ...approved, status: "pending" };
    assert.equal(await reconcile(payment), true);
    assert.equal((await call(asset, { headers })).status, 403);
    payment = approved;
    assert.equal(await reconcile(payment), true);
    assert.equal(await reconcile(payment), true);
    assert.deepEqual([state.orders, state.tickets], [[], []]);
    assert.equal((await call(`${url}/download/${third[0]}`, { headers })).status, 404);
    isOriginal = false;
    assert.equal((await call(asset, { headers })).status, 502);
    isOriginal = true;
    const download = await call(asset, { headers });
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type"), /image\/jpeg/);
    assert.match(download.headers.get("cache-control"), /no-store/);
    assert.equal(crypto.createHash("sha256").update(Buffer.from(await download.arrayBuffer())).digest("hex"), photo[3]);
    if (process.env.HFC_PHOTO_BROWSER_QA) {
      const { chromium } = require("playwright");
      const browser = await chromium.launch({ channel: process.env.HFC_CHROME_CHANNEL || undefined });
      try {
        for (const viewport of [{ width: 1280, height: 820 }, { width: 390, height: 844 }]) {
          const page = await browser.newPage({ viewport });
          await page.addInitScript(({ id, token }) => {
            localStorage.setItem(`hfc:photos:${id}`, token);
          }, { id: order.id, token });
          await page.goto(`${origin}/fotos?order=${order.id}`);
          await page.getByRole("button", { name: "Descargar JPEG 1", exact: true }).waitFor();
          await page.locator(".photo-tile img").first().evaluate((img) => img.decode());
          assert.equal(await page.locator(".photo-tile").count(), 73);
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.getByRole("checkbox", { name: "Seleccionar foto 1", exact: true }).check();
          await page.getByRole("checkbox", { name: "Seleccionar foto 2", exact: true }).check();
          assert.equal(await page.locator("#photo-count").innerText(), "2 fotos");
          assert.equal(await page.locator("#photo-total").innerText(), "$2.000");
          await page.locator(".photo-tile button").first().click();
          await page.keyboard.press("ArrowRight");
          assert.match(await page.locator("#photo-position").innerText(), /02 \/ 73/);
          await page.locator("#photo-add").click();
          assert.equal(await page.locator("#photo-total").innerText(), "$1.000");
          await page.keyboard.press("Escape");
          await page.locator("#photo-viewer").waitFor({ state: "hidden" });
          const tileImage = await page.locator(".photo-tile img").first().boundingBox();
          assert(tileImage.height < 300);
          const downloading = page.waitForEvent("download");
          await page.getByRole("button", { name: "Descargar JPEG 1", exact: true }).click();
          assert.equal((await downloading).suggestedFilename(), `${photo[0]}.jpg`);
          if (process.env.HFC_PHOTO_SCREENSHOT_DIR) {
            await page.screenshot({ path: path.join(process.env.HFC_PHOTO_SCREENSHOT_DIR, `hfc-photos-${viewport.width}.png`) });
          }
          await page.close();
        }
      } finally {
        await browser.close();
      }
    }
    payment = { ...approved, status: "refunded", transaction_amount_refunded: 2000 };
    assert.equal((await call(asset, { headers })).status, 403);
    await reconcile(approved);
    assert.equal((await (await call(url, { headers })).json()).order.status, "revoked");
    console.log("Photo sales checks passed (73 photos; no live payments).");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

exercise().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
