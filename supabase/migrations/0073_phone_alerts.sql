-- OnFly Air OS — migration 0073
-- A new client request rings the team's phones until someone takes it.
--
--   staff_phones               phones with the team app, and what each wants
--   ring_open_requests()       rings for every firm request nobody has yet:
--                              at once when it arrives, then every 30 seconds
--                              for up to 10 minutes
--   the team-alert function    talks to Apple; knocks with a secret kept in
--                              the vault, so nobody else can set phones off
--
-- Nothing is sent while no phone is registered. Needs 0070 and 0071.
-- Additive, safe to run twice.

create table if not exists public.staff_phones (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null references public.staff_directory (id) on delete cascade,
  push_token text not null unique check (push_token ~ '^[0-9a-fA-F]{32,200}$'),
  label text not null default '',
  app_version text not null default '',
  -- Apple keeps test builds and real ones on two servers; the first send learns which.
  sandbox boolean not null default false,
  alerts jsonb not null default '{"requests": true, "estimates": true}',
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  gone_at timestamptz
);
comment on table public.staff_phones is 'Phones with the team app. A person sees and changes only their own, through functions.';
create index if not exists staff_phones_staff_idx on public.staff_phones (staff_id) where gone_at is null;
alter table public.staff_phones enable row level security;
revoke all on public.staff_phones from public, anon, authenticated;
grant all on public.staff_phones to service_role;

alter table public.trip_requests add column if not exists ring_count integer not null default 0;
alter table public.trip_requests add column if not exists rang_at timestamptz;

create or replace function public.save_my_phone(p_token text, p_label text default '', p_version text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me text := public.current_staff_id();
  out_alerts jsonb;
begin
  if me is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  -- A phone handed to someone else rings for them from now on.
  insert into public.staff_phones (staff_id, push_token, label, app_version)
  values (me, lower(p_token), left(coalesce(p_label, ''), 60), left(coalesce(p_version, ''), 30))
  on conflict (push_token) do update
    set staff_id = excluded.staff_id, label = excluded.label, app_version = excluded.app_version,
        last_seen_at = now(), gone_at = null,
        alerts = case when public.staff_phones.staff_id = excluded.staff_id then public.staff_phones.alerts else '{"requests": true, "estimates": true}' end
  returning alerts into out_alerts;
  return out_alerts;
end
$$;

create or replace function public.set_my_phone_alerts(p_token text, p_requests boolean, p_estimates boolean)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.staff_phones
     set alerts = jsonb_build_object('requests', coalesce(p_requests, true), 'estimates', coalesce(p_estimates, true)), last_seen_at = now()
   where push_token = lower(p_token) and staff_id = public.current_staff_id();
  return found;
end
$$;

create or replace function public.forget_my_phone(p_token text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.staff_phones set gone_at = now() where push_token = lower(p_token) and staff_id = public.current_staff_id();
  return found;
end
$$;

revoke all on function public.save_my_phone(text, text, text), public.set_my_phone_alerts(text, boolean, boolean), public.forget_my_phone(text) from public, anon;
grant execute on function public.save_my_phone(text, text, text), public.set_my_phone_alerts(text, boolean, boolean), public.forget_my_phone(text) to authenticated, service_role;

-- The knock. Made here once; only the server can read it.
do $$
begin
  if to_regclass('vault.secrets') is not null
     and not exists (select 1 from vault.secrets where name = 'team_alert_knock') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'team_alert_knock', 'Lets the database call the team-alert function');
  end if;
end
$$;

create or replace function public.team_alert_knock_ok(p_knock text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from vault.decrypted_secrets where name = 'team_alert_knock' and char_length(p_knock) = 64 and decrypted_secret = p_knock)
$$;
revoke all on function public.team_alert_knock_ok(text) from public, anon, authenticated;
grant execute on function public.team_alert_knock_ok(text) to service_role;

create or replace function public.send_team_alert(p_kind text, p_request uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  knock text;
begin
  if not exists (select 1 from public.staff_phones where gone_at is null) then
    return;
  end if;
  select decrypted_secret into knock from vault.decrypted_secrets where name = 'team_alert_knock';
  if knock is null then
    return;
  end if;
  perform net.http_post(
    url := 'https://udowzmoswudrqtjebehr.supabase.co/functions/v1/team-alert',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-team-knock', knock),
    body := jsonb_build_object('kind', p_kind, 'request_id', p_request),
    timeout_milliseconds := 15000
  );
end
$$;
revoke all on function public.send_team_alert(text, uuid) from public, anon, authenticated;
grant execute on function public.send_team_alert(text, uuid) to service_role;

create or replace function public.ring_open_requests()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  n integer := 0;
begin
  for r in
    update public.trip_requests
       set rang_at = now(), ring_count = ring_count + 1
     where status = 'new' and kind = 'firm' and ring_count < 20
       and coalesce(firm_at, created_at) > now() - interval '15 minutes'
       and (rang_at is null or rang_at < now() - interval '24 seconds')
    returning id
  loop
    perform public.send_team_alert('ring', r.id);
    n := n + 1;
  end loop;
  return n;
end
$$;
revoke all on function public.ring_open_requests() from public, anon, authenticated;
grant execute on function public.ring_open_requests() to service_role;

-- When a request arrives, turns firm, is taken, or is closed.
create or replace function public.trip_requests_alert()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- An alert that fails must never cost the client their request.
  begin
    if tg_op = 'INSERT' and new.kind = 'estimate' then
      perform public.send_team_alert('estimate', new.id);
    elsif new.status = 'new' and new.kind = 'firm' and (tg_op = 'INSERT' or old.kind = 'estimate') then
      perform public.ring_open_requests();
    elsif tg_op = 'UPDATE' and old.status = 'new' and new.status <> 'new' and new.ring_count > 0 then
      perform public.send_team_alert('taken', new.id);
    end if;
  exception when others then
    raise warning 'team alert not sent: %', sqlerrm;
  end;
  return null;
end
$$;
revoke all on function public.trip_requests_alert() from public, anon, authenticated;
drop trigger if exists trip_requests_alert on public.trip_requests;
create trigger trip_requests_alert
  after insert or update of kind, status on public.trip_requests
  for each row execute function public.trip_requests_alert();

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('onfly-ring-requests', '30 seconds', 'select public.ring_open_requests()');
  end if;
end
$$;

notify pgrst, 'reload schema';
