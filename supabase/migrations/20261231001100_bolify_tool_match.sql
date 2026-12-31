-- Matches a report that Bolify's in-call webhook tool sends (it carries a phone number only) to the call request it belongs to:
-- the most recent request for a lead with that number that Bolify has accepted and that has no result yet.
-- Read-only and service-role only. Rollback: drop the function.
create function public.find_call_attempt_by_phone(p_phone text) returns table (a_id uuid, a_lead_id uuid, a_attempt int)
language sql stable security definer set search_path = '' as $$
  select ca.id, ca.lead_id, ca.attempt
  from public.call_attempts ca join public.leads l on l.id = ca.lead_id
  where l.phone_e164 = p_phone and l.merged_into is null and ca.status in ('submitted', 'in_progress')
  order by ca.requested_at desc nulls last, ca.created_at desc limit 1 $$;
revoke execute on function public.find_call_attempt_by_phone(text) from public, anon, authenticated;
grant execute on function public.find_call_attempt_by_phone(text) to service_role;
