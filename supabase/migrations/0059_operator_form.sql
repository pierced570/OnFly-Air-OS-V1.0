-- OnFly Air OS — migration 0059
-- Somewhere for two public forms to land, so what a company sends is kept on
-- file for staff instead of depending on an email getting through:
--
--   /onboard       the operator form: phone numbers, insurance, D085
--   /ground/join   the ground carrier sign-up
--
-- What this adds (nothing existing is dropped, renamed or retyped, and no
-- existing access rule is touched):
--
--   1. public.operators            two nullable columns: insurance_carrier,
--                                  insurance_expires_on
--   2. public.operator_form_submissions   one row per operator form sent
--   3. storage bucket "operator-form"     the files sent with a form
--                                         (private; PDF, JPEG, PNG, HEIC; 15 MB)
--   4. public.ground_signups       one row per ground carrier sign-up sent
--
-- Who can do what, for both tables and for the bucket:
--
--   anyone holding the public key (the forms run with no sign-in)
--       may ADD a row, and may ADD a file whose name has exactly the shape
--       "<form id>/insurance-1.pdf". Nothing else: they cannot read, list,
--       change or delete a row or a file, not even the one they just sent.
--   signed-in active staff (public.is_staff(), migration 0045)
--       may read the rows and the files, and may change a row's status, the
--       operator it was put on, and who looked at it. What the company sent
--       cannot be changed by anyone: a trigger keeps it as it arrived.
--   nobody may delete. There is no delete grant and no delete policy.
--
-- A row arrives as "pending" whatever the request says. Nothing in this file
-- approves an operator or a carrier: a form on file is a lead, and the app's
-- insurance and certificate checks still stand before any booking.
--
-- A simple brake on floods: at most 100 operator forms, 100 ground sign-ups
-- and 400 files are accepted in any 24 hours. Past that the form tells the
-- sender to call instead.
--
-- Safe to run more than once.

-- Staff sign-in helpers (0045), the roster (0026) and the operators table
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
  if to_regclass('public.operators') is null then
    raise exception 'public.operators is missing';
  end if;
end
$$;

-- A table with one of these names that is not this file's would be skipped by
-- "create table if not exists" and then given this file's rules. Stop instead.
do $$
begin
  if to_regclass('public.operator_form_submissions') is not null
     and not exists (
       select 1
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'operator_form_submissions'
          and column_name = 'd085_tails'
     ) then
    raise exception 'public.operator_form_submissions already exists and is not the table this migration makes';
  end if;
  if to_regclass('public.ground_signups') is not null
     and not exists (
       select 1
         from information_schema.columns
        where table_schema = 'public'
          and table_name = 'ground_signups'
          and column_name = 'answers'
     ) then
    raise exception 'public.ground_signups already exists and is not the table this migration makes';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 1. Operator record: who insures them, and the day it runs out
-- ---------------------------------------------------------------------------
-- Nullable, no default: no existing row is rewritten. The columns follow the
-- access rules the operators table already has.
alter table public.operators
  add column if not exists insurance_carrier text,
  add column if not exists insurance_expires_on date;

comment on column public.operators.insurance_carrier is
  'Who insures the operator. Shown on staff pages only.';
comment on column public.operators.insurance_expires_on is
  'The day the operator''s insurance runs out. Staff pages flag it when it has passed or is within 30 days. Shown on staff pages only.';

-- ---------------------------------------------------------------------------
-- 2. Operator forms
-- ---------------------------------------------------------------------------
--   id                 made by the form, so its files can be named after it
--   company_name ... notes   what the operator typed, kept as it arrived
--   insurance_liability      the amount as typed ("5M")
--   insurance_liability_cents  the same in whole US cents when the form
--                              could read it, else null
--   files              the files sent with it: kind (insurance | d085),
--                      path in the "operator-form" bucket, name, type, size,
--                      and whether the upload arrived
--   status             pending | filed | dismissed
--   operator_id        the operator record staff put it on
--   reviewed_by / _name / _at   who filed or dismissed it, and when
create table if not exists public.operator_form_submissions (
  id uuid primary key,
  created_at timestamptz not null default now(),
  company_name text not null,
  contact_name text,
  phone_dispatch text,
  phone_owner text,
  phone_accounting text,
  emails text,
  certificate_no text,
  insurance_carrier text,
  insurance_liability text,
  insurance_liability_cents bigint,
  insurance_expires_on date,
  d085_tails text,
  home_bases text,
  notes text,
  files jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  operator_id uuid references public.operators (id) on delete set null,
  reviewed_by text,
  reviewed_by_name text,
  reviewed_at timestamptz,
  constraint operator_form_company_len check (char_length(company_name) between 2 and 120),
  constraint operator_form_contact_len check (contact_name is null or char_length(contact_name) <= 80),
  constraint operator_form_phone_dispatch_len check (phone_dispatch is null or char_length(phone_dispatch) <= 32),
  constraint operator_form_phone_owner_len check (phone_owner is null or char_length(phone_owner) <= 32),
  constraint operator_form_phone_accounting_len check (phone_accounting is null or char_length(phone_accounting) <= 32),
  constraint operator_form_one_phone check (
    coalesce(phone_dispatch, '') <> '' or coalesce(phone_owner, '') <> '' or coalesce(phone_accounting, '') <> ''
  ),
  constraint operator_form_emails_len check (emails is null or char_length(emails) <= 240),
  constraint operator_form_certificate_len check (certificate_no is null or char_length(certificate_no) <= 40),
  constraint operator_form_carrier_len check (insurance_carrier is null or char_length(insurance_carrier) <= 120),
  constraint operator_form_liability_len check (insurance_liability is null or char_length(insurance_liability) <= 40),
  constraint operator_form_liability_cents check (
    insurance_liability_cents is null or insurance_liability_cents between 1 and 10000000000000
  ),
  constraint operator_form_tails_len check (d085_tails is null or char_length(d085_tails) <= 600),
  constraint operator_form_bases_len check (home_bases is null or char_length(home_bases) <= 160),
  constraint operator_form_notes_len check (notes is null or char_length(notes) <= 1500),
  constraint operator_form_files check (
    jsonb_typeof(files) = 'array' and jsonb_array_length(files) <= 8 and pg_column_size(files) <= 8192
  ),
  constraint operator_form_status check (status in ('pending', 'filed', 'dismissed')),
  constraint operator_form_reviewer_len check (
    (reviewed_by is null or char_length(reviewed_by) <= 200)
    and (reviewed_by_name is null or char_length(reviewed_by_name) <= 200)
  )
);

comment on table public.operator_form_submissions is
  'Operator forms sent from the public /onboard page: phone numbers, insurance, D085. Anyone may add one; only signed-in staff can read them. What was sent is never changed, and rows are never deleted. A form on file is a lead, not a booking approval.';

create index if not exists operator_form_submissions_created_idx
  on public.operator_form_submissions (created_at desc);
create index if not exists operator_form_submissions_operator_idx
  on public.operator_form_submissions (operator_id)
  where operator_id is not null;

-- ---------------------------------------------------------------------------
-- 3. Ground carrier sign-ups
-- ---------------------------------------------------------------------------
--   answers   the sign-up exactly as the form packs it: the same text the
--             "Add to directory" link in the sign-up email carries. The app
--             unpacks and re-checks it before showing it to staff.
--   company, phone   copied out so a row can be recognised without unpacking
--   status    pending | added | dismissed
create table if not exists public.ground_signups (
  id uuid primary key,
  created_at timestamptz not null default now(),
  company text not null,
  phone text,
  answers text not null,
  status text not null default 'pending',
  reviewed_by text,
  reviewed_by_name text,
  reviewed_at timestamptz,
  constraint ground_signups_company_len check (char_length(company) between 2 and 80),
  constraint ground_signups_phone_len check (phone is null or char_length(phone) <= 24),
  constraint ground_signups_answers check (
    char_length(answers) between 12 and 4000 and answers ~ '^[A-Za-z0-9_-]+\.[0-9a-f]{8}$'
  ),
  constraint ground_signups_status check (status in ('pending', 'added', 'dismissed')),
  constraint ground_signups_reviewer_len check (
    (reviewed_by is null or char_length(reviewed_by) <= 200)
    and (reviewed_by_name is null or char_length(reviewed_by_name) <= 200)
  )
);

comment on table public.ground_signups is
  'Ground carrier sign-ups sent from the public /ground/join page. Anyone may add one; only signed-in staff can read them. What was sent is never changed, and rows are never deleted. A sign-up is a lead: it never arrives approved.';

create index if not exists ground_signups_created_idx
  on public.ground_signups (created_at desc);

-- ---------------------------------------------------------------------------
-- 4. The flood brake
-- ---------------------------------------------------------------------------
-- True while there is still room today. Runs as its owner because the public
-- key cannot count rows it is not allowed to read. Volatile on purpose: it
-- then counts the rows the same request has already added, so one request
-- carrying thousands of rows is stopped at the limit too.
create or replace function public.public_form_has_room(form text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  n bigint;
begin
  if form = 'operator_form' then
    select count(*) into n
      from public.operator_form_submissions
     where created_at > now() - interval '24 hours';
    return n < 100;
  elsif form = 'ground_signup' then
    select count(*) into n
      from public.ground_signups
     where created_at > now() - interval '24 hours';
    return n < 100;
  elsif form = 'operator_form_file' then
    begin
      select count(*) into n
        from storage.objects
       where bucket_id = 'operator-form'
         and created_at > now() - interval '24 hours';
    exception when others then
      -- Never turn a real upload away because the count could not be read.
      return true;
    end;
    return n < 400;
  end if;
  return false;
end
$$;

comment on function public.public_form_has_room(text) is
  'Flood brake for the public forms: true while fewer than the daily limit of operator forms, ground sign-ups or form files arrived in the last 24 hours.';

revoke all on function public.public_form_has_room(text) from public;
grant execute on function public.public_form_has_room(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. What arrives stays as it arrived
-- ---------------------------------------------------------------------------
-- On insert: the row is pending, belongs to no operator, has no reviewer and
-- carries the database's own clock, whatever the request said.
-- On update: everything the company sent is put back as it was, so the only
-- things that can change are the status, the operator it was put on and the
-- reviewer. The reviewer is stamped from the signed-in staff member.
create or replace function public.public_form_row_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
  my_name text;
  was jsonb;
  now_is jsonb;
  kept text[] := array['status', 'operator_id', 'reviewed_by', 'reviewed_by_name', 'reviewed_at'];
begin
  if tg_op = 'INSERT' then
    new.created_at := now();
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_by_name := null;
    new.reviewed_at := null;
    if tg_table_name = 'operator_form_submissions' then
      new.operator_id := null;
    end if;
    return new;
  end if;

  -- UPDATE: start from the row as it was, and carry over only what may change.
  was := to_jsonb(old);
  now_is := to_jsonb(new);
  new := jsonb_populate_record(
    old,
    (select coalesce(jsonb_object_agg(k, now_is -> k), '{}'::jsonb)
       from unnest(kept) as k
      where now_is ? k)
  );

  select s.id, s.name into me, my_name
    from public.staff_directory s
   where s.id = public.current_staff_id()
     and s.active
   limit 1;
  if me is not null
     and (now_is -> 'status' is distinct from was -> 'status'
          or now_is -> 'operator_id' is distinct from was -> 'operator_id') then
    new.reviewed_by := me;
    new.reviewed_by_name := my_name;
    new.reviewed_at := now();
  end if;
  return new;
end
$$;

comment on function public.public_form_row_guard() is
  'Keeps a public form row as it arrived: pending on insert, and on update only the status, the operator and the reviewer can change.';

revoke all on function public.public_form_row_guard() from public;
revoke all on function public.public_form_row_guard() from anon;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'operator_form_submissions_guard'
       and tgrelid = 'public.operator_form_submissions'::regclass
       and not tgisinternal
  ) then
    create trigger operator_form_submissions_guard
      before insert or update on public.operator_form_submissions
      for each row execute function public.public_form_row_guard();
  end if;
  if not exists (
    select 1 from pg_trigger
     where tgname = 'ground_signups_guard'
       and tgrelid = 'public.ground_signups'::regclass
       and not tgisinternal
  ) then
    create trigger ground_signups_guard
      before insert or update on public.ground_signups
      for each row execute function public.public_form_row_guard();
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 6. Access rules for the two tables
-- ---------------------------------------------------------------------------
alter table public.operator_form_submissions enable row level security;
alter table public.ground_signups enable row level security;

do $$
begin
  -- Operator forms: anyone may add a pending one while there is room today.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'operator_form_submissions'
       and policyname = 'operator_form_public_add'
  ) then
    create policy operator_form_public_add on public.operator_form_submissions
      for insert to anon, authenticated
      with check (
        status = 'pending'
        and operator_id is null
        and reviewed_by is null
        and reviewed_at is null
        and public.public_form_has_room('operator_form')
      );
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'operator_form_submissions'
       and policyname = 'operator_form_staff_read'
  ) then
    create policy operator_form_staff_read on public.operator_form_submissions
      for select to authenticated
      using (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'operator_form_submissions'
       and policyname = 'operator_form_staff_change'
  ) then
    create policy operator_form_staff_change on public.operator_form_submissions
      for update to authenticated
      using (public.is_staff())
      with check (public.is_staff());
  end if;

  -- Ground sign-ups: the same three rules.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'ground_signups'
       and policyname = 'ground_signups_public_add'
  ) then
    create policy ground_signups_public_add on public.ground_signups
      for insert to anon, authenticated
      with check (
        status = 'pending'
        and reviewed_by is null
        and reviewed_at is null
        and public.public_form_has_room('ground_signup')
      );
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'ground_signups'
       and policyname = 'ground_signups_staff_read'
  ) then
    create policy ground_signups_staff_read on public.ground_signups
      for select to authenticated
      using (public.is_staff());
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'ground_signups'
       and policyname = 'ground_signups_staff_change'
  ) then
    create policy ground_signups_staff_change on public.ground_signups
      for update to authenticated
      using (public.is_staff())
      with check (public.is_staff());
  end if;
end
$$;

-- Closed to everyone by default. The public key may add, and only the columns
-- a company fills in: it cannot even name the status, the operator or the
-- reviewer. Signed-in sessions may read and change, and row level security
-- above lets only staff through. Nobody may delete.
revoke all on public.operator_form_submissions from public;
revoke all on public.operator_form_submissions from anon;
revoke all on public.operator_form_submissions from authenticated;
grant insert (
  id, company_name, contact_name, phone_dispatch, phone_owner, phone_accounting,
  emails, certificate_no, insurance_carrier, insurance_liability,
  insurance_liability_cents, insurance_expires_on, d085_tails, home_bases, notes, files
) on public.operator_form_submissions to anon;
grant select, insert, update on public.operator_form_submissions to authenticated;

revoke all on public.ground_signups from public;
revoke all on public.ground_signups from anon;
revoke all on public.ground_signups from authenticated;
grant insert (id, company, phone, answers) on public.ground_signups to anon;
grant select, insert, update on public.ground_signups to authenticated;

-- ---------------------------------------------------------------------------
-- 7. The files sent with an operator form
-- ---------------------------------------------------------------------------
-- A private bucket of its own, so the wide-open rules of the older
-- "operator-docs" bucket never apply to it. 15 MB a file; PDF and photos only.
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise warning 'Storage is not set up here: the "operator-form" bucket and its two rules were not made. Operator forms will arrive without their files.';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values (
    'operator-form',
    'operator-form',
    false,
    15728640, -- 15 MB
    array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif']
  )
  on conflict (id) do update set
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

  -- Anyone may add a file, and only one named "<form id>/insurance-1.pdf"
  -- (or d085, numbers 1 to 4, pdf jpg png heic heif). No rule lets the public
  -- key read, list, replace or delete, so it can do none of those.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'operator_form_files_public_add'
  ) then
    create policy operator_form_files_public_add on storage.objects
      for insert to anon, authenticated
      with check (
        bucket_id = 'operator-form'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(insurance|d085)-[1-4]\.(pdf|jpg|png|heic|heif)$'
        and public.public_form_has_room('operator_form_file')
      );
  end if;

  -- Signed-in staff may read them (the app opens a file through a short-lived link).
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'operator_form_files_staff_read'
  ) then
    create policy operator_form_files_staff_read on storage.objects
      for select to authenticated
      using (bucket_id = 'operator-form' and public.is_staff());
  end if;
exception when insufficient_privilege then
  raise warning 'Could not make the "operator-form" bucket or its two rules from here (not enough rights on the storage schema). Make them from the dashboard, or operator forms will arrive without their files.';
end
$$;

notify pgrst, 'reload schema';
