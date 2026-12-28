-- OnFly Air OS — migration 0061
-- Referrers: the shared list of people who send OnFly work, and the "paid"
-- mark for each referrer's month.
--
-- Until now the referrer list lived in one browser, so a referrer added on
-- one computer was missing on the next. These two tables let every signed-in
-- dispatcher see the same list and the same paid marks.
--
--   public.referrers
--     name, share_mode + share_value   the negotiated share: a percentage of
--                                      each trip's margin (share_mode
--                                      'percent_margin', share_value 8 = 8%).
--                                      'flat' is kept only so a referrer saved
--                                      as a fixed amount before still adds up.
--     phone, email, note               optional
--     active                           false = switched off. Rows are never
--                                      deleted: there is no delete grant, so
--                                      past trips keep the name.
--
--   public.referrer_month_paid
--     referrer_key + month             one row per referrer per month (YYYY-MM)
--     amount_cents                     what the month came to when it was marked
--     paid_at                          null = not paid (a mark that was undone)
--     A record in the app only. It moves no money and notifies no one.
--
-- What a referrer earned is not stored here. It is worked out from the trips
-- each time it is shown, so there is one source for the money.
--
-- No tax forms and no bank details: these tables have no column for them.
-- The older public.referrals table (migrations 0019 and 0027) is left exactly
-- as it is; the app does not read or write it.
--
-- Access: staff only, the same rule as team notes (migration 0053). The
-- anonymous key, the client portal and operator links get nothing.
--
-- Additive and safe to run twice. Nothing existing is dropped or changed.

-- Staff sign-in helpers (migration 0045) must be in place.
do $$
begin
  if to_regprocedure('public.is_staff()') is null then
    raise exception 'Run migration 0045_staff_auth.sql first';
  end if;
end
$$;

create table if not exists public.referrers (
  id text primary key,
  name text not null,
  share_mode text not null default 'percent_margin',
  share_value numeric(12,2) not null default 0,
  phone text not null default '',
  email text not null default '',
  note text not null default '',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referrers_id_len check (char_length(id) between 1 and 80),
  constraint referrers_name_len check (char_length(name) between 1 and 200),
  constraint referrers_share_mode check (share_mode in ('percent_margin', 'flat')),
  constraint referrers_share_value_range check (share_value >= 0 and share_value <= 1000000),
  constraint referrers_percent_range check (share_mode <> 'percent_margin' or share_value <= 100),
  constraint referrers_phone_len check (char_length(phone) <= 60),
  constraint referrers_email_len check (char_length(email) <= 320),
  constraint referrers_note_len check (char_length(note) <= 4000)
);

comment on table public.referrers is
  'People who send OnFly work and their negotiated share. Staff only. Rows are switched off (active = false), never deleted.';

create index if not exists referrers_name_idx on public.referrers (lower(name));

create table if not exists public.referrer_month_paid (
  id text primary key,
  referrer_key text not null,
  referrer_name text not null default '',
  month text not null,
  amount_cents bigint not null default 0,
  paid_at timestamptz,
  paid_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint referrer_month_paid_id_len check (char_length(id) between 1 and 300),
  constraint referrer_month_paid_key_len check (char_length(referrer_key) between 1 and 200),
  constraint referrer_month_paid_name_len check (char_length(referrer_name) <= 200),
  constraint referrer_month_paid_month_fmt check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  constraint referrer_month_paid_by_len check (char_length(paid_by) <= 120),
  constraint referrer_month_paid_one_per_month unique (referrer_key, month)
);

comment on table public.referrer_month_paid is
  'Paid mark for one referrer for one month. A record in the app only: it moves no money. Staff only.';

-- updated_at is always the database clock, so every browser agrees on which copy is newer.
create or replace function public.referrers_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists referrers_touch on public.referrers;
create trigger referrers_touch
  before insert or update on public.referrers
  for each row execute function public.referrers_touch();

drop trigger if exists referrer_month_paid_touch on public.referrer_month_paid;
create trigger referrer_month_paid_touch
  before insert or update on public.referrer_month_paid
  for each row execute function public.referrers_touch();

alter table public.referrers enable row level security;
alter table public.referrer_month_paid enable row level security;

drop policy if exists referrers_staff on public.referrers;
create policy referrers_staff on public.referrers
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

drop policy if exists referrer_month_paid_staff on public.referrer_month_paid;
create policy referrer_month_paid_staff on public.referrer_month_paid
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

-- Closed to the anonymous key and to everyone by default; signed-in staff may
-- read, add and change. No delete on either table.
revoke all on public.referrers from anon;
revoke all on public.referrers from public;
revoke all on public.referrers from authenticated;
grant select, insert, update on public.referrers to authenticated;

revoke all on public.referrer_month_paid from anon;
revoke all on public.referrer_month_paid from public;
revoke all on public.referrer_month_paid from authenticated;
grant select, insert, update on public.referrer_month_paid to authenticated;

revoke all on function public.referrers_touch() from public;
revoke all on function public.referrers_touch() from anon;
