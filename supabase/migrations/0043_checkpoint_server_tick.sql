-- Fire due check-ins in the database so a closed desk still lands slips
-- on the Board. The dispatcher app only reads the open tasks.

create or replace function public.fire_due_checkpoints()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  cp record;
  trip_state text;
  trip_ref text;
  task_id uuid;
  fired int := 0;
  checked int := 0;
  now_ts timestamptz := now();
  title text;
  detail text;
begin
  for cp in
    select *
    from checkpoints
    where status = 'scheduled'
      and fire_at <= now_ts
    order by fire_at
    limit 50
    for update skip locked
  loop
    checked := checked + 1;

    select t.state, t.ref::text
      into trip_state, trip_ref
    from trips t
    where t.id = cp.trip_id;

    if trip_state is null
       or trip_state in ('delivered', 'closed', 'cancelled', 'invoiced', 'lost') then
      update checkpoints set status = 'cancelled' where id = cp.id;
      continue;
    end if;

    title := coalesce(nullif(cp.title, ''), cp.kind || ' check-in');
    detail := title || ' — ' || coalesce(
      nullif(cp.detail, ''),
      'Due checkpoint for T-' || coalesce(trip_ref, '')
    );

    insert into needs_info_tasks (entity, entity_id, field, note)
    select 'trip', cp.trip_id, 'checkpoint:' || cp.key, detail
    where not exists (
      select 1
      from needs_info_tasks existing
      where existing.entity = 'trip'
        and existing.entity_id = cp.trip_id
        and existing.field = 'checkpoint:' || cp.key
        and existing.resolved_at is null
    )
    returning id into task_id;

    if task_id is null then
      select existing.id
        into task_id
      from needs_info_tasks existing
      where existing.entity = 'trip'
        and existing.entity_id = cp.trip_id
        and existing.field = 'checkpoint:' || cp.key
        and existing.resolved_at is null
      limit 1;
    end if;

    update checkpoints
      set status = 'fired',
          fired_at = now_ts,
          exception_id = task_id::text
    where id = cp.id;

    insert into trip_events (trip_id, actor, kind, payload)
    values (
      cp.trip_id,
      'system',
      'checkpoint_fired',
      jsonb_build_object(
        'checkpoint_id', cp.id,
        'kind', cp.kind,
        'key', cp.key,
        'task_id', task_id
      )
    );

    fired := fired + 1;
    task_id := null;
  end loop;

  return jsonb_build_object('ok', true, 'fired', fired, 'checked', checked);
end;
$$;

revoke all on function public.fire_due_checkpoints() from public;
grant execute on function public.fire_due_checkpoints() to anon, authenticated, service_role;

-- Minute timer. Skips cleanly when pg_cron is not enabled on this project.
do $cron$
begin
  create extension if not exists pg_cron with schema extensions;
  begin
    perform cron.unschedule('fire-due-checkpoints');
  exception when others then
    null;
  end;
  perform cron.schedule(
    'fire-due-checkpoints',
    '* * * * *',
    $cmd$select public.fire_due_checkpoints()$cmd$
  );
exception when others then
  raise notice 'pg_cron schedule skipped: %', sqlerrm;
end
$cron$;
