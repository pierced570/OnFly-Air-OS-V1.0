-- Shared-trip aircraft operator slots (Op1 / Op2) on financial_vendor_lines.

alter table financial_vendor_lines
  add column if not exists operator_slot smallint
    check (operator_slot is null or operator_slot in (1, 2));

alter table financial_vendor_lines
  add column if not exists flies_from_leg integer
    check (flies_from_leg is null or flies_from_leg >= 1);

comment on column financial_vendor_lines.operator_slot is
  'Aircraft operator slot on a shared trip (1 or 2).';
comment on column financial_vendor_lines.flies_from_leg is
  '1-based leg index where this operator takes over (usually Op2).';
