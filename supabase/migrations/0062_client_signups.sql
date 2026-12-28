-- OnFly Air OS — migration 0062
-- New client sign-ups sent from the public /client page.
--
-- Why: the page used to write straight into public.clients. That table is
-- closed to the public key, so on the live site a client saw "You're set up"
-- and nothing reached the desk. This gives the page a place of its own, the
-- same way 0059 does for operator forms and ground sign-ups:
--   * anyone may add a sign-up, and nothing else: no read, change or delete;
--   * only signed-in staff read them and mark them added or dismissed;
--   * what the client sent is never changed afterwards.
-- A person on the desk puts a sign-up on the client list. Nothing here writes
-- to public.clients.
--
-- Additive only: one new table and two new functions. Existing tables,
-- functions and rules are left alone. Safe to run twice.

do $$
begin
  if to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.current_staff_id()') is null then
    raise exception 'Run migration 0045_staff_auth.sql first';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 1. The table
-- ---------------------------------------------------------------------------
--   client_id   the client the desk put this sign-up on (the app's own id)
--   status      pending | added | dismissed
create table if not exists public.client_signups (
  id uuid primary key,
  created_at timestamptz not null default now(),
  company_name text not null,
  contact_name text not null,
  email text not null,
  phone text not null,
  invoice_email text,
  notes text,
  status text not null default 'pending',
  client_id text,
  reviewed_by text,
  reviewed_by_name text,
  reviewed_at timestamptz,
  constraint client_signups_company_len check (char_length(company_name) between 2 and 120),
  constraint client_signups_contact_len check (char_length(contact_name) between 2 and 80),
  constraint client_signups_email check (
    char_length(email) between 5 and 160 and email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[A-Za-z]{2,}$'
  ),
  constraint client_signups_phone_len check (char_length(phone) between 10 and 32),
  constraint client_signups_invoice_email check (
    invoice_email is null
    or (char_length(invoice_email) between 5 and 160
        and invoice_email ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+\.[A-Za-z]{2,}$')
  ),
  constraint client_signups_notes_len check (notes is null or char_length(notes) <= 1500),
  constraint client_signups_status check (status in ('pending', 'added', 'dismissed')),
  constraint client_signups_client_len check (client_id is null or char_length(client_id) <= 100),
  constraint client_signups_reviewer_len check (
    (reviewed_by is null or char_length(reviewed_by) <= 200)
    and (reviewed_by_name is null or char_length(reviewed_by_name) <= 200)
  )
);

comment on table public.client_signups is
  'New client sign-ups sent from the public /client page. Anyone may add one; only signed-in staff can read them. What was sent is never changed, and rows are never deleted. Staff put a sign-up on the client list themselves.';

create index if not exists client_signups_created_idx
  on public.client_signups (created_at desc);

-- ---------------------------------------------------------------------------
-- 2. The flood brake: 100 sign-ups in 24 hours
-- ---------------------------------------------------------------------------
-- Runs as its owner because the public key cannot count rows it may not read.
-- Volatile so one request carrying thousands of rows stops at the limit too.
create or replace function public.client_signups_has_room()
returns boolean
language sql
volatile
security definer
set search_path = public
as $$
  select count(*) < 100
    from public.client_signups
   where created_at > now() - interval '24 hours'
$$;

comment on function public.client_signups_has_room() is
  'Flood brake for the public client form: true while fewer than 100 sign-ups arrived in the last 24 hours.';

revoke all on function public.client_signups_has_room() from public;
grant execute on function public.client_signups_has_room() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. What arrives stays as it arrived
-- ---------------------------------------------------------------------------
-- On insert: pending, on no client, no reviewer, the database's own clock.
-- On update: only the status and the client can change. The reviewer is
-- stamped from the signed-in staff member, whatever the request said.
create or replace function public.client_signups_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  next_status text;
  next_client text;
  me text;
  my_name text;
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.status := 'pending';
    new.client_id := null;
    new.reviewed_by := null;
    new.reviewed_by_name := null;
    new.reviewed_at := null;
    return new;
  end if;

  next_status := new.status;
  next_client := new.client_id;
  new := old;
  new.status := next_status;
  new.client_id := next_client;

  if new.status is distinct from old.status or new.client_id is distinct from old.client_id then
    select s.id, s.name into me, my_name
      from public.staff_directory s
     where s.id = public.current_staff_id()
       and s.active
     limit 1;
    if me is not null then
      new.reviewed_by := me;
      new.reviewed_by_name := my_name;
      new.reviewed_at := now();
    end if;
  end if;
  return new;
end
$$;

comment on function public.client_signups_guard() is
  'Keeps a client sign-up as it arrived: pending on insert, and on update only the status, the client and the reviewer can change.';

revoke all on function public.client_signups_guard() from public;
revoke all on function public.client_signups_guard() from anon;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'client_signups_guard'
       and tgrelid = 'public.client_signups'::regclass
       and not tgisinternal
  ) then
    create trigger client_signups_guard
      before insert or update on public.client_signups
      for each row execute function public.client_signups_guard();
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 4. Access rules
-- ---------------------------------------------------------------------------
alter table public.client_signups enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'client_signups'
       and policyname = 'client_signups_public_add'
  ) then
    create policy client_signups_public_add on public.client_signups
      for insert to anon, authenticated
      with check (
        status = 'pending'
        and client_id is null
        and reviewed_by is null
        and reviewed_at is null
        and public.client_signups_has_room()
      );
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'client_signups'
       and policyname = 'client_signups_staff_read'
  ) then
    create policy client_signups_staff_read on public.client_signups
      for select to authenticated
      using (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'client_signups'
       and policyname = 'client_signups_staff_change'
  ) then
    create policy client_signups_staff_change on public.client_signups
      for update to authenticated
      using (public.is_staff())
      with check (public.is_staff());
  end if;
end
$$;

-- Closed by default. The public key may add, and only the boxes a client fills
-- in: it cannot name the status, the client or the reviewer. Nobody may delete.
revoke all on public.client_signups from public;
revoke all on public.client_signups from anon;
revoke all on public.client_signups from authenticated;
grant insert (id, company_name, contact_name, email, phone, invoice_email, notes)
  on public.client_signups to anon;
grant select, insert, update on public.client_signups to authenticated;

notify pgrst, 'reload schema';
