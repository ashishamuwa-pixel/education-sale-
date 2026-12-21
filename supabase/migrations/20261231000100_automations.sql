-- Step 13: Automations.
-- 1. The rules the automation follows (calling hours, first-call delay, retries) can now be changed from the app, by admins only, through ONE function that checks every value
--    and writes an audit line with the old and new values. Until now they could only be edited straight in the table.
-- 2. The direct-edit door is closed for those columns (and for demo speed, which already has its own audited function): nobody can change them without a trace.
-- 3. handoff_health() gives managers and admins the number of hand-overs waiting and failed (the table itself is not readable by the app).
-- A change reaches leads handed to the engine from then on; a lead already with the engine keeps the rules it was given (the hand-over carries them).
-- Rolling back: drop function public.save_automation_settings(text, text, int, int, int); drop function public.handoff_health();
-- grant update (call_window_start, call_window_end, call_retry_max, call_retry_span_hours, first_call_delay_minutes, demo_speed) on public.businesses to authenticated;

revoke update (call_window_start, call_window_end, call_retry_max, call_retry_span_hours, first_call_delay_minutes, demo_speed) on public.businesses from authenticated;

create function public.save_automation_settings(p_start text, p_end text, p_delay int, p_retry_max int, p_span int) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id());
  b public.businesses; v_start time; v_end time; v_changes text[] := array[]::text[];
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the automation rules' using errcode = '42501'; end if;
  if p_start is null or p_end is null or p_start !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or p_end !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
    raise exception 'Give the start and the end as hours and minutes, like 09:00' using errcode = '22023';
  end if;
  v_start := p_start::time; v_end := p_end::time;
  if v_start < time '09:00' then raise exception 'Calls cannot start before 9:00 AM' using errcode = '22023'; end if;
  if v_end > time '21:00' then raise exception 'Calls cannot go on after 9:00 PM' using errcode = '22023'; end if;
  if v_end < v_start + interval '1 hour' then raise exception 'The calling hours must be at least one hour long' using errcode = '22023'; end if;
  if p_delay is null or p_delay not between 0 and 30 then raise exception 'The first call can wait 0 to 30 minutes' using errcode = '22023'; end if;
  if p_retry_max is null or p_retry_max not between 1 and 5 then raise exception 'Retries must be between 1 and 5' using errcode = '22023'; end if;
  if p_span is null or p_span not between 1 and 168 then raise exception 'Spread the retries over 1 to 168 hours' using errcode = '22023'; end if;

  select * into b from public.businesses where id = v_biz for update;
  if b.call_window_start is distinct from v_start or b.call_window_end is distinct from v_end then
    v_changes := v_changes || format('Calling hours %s-%s to %s-%s', to_char(b.call_window_start, 'HH24:MI'), to_char(b.call_window_end, 'HH24:MI'), p_start, p_end);
  end if;
  if b.first_call_delay_minutes <> p_delay then v_changes := v_changes || format('First call after %s to %s minutes', b.first_call_delay_minutes, p_delay); end if;
  if b.call_retry_max <> p_retry_max then v_changes := v_changes || format('Retries %s to %s', b.call_retry_max, p_retry_max); end if;
  if b.call_retry_span_hours <> p_span then v_changes := v_changes || format('Retries spread over %s to %s hours', b.call_retry_span_hours, p_span); end if;
  if cardinality(v_changes) = 0 then return false; end if;

  -- One statement, so the table's own check (start before end) sees both new values together.
  update public.businesses set call_window_start = v_start, call_window_end = v_end, first_call_delay_minutes = p_delay, call_retry_max = p_retry_max, call_retry_span_hours = p_span where id = v_biz;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Changed the automation rules', array_to_string(v_changes, '; '));
  return true;
end $$;

-- Managers and admins only: how many hand-overs to the engine are waiting, and how many gave up. Counts only.
create function public.handoff_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then return null; end if;
  return (select jsonb_build_object('waiting', count(*) filter (where status in ('pending', 'sending'))::int, 'failed', count(*) filter (where status = 'failed')::int)
          from public.engine_handoffs where business_id = v_biz);
end $$;

revoke execute on function public.save_automation_settings(text, text, int, int, int), public.handoff_health() from public, anon, authenticated;
grant execute on function public.save_automation_settings(text, text, int, int, int), public.handoff_health() to authenticated;
