-- Step 12: Home.
-- One read-only function that works "today" out live from what is already recorded, and one small function to mark your own notifications read.
-- No new tables, nothing stored. home_summary runs with the caller's own rights (security invoker), so row-level security decides what is counted:
-- managers and admins see the whole business, a counsellor sees their own leads and the unassigned ones, and notifications are always only the caller's own.
-- Today is the India calendar day. There is no per-person number anywhere in it. The "automation today" block is for managers and admins only (null for a counsellor).
-- Rolling back: drop function public.home_summary(); drop function public.mark_notifications_read(uuid[]);

create function public.home_summary() returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); v_role text := (select private.my_role());
  v_day date := (now() at time zone 'Asia/Kolkata')::date;
  v_start timestamptz; v_end timestamptz; v_out jsonb;
begin
  if not (select private.is_active()) or v_biz is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  v_start := v_day::timestamp at time zone 'Asia/Kolkata';
  v_end := (v_day + 1)::timestamp at time zone 'Asia/Kolkata';

  with
  lf as (select l.id, l.created_at, l.stage, l.temperature, l.is_sample from public.leads l where l.business_id = v_biz),
  stages as (select stage, count(*)::int as n from lf group by stage),
  lead_tiles as (
    select count(*) filter (where created_at >= v_start and created_at < v_end)::int as new_today,
           count(*) filter (where temperature = 'hot' and stage = 'qualified')::int as hot_waiting,
           count(*) filter (where is_sample)::int as sample_leads
    from lf),
  -- A conversation waits for a reply when the last message in it came from the lead (the same rule as the Inbox's "Needs reply").
  waiting as (
    select count(*)::int as n from lf
    where (select m.direction from public.messages m where m.lead_id = lf.id order by m.at desc, m.created_at desc limit 1) = 'in'),
  ses as (
    select s.id, s.kind, s.starts_at, s.duration_min, s.status, s.counsellor_id, s.lead_id, s.simulated,
           (s.status in ('scheduled', 'confirmed') and s.starts_at + make_interval(mins => s.duration_min) < now()) as needs_outcome
    from public.counselling_sessions s join lf on lf.id = s.lead_id where s.business_id = v_biz),
  today_ses as (select * from ses where starts_at >= v_start and starts_at < v_end and status <> 'cancelled'),
  ses_tiles as (select (select count(*)::int from today_ses) as today, (select count(*)::int from ses where needs_outcome) as to_close),
  today_list as (
    select t.id, t.kind, t.starts_at, t.duration_min, t.status, t.needs_outcome, t.simulated, ll.id as lead_id, ll.customer_name, ll.is_sample, p.full_name as counsellor_name
    from today_ses t join public.lead_list ll on ll.id = t.lead_id left join public.profiles p on p.id = t.counsellor_id
    order by t.starts_at, t.id limit 20),
  calls_today as (
    select count(*)::int as made, count(*) filter (where c.status = 'answered')::int as answered, count(*) filter (where c.simulated)::int as simulated
    from public.ai_calls c join lf on lf.id = c.lead_id where coalesce(c.started_at, c.created_at) >= v_start and coalesce(c.started_at, c.created_at) < v_end),
  msgs_today as (
    select count(*) filter (where m.direction = 'out')::int as sent, count(*) filter (where m.simulated)::int as simulated
    from public.messages m join lf on lf.id = m.lead_id where m.at >= v_start and m.at < v_end),
  running as (select count(*)::int as n from public.follow_up_cycles y join lf on lf.id = y.lead_id where y.closed_at is null),
  mine as (select n.id, n.kind, n.title, n.body, n.created_at, n.lead_id from public.notifications n where n.user_id = auth.uid() and n.read_at is null),
  mine_list as (
    select m.id, m.kind, m.title, m.body, m.created_at, m.lead_id, (ll.id is not null) as lead_visible
    from mine m left join public.lead_list ll on ll.id = m.lead_id order by m.created_at desc, m.id limit 8)
  select jsonb_build_object(
    'today', v_day,
    'tiles', jsonb_build_object('newToday', lt.new_today, 'hotWaiting', lt.hot_waiting, 'sessionsToday', st.today, 'waitingReply', w.n, 'sessionsToClose', st.to_close),
    'stages', (select coalesce(jsonb_object_agg(stage, n), '{}') from stages),
    'sessions', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'startsAt', starts_at, 'durationMin', duration_min, 'status', status, 'needsOutcome', needs_outcome,
                  'simulated', simulated, 'leadId', lead_id, 'leadName', customer_name, 'leadIsSample', is_sample, 'counsellorName', counsellor_name) order by starts_at, id), '[]') from today_list),
    'notifications', jsonb_build_object('unread', (select count(*)::int from mine),
                  'items', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'title', title, 'body', body, 'createdAt', created_at, 'leadId', lead_id, 'leadVisible', lead_visible)
                  order by created_at desc, id), '[]') from mine_list)),
    'automation', case when v_role in ('admin', 'manager') then jsonb_build_object('callsMade', ct.made, 'callsAnswered', ct.answered, 'messagesSent', mt.sent, 'cyclesRunning', r.n) end,
    'notes', jsonb_build_object('sampleLeads', lt.sample_leads, 'simulatedCalls', ct.simulated, 'simulatedMessages', mt.simulated))
  into v_out
  from lead_tiles lt, ses_tiles st, waiting w, calls_today ct, msgs_today mt, running r;
  return v_out;
end $$;

-- Marks the caller's OWN unread notifications read: the ones named, or every unread one when none are named. Anyone else's are never touched.
create function public.mark_notifications_read(p_ids uuid[] default null) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  update public.notifications set read_at = now() where user_id = auth.uid() and read_at is null and (p_ids is null or id = any (p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function public.home_summary(), public.mark_notifications_read(uuid[]) from public, anon, authenticated;
grant execute on function public.home_summary(), public.mark_notifications_read(uuid[]) to authenticated;
