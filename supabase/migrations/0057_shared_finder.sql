-- OnFly Air OS — migration 0057
-- Shared "Who to call": what the team knows about an operator, and the
-- per-airport call lists, kept in one place instead of one browser.
--
--   public.finder_call_lists       the call lists (section 3, at the end)
--   public.finder_operator_marks
--     operator_key                 the finder's key for the operator (the FAA
--                                  certificate designator, or x:... when there
--                                  is none). Not a link to public.operators.
--     status, we_call_them, ...    the team's own knowledge. A null column
--                                  means "the team has not set this", and the
--                                  app falls back to its bundled starting list.
--     updated_by / _name / _at     who last changed the row, and when
--     status_changed_by / _name / _at
--                                  who last changed the status, and when
--
-- The status here is a lead label for the call list ("Approved", "Used
-- before", "Want to work with", "Cargo only", "New", "Declined"). It is NOT
-- the booking approval. Nothing in this file reads or writes public.operators
-- or its compliance checks, so changing a status here can never make an
-- operator bookable.
--
-- These rows are keyed apart from the FAA directory, so a directory refresh
-- never touches them.
--
-- Who may change a status is a switch in public.staff_settings:
--     key   = 'finder_status_editors'
--     value = {"who": "everyone"}   any active staff member (also when unset)
--             {"who": "admins"}     only staff_directory.is_admin
-- The trigger below refuses a status change that breaks the switch, so the
-- rule holds even for a request that does not come from the app's screens.
--
-- Access, both tables: signed-in active staff may read, add and change. The
-- anonymous key, the client portal and operator links get nothing. There is
-- no delete grant and no delete policy: a row is changed, never removed.
--
-- Additive and safe to run twice. Brand-new objects only: nothing existing is
-- dropped or altered, and no row is added to any existing table.

-- Staff sign-in helpers (0045), the roster (0026) and staff settings (0051)
-- must be in place.
do $$
begin
  if to_regprocedure('public.is_staff()') is null
     or to_regprocedure('public.current_staff_id()') is null then
    raise exception 'Run migration 0045_staff_auth.sql first';
  end if;
  if to_regclass('public.staff_directory') is null then
    raise exception 'public.staff_directory is missing. Run migration 0026 first';
  end if;
  if to_regclass('public.staff_settings') is null then
    raise exception 'public.staff_settings is missing. Run migration 0051 first';
  end if;
end
$$;

-- A table with one of these names that is not this file's would be skipped by
-- "create table if not exists" and then given this file's rules. Stop instead.
do $$
begin
  if to_regclass('public.finder_operator_marks') is not null
     and not exists (
       select 1
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'finder_operator_marks'
          and column_name = 'status_changed_at'
     ) then
    raise exception 'public.finder_operator_marks already exists and is not the table this migration makes';
  end if;
  if to_regclass('public.finder_call_lists') is not null
     and not exists (
       select 1
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'finder_call_lists'
          and column_name = 'removed'
     ) then
    raise exception 'public.finder_call_lists already exists and is not the table this migration makes';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 1. Who is asking, for the "last changed by" stamps and the status rule.
-- ---------------------------------------------------------------------------

-- The signed-in staff member's id, name and admin flag: one row, or none for
-- anyone who is not active staff. Reads the roster as its owner so the stamps
-- keep working if the roster is closed to ordinary sessions later.
create or replace function public.finder_current_staff()
returns table (staff_id text, staff_name text, staff_is_admin boolean)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, s.name, s.is_admin
    from public.staff_directory s
   where s.id = public.current_staff_id()
     and s.active
   limit 1
$$;

comment on function public.finder_current_staff() is
  'Id, name and admin flag of the signed-in staff member; no row for anyone else.';

-- 'admins' when the switch says only admins may change a finder status,
-- otherwise 'everyone' (also when the switch was never set).
create or replace function public.finder_status_editors()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
           when exists (
             select 1
               from public.staff_settings s
              where s.key = 'finder_status_editors'
                and s.value ->> 'who' = 'admins'
           ) then 'admins'
           else 'everyone'
         end
$$;

comment on function public.finder_status_editors() is
  'Who may change a finder status: ''everyone'' on staff (the default) or ''admins''.';

revoke all on function public.finder_current_staff() from public;
revoke all on function public.finder_current_staff() from anon;
grant execute on function public.finder_current_staff() to authenticated, service_role;

revoke all on function public.finder_status_editors() from public;
revoke all on function public.finder_status_editors() from anon;
grant execute on function public.finder_status_editors() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. Operator marks
-- ---------------------------------------------------------------------------
create table if not exists public.finder_operator_marks (
  operator_key text primary key,
  status text,
  we_call_them text,
  aliases jsonb,
  carries_mechanics text,
  cargo_door text,
  work_type text,
  notes text,
  phone text,
  phone_confirmed boolean,
  contact text,
  callout text,
  hrs24 boolean,
  usefulness integer,
  updated_by text,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  status_changed_by text,
  status_changed_by_name text,
  status_changed_at timestamptz,
  constraint finder_operator_marks_key_len check (char_length(operator_key) between 1 and 200),
  constraint finder_operator_marks_status check (
    status is null
    or status in ('Approved', 'Used before', 'Want to work with', 'Cargo only', 'New', 'Declined')
  ),
  constraint finder_operator_marks_mechanics check (
    carries_mechanics is null or carries_mechanics in ('Yes', 'No', 'Unknown')
  ),
  constraint finder_operator_marks_door check (
    cargo_door is null or cargo_door in ('Yes', 'No', 'Unknown')
  ),
  constraint finder_operator_marks_aliases check (
    aliases is null or (jsonb_typeof(aliases) = 'array' and pg_column_size(aliases) <= 8192)
  ),
  constraint finder_operator_marks_usefulness check (usefulness is null or usefulness between 0 and 10),
  constraint finder_operator_marks_name_len check (we_call_them is null or char_length(we_call_them) <= 200),
  constraint finder_operator_marks_work_len check (work_type is null or char_length(work_type) <= 80),
  constraint finder_operator_marks_notes_len check (notes is null or char_length(notes) <= 4000),
  constraint finder_operator_marks_phone_len check (phone is null or char_length(phone) <= 80),
  constraint finder_operator_marks_contact_len check (contact is null or char_length(contact) <= 200),
  constraint finder_operator_marks_callout_len check (callout is null or char_length(callout) <= 80)
);

comment on table public.finder_operator_marks is
  'What the team knows about an operator in Who to call: lead status, nickname, phone, notes. Staff only. Rows are changed, never deleted. The status is a lead label, not the booking approval.';

-- "What changed since I last looked": how a browser keeps up with the team.
create index if not exists finder_operator_marks_updated_idx
  on public.finder_operator_marks (updated_at, operator_key);

-- Before every insert and update:
--   * the "last changed" stamps come from the database, never from the request
--   * a status change is refused when the switch says admins only and the
--     person asking is not an admin
--   * the "status last changed" stamp moves only when the status really changes
--
-- The app saves with "insert, or update when the row is there". For such a
-- save the insert half runs first even when the row exists, so the insert
-- half compares with the row on file: sending a status that is already the
-- one on file is not a change.
--
-- A write with no staff member behind it (the SQL editor, the service role)
-- is the owner's own back-office work: it is let through and keeps whatever
-- stamps it supplies. Ordinary sessions never get that far without a staff
-- member, because row level security below turns them away.
create or replace function public.finder_operator_marks_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
  my_name text;
  am_admin boolean := false;
  status_changed boolean;
  on_file record;
begin
  select f.staff_id, f.staff_name, f.staff_is_admin
    into me, my_name, am_admin
    from public.finder_current_staff() f;

  if tg_op = 'UPDATE' then
    new.operator_key := old.operator_key;
    status_changed := new.status is distinct from old.status;
  else
    select m.status into on_file
      from public.finder_operator_marks m
     where m.operator_key = new.operator_key;
    if found then
      status_changed := new.status is not null and new.status is distinct from on_file.status;
    else
      status_changed := new.status is not null;
    end if;
  end if;

  if status_changed
     and me is not null
     and not coalesce(am_admin, false)
     and public.finder_status_editors() = 'admins' then
    raise exception 'Only an admin can change an operator status right now.'
      using errcode = '42501';
  end if;

  new.updated_at := now();
  if me is not null then
    new.updated_by := me;
    new.updated_by_name := my_name;
  end if;

  if status_changed then
    new.status_changed_at := now();
    if me is not null then
      new.status_changed_by := me;
      new.status_changed_by_name := my_name;
    end if;
  elsif tg_op = 'UPDATE' then
    new.status_changed_by := old.status_changed_by;
    new.status_changed_by_name := old.status_changed_by_name;
    new.status_changed_at := old.status_changed_at;
  else
    new.status_changed_by := null;
    new.status_changed_by_name := null;
    new.status_changed_at := null;
  end if;

  return new;
end
$$;

do $$
begin
  if not exists (
    select 1
      from pg_trigger
     where tgname = 'finder_operator_marks_guard'
       and tgrelid = 'public.finder_operator_marks'::regclass
       and not tgisinternal
  ) then
    create trigger finder_operator_marks_guard
      before insert or update on public.finder_operator_marks
      for each row execute function public.finder_operator_marks_guard();
  end if;
end
$$;

alter table public.finder_operator_marks enable row level security;

-- Read, add and change for active staff. No policy for delete.
do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_operator_marks'
       and policyname = 'finder_operator_marks_staff_read'
  ) then
    create policy finder_operator_marks_staff_read on public.finder_operator_marks
      for select to authenticated
      using (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_operator_marks'
       and policyname = 'finder_operator_marks_staff_add'
  ) then
    create policy finder_operator_marks_staff_add on public.finder_operator_marks
      for insert to authenticated
      with check (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_operator_marks'
       and policyname = 'finder_operator_marks_staff_change'
  ) then
    create policy finder_operator_marks_staff_change on public.finder_operator_marks
      for update to authenticated
      using (public.is_staff())
      with check (public.is_staff());
  end if;
end
$$;

-- Closed to the anonymous key and to everyone by default; signed-in staff may
-- read, add and change. No delete.
revoke all on public.finder_operator_marks from anon;
revoke all on public.finder_operator_marks from public;
revoke all on public.finder_operator_marks from authenticated;
grant select, insert, update on public.finder_operator_marks to authenticated;

revoke all on function public.finder_operator_marks_guard() from public;
revoke all on function public.finder_operator_marks_guard() from anon;

-- ---------------------------------------------------------------------------
-- 3. Call lists
-- ---------------------------------------------------------------------------
-- One row is one whole list ("who to call first" for one group at one
-- airport). The app saves a list all at once, so when two people change the
-- same list the later save is the one that stays.
--
--   id            the app's own id for the list, e.g. "test-group__KXYZ"
--   entries       the operators on the list, in calling order
--   removed       operators taken off the list: kept on file, never shown
--   updated_by / _name / _at   who last changed the list, and when
--
-- An operator on a list is a lead to call. Nothing here is the booking
-- approval, and nothing here reads or writes public.operators.
create table if not exists public.finder_call_lists (
  id text primary key,
  client_name text not null default '',
  base_icao text,
  base_label text not null default '',
  entries jsonb not null default '[]'::jsonb,
  removed jsonb not null default '[]'::jsonb,
  updated_by text,
  updated_by_name text,
  updated_at timestamptz not null default now(),
  constraint finder_call_lists_id_len check (char_length(id) between 1 and 200),
  constraint finder_call_lists_client_len check (char_length(client_name) <= 200),
  constraint finder_call_lists_base_len check (base_icao is null or char_length(base_icao) <= 12),
  constraint finder_call_lists_label_len check (char_length(base_label) <= 200),
  constraint finder_call_lists_entries check (
    jsonb_typeof(entries) = 'array' and octet_length(entries::text) <= 500000
  ),
  constraint finder_call_lists_removed check (
    jsonb_typeof(removed) = 'array' and octet_length(removed::text) <= 2000000
  )
);

comment on table public.finder_call_lists is
  'The per-airport call lists in Who to call, one row per list. Staff only. Rows are changed, never deleted, and an operator taken off a list is kept under removed.';

create index if not exists finder_call_lists_updated_idx
  on public.finder_call_lists (updated_at, id);

-- Before every insert and update:
--   * the "last changed" stamps come from the database, never from the request
--   * nothing drops off a list unseen: an operator that was on the list (or
--     already under removed) and is in neither place in the new version is
--     put under removed, with who and when. So a save from a device holding
--     an older copy cannot lose an operator someone else added meanwhile.
create or replace function public.finder_call_lists_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
  my_name text;
  carried jsonb;
begin
  select f.staff_id, f.staff_name
    into me, my_name
    from public.finder_current_staff() f;

  if tg_op = 'UPDATE' then
    new.id := old.id;
    if jsonb_typeof(new.entries) = 'array' and jsonb_typeof(new.removed) = 'array' then
      select coalesce(jsonb_agg(was.item), '[]'::jsonb)
        into carried
        from (
          select item
                 || jsonb_build_object(
                      'removed_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
                      'removed_by', coalesce(my_name, '')
                    ) as item,
                 item ->> 'id' as item_id
            from jsonb_array_elements(old.entries) as item
          union all
          select item, item ->> 'id'
            from jsonb_array_elements(old.removed) as item
        ) was
       where was.item_id is not null
         and not exists (select 1 from jsonb_array_elements(new.entries) n where n ->> 'id' = was.item_id)
         and not exists (select 1 from jsonb_array_elements(new.removed) n where n ->> 'id' = was.item_id);
      new.removed := new.removed || carried;
    end if;
  end if;

  new.updated_at := now();
  if me is not null then
    new.updated_by := me;
    new.updated_by_name := my_name;
  end if;
  return new;
end
$$;

do $$
begin
  if not exists (
    select 1
      from pg_trigger
     where tgname = 'finder_call_lists_guard'
       and tgrelid = 'public.finder_call_lists'::regclass
       and not tgisinternal
  ) then
    create trigger finder_call_lists_guard
      before insert or update on public.finder_call_lists
      for each row execute function public.finder_call_lists_guard();
  end if;
end
$$;

alter table public.finder_call_lists enable row level security;

-- Read, add and change for active staff. No policy for delete.
do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_call_lists'
       and policyname = 'finder_call_lists_staff_read'
  ) then
    create policy finder_call_lists_staff_read on public.finder_call_lists
      for select to authenticated
      using (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_call_lists'
       and policyname = 'finder_call_lists_staff_add'
  ) then
    create policy finder_call_lists_staff_add on public.finder_call_lists
      for insert to authenticated
      with check (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'finder_call_lists'
       and policyname = 'finder_call_lists_staff_change'
  ) then
    create policy finder_call_lists_staff_change on public.finder_call_lists
      for update to authenticated
      using (public.is_staff())
      with check (public.is_staff());
  end if;
end
$$;

revoke all on public.finder_call_lists from anon;
revoke all on public.finder_call_lists from public;
revoke all on public.finder_call_lists from authenticated;
grant select, insert, update on public.finder_call_lists to authenticated;

revoke all on function public.finder_call_lists_guard() from public;
revoke all on function public.finder_call_lists_guard() from anon;
