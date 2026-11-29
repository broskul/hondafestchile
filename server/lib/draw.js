const { createHash, randomInt, randomUUID, timingSafeEqual } = require("node:crypto");
const { getPostgresPool, storageMode } = require("./storage");

const prizeId = "hfc-2026-automobile";
const digest = (value) => createHash("sha256").update(value).digest();

function registerDraw(app, requireAdmin) {
  app.post("/api/admin/sorteo-honda", async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    try {
      requireAdmin(req);
    } catch (error) {
      return next(error);
    }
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
        select e.piston_code as folio, m.entries_count as total
        from public.hfc_draw_results r
        join public.hfc_draw_entries e on e.id = r.draw_entry_id
        join public.hfc_draw_manifests m on m.id = r.manifest_id
        where r.prize_id = $1 and r.rank = 1
        order by r.selected_at desc limit 1
      `, [prizeId]);
      let result = saved;
      if (!saved) {
        const { rows: [prize] } = await db.query(`
          select p.status = 'scheduled'
            and p.draw_on <= (now() at time zone 'America/Santiago')::date
            and p.include_all_valid_pistons
            and p.payload->>'legalStatus' = 'approved'
            and p.payload->>'rulesHash' ~ '^[0-9a-f]{64}$'
            and nullif(p.payload->>'rulesVersion', '') = s.payload->>'rulesVersion'
            and p.payload->>'rulesHash' = s.payload->>'rulesHash'
            and s.payload->>'rulesPublished' = 'true' as ready
          from public.hfc_special_prizes p
          left join lateral (
            select payload from public.hfc_settings
            where id = 'special_pass_config' or type = 'special_pass'
            order by (id = 'special_pass_config') desc limit 1
          ) s on true
          where p.id = $1
        `, [prizeId]);
        result = { ready: Boolean(prize?.ready) };
        if (result.ready && req.body.execute === true) {
          const { rows: [{ id }] } = await db.query(
            "select public.hfc_create_draw_manifest($1, $2) as id",
            [prizeId, "panel-sorteo-honda"]
          );
          const { rows } = await db.query(`
            select id, piston_code from public.hfc_draw_entries
            where manifest_id = $1 and eligibility_status = 'eligible'
            order by entry_position
          `, [id]);
          if (!rows.length) throw new Error("El padrón no contiene Pistones elegibles");
          const winner = rows[randomInt(rows.length)];
          await db.query(
            "insert into public.hfc_draw_results (id, draw_entry_id) values ($1, $2)",
            [randomUUID(), winner.id]
          );
          result = { folio: winner.piston_code, total: rows.length };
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
