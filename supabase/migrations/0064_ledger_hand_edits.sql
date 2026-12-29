-- 0064_ledger_hand_edits.sql
-- Financials: changing a trip by hand, and keeping it changed.
--
-- A person can edit a trip's facts, add or take off an operator, add a trip,
-- delete a trip and bring it back. This adds the columns those need, and one
-- guard so nothing else undoes them.
--
--   hand_fields       the columns of this row a person set. They belong to
--                     that person from then on.
--   hand_changed_at   when a person last changed the row by hand
--   hand_changed_by   who, as the app names the signed-in staff member
--   deleted_at / _by  the trip is deleted. The row stays and can be brought back.
--   removed_at / _by  the operator was taken off the trip. The row stays.
--   payload_kind      cargo or passengers, when a person said so here
--   match_key         how a sheet import knew the trip before a person changed
--                     its PO, date or route
--
-- The guard: booked trips flow into the ledger from every open browser, and a
-- browser that loaded the page this morning still holds this morning's trip.
-- A write that is not itself a change by hand (it carries no new
-- hand_changed_at) gets the held columns put back to what the person set.
--
-- Who, when, the old value and the new one are already kept: every write to
-- these tables goes into ledger_audit_log through ledger_audit() (0046), and
-- staff with the "financials" section can read that log. Nothing to add there.
--
-- Access: unchanged. The tables keep the rule from 0046 (staff with the
-- "financials" section, nobody else) and it covers the new columns.
--
-- Additive and safe to run twice: new nullable columns, one new function, and
-- one new trigger on each of three tables. No row is changed. Until it is
-- applied the sheet still opens, and says editing is not switched on yet.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null then
    raise exception
      'public.staff_can(text) is missing. Apply 0045 (staff sign-in) before 0064.';
  end if;
  if to_regprocedure('public.ledger_audit()') is null
     or to_regclass('public.ledger_trips') is null
     or to_regclass('public.ledger_operator_assignments') is null
     or to_regclass('public.ledger_customer_invoices') is null
     or to_regclass('public.ledger_audit_log') is null then
    raise exception
      'The ledger tables are missing. Apply 0046 (trip ledger) before 0064.';
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Columns

alter table public.ledger_trips
  add column if not exists payload_kind text
    constraint ledger_trips_payload_kind check (payload_kind in ('cargo', 'pax', 'both')),
  add column if not exists match_key text,
  add column if not exists deleted_at timestamptz,
  add column if not exists deleted_by text,
  add column if not exists hand_fields text[],
  add column if not exists hand_changed_at timestamptz,
  add column if not exists hand_changed_by text;

alter table public.ledger_operator_assignments
  add column if not exists removed_at timestamptz,
  add column if not exists removed_by text,
  add column if not exists hand_fields text[],
  add column if not exists hand_changed_at timestamptz,
  add column if not exists hand_changed_by text;

alter table public.ledger_customer_invoices
  add column if not exists hand_fields text[],
  add column if not exists hand_changed_at timestamptz,
  add column if not exists hand_changed_by text;

comment on column public.ledger_trips.deleted_at is
  'Set when a person deletes the trip. The row is kept; null brings it back.';
comment on column public.ledger_trips.hand_fields is
  'Columns a person set by hand. A write without a new hand_changed_at cannot change them.';
comment on column public.ledger_operator_assignments.removed_at is
  'Set when a person takes this operator off the trip. The row is kept.';

-- ---------------------------------------------------------------------------
-- The guard

create or replace function public.ledger_keep_hand_changes()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(cardinality(old.hand_fields), 0) = 0 then
    return new;
  end if;
  if new.hand_changed_at is not null
     and new.hand_changed_at is distinct from old.hand_changed_at then
    -- A person's own change. What was held stays held.
    new.hand_fields := array(
      select distinct f
        from unnest(old.hand_fields || coalesce(new.hand_fields, '{}'::text[])) as f
       order by f
    );
    return new;
  end if;
  return jsonb_populate_record(new, (
    select jsonb_object_agg(kept.key, kept.value)
      from jsonb_each(to_jsonb(old)) as kept
     where kept.key = any (old.hand_fields)
        or kept.key in ('hand_fields', 'hand_changed_at', 'hand_changed_by')
  ));
end $$;

comment on function public.ledger_keep_hand_changes() is
  'Before-update guard on the ledger tables: a sync or an import cannot change what a person set by hand.';

revoke all on function public.ledger_keep_hand_changes() from public, anon;

do $$
declare
  t text;
begin
  foreach t in array array[
    'ledger_trips', 'ledger_operator_assignments', 'ledger_customer_invoices'
  ] loop
    if not exists (
      select 1 from pg_trigger
      where tgname = t || '_hand' and tgrelid = ('public.' || t)::regclass
    ) then
      execute format(
        'create trigger %I before update on public.%I
           for each row execute function public.ledger_keep_hand_changes()',
        t || '_hand', t
      );
    end if;
  end loop;
end $$;
