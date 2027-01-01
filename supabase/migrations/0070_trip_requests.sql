-- OnFly Air OS — migration 0070
-- A client's request, sent from the portal, kept where the whole desk can see it.
--
-- Until now the full request lived only in the client's own browser: the desk
-- got an email and a phone ring, and the email's Review link opened an empty
-- form. Now it lands here, every desk lists it, and one person takes it.
--
--   trip_requests                  one row per request
--   submit_trip_request()          the portal: add one, or turn an estimate
--                                  into a firm quote request (same id)
--   take_trip_request()            staff: "I've got it". First one wins.
--   close_trip_request()           staff: quoted, dismissed, or put back
--
-- The public can send a request and learn its number, nothing else: no read,
-- no change, no list. Rows are never deleted. Additive, safe to run twice.

do $$
begin
  if to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.current_staff_id()') is null then
    raise exception 'Run migration 0045_staff_auth.sql first';
  end if;
end
$$;

create sequence if not exists public.trip_request_ref_seq start with 10001;

create table if not exists public.trip_requests (
  id uuid primary key,
  ref bigint not null default nextval('public.trip_request_ref_seq'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- estimate: they want a rough number. firm: they want it priced and booked.
  kind text not null default 'estimate' check (kind in ('estimate', 'firm')),
  firm_at timestamptz,
  status text not null default 'new' check (status in ('new', 'taken', 'done', 'dismissed')),
  client_name text,
  email text,
  phone text,
  lane text not null default '',
  summary text not null default '',
  record jsonb not null,
  taken_by text,
  taken_by_name text,
  taken_at timestamptz,
  closed_at timestamptz,
  constraint trip_requests_record_size check (pg_column_size(record) < 200000)
);

comment on table public.trip_requests is
  'Requests sent from the client portal. Added only through submit_trip_request(); only signed-in staff can read them. Never deleted.';

create index if not exists trip_requests_open_idx on public.trip_requests (created_at desc) where status in ('new', 'taken');
create index if not exists trip_requests_created_idx on public.trip_requests (created_at desc);

alter table public.trip_requests enable row level security;
revoke all on public.trip_requests from public, anon, authenticated;
revoke all on sequence public.trip_request_ref_seq from public, anon, authenticated;
grant select on public.trip_requests to authenticated;
grant all on public.trip_requests to service_role;
grant usage on sequence public.trip_request_ref_seq to service_role;

do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'trip_requests' and policyname = 'trip_requests_staff_read') then
    create policy trip_requests_staff_read on public.trip_requests for select to authenticated using (public.is_staff());
  end if;
end
$$;

-- The portal sends a request. Sending the same id again never makes a second
-- one: it can only turn an estimate into a firm request.
create or replace function public.submit_trip_request(p_id uuid, p_kind text, p_record jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  r public.trip_requests%rowtype;
  who text := nullif(lower(btrim(left(coalesce(p_record ->> 'email', ''), 160))), '');
begin
  if p_id is null or coalesce(p_kind, '') not in ('estimate', 'firm') or jsonb_typeof(p_record) is distinct from 'object' then
    raise exception 'bad_request' using errcode = '22023';
  end if;

  if not exists (select 1 from public.trip_requests where id = p_id) then
    -- Flood brakes. Real clients send a handful; a firm request rings phones.
    if (select count(*) from public.trip_requests where created_at > now() - interval '24 hours') >= 400
       or (who is not null and (select count(*) from public.trip_requests where email = who and created_at > now() - interval '1 hour') >= 20) then
      raise exception 'too_many' using errcode = '54000';
    end if;
    insert into public.trip_requests (id, kind, firm_at, client_name, email, phone, lane, summary, record)
    values (
      p_id, p_kind, case when p_kind = 'firm' then now() end,
      nullif(btrim(left(coalesce(p_record ->> 'client_name', ''), 160)), ''),
      who,
      nullif(btrim(left(coalesce(p_record ->> 'urgent_phone', ''), 40)), ''),
      left(coalesce(p_record ->> 'lane', ''), 200),
      left(coalesce(p_record ->> 'summary', ''), 400),
      p_record
    )
    on conflict (id) do nothing;
  end if;

  -- Here already, or the estimate and the firm request crossed on the way.
  select * into r from public.trip_requests where id = p_id for update;
  if p_kind = 'firm' and r.kind = 'estimate' then
    update public.trip_requests
       set kind = 'firm', firm_at = now(), updated_at = now(), record = p_record,
           -- Asked for again as a firm price: back to the top, for anyone to take.
           status = case when status = 'taken' then 'taken' else 'new' end,
           closed_at = null
     where id = p_id
    returning * into r;
  end if;
  return jsonb_build_object('ref', r.ref, 'kind', r.kind);
end
$$;

revoke all on function public.submit_trip_request(uuid, text, jsonb) from public;
grant execute on function public.submit_trip_request(uuid, text, jsonb) to anon, authenticated, service_role;

-- "I've got it." One statement, so two people tapping together cannot both win.
create or replace function public.take_trip_request(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me text := public.current_staff_id();
  r public.trip_requests%rowtype;
begin
  if me is null then
    raise exception 'Sign in with a code first.' using errcode = '42501';
  end if;
  update public.trip_requests
     set status = 'taken', taken_by = me, taken_at = now(), updated_at = now(), closed_at = null,
         taken_by_name = (select name from public.staff_directory where id = me)
   where id = p_id and status = 'new'
  returning * into r;
  if r.id is null then
    select * into r from public.trip_requests where id = p_id;
    if r.id is null then
      raise exception 'That request was not found.' using errcode = 'P0002';
    end if;
  end if;
  return jsonb_build_object('mine', r.status = 'taken' and r.taken_by = me, 'status', r.status, 'taken_by_name', r.taken_by_name);
end
$$;

revoke all on function public.take_trip_request(uuid) from public, anon;
grant execute on function public.take_trip_request(uuid) to authenticated, service_role;

create or replace function public.close_trip_request(p_id uuid, p_status text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  me text := public.current_staff_id();
begin
  if me is null then
    raise exception 'Sign in with a code first.' using errcode = '42501';
  end if;
  if coalesce(p_status, '') not in ('done', 'dismissed', 'new') then
    raise exception 'bad_request' using errcode = '22023';
  end if;
  update public.trip_requests
     set status = p_status, updated_at = now(),
         closed_at = case when p_status = 'new' then null else now() end,
         taken_by = case when p_status = 'new' then null else coalesce(taken_by, me) end,
         taken_by_name = case when p_status = 'new' then null else coalesce(taken_by_name, (select name from public.staff_directory where id = me)) end,
         taken_at = case when p_status = 'new' then null else coalesce(taken_at, now()) end
   where id = p_id;
  return found;
end
$$;

revoke all on function public.close_trip_request(uuid, text) from public, anon;
grant execute on function public.close_trip_request(uuid, text) to authenticated, service_role;

-- People on a trip (the client's contact, the pilot, the driver). The app has
-- always sent them; this table had no column for their company and no rule that
-- let staff save them, so they stayed on the computer that typed them.
alter table public.trip_participants add column if not exists company text;
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'trip_participants' and policyname = 'trip_participants_staff_read') then
    create policy trip_participants_staff_read on public.trip_participants for select to authenticated using (public.is_staff());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'trip_participants' and policyname = 'trip_participants_staff_add') then
    create policy trip_participants_staff_add on public.trip_participants for insert to authenticated with check (public.is_staff());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'trip_participants' and policyname = 'trip_participants_staff_change') then
    create policy trip_participants_staff_change on public.trip_participants for update to authenticated using (public.is_staff()) with check (public.is_staff());
  end if;
end
$$;

notify pgrst, 'reload schema';
