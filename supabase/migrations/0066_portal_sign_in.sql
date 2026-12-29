-- OnFly Air OS — migration 0066
-- Client portal sign-in: a code emailed to the client's own mailbox.
--
--   portal_login_codes   one-time codes (hashes only)
--   portal_sessions      who is signed in to the portal (token hashes only)
--
-- Both belong to the portal-login server function alone: row-level security
-- is on, there are no policies, and neither the public key nor a signed-in
-- user has any right on them. Additive; nothing existing is changed.

do $$
begin
  if to_regclass('public.clients') is null then
    raise exception 'public.clients is missing. Run 0001_spine.sql first';
  end if;
end
$$;

create table if not exists public.portal_login_codes (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  client_id uuid not null references public.clients (id) on delete cascade,
  -- SHA-256 of a server secret + email + code. The code itself is never stored.
  code_hash text not null,
  expires_at timestamptz not null,
  attempts integer not null default 0,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists portal_login_codes_email_idx
  on public.portal_login_codes (email, created_at desc);
create index if not exists portal_login_codes_client_idx
  on public.portal_login_codes (client_id, created_at desc);

create table if not exists public.portal_sessions (
  id uuid primary key default gen_random_uuid(),
  -- SHA-256 of the token in the client's browser. The token is never stored.
  token_hash text not null unique,
  email text not null,
  client_id uuid not null references public.clients (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  ended_at timestamptz
);

create index if not exists portal_sessions_client_idx
  on public.portal_sessions (client_id, last_seen_at desc);

comment on table public.portal_login_codes is
  'Client portal sign-in codes. Used by the portal-login server function only.';
comment on table public.portal_sessions is
  'Who is signed in to the client portal. Used by the portal-login server function only.';

alter table public.portal_login_codes enable row level security;
alter table public.portal_sessions enable row level security;

revoke all on public.portal_login_codes from public, anon, authenticated;
revoke all on public.portal_sessions from public, anon, authenticated;
grant select, insert, update, delete on public.portal_login_codes to service_role;
grant select, insert, update, delete on public.portal_sessions to service_role;

-- Counts a guess before it is checked, in one statement, so two guesses sent
-- at once cannot share an attempt. 5 = PORTAL_CODE_MAX_ATTEMPTS in core.ts.
create or replace function public.portal_login_take_attempt(p_email text)
returns table (id uuid, code_hash text, attempts integer)
language sql
volatile
security definer
set search_path = public
as $$
  update public.portal_login_codes c
     set attempts = c.attempts + 1
   where c.email = p_email
     and c.used_at is null
     and c.expires_at > now()
     and c.attempts < 5
  returning c.id, c.code_hash, c.attempts
$$;

comment on function public.portal_login_take_attempt(text) is
  'portal-login server function only: spend one attempt on each usable code and return them.';

revoke all on function public.portal_login_take_attempt(text) from public, anon, authenticated;
grant execute on function public.portal_login_take_attempt(text) to service_role;

notify pgrst, 'reload schema';
