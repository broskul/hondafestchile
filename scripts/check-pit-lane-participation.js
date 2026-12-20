const assert = require("node:assert/strict");
const { passParticipation } = require("../server/lib/passParticipation");

process.env.HFC_SKIP_LOCAL_ENV = "1";
const storage = require("../server/lib/storage");
const order = {
  id: "order_demo", userId: "user_demo", kind: "special_pass", status: "paid", total: 10000,
  items: [{ quantity: 1, ticketTypeName: "Pase de 3 Pistones", eventName: "Honda Fest Chile 2026" }]
};
const pass = {
  id: "pass_demo", orderId: order.id, userId: order.userId, code: "HFC-PASE-2026-DEMO", levelName: "Pase de 3 Pistones",
  pistonCount: 3, status: "valid", automobileEligibilityStatus: "eligible",
  eventName: "Honda Fest Chile 2026", pickupStatus: "pending", accessStatus: "not_checked_in",
  pistons: [1, 2, 3].map((i) => ({ code: `HFC-PASE-2026-DEMO-P0${i}`, status: "active", automobileEligible: true }))
};
const token = "fixture-pit-lane";
const sessions = [order.userId, "user_other"].map((userId, i) => ({ type: "account", userId, token: i ? "fixture-other" : token }));
const state = {
  users: [{ id: order.userId, name: "Comprador de prueba" }, { id: "user_other", name: "Otra cuenta" }],
  orders: [order, { ...order, id: "order_revoked", status: "cancelled_refunded" }, { ...order, id: "order_pending" }],
  specialPasses: [pass,
    { ...pass, id: "pass_revoked", orderId: "order_revoked", code: "PASS-REVOKED", status: "revoked" },
    { ...pass, id: "pass_pending", orderId: "order_pending", code: "PASS-WAITING", pistons: [] }
  ],
  sessions, tickets: [], invoices: []
};
storage.readState = async () => state;
storage.storageMode = () => "postgres";
storage.getPostgresPool = () => ({
  query: async (sql, args) => {
    if (sql.includes("to_regprocedure")) return { rows: [{ available: true }] };
    assert.equal(args[2], order.userId);
    return { rows: pass.pistons.map(({ code }, index) => ({
      folio: "HFC-EJEMPLO-2026", code, pass_id: pass.id, order_id: order.id, number: [0, 39, 421][index]
    })) };
  }
});
const app = require("../server/index");

async function main() {
  const preview = process.argv.includes("--preview");
  const server = app.listen(preview ? Number(process.env.HFC_QA_PORT || 3121) : 0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const root = `http://127.0.0.1:${server.address().port}`;
  const url = `${root}/mi-pit-lane#access_token=${token}`;
  if (preview) { console.log("Vista local con datos ficticios: " + url); return; }
  try {
    const codes = pass.pistons.map(({ code }) => code);
    assert.deepEqual(passParticipation(pass, order), { status: "registered", tickets: codes });
    assert.deepEqual(passParticipation({ ...pass, pistons: [
      pass.pistons[0], pass.pistons[0], { ...pass.pistons[1], status: "voided" },
      { ...pass.pistons[2], automobileEligible: false }
    ] }, order).tickets, [codes[0]]);
    assert.equal(passParticipation(pass, { ...order, mercadoPagoRefund: { status: "requires_review" } }).status, "pending");
    const get = (id) => fetch(root + "/api/account/pit-lane", { headers: id ? { Authorization: `Bearer ${id}` } : {} });
    assert.equal((await get()).status, 401);
    assert.deepEqual((await (await get("fixture-other")).json()).orders, []);
    const own = await get(token);
    assert.match(own.headers.get("cache-control"), /private, no-store/);
    const data = await own.json();
    const purchase = (id) => data.orders.find((item) => item.id === id).specialPasses[0].participation;
    assert.deepEqual(purchase("order_demo").numbers, [0, 39, 421]);
    assert.equal(purchase("order_demo").folio, "HFC-EJEMPLO-2026");
    assert.deepEqual(purchase("order_revoked"), { status: "inactive" });
    assert.deepEqual(purchase("order_pending"), { status: "pending" });

    if (process.env.HFC_PIT_LANE_BROWSER) {
      const { chromium } = require("playwright");
      const browser = await chromium.launch();
      try {
        for (const width of [320, 390, 1280]) {
          const page = await browser.newPage({ viewport: { width, height: 850 } });
          await page.goto(url);
          await page.getByText("Participación confirmada", { exact: true }).waitFor();
          assert.equal(await page.locator("#pitLaneLoginPanel").isVisible(), false);
          await page.getByText("Pase no vigente", { exact: true }).waitFor();
          await page.getByText("Participación por confirmar", { exact: true }).waitFor();
          assert.deepEqual(await page.locator(".pit-draw-tickets li b").allTextContents(), ["0", "39", "421"]);
          assert(!(await page.locator("#pitLaneDraw").innerText()).includes("HFC-PASE"));
          assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          assert(await page.evaluate(() => document.querySelector(".pit-race").getBoundingClientRect().top >=
            document.querySelector(".site-header").getBoundingClientRect().bottom));
          assert.equal(await page.locator(".pit-draw-pass[open]").count(), 0);
          if (process.env.HFC_PIT_LANE_SCREENSHOTS) {
            const path = require("node:path");
            await page.locator(".pit-race").screenshot({ path: path.join(process.env.HFC_PIT_LANE_SCREENSHOTS, `pit-lane-${width}.png`) });
          }
          await page.locator(".pit-draw-pass summary").first().click();
          assert.equal(await page.locator(".pit-draw-pass[open]").count(), 1);
          await page.close();
        }
      } finally { await browser.close(); }
    }
    console.log("Mi Pit Lane: tres tickets registrados visibles solo con la cuenta titular.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => { console.error(error.message); process.exitCode = 1; });
