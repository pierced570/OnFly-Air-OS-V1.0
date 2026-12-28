-- 0060_ledger_trip_marks.sql
-- Financials: what a person marked by hand on a trip.
--
-- The Financials sheet shows two plain pay states per trip:
--   Client:    Not invoiced > Invoiced > Paid
--   Operator:  Needs paying > Paid
-- A person sets them from the trip's side panel: "mark invoiced", "mark
-- client paid", "mark operator paid" (with a date and an optional note). A
-- person can also type the tax amount over the one the app works out. Each
-- of those is one row here.
--
-- These are app-only records. Nothing in this table is sent to QuickBooks or
-- to a bank, and nothing here is read from them.
--
-- They sit in their own table rather than in ledger_money_events because that
-- table holds payments read from the books (its source is 'quickbooks' or
-- 'sheet_import', and a fresh read replaces them). A hand mark has to survive
-- that, and has to be something a person can take back.
--
-- Additive and idempotent: one new table, its indexes, its triggers, its
-- policy and its grants. Nothing existing is dropped or altered, and no rows
-- are added.
--
-- Access: staff with the "financials" section, nobody else. Row level security
-- is on. Needs public.staff_can(text) from 0045 and the ledger's tables and
-- trigger functions from 0046.
--
-- Until this is applied the sheet still opens and shows every trip; marking by
-- hand and typing a tax amount say they are not switched on yet.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null then
    raise exception
      'public.staff_can(text) is missing. Apply 0045 (staff sign-in) before 0060.';
  end if;
  if to_regprocedure('public.ledger_audit()') is null
     or to_regprocedure('public.ledger_touch_updated_at()') is null then
    raise exception
      'The ledger trigger functions are missing. Apply 0046 (trip ledger) before 0060.';
  end if;
  if to_regclass('public.ledger_trips') is null
     or to_regclass('public.ledger_operator_assignments') is null then
    raise exception
      'The ledger tables are missing. Apply 0046 (trip ledger) before 0060.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Hand marks.

create table if not exists public.ledger_trip_marks (
  -- "mark:<kind>:<trip>" or "mark:operator_paid:<trip>:<operator bill>", so a
  -- trip has one mark of each kind (one per operator for "operator paid") and
  -- marking twice changes the same row.
  id text primary key check (id <> ''),
  ledger_trip_id text not null
    references public.ledger_trips (id) on delete cascade,
  -- The operator bill an "operator paid" mark is for. Null for the others.
  assignment_id text
    references public.ledger_operator_assignments (id) on delete cascade,
  kind text not null
    check (kind in ('client_invoiced', 'client_paid', 'operator_paid', 'tax_typed')),
  -- client_paid / operator_paid: what was paid. tax_typed: the tax.
  -- client_invoiced: the amount invoiced, for the record. In cents.
  amount_cents bigint not null default 0 check (amount_cents >= 0),
  -- The day it happened (UTC).
  marked_on date not null,
  note text,
  -- Who marked it, as the app names the signed-in staff member.
  marked_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- An "operator paid" mark names its operator bill; the others never do.
  constraint ledger_trip_marks_operator_bill check (
    (kind = 'operator_paid') = (assignment_id is not null)
  )
);

create index if not exists ledger_trip_marks_trip_idx
  on public.ledger_trip_marks (ledger_trip_id);
create index if not exists ledger_trip_marks_assignment_idx
  on public.ledger_trip_marks (assignment_id)
  where assignment_id is not null;

-- ---------------------------------------------------------------------------
-- Triggers: keep updated_at fresh, and write the audit log on every change.

do $$
begin
  if not exists (
    select 1 from pg_trigger
    where tgname = 'ledger_trip_marks_touch'
      and tgrelid = 'public.ledger_trip_marks'::regclass
  ) then
    create trigger ledger_trip_marks_touch before update on public.ledger_trip_marks
      for each row execute function public.ledger_touch_updated_at();
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'ledger_trip_marks_audit'
      and tgrelid = 'public.ledger_trip_marks'::regclass
  ) then
    create trigger ledger_trip_marks_audit after insert or update or delete on public.ledger_trip_marks
      for each row execute function public.ledger_audit();
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Row level security: staff with the "financials" section only.

alter table public.ledger_trip_marks enable row level security;

drop policy if exists ledger_trip_marks_staff_financials on public.ledger_trip_marks;
create policy ledger_trip_marks_staff_financials on public.ledger_trip_marks
  for all to authenticated
  using (public.staff_can('financials'))
  with check (public.staff_can('financials'));

-- Start from nothing (a new table can inherit broad default grants), then
-- give signed-in staff exactly what they need. Nothing for the anonymous role.
revoke all on public.ledger_trip_marks from anon;
revoke all on public.ledger_trip_marks from public;
revoke all on public.ledger_trip_marks from authenticated;
grant select, insert, update, delete on public.ledger_trip_marks to authenticated;
