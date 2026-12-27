-- 0050_ground_loading.sql
-- Ground division: forklifts by airport, and the one staff setting that
-- decides whether ground transport may be shown to customers.
--
-- NOT APPLIED by the build that wrote it. This file is the schema the app
-- already knows how to talk to; until it is applied the app keeps both in the
-- browser they were typed in and carries on.
--
-- Additive and idempotent: two new tables, one new function, their policies
-- and grants. Nothing existing is dropped or altered.
--
-- Access: staff only. Row level security is on for both tables. Needs
-- public.is_staff() from 0045 (staff sign-in). The client portal gets exactly
-- one thing: a yes/no answer from freight_broker_authority_confirmed().
--
-- Loading plans need no table: they ride on the trip row (session_meta), and
-- the portal views pick their own keys, so a plan never reaches a client.

do $$
begin
  if to_regprocedure('public.is_staff()') is null then
    raise exception
      'public.is_staff() is missing. Apply 0045 (staff sign-in) before 0050.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Forklifts by airport — rows a dispatcher added or corrected.
--    The starter list ships with the app; a row here wins over it by id.
--    status: called = a person at OnFly rang and they said yes
--            listed = their own site or fee sheet says so
--            ask    = not known
-- ---------------------------------------------------------------------------
create table if not exists public.airport_forklifts (
  id text primary key,
  icao text not null,
  name text not null,
  phone text,
  contact text,
  status text not null default 'ask'
    check (status in ('called', 'listed', 'ask')),
  said text,
  found text,
  fee text,
  hours text,
  capacity_lb numeric check (capacity_lb is null or capacity_lb > 0),
  fork_length_in numeric check (fork_length_in is null or fork_length_in > 0),
  after_hours_operator text,
  confirmed_by text,
  confirmed_on date,
  source text,
  -- Hidden by staff (wrong or closed). Kept so a refresh cannot bring it back.
  removed boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now()
);

create index if not exists airport_forklifts_icao_idx
  on public.airport_forklifts (icao);

alter table public.airport_forklifts enable row level security;

drop policy if exists airport_forklifts_staff on public.airport_forklifts;
create policy airport_forklifts_staff on public.airport_forklifts
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

revoke all on public.airport_forklifts from anon;
revoke all on public.airport_forklifts from public;
revoke all on public.airport_forklifts from authenticated;
grant select, insert, update on public.airport_forklifts to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Staff settings — small key/value, staff only.
--    'freight_broker_authority' → {"confirmed": true|false}. No row = never set.
-- ---------------------------------------------------------------------------
create table if not exists public.staff_settings (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_by text,
  updated_at timestamptz not null default now()
);

alter table public.staff_settings enable row level security;

drop policy if exists staff_settings_staff on public.staff_settings;
create policy staff_settings_staff on public.staff_settings
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

revoke all on public.staff_settings from anon;
revoke all on public.staff_settings from public;
revoke all on public.staff_settings from authenticated;
grant select, insert, update on public.staff_settings to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The one question the client portal may ask.
--    Returns true or false once staff have set it, null when nobody has — the
--    app treats anything but true as "hold ground back".
-- ---------------------------------------------------------------------------
create or replace function public.freight_broker_authority_confirmed()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select case
    when jsonb_typeof(s.value->'confirmed') = 'boolean'
      then (s.value->>'confirmed')::boolean
    else null
  end
  from public.staff_settings s
  where s.key = 'freight_broker_authority'
$$;

comment on function public.freight_broker_authority_confirmed() is
  'True once staff confirm freight broker authority. The only ground setting a client session can read.';

revoke all on function public.freight_broker_authority_confirmed() from public;
grant execute on function public.freight_broker_authority_confirmed() to anon, authenticated;
