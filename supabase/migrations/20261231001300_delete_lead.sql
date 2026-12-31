-- Delete a lead (hide and keep).
-- A manager or admin can delete a lead; nothing is erased. The lead is marked deleted (leads.deleted_at), hidden from every list, count and search exactly like a merged
-- lead is, its automation stops (follow-up cycle closed, one "stopped" hand-off, waiting call requests cancelled), its booked sessions and open to-dos are cancelled, and its owner (and any
-- counsellor with a cancelled session) gets a Home notice. Its calls, chats, notes and history stay in the database. An admin can see the deleted leads and restore one; a restored
-- lead is back in the lists but its automation stays stopped, and the cancelled sessions and to-dos are not brought back.
-- A deleted lead no longer counts as a duplicate: the same number enquiring again becomes a new lead.
-- Rollback: restore every deleted lead first (public.restore_lead), then drop the three functions below, then restore the earlier definitions of the functions re-created at the end
-- of this file (from 20261231000700_merge_leads.sql, 20261231001000, 20261231001100 and 20261231001200), the policy and view as in 20261231000700, and drop the leads.deleted_* columns.

alter table public.leads add column deleted_at timestamptz, add column deleted_by uuid references public.profiles on delete set null, add column deleted_by_name text;
create index leads_deleted_idx on public.leads (business_id, deleted_at) where deleted_at is not null;
create index leads_deleted_by_idx on public.leads (deleted_by);
-- The read policy below looks at this column for the person asking, so it must be readable; it says nothing secret (always empty on a lead they can see).
grant select (deleted_at) on public.leads to authenticated;

alter table public.timeline_events drop constraint timeline_events_kind_check;
alter table public.timeline_events add constraint timeline_events_kind_check
  check (kind in ('created', 'stage', 'ai_call', 'call', 'whatsapp', 'note', 'assignment', 'counselling', 'edit', 'takeover', 'automation', 'todo', 'merge', 'delete'));
alter table public.follow_up_cycles drop constraint follow_up_cycles_close_reason_check;
alter table public.follow_up_cycles add constraint follow_up_cycles_close_reason_check
  check (close_reason in ('silent', 'replied', 'booked', 'taken_over', 'stage_changed', 'merged', 'deleted'));
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('hot_lead', 'lead_replied', 'counselling_booked', 'slot_change_requested', 'handoff_failed', 'message_failed', 'lead_assigned', 'lead_merged', 'lead_deleted'));

-- ── Hidden by default, like a merged lead ──
drop policy leads_read on public.leads;
create policy leads_read on public.leads for select to authenticated using (private.can_see_lead(business_id, owner_id) and merged_into is null and deleted_at is null);

create or replace view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at,
       l.last_call_outcome, l.last_call_duration_sec
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null) and l.merged_into is null and l.deleted_at is null;

-- ── A person's writes to a deleted lead are refused whichever function they came through (the engine and the worker are not people and carry on) ──
create or replace function private.guard_merged_lead() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.merged_into is not null and current_setting('crm.merging', true) is distinct from '1' then raise exception 'Lead not found' using errcode = '42501'; end if;
  if old.deleted_at is not null and auth.uid() is not null and current_setting('crm.deleting', true) is distinct from '1' then raise exception 'Lead not found' using errcode = '42501'; end if;
  return new;
end $$;

create or replace function private.guard_merged_child() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and current_setting('crm.merging', true) is distinct from '1' and current_setting('crm.deleting', true) is distinct from '1'
     and exists (select 1 from public.leads l where l.id = new.lead_id and (l.merged_into is not null or l.deleted_at is not null)) then
    raise exception 'Lead not found' using errcode = '42501';
  end if;
  return new;
end $$;

CREATE OR REPLACE FUNCTION private.assign_lead(p_business uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare picked uuid;
begin
  perform pg_advisory_xact_lock(hashtext('assign:' || p_business::text));  -- two captures at once can't pick the same person on stale counts
  select p.id into picked
  from public.profiles p join public.businesses b on b.id = p.business_id
  where b.id = p_business and b.assignment_rule = 'round_robin' and p.role = 'counsellor' and p.status = 'active'
    and (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null and l.deleted_at is null) < b.max_open_leads
  order by (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null and l.deleted_at is null), p.last_assigned_at nulls first, p.id
  limit 1;
  if picked is not null then update public.profiles set last_assigned_at = clock_timestamp() where id = picked; end if;
  return picked;
end $function$;

CREATE OR REPLACE FUNCTION public.team_open_leads(p_id uuid)
 RETURNS integer
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see this' using errcode = '42501'; end if;
  if not exists (select 1 from public.profiles where id = p_id and business_id = v_biz) then raise exception 'Person not found' using errcode = '22023'; end if;
  return (select count(*)::int from public.leads l where l.business_id = v_biz and l.owner_id = p_id and l.stage not in ('admitted', 'lost') and l.merged_into is null and l.deleted_at is null);
end $function$;

CREATE OR REPLACE FUNCTION public.assignable_people()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'isSample', p.is_sample,
            'atLimit', (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null and l.deleted_at is null) >= b.max_open_leads) order by lower(p.full_name), p.id)
          from public.profiles p join public.businesses b on b.id = p.business_id where p.business_id = v_biz and p.status = 'active'), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION public.find_call_attempt_by_phone(p_phone text)
 RETURNS TABLE(a_id uuid, a_lead_id uuid, a_attempt integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select ca.id, ca.lead_id, ca.attempt
  from public.call_attempts ca join public.leads l on l.id = ca.lead_id
  where l.phone_e164 = p_phone and l.merged_into is null and l.deleted_at is null and ca.status in ('submitted', 'in_progress')
  order by ca.requested_at desc nulls last, ca.created_at desc limit 1 $function$;

CREATE OR REPLACE FUNCTION public.lead_source_stats()
 RETURNS TABLE(source_id uuid, kind text, label text, active boolean, leads_30d integer, qualified_pct integer, last_lead_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query
  select s.id, s.kind, s.label, s.active,
         count(l.id) filter (where l.created_at > now() - interval '30 days')::int,
         (case when count(l.id) filter (where l.created_at > now() - interval '30 days') = 0 then 0
               else round(100.0 * count(l.id) filter (where l.created_at > now() - interval '30 days' and l.stage in ('qualified', 'counselling_booked', 'admitted'))
                          / count(l.id) filter (where l.created_at > now() - interval '30 days')) end)::int,
         max(l.created_at)
  from public.lead_sources s left join public.leads l on l.source_id = s.id and l.merged_into is null and l.deleted_at is null
  where s.business_id = b group by s.id order by s.created_at;
end $function$;

CREATE OR REPLACE FUNCTION public.lead_source_overview()
 RETURNS TABLE(source_id uuid, kind text, label text, active boolean, course_id uuid, course_name text, is_sample boolean, created_at timestamp with time zone, leads_30d integer, qualified_pct integer, last_lead_at timestamp with time zone, arrived_30d integer, duplicate_30d integer, refused_30d integer, invalid_30d integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') or b is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return query
  with lead_n as (
    select l.source_id as sid,
           count(*) filter (where l.created_at > now() - interval '30 days')::int as n,
           count(*) filter (where l.created_at > now() - interval '30 days' and l.stage in ('qualified', 'counselling_booked', 'admitted'))::int as q,
           max(l.created_at) as last_at
    from public.leads l where l.business_id = b and l.source_id is not null and l.merged_into is null and l.deleted_at is null group by l.source_id),
  ev as (
    select e.source_id as sid,
           count(*) filter (where e.result = 'created')::int as created,
           count(*) filter (where e.result = 'duplicate')::int as dup,
           count(*) filter (where e.result = 'refused')::int as refused,
           count(*) filter (where e.result = 'invalid')::int as invalid
    from public.capture_events e where e.business_id = b and e.received_at > now() - interval '30 days' group by e.source_id)
  select s.id, s.kind, s.label, s.active, s.course_id, c.name, s.is_sample, s.created_at,
         coalesce(ln.n, 0), case when coalesce(ln.n, 0) = 0 then 0 else round(100.0 * ln.q / ln.n)::int end, ln.last_at,
         coalesce(ev.created, 0), coalesce(ev.dup, 0), coalesce(ev.refused, 0), coalesce(ev.invalid, 0)
  from public.lead_sources s
  left join public.courses c on c.id = s.course_id
  left join lead_n ln on ln.sid = s.id
  left join ev on ev.sid = s.id
  where s.business_id = b order by s.created_at, s.id;
end $function$;

CREATE OR REPLACE FUNCTION public.apply_engine_event(p_id uuid, p_derived jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if exists (select 1 from public.engine_events ev join public.leads l on l.id = (ev.payload ->> 'lead_id')::uuid where ev.id = p_id and (l.merged_into is not null or l.deleted_at is not null)) then
    update public.engine_events set result = 'ignored' where id = p_id;
    return 'ignored';
  end if;
  return private.apply_engine_event_inner(p_id, p_derived);
end $function$;

CREATE OR REPLACE FUNCTION public.reveal_phone(p_lead uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or l.deleted_at is not null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if l.owner_id is distinct from auth.uid() then
    if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only the lead''s owner can see the number' using errcode = '42501'; end if;
    insert into public.audit_events (business_id, actor_id, action, target, severity) values (l.business_id, auth.uid(), 'Showed phone number', l.customer_name, 'warning');
  end if;
  return l.phone_e164;
end $function$;

CREATE OR REPLACE FUNCTION public.merged_leads_of(p_lead uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or l.deleted_at is not null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.customer_name, 'courseName', co.name, 'stage', m.stage, 'isSample', m.is_sample,
      'mergedAt', m.merged_at, 'mergedByName', m.merged_by_name) order by m.merged_at desc, m.id)
    from public.leads m left join public.courses co on co.id = m.course_id where m.merged_into = l.id), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION public.merge_candidates(p_lead uuid, p_q text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.leads; v_q text := btrim(coalesce(p_q, ''));
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can merge leads' using errcode = '42501'; end if;
  if char_length(v_q) > 80 then raise exception 'Search for up to 80 characters' using errcode = '22023'; end if;
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or l.deleted_at is not null or l.business_id is distinct from (select private.my_business_id()) then raise exception 'Lead not found' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.customer_name, 'courseName', t.course_name, 'stage', t.stage, 'ownerName', t.owner_name,
      'phone', t.phone, 'isSample', t.is_sample, 'samePhone', t.same_phone, 'createdAt', t.created_at) order by t.same_phone desc, t.created_at desc, t.id)
    from (select c.id, c.customer_name, co.name as course_name, c.stage, o.full_name as owner_name, private.mask_phone(c.phone_e164) as phone, c.is_sample,
                 (c.phone_e164 = l.phone_e164) as same_phone, c.created_at
          from public.leads c left join public.courses co on co.id = c.course_id left join public.profiles o on o.id = c.owner_id
          where c.business_id = l.business_id and c.id <> l.id and c.merged_into is null and c.deleted_at is null and c.is_sample = l.is_sample
            and (c.phone_e164 = l.phone_e164 or (char_length(v_q) >= 2 and c.customer_name ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
          order by (c.phone_e164 = l.phone_e164) desc, c.created_at desc, c.id limit 8) t), '[]'::jsonb);
end $function$;

CREATE OR REPLACE FUNCTION public.merged_lead_head(p_lead uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('intoId', k.id, 'intoName', k.customer_name, 'mergedAt', d.merged_at, 'mergedByName', d.merged_by_name,
    'lead', jsonb_build_object('id', d.id, 'customer_name', d.customer_name, 'phone', private.mask_phone(d.phone_e164), 'phone_masked', true, 'email', d.email, 'language', d.language,
      'source', d.source, 'stage', d.stage, 'temperature', d.temperature, 'owner_id', d.owner_id, 'owner_name', o.full_name, 'taken_over_by', d.taken_over_by, 'taken_over_by_name', t.full_name,
      'taken_over_at', d.taken_over_at, 'call_attempts', d.call_attempts, 'last_call_at', d.last_call_at, 'last_call_outcome', d.last_call_outcome, 'last_call_duration_sec', d.last_call_duration_sec,
      'next_step', d.next_step, 'enquiry', d.enquiry, 'last_activity_at', d.last_activity_at, 'is_sample', d.is_sample, 'created_at', d.created_at, 'course_id', d.course_id,
      'course_name', c.name, 'course_code', c.code),
    -- Its own records, in the same shape the lead page reads them (the app's users cannot read a merged lead's rows themselves).
    'calls', coalesce((select jsonb_agg(to_jsonb(x) order by x.attempt) from (select id, attempt, status, outcome, temperature, language, started_at, ended_at, duration_sec, transcript, summary, simulated from public.ai_calls where lead_id = d.id) x), '[]'::jsonb),
    'messages', coalesce((select jsonb_agg(to_jsonb(x) order by x.at, x.created_at) from (select m.id, m.direction, m.template, m.body, m.sender, m.status, m.meta, m.simulated, m.at, m.created_at, p.full_name as sender_name
        from public.messages m left join public.profiles p on p.id = m.sent_by where m.lead_id = d.id) x), '[]'::jsonb),
    'timeline', coalesce((select jsonb_agg(to_jsonb(x) order by x.at desc, x.id) from (select id, kind, actor_name, title, body, at from public.timeline_events where lead_id = d.id order by at desc, id limit 200) x), '[]'::jsonb),
    'sessions', coalesce((select jsonb_agg(to_jsonb(x) order by x.starts_at) from (select s.id, s.kind, s.starts_at, s.duration_min, s.status, s.booked_via, s.simulated, s.note, s.counsellor_id, p.full_name as counsellor_name, sc.name as course_name
        from public.counselling_sessions s left join public.profiles p on p.id = s.counsellor_id left join public.courses sc on sc.id = s.course_id where s.lead_id = d.id) x), '[]'::jsonb),
    'cycle', (select to_jsonb(x) from (select started_at, closed_at, close_reason, last_day_sent, replied_at from public.follow_up_cycles where lead_id = d.id order by started_at desc limit 1) x),
    'notes', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc, x.id) from (select id, author_name, body, is_sample, created_at from public.lead_notes where lead_id = d.id order by created_at desc, id limit 200) x), '[]'::jsonb),
    'todos', coalesce((select jsonb_agg(to_jsonb(x) order by (x.status = 'open') desc, case when x.status = 'open' then x.due_at end asc nulls last, x.closed_at desc nulls last, x.id)
        from (select id, kind, body, due_at, status, created_by_name, closed_by_name, closed_at, is_sample, created_at from public.lead_todos where lead_id = d.id order by (status = 'open') desc, due_at limit 100) x), '[]'::jsonb))
  from public.leads d join public.leads k on k.id = d.merged_into and k.deleted_at is null
    left join public.profiles o on o.id = d.owner_id left join public.profiles t on t.id = d.taken_over_by left join public.courses c on c.id = d.course_id
  where d.id = p_lead and (select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and d.business_id = (select private.my_business_id()) $function$;

CREATE OR REPLACE FUNCTION private.call_blocker(p_lead leads)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case
    when p_lead.deleted_at is not null then 'This lead was deleted'
    when p_lead.merged_into is not null then 'This lead was merged into another lead'
    when p_lead.taken_over_by is not null then 'A person took over this lead'
    when p_lead.stage = 'admitted' then 'This lead is already admitted'
    when p_lead.stage = 'lost' then 'This lead is marked lost'
  end $function$;

CREATE OR REPLACE FUNCTION private.capture_row(s lead_sources, p_payload jsonb)
 RETURNS TABLE(result text, lead_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_name text; v_phone text; v_email text; v_course_text text; v_msg text; v_lang text;
  v_course uuid; v_existing uuid; v_created uuid; v_owner uuid; v_rule text; v_test boolean;
begin
  -- Keep only the known fields, trimmed to size, whatever was sent (this function is also reached by file import).
  p_payload := jsonb_strip_nulls(jsonb_build_object('name', left(p_payload ->> 'name', 200), 'phone', left(p_payload ->> 'phone', 40),
    'email', left(p_payload ->> 'email', 200), 'course', left(p_payload ->> 'course', 120), 'language', left(p_payload ->> 'language', 40),
    'message', left(p_payload ->> 'message', 2000)));
  v_phone := private.normalize_phone(p_payload ->> 'phone');
  if v_phone is null then
    insert into public.capture_events (business_id, source_id, payload, result) values (s.business_id, s.id, p_payload, 'invalid');
    return query select 'invalid'::text, null::uuid; return;
  end if;
  -- A phone-only lead (a WhatsApp click-to-chat, say) is still a lead: it gets a placeholder name.
  v_name := left(trim(coalesce(p_payload ->> 'name', '')), 80);
  if length(v_name) < 2 then v_name := 'Lead ' || right(v_phone, 4); end if;
  v_email := nullif(trim(coalesce(p_payload ->> 'email', '')), '');
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;
  v_msg := nullif(trim(coalesce(p_payload ->> 'message', '')), '');
  v_lang := private.normalize_language(p_payload ->> 'language');

  v_course_text := lower(trim(coalesce(p_payload ->> 'course', '')));
  if v_course_text <> '' then
    select c.id into v_course from public.courses c
    where c.business_id = s.business_id and c.active
      and (lower(c.name) = v_course_text or lower(c.code) = v_course_text or exists (select 1 from unnest(c.aliases) a where lower(a) = v_course_text))
    order by c.sort_order limit 1;
  end if;
  v_course := coalesce(v_course, s.course_id);

  -- One capture at a time per phone in a business, so two posts at once can't create two leads.
  perform pg_advisory_xact_lock(hashtext(s.business_id::text || v_phone));
  -- Same phone and same course is the same person asking again. No course named: any earlier lead of that phone. Another course: a new lead.
  -- Duplicate test mode (an admin turns it on for 8 hours): the same person asking again becomes a new lead, so a test number can be called again and again.
  v_test := private.duplicates_allowed(s.business_id);
  select coalesce(l.merged_into, l.id) into v_existing from public.leads l
  where not v_test and l.deleted_at is null and not exists (select 1 from public.leads k where k.id = l.merged_into and k.deleted_at is not null)
    and l.business_id = s.business_id and l.phone_e164 = v_phone and (v_course is null or l.course_id is not distinct from v_course)
  order by l.created_at desc limit 1;
  if v_existing is not null then
    if not exists (select 1 from public.timeline_events t where t.lead_id = v_existing and t.title like 'Enquired again via %' and t.at > now() - interval '1 day') then
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
      values (s.business_id, v_existing, 'note', 'Lead capture', 'Enquired again via ' || s.label, left(v_msg, 1000));
    end if;
    update public.leads set last_activity_at = now() where id = v_existing;
    insert into public.capture_events (business_id, source_id, payload, result, lead_id) values (s.business_id, s.id, p_payload, 'duplicate', v_existing);
    return query select 'duplicate'::text, v_existing; return;
  end if;

  v_owner := private.assign_lead(s.business_id);
  perform set_config('crm.capture', '1', true);
  insert into public.leads (business_id, course_id, customer_name, phone_e164, email, language, source, source_id, owner_id, enquiry)
  values (s.business_id, v_course, v_name, v_phone, v_email, v_lang, s.kind, s.id, v_owner,
          jsonb_strip_nulls(jsonb_build_object('message', left(v_msg, 1000),
            'course_text', case when v_course_text <> '' and not exists (select 1 from public.courses c where c.id = v_course and
              (lower(c.name) = v_course_text or lower(c.code) = v_course_text or exists (select 1 from unnest(c.aliases) a where lower(a) = v_course_text)))
              then left(p_payload ->> 'course', 120) end)))
  returning id into v_created;
  perform set_config('crm.capture', '', true);
  if v_test and exists (select 1 from public.leads x where x.business_id = s.business_id and x.phone_e164 = v_phone and x.id <> v_created) then
    insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
    values (s.business_id, v_created, 'note', 'Lead capture', 'Test mode: duplicate allowed', 'This number already had a lead. It was created again because duplicate test mode was on.');
  end if;
  select b.assignment_rule into v_rule from public.businesses b where b.id = s.business_id;
  if v_owner is null and v_rule = 'round_robin' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
    values (s.business_id, v_created, 'assignment', 'Lead capture', 'Left unassigned', 'Every counsellor is at the open-lead limit, or none is active.');
  end if;
  insert into public.capture_events (business_id, source_id, payload, result, lead_id) values (s.business_id, s.id, p_payload, 'created', v_created);
  return query select 'created'::text, v_created;
end $function$;

CREATE OR REPLACE FUNCTION public.add_lead_by_hand(p_name text, p_phone text, p_email text, p_language text, p_course uuid, p_message text, p_owner uuid, p_confirmed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_biz uuid := (select private.my_business_id()); v_role text := (select private.my_role());
  v_name text := btrim(coalesce(p_name, '')); v_phone text := private.normalize_phone(p_phone);
  v_email text := nullif(btrim(coalesce(p_email, '')), ''); v_msg text := nullif(regexp_replace(coalesce(p_message, ''), '^\s+|\s+$', '', 'g'), '');
  v_existing public.leads; v_owner uuid; v_owner_name text; v_id uuid; v_me text; v_rule text; v_test boolean := private.duplicates_allowed(v_biz);
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_confirmed is not true then raise exception 'Confirm that this person asked to be contacted' using errcode = '22023'; end if;
  if length(v_name) not between 2 and 80 then raise exception 'The name must be 2 to 80 characters' using errcode = '22023'; end if;
  if v_phone is null then raise exception 'Give a valid phone number, for example 98765 43210 or +44 20 7946 0958' using errcode = '22023'; end if;
  if v_email is not null and (length(v_email) > 200 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') then raise exception 'Give a proper email address, or leave it empty' using errcode = '22023'; end if;
  if p_language is not null and p_language not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi, Marathi or not known' using errcode = '22023'; end if;
  if v_msg is not null and char_length(v_msg) > 1000 then raise exception 'What they asked can be up to 1000 characters' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz and c.active) then
    raise exception 'Choose an active course, or none' using errcode = '22023';
  end if;
  -- A counsellor's lead is their own; only managers and admins choose an owner.
  if v_role = 'counsellor' and p_owner is not null and p_owner <> auth.uid() then
    raise exception 'A lead you add is yours. Ask a manager to give it to someone else.' using errcode = '42501';
  end if;
  -- A runaway (or a script) cannot flood the business: 60 leads an hour per person.
  if (select count(*) from public.audit_events a where a.business_id = v_biz and a.actor_id = auth.uid() and a.action = 'Created lead' and a.at > now() - interval '1 hour') >= 60 then
    raise exception 'That is a lot of leads in an hour. Try again later.' using errcode = '54000';
  end if;

  -- Same lock as capture, so a hand-typed lead and a captured one for the same number cannot both be created.
  perform pg_advisory_xact_lock(hashtext(v_biz::text || v_phone));
  select l.* into v_existing from public.leads l
  where not v_test and l.deleted_at is null and not exists (select 1 from public.leads k where k.id = l.merged_into and k.deleted_at is not null)
    and l.business_id = v_biz and l.phone_e164 = v_phone and (p_course is null or l.course_id is not distinct from p_course)
  order by l.created_at desc limit 1;
  if v_existing.merged_into is not null then select * into v_existing from public.leads where id = v_existing.merged_into; end if;   -- a merged lead stands for the lead it was merged into
  if v_existing.id is not null then
    -- Refused, nothing on the existing lead changes. Only someone who can see it is told which one.
    return jsonb_build_object('created', false, 'duplicate', jsonb_build_object('visible', private.can_see_lead(v_existing.business_id, v_existing.owner_id),
      'leadId', case when private.can_see_lead(v_existing.business_id, v_existing.owner_id) then v_existing.id end));
  end if;

  if v_role = 'counsellor' then v_owner := auth.uid(); v_owner_name := (select full_name from public.profiles where id = v_owner);
  elsif p_owner is not null then v_owner_name := private.assign_target(p_owner); v_owner := p_owner;
  else v_owner := private.assign_lead(v_biz);
  end if;

  insert into public.leads (business_id, course_id, customer_name, phone_e164, email, language, source, source_id, owner_id, enquiry)
  values (v_biz, p_course, v_name, v_phone, v_email, p_language, 'manual', null, v_owner, jsonb_strip_nulls(jsonb_build_object('message', v_msg)))
  returning id into v_id;
  -- The insert trigger wrote "Added manually" and the audit line (name only) and queued the engine hand-off. Say who confirmed the consent.
  update public.timeline_events set title = 'Added by hand. The person confirmed they asked to be contacted' where lead_id = v_id and kind = 'created';
  if v_test and exists (select 1 from public.leads x where x.business_id = v_biz and x.phone_e164 = v_phone and x.id <> v_id) then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (v_biz, v_id, 'note', auth.uid(), (select full_name from public.profiles where id = auth.uid()), 'Test mode: duplicate allowed', 'This number already had a lead. It was created again because duplicate test mode was on.');
  end if;
  select assignment_rule into v_rule from public.businesses where id = v_biz;
  if v_owner is null and v_role <> 'counsellor' and p_owner is null and v_rule = 'round_robin' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (v_biz, v_id, 'assignment', auth.uid(), (select full_name from public.profiles where id = auth.uid()), 'Left unassigned', 'Every counsellor is at the open-lead limit, or none is active.');
  end if;
  if p_owner is not null and p_owner <> auth.uid() and v_role <> 'counsellor' then
    select full_name into v_me from public.profiles where id = auth.uid();
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body) values (v_biz, p_owner, v_id, 'lead_assigned', 'Lead assigned to you: ' || v_name, 'Added by ' || v_me);
  end if;
  return jsonb_build_object('created', true, 'id', v_id);
end $function$;


-- ── Delete ──
create function public.delete_lead(p_lead uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare d public.leads; v_me text; v_sessions int; v_todos int; v_who uuid[];
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can delete leads' using errcode = '42501'; end if;
  if (select count(*) from public.audit_events a where a.business_id = (select private.my_business_id()) and a.actor_id = auth.uid() and a.action = 'Deleted a lead' and a.at > now() - interval '1 hour') >= 30 then
    raise exception 'That is a lot of deletions in an hour. Try again later.' using errcode = '54000';
  end if;
  select * into d from public.leads where id = p_lead for update;
  if d.id is null or d.business_id is distinct from (select private.my_business_id()) or not private.can_see_lead(d.business_id, d.owner_id) or d.merged_into is not null or d.deleted_at is not null then
    raise exception 'Lead not found' using errcode = '42501';
  end if;
  if exists (select 1 from public.messages m where m.lead_id = d.id and m.status in ('queued', 'sending')) then
    raise exception 'A message to % is still being sent. Try again in a minute.', d.customer_name using errcode = '22023';
  end if;

  select full_name into v_me from public.profiles where id = auth.uid();
  perform set_config('crm.deleting', '1', true);
  select coalesce(array_agg(distinct s.counsellor_id) filter (where s.counsellor_id is not null), array[]::uuid[]), count(*) into v_who, v_sessions
    from public.counselling_sessions s where s.lead_id = d.id and s.status in ('scheduled', 'confirmed');
  update public.counselling_sessions set status = 'cancelled' where lead_id = d.id and status in ('scheduled', 'confirmed');
  update public.lead_todos set status = 'cancelled', closed_by_name = v_me, closed_at = now() where lead_id = d.id and status = 'open';
  get diagnostics v_todos = row_count;
  update public.leads set deleted_at = now(), deleted_by = auth.uid(), deleted_by_name = v_me where id = d.id;
  -- Automation stops, as when a person takes over.
  update public.follow_up_cycles set closed_at = now(), close_reason = 'deleted' where lead_id = d.id and closed_at is null;
  if d.taken_over_by is null and not exists (select 1 from public.engine_handoffs h where h.lead_id = d.id and h.control = 'human' and h.status <> 'failed') then
    insert into public.engine_handoffs (business_id, lead_id, reason, control) values (d.business_id, d.id, 'stopped', 'human');
  end if;
  perform public.cancel_call_attempts(d.id, 'This lead was deleted');
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (d.business_id, d.id, 'delete', auth.uid(), v_me, 'Lead deleted',
          'Hidden from every list. Automatic calls and messages have stopped'
          || case when v_sessions > 0 then ', ' || v_sessions || ' booked session(s) were cancelled' else '' end
          || case when v_todos > 0 then ', ' || v_todos || ' open to-do(s) were cancelled' else '' end || '. An admin can restore it.');
  update public.notifications set read_at = now() where lead_id = d.id and read_at is null;
  insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
  select d.business_id, p.id, null, 'lead_deleted', 'Lead deleted: ' || d.customer_name, 'Deleted by ' || v_me
  from public.profiles p
  where p.id = any (v_who || coalesce(d.owner_id, '00000000-0000-0000-0000-000000000000'::uuid)) and p.id <> auth.uid() and p.status = 'active' and p.business_id = d.business_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (d.business_id, auth.uid(), 'Deleted a lead', d.customer_name);
  perform set_config('crm.deleting', '', true);
  return jsonb_build_object('id', d.id, 'cancelledSessions', v_sessions, 'cancelledTodos', v_todos);
end $$;

-- ── Restore (admins only) ──
create function public.restore_lead(p_lead uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare d public.leads; v_me text;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can restore a deleted lead' using errcode = '42501'; end if;
  select * into d from public.leads where id = p_lead for update;
  if d.id is null or d.business_id is distinct from (select private.my_business_id()) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if d.deleted_at is null then return false; end if;
  select full_name into v_me from public.profiles where id = auth.uid();
  perform set_config('crm.deleting', '1', true);
  update public.leads set deleted_at = null, deleted_by = null, deleted_by_name = null where id = d.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (d.business_id, d.id, 'delete', auth.uid(), v_me, 'Lead restored',
          'The lead is back in the lists. Automatic calls and messages stay stopped, and the sessions and to-dos that were cancelled are not brought back.');
  insert into public.audit_events (business_id, actor_id, action, target) values (d.business_id, auth.uid(), 'Restored a lead', d.customer_name);
  perform set_config('crm.deleting', '', true);
  return true;
end $$;

-- ── The deleted leads (admins only; names only, no phone numbers) ──
create function public.deleted_leads() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see deleted leads' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'name', x.customer_name, 'courseName', x.course_name, 'stage', x.stage, 'isSample', x.is_sample,
                                                       'deletedAt', x.deleted_at, 'deletedByName', x.deleted_by_name) order by x.deleted_at desc, x.id)
    from (select l.id, l.customer_name, c.name as course_name, l.stage, l.is_sample, l.deleted_at, l.deleted_by_name
          from public.leads l left join public.courses c on c.id = l.course_id
          where l.business_id = (select private.my_business_id()) and l.deleted_at is not null and l.merged_into is null
          order by l.deleted_at desc, l.id limit 200) x), '[]'::jsonb);
end $$;

revoke execute on function public.delete_lead(uuid), public.restore_lead(uuid), public.deleted_leads() from public, anon, authenticated;
grant execute on function public.delete_lead(uuid), public.restore_lead(uuid), public.deleted_leads() to authenticated;
