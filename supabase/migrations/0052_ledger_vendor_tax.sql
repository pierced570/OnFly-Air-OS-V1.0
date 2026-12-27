-- 0052_ledger_vendor_tax.sql
-- Trip ledger: W-9 and 1099 paperwork, one row per vendor.
--
-- The rule this supports: a W-9 is on file before a vendor's first payment,
-- and what each vendor was paid in a year is added up for the 1099. The
-- totals themselves are worked out from ledger_money_events; nothing is
-- stored here but who has a W-9 on file and who is exempt from a 1099.
--
-- Additive and idempotent: one new table, its triggers, its policy and its
-- grants. Nothing existing is dropped or altered, and no rows are added.
--
-- Access: staff with the "financials" section, nobody else. Row level security
-- is on. Needs public.staff_can(text) from 0045 and the ledger's trigger
-- functions from 0046.
--
-- Until this is applied the app leaves the W-9 rule off and the rest of the
-- ledger works as before.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null then
    raise exception
      'public.staff_can(text) is missing. Apply 0045 (staff sign-in) before 0052.';
  end if;
  if to_regprocedure('public.ledger_audit()') is null
     or to_regprocedure('public.ledger_touch_updated_at()') is null then
    raise exception
      'The ledger trigger functions are missing. Apply 0046 (trip ledger) before 0052.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Vendor tax records.

create table if not exists public.ledger_vendor_tax (
  -- The vendor's name as the app files it: lower case, no punctuation, no
  -- company ending ("LLC", "Inc"). One row per vendor. Called `id` like every
  -- other ledger table, so the audit trigger records it as the row id.
  id text primary key check (id <> ''),
  -- The name as people write it.
  display_name text not null default '',
  w9_on_file boolean not null default false,
  -- The day the W-9 came in (UTC). Null while there is none.
  w9_received_on date,
  -- Does not get a 1099 (a corporation, for one). A W-9 is still wanted.
  exempt boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Triggers: keep updated_at fresh, and write the audit log on every change.

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'ledger_vendor_tax_touch'
      and tgrelid = 'public.ledger_vendor_tax'::regclass
  ) then
    create trigger ledger_vendor_tax_touch before update on public.ledger_vendor_tax
      for each row execute function public.ledger_touch_updated_at();
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'ledger_vendor_tax_audit'
      and tgrelid = 'public.ledger_vendor_tax'::regclass
  ) then
    create trigger ledger_vendor_tax_audit after insert or update or delete on public.ledger_vendor_tax
      for each row execute function public.ledger_audit();
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Row level security: staff with the "financials" section only.

alter table public.ledger_vendor_tax enable row level security;

drop policy if exists ledger_vendor_tax_staff_financials on public.ledger_vendor_tax;
create policy ledger_vendor_tax_staff_financials on public.ledger_vendor_tax
  for all to authenticated
  using (public.staff_can('financials'))
  with check (public.staff_can('financials'));

-- Start from nothing (a new table can inherit broad default grants), then
-- give signed-in staff exactly what they need. Nothing for the anonymous role.
revoke all on public.ledger_vendor_tax from anon;
revoke all on public.ledger_vendor_tax from public;
revoke all on public.ledger_vendor_tax from authenticated;
grant select, insert, update, delete on public.ledger_vendor_tax to authenticated;
