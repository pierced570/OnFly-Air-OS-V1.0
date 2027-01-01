-- OnFly Air OS — migration 0071
-- Staff sign in with their email and a password, plus a code by email the
-- first time on a device and every 30 days after that.
--
--   staff_credentials       sign-in email and password hash. Nobody can read
--                           or write it: only the staff-login function can.
--   staff_trusted_devices   devices that had a code in the last 30 days
--
-- The password is not kept in Supabase's own sign-in, on purpose: anyone with
-- the public key could then swap a password for a session and skip the code.
--
--   staff_set_login_email()      an admin sets someone's sign-in email
--   staff_logins()               an admin sees who is set up
--   staff_sign_out_everywhere()  a lost phone: an admin, or the person
--   staff_expire_sessions()      daily: no staff session outlives 30 days
--
-- Additive, safe to run twice.

create table if not exists public.staff_credentials (
  staff_id text primary key references public.staff_directory (id) on delete cascade,
  email text not null unique check (email = lower(email) and char_length(email) between 5 and 200 and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  password_hash text,
  password_set_at timestamptz,
  failed_count integer not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.staff_trusted_devices (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null references public.staff_directory (id) on delete cascade,
  token_hash text not null unique,
  label text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index if not exists staff_trusted_devices_staff_idx on public.staff_trusted_devices (staff_id);

comment on table public.staff_credentials is 'Staff sign-in emails and password hashes. Read and written only by the staff-login function.';
comment on table public.staff_trusted_devices is 'Devices where a staff member typed an emailed code in the last 30 days. Only a hash of each device''s token is kept.';

alter table public.staff_credentials enable row level security;
alter table public.staff_trusted_devices enable row level security;
revoke all on public.staff_credentials, public.staff_trusted_devices from public, anon, authenticated;
grant all on public.staff_credentials, public.staff_trusted_devices to service_role;

-- One wrong password. Eight in a row lock the sign-in for 15 minutes.
create or replace function public.staff_login_failed(p_staff_id text)
returns timestamptz
language sql
volatile
security definer
set search_path = public
as $$
  update public.staff_credentials
     set failed_count = case when failed_count + 1 >= 8 then 0 else failed_count + 1 end,
         locked_until = case when failed_count + 1 >= 8 then now() + interval '15 minutes' else locked_until end,
         updated_at = now()
   where staff_id = p_staff_id
  returning locked_until
$$;
revoke all on function public.staff_login_failed(text) from public, anon, authenticated;
grant execute on function public.staff_login_failed(text) to service_role;

create or replace function public.staff_is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select s.is_admin from public.staff_directory s where s.id = public.current_staff_id()), false)
$$;
revoke all on function public.staff_is_admin() from public;
grant execute on function public.staff_is_admin() to anon, authenticated, service_role;

create or replace function public.staff_sign_out_everywhere(p_staff_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  if not (public.staff_is_admin() or public.current_staff_id() = p_staff_id) then
    raise exception 'Only an admin can do that.' using errcode = '42501';
  end if;
  update public.staff_trusted_devices set revoked_at = now() where staff_id = p_staff_id and revoked_at is null;
  delete from auth.sessions s using auth.users u
   where u.id = s.user_id and u.raw_app_meta_data ->> 'staff_id' = p_staff_id;
  get diagnostics n = row_count;
  return n;
end
$$;
revoke all on function public.staff_sign_out_everywhere(text) from public, anon;
grant execute on function public.staff_sign_out_everywhere(text) to authenticated, service_role;

create or replace function public.staff_set_login_email(p_staff_id text, p_email text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  next_email text := lower(btrim(coalesce(p_email, '')));
  was text;
begin
  if not public.staff_is_admin() then
    raise exception 'Only an admin can set a sign-in email.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.staff_directory where id = p_staff_id) then
    raise exception 'That person is not on the staff list.' using errcode = 'P0002';
  end if;
  if next_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
    raise exception 'That is not an email address.' using errcode = '22023';
  end if;
  if exists (select 1 from public.staff_credentials where email = next_email and staff_id <> p_staff_id) then
    raise exception 'Someone else already signs in with that email.' using errcode = '23505';
  end if;
  select email into was from public.staff_credentials where staff_id = p_staff_id;
  insert into public.staff_credentials (staff_id, email) values (p_staff_id, next_email)
  on conflict (staff_id) do update set email = excluded.email, updated_at = now();
  -- A new address starts clean: old password and devices no longer count.
  if was is not null and was <> next_email then
    update public.staff_credentials set password_hash = null, password_set_at = null, failed_count = 0, locked_until = null where staff_id = p_staff_id;
    update public.staff_trusted_devices set revoked_at = now() where staff_id = p_staff_id and revoked_at is null;
  end if;
end
$$;
revoke all on function public.staff_set_login_email(text, text) from public, anon;
grant execute on function public.staff_set_login_email(text, text) to authenticated, service_role;

create or replace function public.staff_logins()
returns table (staff_id text, email text, has_password boolean, devices integer, last_used_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if not public.staff_is_admin() then
    raise exception 'Only an admin can see this.' using errcode = '42501';
  end if;
  return query
    select c.staff_id, c.email, c.password_hash is not null,
           (select count(*)::integer from public.staff_trusted_devices d where d.staff_id = c.staff_id and d.revoked_at is null and d.expires_at > now()),
           (select max(d.last_used_at) from public.staff_trusted_devices d where d.staff_id = c.staff_id)
      from public.staff_credentials c;
end
$$;
revoke all on function public.staff_logins() from public, anon;
grant execute on function public.staff_logins() to authenticated, service_role;

-- The app asks for a code every 30 days. This is the lock behind it: a staff
-- session older than that stops working whatever the app does.
create or replace function public.staff_expire_sessions()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  delete from auth.sessions s using auth.users u
   where u.id = s.user_id
     and u.raw_app_meta_data ? 'staff_id'
     and s.created_at < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from public.staff_trusted_devices where expires_at < now() - interval '60 days';
  return n;
end
$$;
revoke all on function public.staff_expire_sessions() from public, anon, authenticated;
grant execute on function public.staff_expire_sessions() to service_role;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('onfly-staff-sessions-30d', '17 9 * * *', 'select public.staff_expire_sessions()');
  end if;
end
$$;

notify pgrst, 'reload schema';
