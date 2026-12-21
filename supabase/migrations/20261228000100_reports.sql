-- Step 10: Reports.
-- One read-only function that works every number out live from what is already recorded. No new tables, nothing stored.
-- It runs with the caller's own rights (security invoker), so row-level security decides which leads, calls, messages and sessions are counted:
-- a counsellor's report covers the leads a counsellor can already see, and managers and admins see the whole business.
-- "What each person did" is only ever plain counts per person. A counsellor gets only their own row. There is no score or rank in the data.
-- Rolling back: drop function public.report_summary(date, date, uuid, text);

create function public.report_summary(p_from date, p_to date, p_course uuid default null, p_source text default null) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); v_role text := (select private.my_role());
  v_start timestamptz; v_end timestamptz; v_out jsonb;
begin
  if not (select private.is_active()) or v_biz is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_from is null or p_to is null then raise exception 'Choose a start date and an end date' using errcode = '22023'; end if;
  if p_to < p_from then raise exception 'The end date is before the start date' using errcode = '22023'; end if;
  if p_to - p_from > 365 then raise exception 'Choose at most 366 days' using errcode = '22023'; end if;
  if p_source is not null and p_source not in ('meta_lead_ads', 'website_form', 'whatsapp_click_to_chat', 'google_business_profile', 'csv_import', 'manual') then
    raise exception 'Pick one of the listed sources' using errcode = '22023';
  end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz) then
    raise exception 'Pick one of your courses' using errcode = '22023';
  end if;
  -- Days are India days: the period starts at midnight of the first day and ends at midnight after the last.
  v_start := p_from::timestamp at time zone 'Asia/Kolkata';
  v_end := (p_to + 1)::timestamp at time zone 'Asia/Kolkata';

  with
  lf as (
    select l.id, l.created_at, l.stage, l.source, l.course_id, l.is_sample, l.owner_id from public.leads l
    where l.business_id = v_biz and (p_course is null or l.course_id = p_course) and (p_source is null or l.source = p_source)),
  -- How far down the main path a lead has ever got: new lead 1, AI calling 2, Qualified 3, Counselling booked 4, Admitted 5.
  -- Lost and Nurture are not steps; a lead that was Qualified and later Lost still counts as having reached Qualified.
  hist as (select t.lead_id, max(case t.meta ->> 'to' when 'ai_calling' then 2 when 'qualified' then 3 when 'counselling_booked' then 4 when 'admitted' then 5 else 1 end) as r
           from public.timeline_events t join lf on lf.id = t.lead_id where t.kind = 'stage' group by t.lead_id),
  coh as (
    select lf.id, lf.created_at, lf.stage, lf.source, lf.course_id, lf.is_sample,
           greatest(coalesce(h.r, 1), case lf.stage when 'ai_calling' then 2 when 'qualified' then 3 when 'counselling_booked' then 4 when 'admitted' then 5 else 1 end) as r
    from lf left join hist h on h.lead_id = lf.id where lf.created_at >= v_start and lf.created_at < v_end),
  funnel as (
    select count(*)::int as arrived, count(*) filter (where r >= 2)::int as ai_calling, count(*) filter (where r >= 3)::int as qualified,
           count(*) filter (where r >= 4)::int as counselling_booked, count(*) filter (where r >= 5)::int as admitted,
           count(*) filter (where stage = 'lost')::int as lost, count(*) filter (where stage = 'nurture')::int as nurture, count(*) filter (where is_sample)::int as sample_leads
    from coh),
  by_source as (
    select source, count(*)::int as leads, count(*) filter (where r >= 3)::int as qualified, count(*) filter (where r >= 4)::int as booked, count(*) filter (where r >= 5)::int as admitted
    from coh group by source),
  by_course as (
    select c.id, c.code, c.name, c.active, c.sort_order,
           count(k.id)::int as leads, count(k.id) filter (where k.r >= 3)::int as qualified, count(k.id) filter (where k.r >= 4)::int as booked, count(k.id) filter (where k.r >= 5)::int as admitted
    from public.courses c left join coh k on k.course_id = c.id
    where c.business_id = v_biz and (p_course is null or c.id = p_course)
    group by c.id having c.active or count(k.id) > 0),
  no_course as (
    select count(*)::int as leads, count(*) filter (where r >= 3)::int as qualified, count(*) filter (where r >= 4)::int as booked, count(*) filter (where r >= 5)::int as admitted
    from coh where course_id is null),
  admissions as (
    select count(distinct t.lead_id)::int as n from public.timeline_events t join lf on lf.id = t.lead_id
    where t.kind = 'stage' and t.meta ->> 'to' = 'admitted' and t.at >= v_start and t.at < v_end),
  cl as (
    select c.* from public.ai_calls c join lf on lf.id = c.lead_id
    where coalesce(c.started_at, c.created_at) >= v_start and coalesce(c.started_at, c.created_at) < v_end),
  calls_s as (
    select count(*)::int as total, count(*) filter (where status = 'answered')::int as answered, count(*) filter (where status = 'not_answered')::int as not_answered,
           count(*) filter (where status = 'failed')::int as failed, count(*) filter (where status = 'in_progress')::int as in_progress,
           (round(avg(duration_sec) filter (where status = 'answered' and duration_sec is not null)))::int as avg_answered_sec, count(*) filter (where simulated)::int as simulated
    from cl),
  outcomes as (select coalesce(jsonb_object_agg(outcome, n), '{}') as j from (select outcome, count(*)::int as n from cl where outcome is not null group by outcome) o),
  temps as (select coalesce(jsonb_object_agg(temperature, n), '{}') as j from (select temperature, count(*)::int as n from cl where temperature is not null group by temperature) o),
  first_call as (
    select c.lead_id, min(coalesce(c.started_at, c.created_at)) as at_ from public.ai_calls c join coh on coh.id = c.lead_id group by c.lead_id),
  ttf as (
    select count(*)::int as n,
           round((percentile_cont(0.5) within group (order by greatest(0, extract(epoch from (f.at_ - coh.created_at)) / 60.0)::double precision))::numeric, 1) as median_min
    from first_call f join coh on coh.id = f.lead_id),
  ms as (select m.* from public.messages m join lf on lf.id = m.lead_id where m.at >= v_start and m.at < v_end),
  msg_s as (
    select count(*) filter (where direction = 'out' and sender = 'automation')::int as by_automation, count(*) filter (where direction = 'out' and sender = 'human')::int as by_person,
           count(*) filter (where direction = 'in')::int as replies, count(*) filter (where simulated)::int as simulated
    from ms),
  cy as (select y.* from public.follow_up_cycles y join lf on lf.id = y.lead_id where y.started_at >= v_start and y.started_at < v_end),
  cycles_s as (
    select count(*)::int as started, count(*) filter (where closed_at is null)::int as still_open,
           count(*) filter (where close_reason = 'replied')::int as replied, count(*) filter (where close_reason = 'booked')::int as booked,
           count(*) filter (where close_reason = 'silent')::int as silent, count(*) filter (where close_reason = 'taken_over')::int as taken_over,
           count(*) filter (where close_reason = 'stage_changed')::int as stage_changed
    from cy),
  ss as (select s.* from public.counselling_sessions s join lf on lf.id = s.lead_id where s.starts_at >= v_start and s.starts_at < v_end),
  sessions_s as (
    select kind, count(*) filter (where status in ('scheduled', 'confirmed'))::int as not_closed, count(*) filter (where status = 'completed')::int as completed,
           count(*) filter (where status = 'no_show')::int as no_show, count(*) filter (where status = 'cancelled')::int as cancelled
    from ss group by kind),
  -- What each person did, as plain counts. The words in the timeline titles are the ones book_session, reschedule_session and set_session_status write; a test pins them.
  people as (select p.id, p.full_name, p.role, p.status, p.is_sample from public.profiles p where p.business_id = v_biz and (v_role in ('admin', 'manager') or p.id = auth.uid())),
  team_raw as (
    select pe.id, pe.full_name, pe.role, pe.status, pe.is_sample,
      (select count(*) from public.messages m join lf on lf.id = m.lead_id where m.sent_by = pe.id and m.sender = 'human' and m.direction = 'out' and m.at >= v_start and m.at < v_end)::int as messages_sent,
      (select count(*) from public.timeline_events t join lf on lf.id = t.lead_id where t.actor_id = pe.id and t.kind = 'stage' and t.at >= v_start and t.at < v_end)::int as stage_moves,
      (select count(*) from public.timeline_events t join lf on lf.id = t.lead_id where t.actor_id = pe.id and t.kind = 'takeover' and t.at >= v_start and t.at < v_end)::int as take_overs,
      (select count(*) from public.timeline_events t join lf on lf.id = t.lead_id where t.actor_id = pe.id and t.kind = 'counselling' and (t.title like 'Booked a %' or t.title like 'Moved the %') and t.at >= v_start and t.at < v_end)::int as sessions_booked,
      (select count(*) from public.timeline_events t join lf on lf.id = t.lead_id where t.actor_id = pe.id and t.kind = 'counselling' and t.title like 'Marked the % completed' and t.at >= v_start and t.at < v_end)::int as sessions_completed,
      (select count(*) from public.timeline_events t join lf on lf.id = t.lead_id where t.actor_id = pe.id and t.kind = 'counselling' and t.title like 'Marked the % as a no-show' and t.at >= v_start and t.at < v_end)::int as no_shows,
      (select count(*) from lf where lf.owner_id = pe.id and lf.stage not in ('admitted', 'lost'))::int as open_leads
    from people pe),
  team as (
    select * from team_raw
    where status = 'active' or messages_sent + stage_moves + take_overs + sessions_booked + sessions_completed + no_shows > 0)
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'admissions', (select n from admissions),
    'funnel', (select to_jsonb(f) from funnel f),
    'bySource', (select coalesce(jsonb_agg(to_jsonb(x) order by x.source), '[]') from by_source x),
    'byCourse', (select coalesce(jsonb_agg(to_jsonb(x) order by x.sort_order, x.name, x.id), '[]') from by_course x),
    'noCourse', case when p_course is null then (select to_jsonb(x) from no_course x) end,
    'calls', (select to_jsonb(c) || jsonb_build_object('outcomes', (select j from outcomes), 'temperatures', (select j from temps),
                'firstCall', (select jsonb_build_object('leads', n, 'medianMinutes', median_min) from ttf)) from calls_s c),
    'messages', (select to_jsonb(m) from msg_s m),
    'cycles', (select to_jsonb(c) from cycles_s c),
    'sessions', (select coalesce(jsonb_object_agg(kind, to_jsonb(x) - 'kind'), '{}') from sessions_s x),
    'team', (select coalesce(jsonb_agg(to_jsonb(x) order by lower(x.full_name), x.id), '[]') from team x)
  ) into v_out;
  return v_out;
end $$;

revoke execute on function public.report_summary(date, date, uuid, text) from public, anon, authenticated;
grant execute on function public.report_summary(date, date, uuid, text) to authenticated;
