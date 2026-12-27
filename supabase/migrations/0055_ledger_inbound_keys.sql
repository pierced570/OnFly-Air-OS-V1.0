-- 0055: keys for the mailbox script that hands operator invoices to the ledger.
--
-- A signed-in person with the Financials section makes a key on the ledger's
-- Exceptions tab. The key itself is shown once, inside the mailbox script, and
-- is never stored: this table keeps only its SHA-256 hash. The
-- `operator-invoice-inbound` function looks the hash up (service role) before
-- it files anything. Turning the mailbox off is setting `revoked_at`.
--
-- Additive and idempotent: one new table, its audit trigger and its policy.
-- Nothing existing is changed. Row level security is on; the anonymous key
-- cannot read or write it. Needs public.staff_can(text) from 0045 and the
-- ledger's audit trigger function from 0046.

do $$
begin
  if to_regprocedure('public.staff_can(text)') is null then
    raise exception
      'public.staff_can(text) is missing. Apply 0045 (staff sign-in) before 0055.';
  end if;
  if to_regprocedure('public.ledger_audit()') is null then
    raise exception
      'public.ledger_audit() is missing. Apply 0046 (trip ledger) before 0055.';
  end if;
end $$;

create table if not exists public.ledger_inbound_keys (
  id text primary key default gen_random_uuid()::text,
  -- SHA-256 of the key, lower-case hex. The key is never stored.
  key_hash text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  -- Which mailbox this is for, in the person's own words.
  label text,
  created_by text,
  created_at timestamptz not null default now(),
  -- Set by the inbound function each time the mailbox script checks in.
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by text
);

do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgname = 'ledger_inbound_keys_audit'
       and tgrelid = 'public.ledger_inbound_keys'::regclass
  ) then
    create trigger ledger_inbound_keys_audit
      after insert or update or delete on public.ledger_inbound_keys
      for each row execute function public.ledger_audit();
  end if;
end $$;

alter table public.ledger_inbound_keys enable row level security;

drop policy if exists ledger_inbound_keys_staff_financials on public.ledger_inbound_keys;
create policy ledger_inbound_keys_staff_financials on public.ledger_inbound_keys
  for all to authenticated
  using (public.staff_can('financials'))
  with check (public.staff_can('financials'));

revoke all on public.ledger_inbound_keys from anon;
revoke all on public.ledger_inbound_keys from public;
revoke all on public.ledger_inbound_keys from authenticated;
-- No delete: a key is turned off, never removed, so the audit trail stays whole.
grant select, insert, update on public.ledger_inbound_keys to authenticated;
