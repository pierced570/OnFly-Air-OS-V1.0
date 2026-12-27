-- Real staff sign-in.
--
-- Until now "staff sign-in" was a choice made in the browser and the app
-- talked to the database anonymously. This adds what a real session needs:
--
--   1. staff_directory.email            optional second place to send a code
--   2. staff_login_codes                one-time sign-in codes (hashes only)
--   3. is_staff() / staff_can(section)  what row-level security asks
--   4. current_staff_id()               who is signed in (for "posted by")
--   5. staff_login_take_attempt()       counts a guess before it is checked
--   6. staff_sync_session_access()      a signed-in dispatcher keeps the desk
--
-- How a session becomes "staff": the staff-login edge function checks the
-- code, then signs the person in as an auth user whose app_metadata carries
-- { staff_id }. app_metadata can only be written with the service role, so
-- a browser cannot give itself a staff_id. The functions below never trust
-- the token for anything else: active / admin / sections are read from the
-- live staff_directory row, so removing someone or changing their sections
-- takes effect on their next request.
--
-- Additive and safe to run twice. Nothing existing is dropped or changed:
-- the only policies this file ever drops are the "__staff_twin" copies it
-- made itself on an earlier run.

-- 1. Optional email on the roster ------------------------------------------

alter table public.staff_directory add column if not exists email text;

comment on column public.staff_directory.email is
  'Optional. A sign-in code can be emailed here when a text cannot be sent.';

-- 2. One-time sign-in codes ------------------------------------------------

create table if not exists public.staff_login_codes (
  id uuid primary key default gen_random_uuid(),
  staff_id text not null,
  -- SHA-256 of a server secret + staff id + code. The code itself is never stored.
  code_hash text not null,
  channel text not null default 'sms',
  expires_at timestamptz not null,
  attempts integer not null default 0,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.staff_login_codes is
  'Staff sign-in codes. Service role only: row-level security is on and there are no policies.';

create index if not exists staff_login_codes_staff_created_idx
  on public.staff_login_codes (staff_id, created_at desc);

-- Removing someone from the roster removes their pending codes. Skipped
-- (with a notice) if the live roster has no unique id to point at, so this
-- file never fails on a schema that drifted from the migrations folder.
do $$
begin
  alter table public.staff_login_codes
    add constraint staff_login_codes_staff_id_fkey
    foreign key (staff_id) references public.staff_directory (id) on delete cascade;
exception
  when duplicate_object then null;
  when others then
    raise notice 'staff_login_codes: foreign key to staff_directory skipped (%)', sqlerrm;
end
$$;

do $$
begin
  alter table public.staff_login_codes
    add constraint staff_login_codes_channel_check check (channel in ('sms', 'email'));
exception
  when duplicate_object then null;
end
$$;

alter table public.staff_login_codes enable row level security;

revoke all on public.staff_login_codes from public;
revoke all on public.staff_login_codes from anon, authenticated;
grant select, insert, update, delete on public.staff_login_codes to service_role;

-- 3 + 4. Who is asking? ----------------------------------------------------

-- The signed-in staff member's id, or null. Null for the anon key, for a
-- portal user, and for anyone whose roster row is missing or switched off.
create or replace function public.current_staff_id()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select s.id
    from public.staff_directory s
   where s.id = nullif(auth.jwt() -> 'app_metadata' ->> 'staff_id', '')
     and s.active
   limit 1
$$;

comment on function public.current_staff_id() is
  'Roster id of the signed-in staff member, or null. Safe for anyone to call.';

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.current_staff_id() is not null
$$;

comment on function public.is_staff() is
  'True when the caller is signed in as an active staff member. Safe for anyone to call.';

-- May the signed-in staff member open this section?
--
-- Mirrors hasSection() in src/domain/staffAccess.ts (and staffCanSection()
-- in src/domain/staffAuth.ts — keep the three in step):
--   * not signed in, or switched off          -> false
--   * staff_directory.is_admin                -> true for every section
--   * 'staff_access'                          -> admins only, never granted
--   * otherwise                               -> the id is in sections
-- sections is a json array of the app's section ids, for example
-- ["board","financials","clients"]. There is no "all" value: an admin is
-- the only "everything". Finance is 'financials', the app's own id.
create or replace function public.staff_can(section text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(
    (
      select case
               when lower(btrim(coalesce(section, ''))) = '' then false
               when s.is_admin then true
               when lower(btrim(section)) = 'staff_access' then false
               else jsonb_typeof(s.sections) = 'array'
                    and s.sections ? lower(btrim(section))
             end
        from public.staff_directory s
       where s.id = nullif(auth.jwt() -> 'app_metadata' ->> 'staff_id', '')
         and s.active
       limit 1
    ),
    false
  )
$$;

comment on function public.staff_can(text) is
  'True when the signed-in staff member may open the given section (for example ''financials''). Safe for anyone to call.';

-- Anyone may ask; the answer is simply false / null when not signed in.
grant execute on function public.current_staff_id() to public;
grant execute on function public.is_staff() to public;
grant execute on function public.staff_can(text) to public;
grant execute on function public.current_staff_id() to anon, authenticated, service_role;
grant execute on function public.is_staff() to anon, authenticated, service_role;
grant execute on function public.staff_can(text) to anon, authenticated, service_role;

-- 5. Count a guess before checking it ---------------------------------------

-- Adds one attempt to every code this person could still use and returns
-- those codes. Done in one statement so two guesses sent at the same moment
-- cannot both be checked against a single attempt. 5 = the most wrong tries
-- per code (STAFF_CODE_MAX_ATTEMPTS in src/domain/staffAuth.ts).
create or replace function public.staff_login_take_attempt(p_staff_id text)
returns table (id uuid, code_hash text, attempts integer)
language sql
volatile
security definer
set search_path = public
as $$
  update public.staff_login_codes c
     set attempts = c.attempts + 1
   where c.staff_id = p_staff_id
     and c.used_at is null
     and c.expires_at > now()
     and c.attempts < 5
  returning c.id, c.code_hash, c.attempts
$$;

comment on function public.staff_login_take_attempt(text) is
  'staff-login edge function only: spend one attempt on each usable code and return them.';

revoke all on function public.staff_login_take_attempt(text) from public;
revoke all on function public.staff_login_take_attempt(text) from anon, authenticated;
grant execute on function public.staff_login_take_attempt(text) to service_role;

-- 6. A signed-in dispatcher keeps the whole desk -----------------------------
--
-- The dispatch app has always run on the anon key, and many tables only have
-- a policy for `anon` (trips, offers, operators, clients ...). The portal's
-- policies for `authenticated` deliberately show a signed-in user their own
-- company and nothing else. A staff member who signs in with a code becomes
-- `authenticated` too - so without this section they would sign in and watch
-- the board go empty.
--
-- staff_sync_session_access() gives a real staff session exactly what the
-- anon key already has, and nothing more:
--   * every permissive policy in `public` (and on storage.objects) that
--     names `anon` but not `authenticated` gets a twin, "<name>__staff_twin",
--     for `authenticated`: the same rule AND is_staff(). Portal users are not
--     staff, so nothing changes for them.
--   * table, sequence and function privileges that `anon` holds and
--     `authenticated` lacks are granted to `authenticated`. Rows stay behind
--     row-level security; this only stops "permission denied" for staff.
-- Nothing here can be reached more easily than before: whatever it opens to
-- a staff session was already open to anyone holding the public key.
--
-- It rebuilds its twins from scratch on every call. Run it again after any
-- migration that adds, changes or removes an anon-only policy:
--   select public.staff_sync_session_access();
create or replace function public.staff_sync_session_access()
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  p record;
  t record;
  priv text;
  twin text;
  stmt text;
  made integer := 0;
begin
  -- Twins left by an earlier run.
  for p in
    select schemaname, tablename, policyname
      from pg_policies
     where schemaname in ('public', 'storage')
       and policyname like '%\_\_staff\_twin'
  loop
    begin
      execute format('drop policy if exists %I on %I.%I',
                     p.policyname, p.schemaname, p.tablename);
    exception when others then
      raise notice 'staff twin % on %.% not dropped (%)',
                   p.policyname, p.schemaname, p.tablename, sqlerrm;
    end;
  end loop;

  for p in
    select schemaname, tablename, policyname, cmd, qual, with_check
      from pg_policies
     where schemaname in ('public', 'storage')
       and permissive = 'PERMISSIVE'
       and 'anon' = any (roles)
       and not ('authenticated' = any (roles))
       and not ('public' = any (roles))
       and policyname not like '%\_\_staff\_twin'
       and not (schemaname = 'public' and tablename = 'staff_login_codes')
  loop
    -- Policy names are capped at 63 characters.
    twin := case
              when length(p.policyname) <= 50 then p.policyname
              else left(p.policyname, 41) || '_' || left(md5(p.policyname), 8)
            end || '__staff_twin';
    stmt := format('create policy %I on %I.%I as permissive for %s to authenticated',
                   twin, p.schemaname, p.tablename, lower(p.cmd));
    if p.cmd <> 'INSERT' then
      stmt := stmt || format(' using ((select public.is_staff()) and (%s))',
                             coalesce(p.qual, 'true'));
    end if;
    if p.cmd in ('ALL', 'INSERT', 'UPDATE') then
      stmt := stmt || format(' with check ((select public.is_staff()) and (%s))',
                             coalesce(p.with_check, p.qual, 'true'));
    end if;
    begin
      execute stmt;
      made := made + 1;
    exception when others then
      raise notice 'staff twin for % on %.% not created (%)',
                   p.policyname, p.schemaname, p.tablename, sqlerrm;
    end;
  end loop;

  -- Table and view privileges.
  for t in
    select c.oid, n.nspname, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind in ('r', 'p', 'v', 'm', 'f')
       and c.relname <> 'staff_login_codes'
  loop
    foreach priv in array array['SELECT', 'INSERT', 'UPDATE', 'DELETE']
    loop
      if has_table_privilege('anon', t.oid, priv)
         and not has_table_privilege('authenticated', t.oid, priv) then
        begin
          execute format('grant %s on %I.%I to authenticated', priv, t.nspname, t.relname);
        exception when others then
          raise notice 'grant % on %.% to authenticated skipped (%)',
                       priv, t.nspname, t.relname, sqlerrm;
        end;
      end if;
    end loop;
  end loop;

  -- Sequences behind serial ids.
  for t in
    select c.oid, n.nspname, c.relname
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relkind = 'S'
  loop
    if has_sequence_privilege('anon', t.oid, 'USAGE')
       and not has_sequence_privilege('authenticated', t.oid, 'USAGE') then
      begin
        execute format('grant usage, select on sequence %I.%I to authenticated',
                       t.nspname, t.relname);
      exception when others then
        raise notice 'grant on sequence %.% to authenticated skipped (%)',
                     t.nspname, t.relname, sqlerrm;
      end;
    end if;
  end loop;

  -- Functions the app calls.
  for t in
    select pr.oid::regprocedure::text as signature
      from pg_proc pr
      join pg_namespace n on n.oid = pr.pronamespace
     where n.nspname = 'public'
       and has_function_privilege('anon', pr.oid, 'EXECUTE')
       and not has_function_privilege('authenticated', pr.oid, 'EXECUTE')
  loop
    begin
      execute format('grant execute on routine %s to authenticated', t.signature);
    exception when others then
      raise notice 'grant execute on % to authenticated skipped (%)', t.signature, sqlerrm;
    end;
  end loop;

  return made;
end
$$;

comment on function public.staff_sync_session_access() is
  'Gives a signed-in staff session what the anon key already has (twin policies gated by is_staff(), plus missing grants). Re-run after any migration that touches an anon-only policy. Returns the number of twin policies.';

revoke all on function public.staff_sync_session_access() from public;
revoke all on function public.staff_sync_session_access() from anon, authenticated;
grant execute on function public.staff_sync_session_access() to service_role;

select public.staff_sync_session_access();

notify pgrst, 'reload schema';

-- Not done here, on purpose ------------------------------------------------
--
-- staff_directory still lets the anon key read and write every row
-- (policy anon_all_staff_directory). While that stands, the roster — and so
-- who counts as staff, their phone and their sections — can be edited by
-- anyone holding the public key, which means the checks above are only as
-- strong as that policy. When every dispatcher signs in with a code, close
-- it by running something like:
--
--   drop policy if exists anon_all_staff_directory on public.staff_directory;
--   create policy staff_directory_read on public.staff_directory
--     for select to anon, authenticated using (true);
--   create policy staff_directory_write on public.staff_directory
--     for all to authenticated
--     using (public.staff_can('staff_access'))
--     with check (public.staff_can('staff_access'));
--   revoke insert, update, delete on public.staff_directory from anon;
--
-- (The sign-in screen needs names to pick from, so read stays open; narrow
-- it to a view of id + name if phone numbers should stop being public.)
