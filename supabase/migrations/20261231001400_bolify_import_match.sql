-- Importing Bolify's call-log export: which call request does one row of the file belong to?
-- The export has no call id, only the number and the time the call began. A request matches when it was sent to Bolify no more than
-- 2 minutes after that time (clock drift) and no more than 60 minutes before it (Bolify may queue a call). The newest such request wins.
-- Merged and deleted leads never match. Read-only; service role only.
create function public.find_call_attempt_for_import(p_phone text, p_at timestamptz)
returns table (a_id uuid, a_lead_id uuid, a_attempt integer, a_status text, a_outcome text, a_summary text)
language sql stable security definer set search_path = '' as $$
  select ca.id, ca.lead_id, ca.attempt, ca.status, ac.outcome, ac.summary
  from public.call_attempts ca
  join public.leads l on l.id = ca.lead_id
  left join public.ai_calls ac on ac.lead_id = ca.lead_id and ac.attempt = ca.attempt
  where l.phone_e164 = p_phone and l.merged_into is null and l.deleted_at is null
    and ca.status in ('submitted', 'in_progress', 'completed', 'failed')
    and ca.requested_at is not null
    and ca.requested_at <= p_at + interval '2 minutes'
    and ca.requested_at >= p_at - interval '60 minutes'
  order by ca.requested_at desc limit 1 $$;
revoke execute on function public.find_call_attempt_for_import(text, timestamptz) from public, anon, authenticated;
grant execute on function public.find_call_attempt_for_import(text, timestamptz) to service_role;

-- One audit line per batch that recorded something. The line holds a count only: no name, number or text from the file.
create function public.log_call_import(p_business uuid, p_actor uuid, p_count integer) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.audit_events (business_id, actor_id, action, target, severity)
  select p_business, p_actor, 'Imported Bolify calls', greatest(p_count, 0)::text || ' call(s)', 'info' where p_business is not null $$;
revoke execute on function public.log_call_import(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.log_call_import(uuid, uuid, integer) to service_role;
