begin;

create table if not exists public.hfc_draw_numbering (
  prize_id text primary key references public.hfc_special_prizes(id) on delete restrict,
  folio text unique not null check (folio ~ '^[A-Z0-9-]+$'),
  next_number integer not null default 0 check (next_number >= 0)
);

create table if not exists public.hfc_draw_ticket_numbers (
  prize_id text not null references public.hfc_draw_numbering(prize_id) on delete restrict,
  piston_id text not null references public.hfc_pistons(id) on delete restrict,
  ticket_number integer not null check (ticket_number >= 0),
  primary key (prize_id, piston_id),
  unique (prize_id, ticket_number)
);

alter table public.hfc_draw_numbering enable row level security;
alter table public.hfc_draw_ticket_numbers enable row level security;
revoke all on public.hfc_draw_numbering, public.hfc_draw_ticket_numbers from public, anon, authenticated;

create or replace function public.hfc_allocate_draw_numbers(target_prize text)
returns void language plpgsql set search_path = '' as $$
declare first_number integer; added integer;
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('hfc_draw_manifest:' || target_prize, 0));
  select n.next_number into first_number from public.hfc_draw_numbering n
    where n.prize_id = target_prize for update;
  if not found or exists (select 1 from public.hfc_draw_results r where r.prize_id = target_prize)
    or exists (select 1 from public.hfc_settings s where s.id = target_prize || '-panel-result') then
    return;
  end if;

  insert into public.hfc_draw_ticket_numbers (prize_id, piston_id, ticket_number)
    select prize.id, piston.id,
      (first_number + row_number() over (order by piston.issued_at, piston.id) - 1)::integer
    from public.hfc_special_prizes prize
    join public.hfc_pistons piston on piston.campaign_id = prize.campaign_id and piston.event_id = prize.event_id
    join public.hfc_special_passes pass on pass.id = piston.special_pass_id
    join public.hfc_orders purchase on purchase.id = piston.order_id and purchase.id = pass.order_id
    where prize.id = target_prize and prize.status not in ('drawn', 'cancelled')
      and piston.status = 'valid' and pass.status = 'valid' and purchase.status = 'paid'
      and not exists (select 1 from public.hfc_draw_ticket_numbers t
        where t.prize_id = target_prize and t.piston_id = piston.id);
  get diagnostics added = row_count;
  update public.hfc_draw_numbering set next_number = first_number + added where prize_id = target_prize;
end;
$$;

revoke execute on function public.hfc_allocate_draw_numbers(text) from public, anon, authenticated;

insert into public.hfc_draw_numbering (prize_id, folio)
  select id, 'HFC-HONDA-2026' from public.hfc_special_prizes
  where id = 'hfc-2026-automobile' and status not in ('drawn', 'cancelled')
    and not exists (select 1 from public.hfc_draw_results where prize_id = 'hfc-2026-automobile')
    and not exists (select 1 from public.hfc_settings where id = 'hfc-2026-automobile-panel-result')
  on conflict (prize_id) do nothing;
select public.hfc_allocate_draw_numbers('hfc-2026-automobile');

commit;
