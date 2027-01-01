-- OnFly Air OS — migration 0072
-- Only an admin changes the staff list.
--
-- The sign-in code can be texted to the mobile on that list, and the list says
-- who is an admin. Until now anyone holding the app's public key could change
-- either. Reading it is unchanged: the sign-in screen and the desk need names.
--
-- To undo: drop trigger staff_directory_admins_only on public.staff_directory;

create or replace function public.staff_directory_admins_only()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- The server's own work (service key, migrations) carries no app user.
  if coalesce(auth.jwt() ->> 'role', '') in ('anon', 'authenticated') and not public.staff_is_admin() then
    raise exception 'Only an admin can change the staff list. Sign in first.' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;
revoke all on function public.staff_directory_admins_only() from public, anon, authenticated;

drop trigger if exists staff_directory_admins_only on public.staff_directory;
create trigger staff_directory_admins_only
  before insert or update or delete on public.staff_directory
  for each row execute function public.staff_directory_admins_only();
