const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { PGlite } = require("@electric-sql/pglite");
const { numberedPassTickets, accountDrawTickets } = require("../server/lib/drawNumbers");

async function main() {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated;
      create table hfc_special_prizes (id text primary key, campaign_id text, event_id text, status text);
      create table hfc_pistons (id text primary key, special_pass_id text, order_id text, campaign_id text,
        event_id text, code text, status text, issued_at timestamptz);
      create table hfc_special_passes (id text primary key, order_id text, status text, user_id text default 'owner');
      create table hfc_orders (id text primary key, status text, user_id text default 'owner');
      alter table hfc_pistons add column user_id text default 'owner';
      create table hfc_settings (id text primary key);
      create table hfc_draw_results (prize_id text);
      insert into hfc_special_prizes values ('hfc-2026-automobile','c','e','scheduled'), ('draw-2','c','e','scheduled');
      insert into hfc_orders values ('order-1','paid'), ('order-2','paid'), ('order-3','created');
      insert into hfc_special_passes values ('pass-1','order-1','valid'), ('pass-2','order-2','valid'), ('pass-3','order-3','valid');
      insert into hfc_pistons values
        ('p1','pass-1','order-1','c','e','COD-1','valid','2026-12-12'),
        ('p2','pass-1','order-1','c','e','COD-2','valid','2026-12-15'),
        ('p3','pass-3','order-3','c','e','NOT-PAID','valid','2026-12-11');
    `);
    const owner = { passId: "pass-1", orderId: "order-1", eligibleCodes: ["COD-1", "COD-2"] };
    assert.equal(await numberedPassTickets(db, owner), null);
    const sql = fs.readFileSync(path.join(__dirname, "../supabase/migrations/20261220120000_hfc_draw_ticket_numbers.sql"), "utf8");
    await db.exec(sql);
    assert.deepEqual(await numberedPassTickets(db, owner), { folio: "HFC-HONDA-2026", numbers: [0, 1] });
    assert.equal(await numberedPassTickets(db, { ...owner, orderId: "order-2" }), null);
    const passes = [{ id: owner.passId, orderId: owner.orderId, participation: { tickets: owner.eligibleCodes } }];
    assert.equal((await accountDrawTickets(db, "other", passes)).size, 0);
    assert.deepEqual((await accountDrawTickets(db, "owner", passes)).get(owner.passId).numbers, [0, 1]);
    await db.exec(`
      update hfc_pistons set status='revoked' where id='p1';
      insert into hfc_pistons values ('p4','pass-2','order-2','c','e','COD-4','valid','2026-12-11');
      insert into hfc_draw_numbering (prize_id,folio) values ('draw-2','NUEVO-SORTEO');
      select hfc_allocate_draw_numbers('draw-2');
    `);
    assert.deepEqual(await numberedPassTickets(db, { passId: "pass-2", orderId: "order-2", eligibleCodes: ["COD-4"] }),
      { folio: "HFC-HONDA-2026", numbers: [2] });
    assert.equal(await numberedPassTickets(db, owner), null);
    assert.equal((await accountDrawTickets(db, "owner", passes)).size, 0);
    await db.exec(sql);
    assert.deepEqual((await db.query("select ticket_number from hfc_draw_ticket_numbers where prize_id='draw-2' order by ticket_number")).rows.map((r) => r.ticket_number), [0, 1]);
    assert.equal((await db.query("select ticket_number from hfc_draw_ticket_numbers where prize_id='hfc-2026-automobile' and piston_id='p1'")).rows[0].ticket_number, 0);
    await db.exec(`
      insert into hfc_settings values ('hfc-2026-automobile-panel-result');
      update hfc_orders set status='paid' where id='order-3';
      select hfc_allocate_draw_numbers('hfc-2026-automobile');
    `);
    assert.equal((await db.query("select count(*)::integer as count from hfc_draw_ticket_numbers where prize_id='hfc-2026-automobile'")).rows[0].count, 3);
    const perms = await db.query(`select has_table_privilege('anon','hfc_draw_ticket_numbers','select') as public_read,
      has_function_privilege('authenticated','hfc_allocate_draw_numbers(text)','execute') as public_allocate`);
    assert.deepEqual(perms.rows, [{ public_read: false, public_allocate: false }]);
    console.log("Padron: numeros persistentes desde cero, separados por sorteo, sin acceso publico.");
  } finally { await db.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
