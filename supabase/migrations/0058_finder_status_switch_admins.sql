-- OnFly Air OS — migration 0058
-- Only an admin may flip the "who may change an operator status" switch.
--
-- Migration 0057 keeps that switch in public.staff_settings under the key
-- 'finder_status_editors'. The rule on that table lets any active staff
-- member write any key, so without this a dispatcher could turn the switch
-- back to "everyone" from outside the Admin page and change a status anyway.
--
-- This adds one trigger. It looks only at that one key: every other setting
-- is saved exactly as before. A write with no staff member behind it (the
-- SQL editor, the service role) is the owner's own back-office work and is
-- let through, as in 0057.
--
-- Additive and safe to run twice. No table, policy or grant is changed.

do $$
begin
  if to_regprocedure('public.finder_current_staff()') is null then
    raise exception 'Run migration 0057_shared_finder.sql first';
  end if;
  if to_regclass('public.staff_settings') is null then
    raise exception 'public.staff_settings is missing. Run migration 0051 first';
  end if;
end
$$;

create or replace function public.staff_settings_finder_switch_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  me text;
  am_admin boolean := false;
begin
  if new.key is distinct from 'finder_status_editors'
     and (tg_op = 'INSERT' or old.key is distinct from 'finder_status_editors') then
    return new;
  end if;

  select f.staff_id, f.staff_is_admin
    into me, am_admin
    from public.finder_current_staff() f;

  if me is not null and not coalesce(am_admin, false) then
    raise exception 'Only an admin can change who may set an operator status.'
      using errcode = '42501';
  end if;
  return new;
end
$$;

comment on function public.staff_settings_finder_switch_guard() is
  'Refuses a change to the finder_status_editors setting from a staff member who is not an admin. Other settings pass untouched.';

revoke all on function public.staff_settings_finder_switch_guard() from public;
revoke all on function public.staff_settings_finder_switch_guard() from anon;

do $$
begin
  if not exists (
    select 1
      from pg_trigger
     where tgname = 'staff_settings_finder_switch_guard'
       and tgrelid = 'public.staff_settings'::regclass
       and not tgisinternal
  ) then
    create trigger staff_settings_finder_switch_guard
      before insert or update on public.staff_settings
      for each row execute function public.staff_settings_finder_switch_guard();
  end if;
end
$$;
