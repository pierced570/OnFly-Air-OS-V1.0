-- OnFly Air OS — migration 0053
-- Team notes: one shared list of what the desk knows about an airport, an
-- aircraft, an operator, a ground carrier, a big lift carrier, an FBO, a
-- client or a trip.
--
-- Until now tips, "ready now" lines and call results (Quoted, No answer,
-- No plane, Will not do it) lived in one browser. This table lets every
-- signed-in dispatcher see the same list.
--
--   public.team_notes
--     subject_kind + subject_key   what the note is about
--                                  (airport code, tail number, operator key,
--                                   carrier key, FBO id, client id, trip id)
--     kind                         note | tip | tip_confirm | call_result | ready_now
--     body                         the words
--     data                         small extras (the call result, the tip,
--                                  when a plane was said to be ready)
--     pinned                       kept on top
--     hidden_at                    set when someone hides it. Rows are never
--                                  deleted: there is no delete grant.
--
-- Access: staff only. Any active signed-in staff member can read, add, pin
-- and hide (the same rule migration 0051 uses for forklifts). The anonymous
-- key, the client portal and operator links get nothing.
--
-- A call result can hold a carrier's price. It is OnFly's own history: it is
-- only ever read by staff screens and is never shown to another carrier.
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

create table if not exists public.team_notes (
  id text primary key,
  subject_kind text not null,
  subject_key text not null,
  kind text not null default 'note',
  body text not null default '',
  data jsonb not null default '{}'::jsonb,
  pinned boolean not null default false,
  author_staff_id text,
  author_name text not null default 'Dispatch',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  hidden_at timestamptz,
  constraint team_notes_id_len check (char_length(id) between 1 and 200),
  constraint team_notes_subject_kind_fmt check (subject_kind ~ '^[a-z][a-z_]{1,39}$'),
  constraint team_notes_kind_fmt check (kind ~ '^[a-z][a-z_]{1,39}$'),
  constraint team_notes_subject_key_len check (char_length(subject_key) between 1 and 200),
  constraint team_notes_body_len check (char_length(body) <= 4000),
  constraint team_notes_author_len check (char_length(author_name) <= 120),
  constraint team_notes_data_is_object check (jsonb_typeof(data) = 'object'),
  constraint team_notes_data_small check (pg_column_size(data) <= 16384)
);

comment on table public.team_notes is
  'Shared desk notes, tips, ready-now lines and call results. Staff only. Rows are hidden (hidden_at), never deleted.';

-- Everything about one airport / aircraft / operator / carrier / client / trip.
create index if not exists team_notes_subject_idx
  on public.team_notes (subject_kind, subject_key);

-- "What changed since I last looked" — how a browser keeps up with the team.
create index if not exists team_notes_updated_idx
  on public.team_notes (updated_at, id);

-- updated_at is always the database's clock, so every browser agrees on order.
create or replace function public.team_notes_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end
$$;

drop trigger if exists team_notes_touch on public.team_notes;
create trigger team_notes_touch
  before insert or update on public.team_notes
  for each row execute function public.team_notes_touch();

alter table public.team_notes enable row level security;

drop policy if exists team_notes_staff on public.team_notes;
create policy team_notes_staff on public.team_notes
  for all to authenticated
  using (public.is_staff())
  with check (public.is_staff());

-- Closed to the anonymous key and to everyone by default; signed-in staff may
-- read, add and change. No delete: a note is hidden, never removed.
revoke all on public.team_notes from anon;
revoke all on public.team_notes from public;
revoke all on public.team_notes from authenticated;
grant select, insert, update on public.team_notes to authenticated;

revoke all on function public.team_notes_touch() from public;
revoke all on function public.team_notes_touch() from anon;
