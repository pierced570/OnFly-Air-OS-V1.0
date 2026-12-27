-- 0047_operator_app.sql
-- Operator app: rate asks (a trip offer at a stated number, answered yes/no),
-- the operator home link, and invoice upload from that link.
--
-- Additive and idempotent. Nothing existing is changed: no policy, no grant,
-- no column type. Every new column is nullable.
--
-- Privacy model: an operator's browser never reads a table. It calls the
-- security-definer functions below with its private token and gets back only
-- that operator's own rows, cut down to safe fields — no other operator's
-- name, answer or rate, no client name or contact, no client price.

-- ---------------------------------------------------------------------------
-- 1. Rate ask terms and answer, beside the trip offer they ride on
-- ---------------------------------------------------------------------------
alter table offers add column if not exists ask_rate numeric;
alter table offers add column if not exists ask_distance_nm numeric;
alter table offers add column if not exists ask_flight_min integer;
alter table offers add column if not exists ask_aircraft_class text;
alter table offers add column if not exists ask_when_label text;
alter table offers add column if not exists ask_route text;
alter table offers add column if not exists ask_prepared_at timestamptz;
alter table offers add column if not exists ask_sent_at timestamptz;
alter table offers add column if not exists ask_sent_via text;
alter table offers add column if not exists ask_answer text;
alter table offers add column if not exists ask_answered_at timestamptz;
alter table offers add column if not exists ask_tail text;
alter table offers add column if not exists ask_position_min integer;

comment on column offers.ask_rate is
  'Rate ask: all-in amount offered to the operator. Null on ordinary trip offers.';
comment on column offers.ask_answer is
  'Rate ask: yes | no, written by rate_ask_answer(). Null until answered.';

-- ---------------------------------------------------------------------------
-- 2. Operator home links
-- ---------------------------------------------------------------------------
create table if not exists operator_portal_tokens (
  token text primary key,
  operator_name text not null,
  -- lower-case letters and digits of the name; see onfly_operator_key()
  operator_key text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_by text
);

create index if not exists operator_portal_tokens_key_idx
  on operator_portal_tokens (operator_key);

-- Row level security on, and no policy: the table is reachable only through
-- the functions below (and by the service role).
alter table operator_portal_tokens enable row level security;
revoke all on table operator_portal_tokens from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Small helpers (not callable from the browser)
--    Supabase grants execute on new public functions to anon and authenticated
--    by default, so every function here is revoked from those roles by name
--    and then granted only where it is meant to be called.
-- ---------------------------------------------------------------------------
create or replace function onfly_operator_key(p text)
returns text
language sql
immutable
set search_path = public
as $$
  select btrim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'))
$$;

-- offers.notes is a JSON string written by the app; older rows may be plain text.
create or replace function onfly_try_jsonb(p text)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
  v jsonb;
begin
  if p is null or btrim(p) = '' then
    return '{}'::jsonb;
  end if;
  v := p::jsonb;
  if jsonb_typeof(v) <> 'object' then
    return '{}'::jsonb;
  end if;
  return v;
exception when others then
  return '{}'::jsonb;
end
$$;

create or replace function onfly_try_numeric(p text)
returns numeric
language plpgsql
immutable
set search_path = public
as $$
begin
  if p is null or btrim(p) = '' then
    return null;
  end if;
  return p::numeric;
exception when others then
  return null;
end
$$;

revoke all on function onfly_operator_key(text) from public, anon, authenticated;
revoke all on function onfly_try_jsonb(text) from public, anon, authenticated;
revoke all on function onfly_try_numeric(text) from public, anon, authenticated;

-- One rate ask as the operator may see it. Internal: takes an offer id.
create or replace function onfly_rate_ask_view(p_offer_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'trip_label', 'T-' || t.ref,
    'status', case
      when o.state = 'selected' then 'won'
      when o.state = 'stood_down' then 'covered'
      when o.state = 'expired' then 'closed'
      when (to_jsonb(t) ->> 'discarded_at') is not null then 'closed'
      when t.state::text in ('booked', 'in_progress', 'delivered', 'invoiced', 'closed')
        then 'covered'
      when t.state::text in ('cancelled', 'lost') then 'closed'
      when o.ask_answer = 'no' or o.state = 'unavailable' then 'no'
      when o.ask_answer = 'yes' or o.state = 'quoted' then 'yes'
      else 'open'
    end,
    'route', o.ask_route,
    'distance_nm', o.ask_distance_nm,
    'flight_min', o.ask_flight_min,
    'aircraft_class', o.ask_aircraft_class,
    'when_label', o.ask_when_label,
    'rate', o.ask_rate,
    'answered_at', o.ask_answered_at,
    'answer_tail', o.ask_tail,
    'answer_position_min', o.ask_position_min
  )
  from offers o
  join trips t on t.id = o.trip_id
  where o.id = p_offer_id
    and o.ask_rate is not null
$$;

revoke all on function onfly_rate_ask_view(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. Rate ask: read one, answer one (operator's link, no login)
-- ---------------------------------------------------------------------------
create or replace function rate_ask_get(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  if p_token is null or length(btrim(p_token)) < 12 then
    return null;
  end if;
  select o.id into v_id
  from offers o
  where o.magic_token = btrim(p_token)
    and o.ask_rate is not null;
  if v_id is null then
    return null;
  end if;
  return onfly_rate_ask_view(v_id);
end
$$;

-- Yes becomes a quote at the stated rate (so the normal award works on it);
-- no becomes unavailable. An ask that is no longer open is returned unchanged.
create or replace function rate_ask_answer(
  p_token text,
  p_available boolean,
  p_tail text default null,
  p_position_min integer default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_offer offers%rowtype;
  v_view jsonb;
  v_notes jsonb;
  v_tail text := nullif(upper(btrim(coalesce(p_tail, ''))), '');
  v_pos integer := case when p_position_min between 0 and 2880 then p_position_min end;
begin
  if p_token is null or length(btrim(p_token)) < 12 or p_available is null then
    return null;
  end if;

  select * into v_offer
  from offers
  where magic_token = btrim(p_token)
    and ask_rate is not null
  for update;
  if not found then
    return null;
  end if;

  v_view := onfly_rate_ask_view(v_offer.id);
  if coalesce(v_view ->> 'status', '') <> 'open' then
    return v_view;
  end if;

  if v_tail is not null and v_tail !~ '^[A-Z0-9-]{2,10}$' then
    v_tail := null;
  end if;

  if p_available then
    v_notes := onfly_try_jsonb(v_offer.notes);
    -- Keep a plain-text note rather than overwrite it.
    if v_notes = '{}'::jsonb and coalesce(btrim(v_offer.notes), '') <> ''
       and left(btrim(v_offer.notes), 1) <> '{' then
      v_notes := jsonb_build_object('offer_notes', v_offer.notes);
    end if;
    if v_tail is not null then
      v_notes := v_notes || jsonb_build_object('tail', v_tail);
    end if;
    if coalesce(v_notes ->> 'type_name', '') = '' then
      v_notes := v_notes || jsonb_build_object('type_name', v_offer.ask_aircraft_class);
    end if;

    update offers
    set state = 'quoted',
        replied_at = now(),
        price_net = ask_rate,
        time_to_position_min = coalesce(v_pos, time_to_position_min),
        notes = v_notes::text,
        ask_answer = 'yes',
        ask_answered_at = now(),
        ask_tail = v_tail,
        ask_position_min = v_pos
    where id = v_offer.id;
  else
    update offers
    set state = 'unavailable',
        replied_at = now(),
        ask_answer = 'no',
        ask_answered_at = now()
    where id = v_offer.id;
  end if;

  begin
    insert into trip_events (trip_id, actor, kind, payload)
    values (
      v_offer.trip_id,
      'operator',
      'rate_ask_answered',
      jsonb_build_object(
        'offer_id', v_offer.id,
        'answer', case when p_available then 'yes' else 'no' end,
        'rate', v_offer.ask_rate,
        'tail', v_tail,
        'position_min', v_pos
      )
    );
  exception when others then
    null; -- the answer stands even if the log row is refused
  end;

  return onfly_rate_ask_view(v_offer.id);
end
$$;

revoke all on function rate_ask_get(text) from public, anon, authenticated;
revoke all on function rate_ask_answer(text, boolean, text, integer) from public, anon, authenticated;
grant execute on function rate_ask_get(text) to anon, authenticated;
grant execute on function rate_ask_answer(text, boolean, text, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. Operator home: this operator's offers, jobs and flights — nothing else
-- ---------------------------------------------------------------------------
create or replace function operator_home(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tok operator_portal_tokens%rowtype;
  v_trips jsonb;
begin
  if p_token is null or length(btrim(p_token)) < 16 then
    return null;
  end if;
  select * into v_tok
  from operator_portal_tokens
  where token = btrim(p_token)
    and revoked_at is null
    and expires_at > now();
  if not found then
    return null;
  end if;

  with mine as (
    -- this operator's own offer on each trip (the furthest-along one)
    select distinct on (o.trip_id) o.*
    from offers o
    where onfly_operator_key(onfly_try_jsonb(o.notes) ->> 'operator_name') = v_tok.operator_key
    order by o.trip_id,
      case o.state
        when 'selected' then 0
        when 'quoted' then 1
        when 'available' then 2
        when 'pinged' then 3
        when 'unavailable' then 4
        when 'stood_down' then 5
        else 6
      end
  ),
  base as (
    select
      t.id,
      t.ref,
      t.state::text as state,
      to_jsonb(t) as tj,
      coalesce(to_jsonb(t) -> 'session_meta' -> 'quick', '{}'::jsonb) as quick,
      m.id as offer_id,
      m.state as offer_state,
      m.magic_token,
      m.price_net,
      onfly_try_jsonb(m.notes) as offer_notes,
      m.ask_rate, m.ask_distance_nm, m.ask_flight_min, m.ask_aircraft_class,
      m.ask_when_label, m.ask_route, m.ask_sent_at, m.ask_answer, m.ask_answered_at
    from trips t
    left join mine m on m.trip_id = t.id
    where (to_jsonb(t) ->> 'discarded_at') is null
  ),
  scoped as (
    select b.*,
      onfly_operator_key(b.quick ->> 'operator_name') = v_tok.operator_key as quick_main,
      onfly_operator_key(b.quick -> 'operator2' ->> 'operator_name') = v_tok.operator_key
        as quick_second
    from base b
  ),
  picked as (
    select s.*,
      (
        s.state in ('booked', 'in_progress', 'delivered', 'invoiced', 'closed')
        and (coalesce(s.offer_state, '') = 'selected' or s.quick_main or s.quick_second)
      ) as booked,
      exists (
        select 1 from trip_legs l where l.trip_id = s.id and l.type::text = 'air_leg'
      ) as has_air
    from scoped s
    where s.offer_id is not null or s.quick_main or s.quick_second
    order by s.ref desc
    limit 400
  )
  select coalesce(jsonb_agg(x.j order by x.ref desc), '[]'::jsonb)
  into v_trips
  from (
    select p.ref,
      jsonb_build_object(
        'id', p.id,
        'label', 'T-' || p.ref,
        'state', p.state,
        'lane', coalesce(p.tj ->> 'lane_label', ''),
        'when_label', coalesce(p.tj ->> 'ready_label', ''),
        'booked', p.booked,
        'agreed_amount', case
          when not p.booked then null
          when p.quick_second and not p.quick_main and coalesce(p.offer_state, '') <> 'selected'
            then onfly_try_numeric(p.quick -> 'operator2' ->> 'cost')
          when coalesce(p.offer_state, '') = 'selected' and p.price_net is not null
            then p.price_net
          else onfly_try_numeric(p.quick ->> 'vendor_cost')
        end,
        'tail', case
          when not p.booked then null
          when p.quick_second and not p.quick_main and coalesce(p.offer_state, '') <> 'selected'
            then p.quick -> 'operator2' ->> 'tail'
          else coalesce(nullif(p.offer_notes ->> 'tail', ''), p.quick ->> 'tail')
        end,
        'offer', case
          when p.offer_id is null then null
          else jsonb_build_object(
            'token', p.magic_token,
            'state', p.offer_state,
            'price_net', case when p.booked or p.ask_rate is not null then p.price_net end,
            'ask', case
              when p.ask_rate is null then null
              else jsonb_build_object(
                'route', p.ask_route,
                'distance_nm', p.ask_distance_nm,
                'flight_min', p.ask_flight_min,
                'aircraft_class', p.ask_aircraft_class,
                'when_label', p.ask_when_label,
                'rate', p.ask_rate,
                'sent_at', p.ask_sent_at,
                'answer', p.ask_answer,
                'answered_at', p.ask_answered_at
              )
            end
          )
        end,
        'legs', case
          when not p.booked then '[]'::jsonb
          else coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'id', l.id,
                'seq', l.seq,
                'type', l.type::text,
                'label', coalesce(to_jsonb(l) ->> 'label', ''),
                'status', l.status::text,
                'origin', l.from_ref ->> 'icao',
                'dest', l.to_ref ->> 'icao',
                'est_start', l.est_start,
                'est_end', l.est_end,
                'actual_start', l.actual_start,
                'actual_end', l.actual_end,
                'step_token', case
                  when p.state in ('booked', 'in_progress')
                    and coalesce(to_jsonb(l) ->> 'one_tap_token', '') <> ''
                    and (to_jsonb(l) ->> 'one_tap_token') not like 'expired-%'
                    then to_jsonb(l) ->> 'one_tap_token'
                end
              )
              order by l.seq
            )
            from trip_legs l
            where l.trip_id = p.id
              and (not p.has_air or l.type::text in ('position', 'air_leg', 'offload'))
          ), '[]'::jsonb)
        end,
        'invoices', case
          when not p.booked then '[]'::jsonb
          else coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'invoice_number', coalesce(d.parsed ->> 'invoice_number', ''),
                'amount', onfly_try_numeric(d.parsed ->> 'amount'),
                'due_date', d.parsed ->> 'due_date',
                'at', coalesce(d.rendered_at, d.created_at)
              )
              order by d.created_at
            )
            from documents d
            where d.trip_id = p.id
              and d.kind = 'operator_invoice'
              and onfly_operator_key(d.parsed ->> 'operator_name') = v_tok.operator_key
          ), '[]'::jsonb)
        end
      ) as j
    from picked p
  ) x;

  return jsonb_build_object(
    'operator_name', v_tok.operator_name,
    'trips', coalesce(v_trips, '[]'::jsonb)
  );
end
$$;

revoke all on function operator_home(text) from public, anon, authenticated;
grant execute on function operator_home(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Invoice upload from the operator home
--    The file itself goes to the trip-docs bucket (same path proof-of-delivery
--    photos use). This records it as a trip document of kind operator_invoice.
-- ---------------------------------------------------------------------------
create or replace function operator_invoice_submit(
  p_token text,
  p_trip_id uuid,
  p_storage_path text,
  p_invoice_number text,
  p_amount numeric,
  p_due_date date,
  p_file_name text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_tok operator_portal_tokens%rowtype;
  v_number text := left(btrim(coalesce(p_invoice_number, '')), 60);
  v_ok boolean;
  v_doc uuid;
begin
  if p_token is null or length(btrim(p_token)) < 16 or p_trip_id is null then
    return null;
  end if;
  select * into v_tok
  from operator_portal_tokens
  where token = btrim(p_token)
    and revoked_at is null
    and expires_at > now();
  if not found then
    return null;
  end if;

  if v_number = '' or p_amount is null or p_amount <= 0 then
    return null;
  end if;
  -- The file must sit in this trip's own invoice folder.
  if coalesce(p_storage_path, '') not like p_trip_id::text || '/operator_invoice/%' then
    return null;
  end if;

  -- Only the operator who flew (or is flying) this trip may invoice it.
  select exists (
    select 1
    from trips t
    where t.id = p_trip_id
      and t.state::text in ('booked', 'in_progress', 'delivered', 'invoiced', 'closed')
      and (
        exists (
          select 1 from offers o
          where o.trip_id = t.id
            and o.state = 'selected'
            and onfly_operator_key(onfly_try_jsonb(o.notes) ->> 'operator_name')
              = v_tok.operator_key
        )
        or onfly_operator_key(to_jsonb(t) -> 'session_meta' -> 'quick' ->> 'operator_name')
          = v_tok.operator_key
        or onfly_operator_key(
          to_jsonb(t) -> 'session_meta' -> 'quick' -> 'operator2' ->> 'operator_name'
        ) = v_tok.operator_key
      )
  ) into v_ok;
  if not v_ok then
    return null;
  end if;

  insert into documents (trip_id, kind, storage_path, parsed, rendered_at)
  values (
    p_trip_id,
    'operator_invoice',
    p_storage_path,
    jsonb_build_object(
      'title', 'Invoice ' || v_number || ' · ' || v_tok.operator_name,
      'operator_name', v_tok.operator_name,
      'invoice_number', v_number,
      'amount', p_amount,
      'due_date', p_due_date,
      'file_name', coalesce(p_file_name, ''),
      'submitted_via', 'operator_app'
    ),
    now()
  )
  returning id into v_doc;

  begin
    insert into trip_events (trip_id, actor, kind, payload)
    values (
      p_trip_id,
      'operator',
      'operator_invoice_received',
      jsonb_build_object(
        'document_id', v_doc,
        'operator_name', v_tok.operator_name,
        'invoice_number', v_number,
        'amount', p_amount,
        'due_date', p_due_date
      )
    );
  exception when others then
    null;
  end;

  return jsonb_build_object('ok', true, 'document_id', v_doc);
end
$$;

revoke all on function operator_invoice_submit(text, uuid, text, text, numeric, date, text)
  from public, anon, authenticated;
grant execute on function operator_invoice_submit(text, uuid, text, text, numeric, date, text)
  to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 7. Issuing and revoking operator home links (staff)
--    Granted to signed-in (authenticated) users only. A link opens that
--    operator's statement, so the public (anon) key must not be able to mint
--    one for any operator name it likes.
--    Client-portal users are "authenticated" as well, so both functions also
--    check public.is_staff() (from 0045, which must be applied first).
--
--    Until staff sign in through Supabase Auth, the staff app talks to the
--    database as anon and the "Copy operator link" button will be refused.
--    Two ways to issue links in the meantime:
--      a) from the SQL editor:
--           select operator_portal_token_issue('Operator name');
--         then send  <app url>/op/<token>
--      b) accept the risk and let the staff app do it, by running the two
--         grants at the very bottom of this file (left commented out on
--         purpose). Anyone who has the public key could then create a link
--         for an operator and read that operator's flights and agreed amounts.
-- ---------------------------------------------------------------------------
create or replace function operator_portal_token_issue(
  p_operator_name text,
  p_days integer default 180
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_name text := btrim(regexp_replace(coalesce(p_operator_name, ''), '\s+', ' ', 'g'));
  v_key text := onfly_operator_key(p_operator_name);
  v_days integer := least(730, greatest(1, coalesce(p_days, 180)));
  v_row operator_portal_tokens%rowtype;
  v_by text;
begin
  -- Signed-in clients are "authenticated" too. Only staff may do this from a
  -- browser; the SQL editor and the service role carry no browser session.
  if coalesce(auth.jwt() ->> 'role', '') in ('anon', 'authenticated')
     and not public.is_staff() then
    raise exception 'Staff sign-in required' using errcode = '42501';
  end if;

  if v_key = '' then
    raise exception 'operator name required';
  end if;

  -- One live link per operator: hand back the existing one.
  select * into v_row
  from operator_portal_tokens
  where operator_key = v_key
    and revoked_at is null
    and expires_at > now()
  order by expires_at desc
  limit 1;
  if found then
    return jsonb_build_object('token', v_row.token, 'expires_at', v_row.expires_at);
  end if;

  begin
    v_by := auth.uid()::text;
  exception when others then
    v_by := null;
  end;

  insert into operator_portal_tokens (token, operator_name, operator_key, expires_at, created_by)
  values (
    replace(gen_random_uuid()::text, '-', ''),
    v_name,
    v_key,
    now() + make_interval(days => v_days),
    v_by
  )
  returning * into v_row;

  return jsonb_build_object('token', v_row.token, 'expires_at', v_row.expires_at);
end
$$;

create or replace function operator_portal_token_revoke(p_token text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
begin
  -- Signed-in clients are "authenticated" too. Only staff may do this from a
  -- browser; the SQL editor and the service role carry no browser session.
  if coalesce(auth.jwt() ->> 'role', '') in ('anon', 'authenticated')
     and not public.is_staff() then
    raise exception 'Staff sign-in required' using errcode = '42501';
  end if;

  update operator_portal_tokens
  set revoked_at = now()
  where token = btrim(coalesce(p_token, ''))
    and revoked_at is null;
  return found;
end
$$;

revoke all on function operator_portal_token_issue(text, integer) from public, anon, authenticated;
revoke all on function operator_portal_token_revoke(text) from public, anon, authenticated;
grant execute on function operator_portal_token_issue(text, integer) to authenticated;
grant execute on function operator_portal_token_revoke(text) to authenticated;

-- Option (b) above — only if staff cannot sign in through Supabase Auth yet:
-- grant execute on function operator_portal_token_issue(text, integer) to anon;
-- grant execute on function operator_portal_token_revoke(text) to anon;

notify pgrst, 'reload schema';
