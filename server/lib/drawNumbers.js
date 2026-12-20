const automobilePrize = "hfc-2026-automobile";

async function numberingAvailable(db) {
  const { rows: [row] } = await db.query(
    "select to_regprocedure('public.hfc_allocate_draw_numbers(text)') is not null as available"
  );
  return row.available;
}

async function numberedPassTickets(db, { passId, orderId, eligibleCodes }) {
  if (!eligibleCodes.length || !await numberingAvailable(db)) return null;
  await db.query("select public.hfc_allocate_draw_numbers($1)", [automobilePrize]);
  const { rows } = await db.query(`
    select n.folio, t.ticket_number as number, p.code
    from public.hfc_draw_ticket_numbers t
    join public.hfc_draw_numbering n on n.prize_id = t.prize_id
    join public.hfc_pistons p on p.id = t.piston_id
    join public.hfc_special_passes s on s.id = p.special_pass_id and s.order_id = p.order_id
    join public.hfc_orders o on o.id = p.order_id
    where t.prize_id = $1 and p.special_pass_id = $2 and p.order_id = $3 and p.code = any($4::text[])
      and p.status = 'valid' and s.status = 'valid' and o.status = 'paid'
    order by t.ticket_number
  `, [automobilePrize, passId, orderId, eligibleCodes]);
  if (rows.length !== new Set(eligibleCodes).size) return null;
  return { folio: rows[0].folio, numbers: rows.map(({ number }) => number) };
}

module.exports = { automobilePrize, numberingAvailable, numberedPassTickets };
