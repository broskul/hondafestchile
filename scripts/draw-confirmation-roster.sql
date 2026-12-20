-- Export only reconciliation keys and numbers. The local sender independently
-- checks each account, address and list of active Pistons against the backoffice.
select encode(sha256(convert_to(u.id || '|' || lower(trim(u.email)) || '|' ||
  string_agg(p.code, ',' order by p.code collate "C"), 'UTF8')), 'hex') as owner,
  array_agg(t.ticket_number order by t.ticket_number) as numbers
from public.hfc_draw_ticket_numbers t
join public.hfc_draw_numbering n on n.prize_id = t.prize_id
join public.hfc_special_prizes d on d.id = t.prize_id
join public.hfc_pistons p on p.id = t.piston_id and p.campaign_id = d.campaign_id and p.event_id = d.event_id
join public.hfc_special_passes s on s.id = p.special_pass_id and s.order_id = p.order_id
join public.hfc_orders o on o.id = s.order_id
join public.hfc_users u on u.id = o.user_id and u.id = p.user_id and u.id = s.user_id
where d.id = 'hfc-2026-automobile' and n.folio = 'HFC-HONDA-2026'
  and d.status not in ('drawn', 'cancelled')
  and not exists (select 1 from public.hfc_draw_results r where r.prize_id = d.id)
  and not exists (select 1 from public.hfc_settings where id = d.id || '-panel-result')
  and p.status = 'valid' and s.status = 'valid' and o.status = 'paid'
  and (o.payload #>> '{mercadoPagoRefund,status}') is distinct from 'requires_review'
  and s.payload->>'automobileEligibilityStatus' = 'eligible'
  and s.holder_rut = p.holder_rut and lower(trim(s.holder_email)) = lower(trim(u.email))
  and regexp_replace(upper(u.rut), '[^0-9K]', '', 'g') = regexp_replace(upper(s.holder_rut), '[^0-9K]', '', 'g')
  and exists (select 1 from jsonb_array_elements(s.payload->'pistons') x
    where x->>'code' = p.code and x->>'status' in ('active','valid') and x->>'automobileEligible' = 'true')
group by u.id, u.email
order by min(t.ticket_number)
