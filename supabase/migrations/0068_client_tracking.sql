-- OnFly Air OS — migration 0068
-- The client's tracking page on live: its times, tail and stops, and who may
-- change what an invoice says about paying.
--
-- Live still had the first version of portal_trips, and none of the functions
-- the tracking link uses for its ETA steps (0033, 0037, 0039). A client opening
-- a link saw the trip with no times on it.
--
-- Additive, and safe to run more than once. A client never sees a cost, a
-- margin, an operator's name or the desk's notes: this view leaves the notes
-- column blank on purpose.

create or replace view public.portal_trips
with (security_invoker = true)
as
select
  t.id,
  t.ref,
  t.state,
  t.lane_label,
  t.payload_summary,
  t.ready_label,
  t.ready_at,
  t.deadline,
  t.po_number,
  t.mode,
  t.payload_kind,
  t.origin,
  t.destination,
  t.client_id,
  t.created_at,
  t.updated_at,
  coalesce(t.service_pattern, nullif(t.session_meta ->> 'service_pattern', '')) as service_pattern,
  coalesce(to_char(t.promised_delivery at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), nullif(t.session_meta ->> 'promised_delivery', '')) as promised_delivery,
  nullif(trim(coalesce(t.session_meta ->> 'code', '')), '') as code,
  nullif(trim(coalesce(
    nullif(t.session_meta -> 'quick' ->> 'tail', ''),
    nullif(t.session_meta -> 'hard_quote' -> 'options' -> 0 ->> 'tail', ''),
    '')), '') as tail,
  nullif(trim(coalesce(
    nullif(t.session_meta -> 'quick' ->> 'aircraft_type', ''),
    nullif(t.session_meta -> 'hard_quote' -> 'options' -> 0 ->> 'type_name', ''),
    '')), '') as aircraft_type,
  nullif(trim(coalesce(t.session_meta ->> 'portal_pickup_address', '')), '') as portal_pickup_address,
  nullif(trim(coalesce(t.session_meta ->> 'portal_dropoff_address', '')), '') as portal_dropoff_address,
  t.session_meta -> 'portal_pickup_stop' as portal_pickup_stop,
  t.session_meta -> 'portal_dropoff_stop' as portal_dropoff_stop,
  coalesce(t.session_meta -> 'portal_pax_names', '[]'::jsonb) as portal_pax_names,
  null::text as cargo_notes,
  case t.session_meta -> 'quick' ->> 'cargo_only' when 'true' then true when 'false' then false end as cargo_only,
  case when jsonb_typeof(t.session_meta -> 'eta_chain') = 'array'
    then t.session_meta -> 'eta_chain' else '[]'::jsonb end as eta_chain,
  case when jsonb_typeof(t.session_meta -> 'portal_chat') = 'array'
    then t.session_meta -> 'portal_chat' else '[]'::jsonb end as portal_chat
from public.trips t;

grant select on public.portal_trips to anon, authenticated;

create or replace function public.portal_trip_by_token(p_token text)
returns setof public.portal_trips
language sql
stable
security definer
set search_path = public
as $$
  select pt.*
    from portal_track_tokens tok
    join portal_trips pt on pt.id = tok.trip_id
   where tok.token = p_token
     and (tok.expires_at is null or tok.expires_at > now())
   limit 1;
$$;

-- The ETA steps for the holder of a tracking link, and nobody else.
create or replace function public.portal_eta_nodes_by_token(p_token text)
returns setof public.trip_eta_nodes
language sql
stable
security definer
set search_path = public
as $$
  select n.*
    from portal_track_tokens tok
    join trip_eta_nodes n on n.trip_id = tok.trip_id
   where tok.token = p_token
     and (tok.expires_at is null or tok.expires_at > now())
   order by n.seq;
$$;

revoke all on function public.portal_eta_nodes_by_token(text) from public;
grant execute on function public.portal_eta_nodes_by_token(text) to anon, authenticated;

-- The tail and type of the aircraft on the trip. Never the operator or the cost.
create or replace function public.portal_award_by_token(p_token text)
returns table (tail text, aircraft_type text)
language sql
stable
security definer
set search_path = public
as $$
  select
    coalesce(nullif(trim(coalesce(public.onfly_try_jsonb(o.notes) ->> 'tail', '')), ''), nullif(trim(coalesce(a.tail, '')), ''), pt.tail),
    coalesce(nullif(trim(coalesce(public.onfly_try_jsonb(o.notes) ->> 'type_name', '')), ''), nullif(trim(coalesce(a.type_name, '')), ''), pt.aircraft_type)
  from portal_track_tokens tok
  join portal_trips pt on pt.id = tok.trip_id
  left join lateral (
    select o2.notes, o2.aircraft_id
      from offers o2
     where o2.trip_id = pt.id and o2.state = 'selected'
     order by o2.updated_at desc nulls last
     limit 1
  ) o on true
  left join aircraft a on a.id = o.aircraft_id
  where tok.token = p_token
    and (tok.expires_at is null or tok.expires_at > now())
  limit 1;
$$;

revoke all on function public.portal_award_by_token(text) from public;
grant execute on function public.portal_award_by_token(text) to anon, authenticated;

-- What invoices say about paying can carry bank details: only staff with the
-- Financials section may change it. Every other setting is saved as before.
create or replace function public.staff_settings_invoice_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(new.key, '') = 'invoice_pay_lines' and not public.staff_can('financials') then
    raise exception 'Only staff with Financials can change how clients pay.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke all on function public.staff_settings_invoice_guard() from public, anon, authenticated;

drop trigger if exists staff_settings_invoice_guard on public.staff_settings;
create trigger staff_settings_invoice_guard
  before insert or update on public.staff_settings
  for each row execute function public.staff_settings_invoice_guard();

notify pgrst, 'reload schema';
