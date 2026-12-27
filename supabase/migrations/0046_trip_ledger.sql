-- 0046_trip_ledger.sql
-- Trip ledger: one record per trip drives the money, the status, the invoice
-- inbox, the check against QuickBooks and the cash view.
--
-- Additive only: new tables, new functions, new policies. Nothing existing is
-- dropped or altered, so this is safe to apply whatever the live schema holds.
--
-- Access: staff with the "financials" section, nobody else. Row level security
-- is on for every table. Needs public.staff_can(text) from 0045 (staff sign-in).
--
-- Money is whole cents (bigint). Dates are UTC calendar dates.
-- No table stores a typed status for a trip: "paid", "invoiced" and "closed"
-- are worked out from these facts every time they are shown.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null then
    raise exception
      'public.staff_can(text) is missing. Apply 0045 (staff sign-in) before 0046.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Settings. One row. Fee, thresholds, locked dates, funder names and account
-- names are data here, never constants in code.

create table if not exists public.ledger_settings (
  id text primary key default 'default' check (id = 'default'),
  funder_fee_bps integer not null default 100 check (funder_fee_bps >= 0),
  invoice_variance_bps integer not null default 500 check (invoice_variance_bps >= 0),
  tax_set_aside_bps integer not null default 2500 check (tax_set_aside_bps >= 0),
  payables_reserve_days integer not null default 30 check (payables_reserve_days >= 0),
  reminder_offsets_days integer[] not null default '{0,7,14}',
  -- Nothing dated on or before this is ever changed in QuickBooks.
  -- Null blocks every posting until someone sets it.
  books_locked_through date,
  reconciled_through date,
  reconciled_accounts text[] not null default '{}',
  funder_names text[] not null default '{}',
  default_funder_name text,
  -- { income, cost_of_goods, funder_liability, funder_bank,
  --   funder_fee_expense, processing_fee_expense, checking }
  accounts jsonb not null default '{}'::jsonb,
  -- [ { partner, account_name } ]
  owner_draw_accounts jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by text
);

insert into public.ledger_settings (id) values ('default')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Trips

create table if not exists public.ledger_trips (
  id text primary key default gen_random_uuid()::text,
  -- Link to the Trip spine. Null for trips imported from the old sheet.
  -- Kept as a plain reference (no foreign key) so a booked trip can be
  -- recorded here even if its spine row is written a moment later.
  trip_id uuid,
  -- Canonical PO key. Null when the PO cannot be read.
  po_key text,
  -- The customer's PO exactly as written.
  po_written text not null default '',
  -- True when another trip shares the key. A person sorts it out.
  po_collision boolean not null default false,
  po_flags text[] not null default '{}',
  client_name text not null default '',
  route text,
  flight_date date,
  pay_terms text,
  due_date date,
  quoted_at timestamptz,
  booked_at timestamptz,
  flown_at timestamptz,
  source text not null default 'manual'
    check (source in ('booking', 'sheet_import', 'manual')),
  -- Id of the old financial record this came from. Unique, so importing the
  -- old sheet twice changes nothing.
  legacy_record_id text unique,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One trip per PO key. Trips marked as colliding are left out so they can
-- be seen and fixed rather than rejected.
create unique index if not exists ledger_trips_po_key_uniq
  on public.ledger_trips (po_key)
  where po_key is not null and not po_collision;

create unique index if not exists ledger_trips_trip_id_uniq
  on public.ledger_trips (trip_id)
  where trip_id is not null;

create index if not exists ledger_trips_po_key_idx on public.ledger_trips (po_key);
create index if not exists ledger_trips_flight_date_idx on public.ledger_trips (flight_date desc);

-- ---------------------------------------------------------------------------
-- Operator assignments: one per operator (or other vendor) on a trip.

create table if not exists public.ledger_operator_assignments (
  id text primary key default gen_random_uuid()::text,
  ledger_trip_id text not null references public.ledger_trips (id) on delete cascade,
  -- 1 = first operator, 2 = second (QuickBooks bill number PO-B).
  slot integer not null default 1 check (slot >= 1),
  kind text not null default 'aircraft'
    check (kind in ('aircraft', 'ground', 'fbo', 'other')),
  operator_name text not null default '',
  operator_id text,
  aircraft_type text,
  tail text,
  quoted_cost_cents bigint not null default 0,
  -- The operator's final invoice. Null until it arrives.
  final_cost_cents bigint,
  operator_invoice_number text,
  invoice_received_at timestamptz,
  invoice_due_date date,
  document_bucket text,
  document_path text,
  -- The matching bill in QuickBooks, as last read from QuickBooks.
  qb_bill_id text,
  qb_bill_doc_number text,
  qb_bill_amount_cents bigint,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (ledger_trip_id, slot)
);

create index if not exists ledger_assignments_trip_idx
  on public.ledger_operator_assignments (ledger_trip_id);
create index if not exists ledger_assignments_invoice_number_idx
  on public.ledger_operator_assignments (operator_invoice_number)
  where operator_invoice_number is not null;

-- ---------------------------------------------------------------------------
-- Customer invoice: one per trip. Paid amount is derived from money events.

create table if not exists public.ledger_customer_invoices (
  id text primary key default gen_random_uuid()::text,
  ledger_trip_id text not null unique references public.ledger_trips (id) on delete cascade,
  qb_invoice_id text,
  doc_number text,
  amount_cents bigint not null default 0,
  issued_on date,
  due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Funding: who puts up the money for an operator bill. A person's choice.

create table if not exists public.ledger_funding (
  id text primary key default gen_random_uuid()::text,
  ledger_trip_id text not null references public.ledger_trips (id) on delete cascade,
  -- The operator bill this funds. Null = one choice for the whole trip.
  assignment_id text references public.ledger_operator_assignments (id) on delete cascade,
  source text not null check (source in ('own_cash', 'funder', 'card', 'undecided')),
  funder_name text,
  advance_ref text,
  amount_cents bigint not null default 0,
  -- Fee rate for this advance. Null = the rate in ledger_settings.
  fee_bps integer,
  -- Fee as recorded in the old books, when that is trusted over the formula.
  fee_cents bigint,
  funded_on date,
  decided_by text,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists ledger_funding_assignment_uniq
  on public.ledger_funding (assignment_id)
  where assignment_id is not null;
create unique index if not exists ledger_funding_trip_uniq
  on public.ledger_funding (ledger_trip_id)
  where assignment_id is null;

-- ---------------------------------------------------------------------------
-- Money events: every payment in or out.
-- source 'quickbooks'   = a Payment, BillPayment, Deposit or Purchase that
--                         exists in QuickBooks and is linked to the invoice
--                         or bill. The app never creates one.
-- source 'sheet_import' = the old sheet's typed "paid?" box. Unconfirmed.

create table if not exists public.ledger_money_events (
  id text primary key default gen_random_uuid()::text,
  -- Null for money not tied to a trip (owner draws).
  ledger_trip_id text references public.ledger_trips (id) on delete cascade,
  assignment_id text references public.ledger_operator_assignments (id) on delete set null,
  kind text not null check (kind in (
    'client_payment', 'operator_payment', 'funder_advance', 'funder_repayment',
    'processing_fee', 'referral_payout', 'operator_refund', 'owner_draw'
  )),
  amount_cents bigint not null,
  occurred_on date,
  qb_txn_type text,
  qb_txn_id text,
  -- One row per QuickBooks transaction link. Unique, so reading QuickBooks
  -- again updates the same rows instead of adding new ones.
  qb_txn_ref text unique,
  account_name text,
  party text,
  memo text,
  source text not null check (source in ('quickbooks', 'sheet_import')),
  created_at timestamptz not null default now(),
  check (source <> 'quickbooks' or qb_txn_ref is not null)
);

create index if not exists ledger_money_events_trip_idx
  on public.ledger_money_events (ledger_trip_id);
create index if not exists ledger_money_events_kind_idx
  on public.ledger_money_events (kind, occurred_on);

-- ---------------------------------------------------------------------------
-- Referrals

create table if not exists public.ledger_referrals (
  id text primary key default gen_random_uuid()::text,
  ledger_trip_id text not null unique references public.ledger_trips (id) on delete cascade,
  name text not null,
  type text not null default 'other' check (type in ('flat', 'share_of_margin', 'other')),
  amount_cents bigint not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Operator invoice inbox: uploads, forwarded email, and invoices handed in
-- from the operator app. `status` is a person's accept or dismiss.

create table if not exists public.ledger_invoice_inbox (
  id text primary key default gen_random_uuid()::text,
  received_at timestamptz not null default now(),
  source text not null check (source in ('upload', 'email', 'operator_app')),
  status text not null default 'new' check (status in ('new', 'accepted', 'dismissed')),
  file_name text,
  mime_type text,
  storage_bucket text,
  storage_path text,
  email_from text,
  email_subject text,
  email_text text,
  -- Trip spine id, when the operator app attached it to a trip.
  trip_id uuid,
  document_id text,
  -- { operator_name, po_text, tail, invoice_number, amount_cents, due_date }
  parsed jsonb not null default '{}'::jsonb,
  matched_ledger_trip_id text references public.ledger_trips (id) on delete set null,
  matched_assignment_id text references public.ledger_operator_assignments (id) on delete set null,
  resolved_by text,
  resolved_at timestamptz,
  resolution_note text,
  -- Identity of the source, so the same file or message is never queued twice.
  dedupe_key text unique,
  created_at timestamptz not null default now()
);

create index if not exists ledger_invoice_inbox_status_idx
  on public.ledger_invoice_inbox (status, received_at desc);

-- ---------------------------------------------------------------------------
-- Findings from the check against QuickBooks. Report only.
-- A finding seen again keeps its row; one no longer seen is marked cleared.

create table if not exists public.ledger_sync_findings (
  id text primary key default gen_random_uuid()::text,
  finding_key text not null unique,
  kind text not null,
  severity text not null default 'medium' check (severity in ('high', 'medium', 'low')),
  title text not null,
  detail text not null default '',
  po_written text,
  ledger_trip_id text references public.ledger_trips (id) on delete set null,
  ledger_label text,
  ledger_cents bigint,
  books_label text,
  books_cents bigint,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  -- Set by the next check that no longer finds it. Never by a person.
  cleared_at timestamptz,
  run_id text
);

create index if not exists ledger_sync_findings_open_idx
  on public.ledger_sync_findings (kind)
  where cleared_at is null;

-- ---------------------------------------------------------------------------
-- Audit log: every write to the ledger, and every QuickBooks posting plan
-- (dry_run = true means nothing was posted). Append only.

create table if not exists public.ledger_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text,
  actor_id uuid,
  -- insert | update | delete for table writes; a named action otherwise.
  action text not null,
  table_name text,
  row_id text,
  dry_run boolean not null default false,
  before jsonb,
  after jsonb,
  note text
);

create index if not exists ledger_audit_log_at_idx on public.ledger_audit_log (at desc);
create index if not exists ledger_audit_log_row_idx on public.ledger_audit_log (table_name, row_id);

-- ---------------------------------------------------------------------------
-- Triggers: keep updated_at fresh, and write the audit log on every change.

create or replace function public.ledger_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;

create or replace function public.ledger_audit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_actor_id uuid;
  v_actor text;
  v_row_id text;
begin
  begin
    v_actor_id := auth.uid();
    v_actor := coalesce(auth.jwt() ->> 'email', v_actor_id::text);
  exception when others then
    v_actor_id := null;
    v_actor := null;
  end;
  if v_actor is null then
    v_actor := current_user;
  end if;

  if tg_op = 'DELETE' then
    v_row_id := to_jsonb(old) ->> 'id';
    insert into public.ledger_audit_log (actor, actor_id, action, table_name, row_id, before)
    values (v_actor, v_actor_id, 'delete', tg_table_name, v_row_id, to_jsonb(old));
    return old;
  elsif tg_op = 'UPDATE' then
    v_row_id := to_jsonb(new) ->> 'id';
    insert into public.ledger_audit_log (actor, actor_id, action, table_name, row_id, before, after)
    values (v_actor, v_actor_id, 'update', tg_table_name, v_row_id, to_jsonb(old), to_jsonb(new));
    return new;
  else
    v_row_id := to_jsonb(new) ->> 'id';
    insert into public.ledger_audit_log (actor, actor_id, action, table_name, row_id, after)
    values (v_actor, v_actor_id, 'insert', tg_table_name, v_row_id, to_jsonb(new));
    return new;
  end if;
end $$;

revoke all on function public.ledger_audit() from public, anon;

do $$
declare
  t text;
begin
  -- Tables with an updated_at column.
  foreach t in array array[
    'ledger_settings', 'ledger_trips', 'ledger_operator_assignments',
    'ledger_customer_invoices', 'ledger_funding', 'ledger_referrals'
  ] loop
    if not exists (
      select 1 from pg_trigger
      where tgname = t || '_touch' and tgrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'create trigger %I before update on public.%I
           for each row execute function public.ledger_touch_updated_at()',
        t || '_touch', t
      );
    end if;
  end loop;

  -- Every ledger table except the audit log itself and the findings report
  -- (rewritten wholesale by each check).
  foreach t in array array[
    'ledger_settings', 'ledger_trips', 'ledger_operator_assignments',
    'ledger_customer_invoices', 'ledger_funding', 'ledger_money_events',
    'ledger_referrals', 'ledger_invoice_inbox'
  ] loop
    if not exists (
      select 1 from pg_trigger
      where tgname = t || '_audit' and tgrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'create trigger %I after insert or update or delete on public.%I
           for each row execute function public.ledger_audit()',
        t || '_audit', t
      );
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Row level security: staff with the "financials" section only.

do $$
declare
  t text;
begin
  foreach t in array array[
    'ledger_settings', 'ledger_trips', 'ledger_operator_assignments',
    'ledger_customer_invoices', 'ledger_funding', 'ledger_money_events',
    'ledger_referrals', 'ledger_invoice_inbox', 'ledger_sync_findings',
    'ledger_audit_log'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public'
        and tablename = t
        and policyname = t || '_staff_financials'
    ) then
      execute format(
        'create policy %I on public.%I for all to authenticated
           using (public.staff_can(''financials''))
           with check (public.staff_can(''financials''))',
        t || '_staff_financials', t
      );
    end if;
    -- Start from nothing (a new table can inherit broad default grants),
    -- then give signed-in staff exactly what they need.
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke all on public.%I from public', t);
    execute format('revoke all on public.%I from authenticated', t);
    if t = 'ledger_audit_log' then
      -- Append only: staff can read it and add to it, never change it.
      execute format('grant select, insert on public.%I to authenticated', t);
    else
      execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    end if;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Storage: uploaded operator invoices go under "ledger-inbox/" in the private
-- "operator-docs" bucket. Staff with the "financials" section can read and
-- add files there. This adds one policy and leaves existing ones alone.

do $$
begin
  if to_regclass('storage.objects') is not null
     and not exists (
       select 1 from pg_policies
       where schemaname = 'storage'
         and tablename = 'objects'
         and policyname = 'ledger_inbox_staff_financials'
     ) then
    create policy ledger_inbox_staff_financials on storage.objects
      for all to authenticated
      using (
        bucket_id = 'operator-docs'
        and name like 'ledger-inbox/%'
        and public.staff_can('financials')
      )
      with check (
        bucket_id = 'operator-docs'
        and name like 'ledger-inbox/%'
        and public.staff_can('financials')
      );
  end if;
exception when insufficient_privilege then
  raise notice 'Skipped the storage policy for ledger-inbox/: add it from the dashboard.';
end $$;
