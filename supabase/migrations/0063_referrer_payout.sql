-- OnFly Air OS — migration 0063
-- Referrers: how to pay them, and their W-9.
--
-- Bank account numbers and tax forms, so these stand apart from
-- public.referrers (0061), which every staff member can read.
--
--   public.referrer_payout   one row per referrer: payee, bank, account type,
--                            routing and account number, how they like to be
--                            paid, a note
--   public.referrer_w9       one row per W-9 on file. A new copy is a new row;
--                            older ones stay
--   storage bucket "referrer-w9"   the W-9 files (private; PDF, JPEG, PNG,
--                            HEIC; 15 MB)
--
-- Who can do what, for both tables and for the bucket:
--
--   signed-in active staff with the "financials" section
--       (public.staff_can('financials'), migration 0045)
--       may read and add, and may change a payout row. A W-9 row or file is
--       never changed, only added to.
--   nobody else: not other staff, not the public key, not the client portal.
--   nobody may delete. There is no delete grant and no delete policy.
--
-- Who changed a row and when is stamped here from the signed-in staff member,
-- whatever the request said. The numbers themselves are never copied anywhere:
-- the ledger's audit trigger is left off these tables on purpose, because it
-- would write whole rows, account numbers included, into ledger_audit_log.
--
-- Also: public.referrers.share_mode keeps its two codes, 'percent_margin' and
-- 'flat'. 'percent_margin' now means a percentage of the take-home (client
-- price less federal excise tax, operators, the investor's fee and card fees).
-- No row and no rule on that table changes; only its description does.
--
-- Additive and safe to run twice. Nothing existing is dropped or changed.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null
     or to_regprocedure('public.current_staff_id()') is null then
    raise exception 'Run migration 0045_staff_auth.sql first';
  end if;
  if to_regclass('public.staff_directory') is null then
    raise exception 'public.staff_directory is missing. Run migration 0026 first';
  end if;
  if to_regclass('public.referrers') is null then
    raise exception 'Run migration 0061_referrers.sql first';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 1. How to pay each referrer
-- ---------------------------------------------------------------------------
create table if not exists public.referrer_payout (
  referrer_id text primary key references public.referrers (id) on delete restrict,
  payee_name text not null default '',
  bank_name text not null default '',
  account_type text not null default '',
  routing_number text not null default '',
  account_number text not null default '',
  pay_method text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text,
  updated_by_name text not null default '',
  constraint referrer_payout_payee_len check (char_length(payee_name) <= 200),
  constraint referrer_payout_bank_len check (char_length(bank_name) <= 200),
  constraint referrer_payout_account_type check (account_type in ('', 'checking', 'savings')),
  constraint referrer_payout_routing_len check (char_length(routing_number) <= 20),
  constraint referrer_payout_account_len check (char_length(account_number) <= 40),
  constraint referrer_payout_method check (pay_method in ('', 'ach', 'wire', 'check', 'zelle', 'other')),
  constraint referrer_payout_note_len check (char_length(note) <= 1000)
);

comment on table public.referrer_payout is
  'Bank details for paying a referrer. Staff with the financials section only. Never deleted, and never copied to the audit log: updated_by and updated_at say who changed it and when.';

-- ---------------------------------------------------------------------------
-- 2. Their W-9s
-- ---------------------------------------------------------------------------
--   id            also the file's name in the bucket ("<id>.pdf")
--   file_name     what the file was called on the person's computer
--   received_on   the day the referrer sent it
create table if not exists public.referrer_w9 (
  id uuid primary key,
  referrer_id text not null references public.referrers (id) on delete restrict,
  path text not null unique,
  file_name text not null default '',
  mime_type text not null,
  size_bytes bigint not null,
  received_on date not null,
  uploaded_at timestamptz not null default now(),
  uploaded_by text,
  uploaded_by_name text not null default '',
  constraint referrer_w9_path check (path ~ ('^' || id::text || '\.(pdf|jpg|png|heic|heif)$')),
  constraint referrer_w9_file_name_len check (char_length(file_name) <= 200),
  constraint referrer_w9_type check (
    mime_type in ('application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif')
  ),
  constraint referrer_w9_size check (size_bytes between 1 and 15728640)
);

comment on table public.referrer_w9 is
  'W-9s on file for a referrer, newest upload first. Staff with the financials section only. A replaced W-9 stays: rows are only ever added.';

create index if not exists referrer_w9_referrer_idx
  on public.referrer_w9 (referrer_id, uploaded_at desc);

-- ---------------------------------------------------------------------------
-- 3. Who and when, from the signed-in staff member
-- ---------------------------------------------------------------------------
create or replace function public.referrer_payout_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
  my_name text;
begin
  select s.id, s.name into me, my_name
    from public.staff_directory s
   where s.id = public.current_staff_id()
     and s.active
   limit 1;

  if tg_table_name = 'referrer_w9' then
    new.uploaded_at := now();
    new.uploaded_by := me;
    new.uploaded_by_name := coalesce(my_name, '');
    return new;
  end if;

  if tg_op = 'UPDATE' then
    new.referrer_id := old.referrer_id;
    new.created_at := old.created_at;
  else
    new.created_at := now();
  end if;
  new.updated_at := now();
  new.updated_by := me;
  new.updated_by_name := coalesce(my_name, '');
  return new;
end
$$;

comment on function public.referrer_payout_stamp() is
  'Stamps who changed a referrer''s payout details or added a W-9, and when. Records no account details.';

revoke all on function public.referrer_payout_stamp() from public;
revoke all on function public.referrer_payout_stamp() from anon;
revoke all on function public.referrer_payout_stamp() from authenticated;

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'referrer_payout_stamp'
       and tgrelid = 'public.referrer_payout'::regclass
       and not tgisinternal
  ) then
    create trigger referrer_payout_stamp
      before insert or update on public.referrer_payout
      for each row execute function public.referrer_payout_stamp();
  end if;
  if not exists (
    select 1 from pg_trigger
     where tgname = 'referrer_w9_stamp'
       and tgrelid = 'public.referrer_w9'::regclass
       and not tgisinternal
  ) then
    create trigger referrer_w9_stamp
      before insert on public.referrer_w9
      for each row execute function public.referrer_payout_stamp();
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- 4. Access rules for the two tables
-- ---------------------------------------------------------------------------
alter table public.referrer_payout enable row level security;
alter table public.referrer_w9 enable row level security;

do $$
begin
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'referrer_payout'
       and policyname = 'referrer_payout_financials_read'
  ) then
    create policy referrer_payout_financials_read on public.referrer_payout
      for select to authenticated
      using (public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'referrer_payout'
       and policyname = 'referrer_payout_financials_add'
  ) then
    create policy referrer_payout_financials_add on public.referrer_payout
      for insert to authenticated
      with check (public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'referrer_payout'
       and policyname = 'referrer_payout_financials_change'
  ) then
    create policy referrer_payout_financials_change on public.referrer_payout
      for update to authenticated
      using (public.staff_can('financials'))
      with check (public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'referrer_w9'
       and policyname = 'referrer_w9_financials_read'
  ) then
    create policy referrer_w9_financials_read on public.referrer_w9
      for select to authenticated
      using (public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'public' and tablename = 'referrer_w9'
       and policyname = 'referrer_w9_financials_add'
  ) then
    create policy referrer_w9_financials_add on public.referrer_w9
      for insert to authenticated
      with check (public.staff_can('financials'));
  end if;
end
$$;

-- A new table inherits broad default grants, so start from nothing, for the
-- server key too: nothing on the server needs these. Then give signed-in
-- sessions only the columns a person fills in; the rules above let only staff
-- with Financials through. The stamps cannot even be named. No delete.
revoke all on public.referrer_payout from public;
revoke all on public.referrer_payout from anon;
revoke all on public.referrer_payout from authenticated;
revoke all on public.referrer_payout from service_role;
grant select on public.referrer_payout to authenticated;
grant insert (
  referrer_id, payee_name, bank_name, account_type, routing_number, account_number, pay_method, note
) on public.referrer_payout to authenticated;
grant update (
  payee_name, bank_name, account_type, routing_number, account_number, pay_method, note
) on public.referrer_payout to authenticated;

revoke all on public.referrer_w9 from public;
revoke all on public.referrer_w9 from anon;
revoke all on public.referrer_w9 from authenticated;
revoke all on public.referrer_w9 from service_role;
grant select on public.referrer_w9 to authenticated;
grant insert (
  id, referrer_id, path, file_name, mime_type, size_bytes, received_on
) on public.referrer_w9 to authenticated;

-- ---------------------------------------------------------------------------
-- 5. The W-9 files
-- ---------------------------------------------------------------------------
-- A private bucket of its own. If any part of this cannot be made, none of it
-- is, and the app says the file did not save.
do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise warning 'Storage is not set up here: the "referrer-w9" bucket and its rules were not made. W-9s cannot be uploaded yet.';
    return;
  end if;

  -- The rules go in before the bucket, so there is never a bucket without them.

  -- These two only narrow, and only for this bucket. A rule made elsewhere
  -- that opens every bucket would otherwise open this one as well.
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'referrer_w9_files_financials_only'
  ) then
    create policy referrer_w9_files_financials_only on storage.objects
      as restrictive for all to public
      using (bucket_id is distinct from 'referrer-w9' or public.staff_can('financials'))
      with check (bucket_id is distinct from 'referrer-w9' or public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'referrer_w9_files_never_changed'
  ) then
    create policy referrer_w9_files_never_changed on storage.objects
      as restrictive for update to public
      using (bucket_id is distinct from 'referrer-w9')
      with check (bucket_id is distinct from 'referrer-w9');
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'referrer_w9_files_never_deleted'
  ) then
    create policy referrer_w9_files_never_deleted on storage.objects
      as restrictive for delete to public
      using (bucket_id is distinct from 'referrer-w9');
  end if;

  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'referrer_w9_files_financials_read'
  ) then
    create policy referrer_w9_files_financials_read on storage.objects
      for select to authenticated
      using (bucket_id = 'referrer-w9' and public.staff_can('financials'));
  end if;
  if not exists (
    select 1 from pg_policies
     where schemaname = 'storage' and tablename = 'objects'
       and policyname = 'referrer_w9_files_financials_add'
  ) then
    create policy referrer_w9_files_financials_add on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'referrer-w9'
        and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|heic|heif)$'
        and public.staff_can('financials')
      );
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values (
    'referrer-w9',
    'referrer-w9',
    false,
    15728640, -- 15 MB
    array['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif']
  )
  on conflict (id) do update set
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
exception when insufficient_privilege then
  raise warning 'Could not make the "referrer-w9" bucket or its rules from here (not enough rights on the storage schema). W-9s cannot be uploaded until they are made.';
end
$$;

comment on table public.referrers is
  'People who send OnFly work and their negotiated share: a percentage of each trip''s take-home (share_mode ''percent_margin'') or a flat fee per trip (''flat''). Staff only. Rows are switched off (active = false), never deleted.';

notify pgrst, 'reload schema';
