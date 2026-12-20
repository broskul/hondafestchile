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

// Account reads never issue new numbers. Only return fully reconciled passes.
async function accountDrawTickets(db, userId, passes) {
  if (!passes.length || !await numberingAvailable(db)) return new Map();
  const { rows } = await db.query(`
    select n.folio, t.ticket_number as number, p.code, p.special_pass_id as pass_id, p.order_id
    from public.hfc_draw_ticket_numbers t
    join public.hfc_draw_numbering n on n.prize_id = t.prize_id
    join public.hfc_pistons p on p.id = t.piston_id
    join public.hfc_special_passes s on s.id = p.special_pass_id and s.order_id = p.order_id
    join public.hfc_orders o on o.id = p.order_id
    where t.prize_id = $1 and p.special_pass_id = any($2::text[])
      and o.user_id = $3 and s.user_id = $3 and p.user_id = $3
      and p.status = 'valid' and s.status = 'valid' and o.status = 'paid'
    order by t.ticket_number
  `, [automobilePrize, passes.map((pass) => pass.id), userId]);
  const verified = new Map();
  for (const pass of passes) {
    const tickets = rows.filter((row) => row.pass_id === pass.id && row.order_id === pass.orderId &&
      pass.participation.tickets.includes(row.code));
    if (tickets.length && tickets.length === pass.participation.tickets.length &&
        new Set(tickets.map((row) => row.code)).size === tickets.length) {
      verified.set(pass.id, { folio: tickets[0].folio, numbers: tickets.map((row) => row.number) });
    }
  }
  return verified;
}

module.exports = { automobilePrize, numberingAvailable, numberedPassTickets, accountDrawTickets };
