-- DesignPlug schema for Supabase (PostgreSQL)
create extension if not exists pgcrypto;

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  category text not null check (category in ('Logo','Birthday','Business','Event','Music','Social')),
  description text not null default '',
  price_kobo bigint not null check (price_kobo >= 10000),
  preview_url text,
  file_path text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  customer_email text not null,
  total_kobo bigint not null check (total_kobo > 0),
  paystack_reference text not null unique,
  status text not null default 'pending' check (status in ('pending','paid','failed','initialization_failed','refunded')),
  items jsonb not null,
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

-- Service-role-only function: verifies order reference exists and marks it paid.
create or replace function public.mark_order_paid(p_reference text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.orders
     set status = 'paid', paid_at = coalesce(paid_at, now())
   where paystack_reference = p_reference
     and status = 'pending';
end;
$$;
revoke all on function public.mark_order_paid(text) from public, anon, authenticated;
grant execute on function public.mark_order_paid(text) to service_role;

alter table public.products enable row level security;
alter table public.orders enable row level security;

-- Public visitors can only read active catalogue entries. No public writes.
drop policy if exists "Public can view active products" on public.products;
create policy "Public can view active products" on public.products
for select to anon, authenticated using (active = true);

-- Orders are accessed only through the server using the Supabase service role.
-- Do not add public/anon policies to orders.

-- Create a private Storage bucket named digital-products in Supabase.
-- Keep it PRIVATE. The server creates short-lived signed download links after payment.
