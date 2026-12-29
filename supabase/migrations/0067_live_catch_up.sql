-- OnFly Air OS — migration 0067
-- What the live database was still missing, so a booked trip saves in full and
-- the operator bills from the old app have a private place to go.
--
--   1. trips: the text-thread number, the service pattern, the deliver-by time
--      and the ETA settings (0014 and 0016 were never applied live)
--   2. trip_eta_nodes: the step-by-step ETA of a trip (0014)
--   3. financial_records.referral_share_amount (0019). Without it every save of
--      a booked trip to the old sheet table was refused.
--   4. financial_vendor_lines: a trip with more than one vendor (0023, 0042)
--   5. storage bucket "operator-bills"
--
-- Additive only, and safe to run more than once. Where the older migrations
-- opened a table to the public key, this one does not: 2 and 4 are for
-- signed-in staff, 5 is for staff with the Financials section.

-- ---------------------------------------------------------------------------
-- 1. Trips
-- ---------------------------------------------------------------------------
alter table public.trips add column if not exists service_pattern text;
alter table public.trips add column if not exists promised_delivery timestamptz;
alter table public.trips add column if not exists eta_defaults_snapshot jsonb;
alter table public.trips add column if not exists thread_number text;
alter table public.trips add column if not exists thread_disbanded_at timestamptz;

grant update (
  service_pattern, promised_delivery, eta_defaults_snapshot, thread_number, thread_disbanded_at
) on public.trips to authenticated;

-- ---------------------------------------------------------------------------
-- 2. The ETA steps of a trip
-- ---------------------------------------------------------------------------
create table if not exists public.trip_eta_nodes (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.trips (id) on delete cascade,
  seq integer not null,
  type text not null,
  branch text not null check (branch in ('truck', 'air', 'merged')),
  label text not null default '',
  event text not null default '',
  from_icao text,
  to_icao text,
  from_tz text,
  to_tz text,
  from_lat double precision,
  from_lon double precision,
  to_lat double precision,
  to_lon double precision,
  est_start timestamptz not null,
  est_end timestamptz not null,
  actual_start timestamptz,
  actual_end timestamptz,
  duration_min integer not null default 0,
  duration_key text,
  source text not null default 'assumed'
    check (source in ('assumed', 'quoted', 'manual', 'actual')),
  distance_mi double precision,
  distance_nm double precision,
  slack_min integer,
  created_at timestamptz not null default now(),
  unique (trip_id, seq)
);

alter table public.trip_eta_nodes enable row level security;
revoke all on public.trip_eta_nodes from anon, authenticated;
grant select, insert, update, delete on public.trip_eta_nodes to authenticated;

drop policy if exists trip_eta_nodes_staff on public.trip_eta_nodes;
create policy trip_eta_nodes_staff on public.trip_eta_nodes
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

-- ---------------------------------------------------------------------------
-- 3. The referrer's amount on an old sheet row
-- ---------------------------------------------------------------------------
alter table public.financial_records
  add column if not exists referral_share_amount numeric(12, 2) not null default 0;

-- ---------------------------------------------------------------------------
-- 4. More than one vendor on a trip
-- ---------------------------------------------------------------------------
create table if not exists public.financial_vendor_lines (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  financial_record_id uuid not null references public.financial_records (id) on delete cascade,
  trip_id uuid references public.trips (id) on delete set null,
  po_number text,
  kind text not null default 'aircraft'
    check (kind in ('aircraft', 'ground', 'fbo', 'other')),
  vendor_name text not null default '',
  tail_number text,
  aircraft_type text,
  amount numeric(12, 2) not null default 0,
  pay_terms text,
  vendor_paid boolean not null default false,
  bill_logged_in_qb boolean not null default false,
  vendor_bill_url text,
  vendor_bill_verified boolean not null default false,
  notes text,
  operator_slot smallint check (operator_slot is null or operator_slot in (1, 2)),
  flies_from_leg integer check (flies_from_leg is null or flies_from_leg >= 1)
);

create index if not exists financial_vendor_lines_record_idx
  on public.financial_vendor_lines (financial_record_id);
create index if not exists financial_vendor_lines_trip_idx
  on public.financial_vendor_lines (trip_id);

alter table public.financial_vendor_lines enable row level security;
revoke all on public.financial_vendor_lines from anon, authenticated;
grant select, insert, update, delete on public.financial_vendor_lines to authenticated;

drop policy if exists financial_vendor_lines_staff on public.financial_vendor_lines;
create policy financial_vendor_lines_staff on public.financial_vendor_lines
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

-- ---------------------------------------------------------------------------
-- 5. Operator bills
-- ---------------------------------------------------------------------------
-- Bills carry operators' prices and bank details, so they get a private bucket
-- of their own. A file is added and read, never changed or erased. If any part
-- of this cannot be made, none of it is, and the app says the bills did not save.
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise warning 'Storage is not set up here: the "operator-bills" bucket and its rules were not made.';
    return;
  end if;

  -- The rules go in before the bucket, so there is never a bucket without them.
  -- The first three only narrow, and only for this bucket: a rule made elsewhere
  -- that opens every bucket would otherwise open this one as well.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname = 'operator_bills_financials_only'
  ) then
    create policy operator_bills_financials_only on storage.objects
      as restrictive for all to public
      using (bucket_id is distinct from 'operator-bills' or public.staff_can('financials'))
      with check (bucket_id is distinct from 'operator-bills' or public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname = 'operator_bills_never_changed'
  ) then
    create policy operator_bills_never_changed on storage.objects
      as restrictive for update to public
      using (bucket_id is distinct from 'operator-bills')
      with check (bucket_id is distinct from 'operator-bills');
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname = 'operator_bills_never_deleted'
  ) then
    create policy operator_bills_never_deleted on storage.objects
      as restrictive for delete to public
      using (bucket_id is distinct from 'operator-bills');
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname = 'operator_bills_financials_read'
  ) then
    create policy operator_bills_financials_read on storage.objects
      for select to authenticated
      using (bucket_id = 'operator-bills' and public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects' and policyname = 'operator_bills_financials_add'
  ) then
    create policy operator_bills_financials_add on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'operator-bills'
        and name ~ '^sheet/[A-Za-z0-9-]{1,200}\.(pdf|jpg|png|heic|heif)$'
        and public.staff_can('financials')
      );
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values (
    'operator-bills',
    'operator-bills',
    false,
    15728640, -- 15 MB
    array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif']
  )
  on conflict (id) do update set
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
exception when insufficient_privilege then
  raise warning 'Could not make the "operator-bills" bucket or its rules from here (not enough rights on the storage schema).';
end
$$;

notify pgrst, 'reload schema';
