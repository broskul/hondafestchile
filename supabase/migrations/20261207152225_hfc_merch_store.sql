begin;

create table public.hfc_merch_products (
  sku text primary key,
  name text not null,
  category text not null,
  variant text not null default '',
  description text not null default '',
  price integer not null check (price between 1 and 10000000),
  stock integer not null check (stock >= 0),
  published boolean not null default false,
  photo_type text check (photo_type in ('image/jpeg', 'image/png', 'image/webp')),
  photo bytea,
  updated_at timestamptz not null default now()
);

create table public.hfc_merch_settings (
  id integer primary key check (id = 1),
  shipping_price integer check (shipping_price between 0 and 100000),
  sales_open boolean not null default false
);

insert into public.hfc_merch_settings (id) values (1);

create table public.hfc_merch_orders (
  id uuid primary key,
  customer jsonb not null,
  items jsonb not null,
  shipping integer not null check (shipping >= 0),
  total integer not null check (total > 0),
  status text not null default 'pending' check (
    status in ('pending', 'expired', 'review', 'paid', 'packing', 'shipped', 'delivered', 'refunded')
  ),
  checkout_url text,
  payment_id text unique,
  tracking text,
  payment_note text,
  created_at timestamptz not null default now(),
  hold_until timestamptz not null
);

create index hfc_merch_orders_expiration_idx on public.hfc_merch_orders(hold_until, id)
  where status = 'pending';
create index hfc_merch_orders_created_idx on public.hfc_merch_orders(created_at desc);

alter table public.hfc_merch_products enable row level security;
alter table public.hfc_merch_settings enable row level security;
alter table public.hfc_merch_orders enable row level security;
revoke all on public.hfc_merch_products, public.hfc_merch_settings, public.hfc_merch_orders
  from public, anon, authenticated;

commit;
