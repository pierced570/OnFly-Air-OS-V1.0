-- OnFly Air OS — migration 0069
-- The wire instructions PDF that goes out with every invoice email.
--
--   storage bucket "invoice-files"   private; PDF only; 3 MB
--   staff_settings key "invoice_wire_file"   which file is in use
--
-- Any signed-in staff member may read both, because any dispatcher may send an
-- invoice. Only staff with Financials may add a file or say which one is in
-- use: a changed bank account on an invoice is how wire fraud works. A file is
-- never changed or deleted; a new one is added beside it.
--
-- Additive, and safe to run more than once.

create or replace function public.staff_settings_invoice_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  guarded constant text[] := array['invoice_pay_lines', 'invoice_wire_file'];
begin
  if (new.key = any (guarded) or (tg_op = 'UPDATE' and old.key = any (guarded)))
     and not public.staff_can('financials') then
    raise exception 'Only staff with Financials can change how clients pay.' using errcode = '42501';
  end if;
  return new;
end
$$;

revoke all on function public.staff_settings_invoice_guard() from public, anon, authenticated;

do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    raise warning 'Storage is not set up here: the "invoice-files" bucket and its rules were not made.';
    return;
  end if;

  -- The rules go in before the bucket, so there is never a bucket without them.
  -- The first four only narrow, and only for this bucket: a rule made elsewhere
  -- that opens every bucket would otherwise open this one as well.
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_staff_only') then
    create policy invoice_files_staff_only on storage.objects
      as restrictive for all to public
      using (bucket_id is distinct from 'invoice-files' or public.is_staff())
      with check (bucket_id is distinct from 'invoice-files' or public.staff_can('financials'));
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_financials_put') then
    create policy invoice_files_financials_put on storage.objects
      as restrictive for insert to public
      with check (
        bucket_id is distinct from 'invoice-files'
        or (public.staff_can('financials') and name ~ '^wire/[A-Za-z0-9-]{1,80}\.pdf$')
      );
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_never_changed') then
    create policy invoice_files_never_changed on storage.objects
      as restrictive for update to public
      using (bucket_id is distinct from 'invoice-files')
      with check (bucket_id is distinct from 'invoice-files');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_never_deleted') then
    create policy invoice_files_never_deleted on storage.objects
      as restrictive for delete to public
      using (bucket_id is distinct from 'invoice-files');
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_staff_read') then
    create policy invoice_files_staff_read on storage.objects
      for select to authenticated
      using (bucket_id = 'invoice-files' and public.is_staff());
  end if;
  if not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and policyname = 'invoice_files_financials_add') then
    create policy invoice_files_financials_add on storage.objects
      for insert to authenticated
      with check (bucket_id = 'invoice-files' and public.staff_can('financials'));
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('invoice-files', 'invoice-files', false, 3145728, array['application/pdf'])
  on conflict (id) do update set
    public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;
exception when insufficient_privilege then
  raise warning 'Could not make the "invoice-files" bucket or its rules from here (not enough rights on the storage schema).';
end
$$;

notify pgrst, 'reload schema';
