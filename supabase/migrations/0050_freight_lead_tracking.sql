-- 0050_freight_lead_tracking.sql
-- Freight-lead sales list: what staff add to each lane.
--
-- The lanes themselves (from, to, who flew it, the likely shipper and
-- receiver) are reference data that ships with the app
-- (src/fixtures/freight_leads.json). This table holds only what a person
-- types on the Leads page, one row per lane: owner, next step, due day,
-- status and notes. Keeping them apart means a new import of the lane sheet
-- can never overwrite it.
--
-- Additive and safe to run twice: one new table, one index, one policy.
-- Nothing existing is changed.
--
-- Access is the same as the existing `leads` table (0011): the dispatch app
-- runs on the anon key behind the staff gate, so the anon key can read and
-- write. Where staff sign-in (0045) is installed, the last block gives a
-- signed-in staff session the same access and nobody else. If the desk later
-- stops using the anon key, replace the policy below with one for
-- `authenticated` using public.staff_can('leads').

create table if not exists public.freight_lead_tracking (
  -- Lane key from the app, e.g. 'LRD+ELP>BMI'.
  lane_key text primary key,
  -- Staff id from the roster; '' = nobody yet.
  owner_id text not null default '',
  owner_name text not null default '',
  next_step text not null default '',
  -- UTC calendar day.
  due_date date,
  status text not null default 'new'
    check (status in ('new', 'working', 'won', 'dropped')),
  notes text not null default '',
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

comment on table public.freight_lead_tracking is
  'Sales list of freight lanes: owner, next step, due day, status and notes typed by staff. One row per lane. Internal only.';

create index if not exists freight_lead_tracking_status_idx
  on public.freight_lead_tracking (status);

alter table public.freight_lead_tracking enable row level security;

-- Dispatcher UI uses the anon key (local staff gate), as for `leads`.
drop policy if exists anon_all_freight_lead_tracking on public.freight_lead_tracking;
create policy anon_all_freight_lead_tracking on public.freight_lead_tracking
  for all to anon
  using (true)
  with check (true);

grant select, insert, update, delete on public.freight_lead_tracking to anon;

-- A signed-in staff session keeps what the anon key has (0045, section 6).
do $$
begin
  if to_regprocedure('public.staff_sync_session_access()') is not null then
    perform public.staff_sync_session_access();
  end if;
end $$;
