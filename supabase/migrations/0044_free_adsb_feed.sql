-- Free aircraft feed (adsb.lol, ODbL): what we remember about each tail, a
-- call log that doubles as the usage meter, and small job state.
--
-- Server-only on purpose: row level security is ON with NO policies, so only
-- the service role (the adsb-positions function) can read or write. The app
-- gets positions through that function, never from these tables directly.
--
-- Additive and safe to run twice.

create table if not exists public.aircraft_sightings (
  tail text primary key,
  hex text,
  type_code text,
  flight text,
  lat double precision,
  lon double precision,
  alt_ft integer,
  gs_kt integer,
  track_deg real,
  vert_rate_fpm integer,
  on_ground boolean,
  -- When the position was received by the feed.
  seen_at timestamptz,
  -- Last time the feed was asked about this tail and answered.
  checked_at timestamptz,
  -- Throttle only: last time someone started asking (successful or not).
  claimed_at timestamptz,
  -- First look at which a previously seen tail was absent.
  missing_since timestamptz,
  takeoff_at timestamptz,
  takeoff_lat double precision,
  takeoff_lon double precision,
  takeoff_gap_s integer,
  landing_at timestamptz,
  landing_lat double precision,
  landing_lon double precision,
  landing_gap_s integer,
  -- True when the landing was never seen (went quiet low and slow).
  landing_inferred boolean not null default false,
  -- Keep polling until then even when no screen is open (dispatched trips).
  watch_until timestamptz,
  source text not null default 'adsblol',
  updated_at timestamptz not null default now()
);

create index if not exists aircraft_sightings_seen_idx
  on public.aircraft_sightings (seen_at desc);
create index if not exists aircraft_sightings_watch_idx
  on public.aircraft_sightings (watch_until)
  where watch_until is not null;
create index if not exists aircraft_sightings_flying_idx
  on public.aircraft_sightings (seen_at desc)
  where on_ground = false;

create table if not exists public.adsb_feed_calls (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  -- reg = named tails, sweep = every charter type, point = around an airport
  kind text not null,
  key text,
  ok boolean not null default false,
  status integer,
  count integer
);

create index if not exists adsb_feed_calls_at_idx
  on public.adsb_feed_calls (at desc);

create table if not exists public.adsb_feed_state (
  key text primary key,
  at timestamptz,
  value jsonb
);

alter table public.aircraft_sightings enable row level security;
alter table public.adsb_feed_calls enable row level security;
alter table public.adsb_feed_state enable row level security;

revoke all on public.aircraft_sightings from anon, authenticated;
revoke all on public.adsb_feed_calls from anon, authenticated;
revoke all on public.adsb_feed_state from anon, authenticated;

-- Hand out the tails that have not been asked about for p_min_interval_s and
-- mark them as being asked now, in one step, so ten screens watching the same
-- aircraft cause one request to the feed, not ten.
create or replace function public.adsb_claim_tails(
  p_tails text[],
  p_min_interval_s integer
)
returns setof public.aircraft_sightings
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.aircraft_sightings (tail)
  select distinct t
  from unnest(p_tails) as t
  where t is not null and t <> ''
  on conflict (tail) do nothing;

  return query
  with due as (
    select s.tail
    from public.aircraft_sightings s
    where s.tail = any (p_tails)
      and (
        s.claimed_at is null
        or s.claimed_at < now() - make_interval(secs => greatest(p_min_interval_s, 1))
      )
    for update skip locked
  )
  update public.aircraft_sightings u
     set claimed_at = now()
    from due
   where u.tail = due.tail
  returning u.*;
end;
$$;

-- True for the first caller in each window of a named job (sweep, area look).
create or replace function public.adsb_claim_slot(
  p_slot text,
  p_min_interval_s integer
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ok boolean;
begin
  insert into public.adsb_feed_state (key, at)
  values (p_slot, null)
  on conflict (key) do nothing;

  update public.adsb_feed_state
     set at = now()
   where key = p_slot
     and (
       at is null
       or at < now() - make_interval(secs => greatest(p_min_interval_s, 1))
     )
  returning true into v_ok;

  return coalesce(v_ok, false);
end;
$$;

revoke all on function public.adsb_claim_tails(text[], integer) from public, anon, authenticated;
revoke all on function public.adsb_claim_slot(text, integer) from public, anon, authenticated;
grant execute on function public.adsb_claim_tails(text[], integer) to service_role;
grant execute on function public.adsb_claim_slot(text, integer) to service_role;

-- Background beat: every three minutes ask the adsb-tick function to look at
-- watched tails and run the nationwide sweep when due. The function itself
-- enforces the intervals and the daily allowance, so extra calls cost nothing.
--
-- `p_functions_base_url` is the project's functions address, for example
-- https://<project-ref>.supabase.co/functions/v1 — passed in rather than
-- stored here so this file carries no project-specific values.
create or replace function public.schedule_adsb_tick(p_functions_base_url text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_url text := rtrim(p_functions_base_url, '/') || '/adsb-tick';
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron')
     or not exists (select 1 from pg_extension where extname = 'pg_net') then
    return 'pg_cron and pg_net are required';
  end if;

  perform cron.unschedule(jobid)
     from cron.job
    where jobname = 'onfly-adsb-tick';

  perform cron.schedule(
    'onfly-adsb-tick',
    '*/3 * * * *',
    format(
      $job$select net.http_post(url := %L, headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb, timeout_milliseconds := 25000)$job$,
      v_url
    )
  );
  return 'scheduled every 3 minutes: ' || v_url;
end;
$$;

revoke all on function public.schedule_adsb_tick(text) from public, anon, authenticated;
grant execute on function public.schedule_adsb_tick(text) to service_role;

-- Keep the call log from growing without bound (the meter only needs a day).
create or replace function public.adsb_prune_feed_calls()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  delete from public.adsb_feed_calls where at < now() - interval '7 days';
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.adsb_prune_feed_calls() from public, anon, authenticated;
grant execute on function public.adsb_prune_feed_calls() to service_role;
