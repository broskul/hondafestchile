const { createHash, randomInt, timingSafeEqual } = require("node:crypto");
const { getPostgresPool, storageMode } = require("./storage");
const { automobilePrize: prizeId, numberingAvailable } = require("./drawNumbers");

const resultId = "hfc-2026-automobile-panel-result";
const digest = (value) => createHash("sha256").update(value).digest();

function maskEmail(email) {
  const [local, domain] = String(email || "").split("@");
  return local && domain ? `${local[0]}***@${domain[0]}***` : "Correo no disponible";
}

function registerDraw(app) {
  app.post("/api/admin/sorteo-honda", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const key = process.env.HFC_DRAW_KEY?.trim();
    if (!key || storageMode() !== "postgres") {
      return res.status(503).json({ message: "Panel pendiente de configuración." });
    }
    if (typeof req.body?.key !== "string" || !timingSafeEqual(digest(key), digest(req.body.key))) {
      return res.status(403).json({ message: "Clave del sorteo incorrecta." });
    }

    let db;
    try {
      db = await getPostgresPool().connect();
      await db.query("begin");
      await db.query("select pg_advisory_xact_lock(hashtextextended('hfc_draw_manifest:' || $1, 0))", [prizeId]);
      const { rows: [saved] } = await db.query(`
        select r.winner_name as name, r.winner_email as email
        from public.hfc_draw_results r
        where r.prize_id = $1 and r.rank = 1
        order by r.selected_at desc limit 1
      `, [prizeId]);
      const { rows: [stored] } = await db.query(
        "select payload from public.hfc_settings where id = $1",
        [resultId]
      );
      let result = saved
        ? { winner: { name: saved.name, email: maskEmail(saved.email) } }
        : stored?.payload?.result;
      if (!result) {
        const { rows } = await db.query(`
          select piston.id, pass.holder_name as name, pass.holder_email as email
          from public.hfc_special_prizes prize
          join public.hfc_pistons piston on piston.campaign_id = prize.campaign_id
            and piston.event_id = prize.event_id
          join public.hfc_special_passes pass on pass.id = piston.special_pass_id
          join public.hfc_orders purchase on purchase.id = piston.order_id
          where prize.id = $1 and piston.status = 'valid' and pass.status = 'valid'
            and purchase.status = 'paid'
            and prize.draw_on <= (now() at time zone 'America/Santiago')::date
          order by piston.id
        `, [prizeId]);
        result = { ready: rows.length > 0 };
        if (result.ready && req.body.execute === true) {
          const numbered = await numberingAvailable(db);
          let tickets = [];
          if (numbered) {
            await db.query("select public.hfc_allocate_draw_numbers($1)", [prizeId]);
            const { rows: registry } = await db.query(`
              select n.folio, t.piston_id, t.ticket_number as number
              from public.hfc_draw_numbering n
              left join public.hfc_draw_ticket_numbers t on t.prize_id = n.prize_id and t.piston_id = any($2::text[])
              where n.prize_id = $1
            `, [prizeId, rows.map(({ id }) => id)]);
            if (registry.length && (registry.length !== rows.length || registry.some((row) => row.number == null))) {
              throw new Error("El padron de boletos numerados no coincide con la lista de Pistones.");
            }
            tickets = registry;
          }
          const winner = rows[randomInt(rows.length)];
          const ticket = tickets.find((entry) => entry.piston_id === winner.id);
          result = { winner: { name: winner.name, email: maskEmail(winner.email) } };
          await db.query(
            "insert into public.hfc_settings (id, type, payload) values ($1, $2, $3)",
            [resultId, "draw_result", { id: resultId, type: "draw_result", result, pistonId: winner.id,
              ...(ticket ? { drawFolio: ticket.folio, ticketNumber: ticket.number } : {}),
              total: rows.length, rosterHash: digest(JSON.stringify(rows.map(({ id }) => id))).toString("hex") }]
          );
        }
      }
      await db.query("commit");
      return res.json(result);
    } catch (error) {
      await db?.query("rollback").catch(() => {});
      console.error("Sorteo Honda:", error.code || error.name);
      return res.status(409).json({ message: "No se pudo completar la operación. Consulta el estado antes de reintentar." });
    } finally {
      db?.release();
    }
  });
}

module.exports = { registerDraw };
