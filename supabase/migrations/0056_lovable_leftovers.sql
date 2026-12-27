-- A home for what the Lovable data move had nowhere to put: an operator's
-- insurance, addresses, billing email, website, FAA office, best use and
-- fleet size, the class of each aircraft, and the note typed on a client
-- contact.
--
-- Adds columns only. Every column is nullable with no default, so no existing
-- row is rewritten, and nothing is dropped, renamed or retyped. Access rules
-- are not touched: the new columns follow the rules their tables already have.
-- Safe to run more than once.
--
-- The note typed on a client's base needs no column: bases live inside
-- clients.profile, and the note sits on the base there.

alter table public.operators
  add column if not exists insurance_amount_cents bigint,
  add column if not exists insurance_notes text,
  add column if not exists verified_address text,
  add column if not exists billing_address text,
  add column if not exists billing_email text,
  add column if not exists website text,
  add column if not exists faa_office text,
  add column if not exists best_use text,
  add column if not exists fleet_size integer;

alter table public.aircraft
  add column if not exists aircraft_class text;

alter table public.client_contacts
  add column if not exists notes text;

comment on column public.operators.insurance_amount_cents is
  'Insurance cover the operator carries, in whole US cents (100000000 = $1,000,000). Shown on staff pages only.';
comment on column public.operators.insurance_notes is
  'What is known about the operator''s insurance: insurer, limits, expiry, who is named. Shown on staff pages only.';
comment on column public.operators.verified_address is
  'Street address of the operator, as checked by staff.';
comment on column public.operators.billing_address is
  'Where the operator''s bills and remittances are addressed.';
comment on column public.operators.billing_email is
  'Where the operator''s accounts team is emailed. Separate from ops_email, which is the desk.';
comment on column public.operators.website is
  'The operator''s website.';
comment on column public.operators.faa_office is
  'The FAA district office that holds the operator''s certificate.';
comment on column public.operators.best_use is
  'What staff think this operator is best used for, in their own words.';
comment on column public.operators.fleet_size is
  'How many aircraft the operator says it flies. Can be more than the tails on file.';

comment on column public.aircraft.aircraft_class is
  'Class of the aircraft as staff sort it (piston, turboprop, light jet and so on). Free text.';

comment on column public.client_contacts.notes is
  'Staff note about this contact. Shown on staff pages only, never in the client portal.';
