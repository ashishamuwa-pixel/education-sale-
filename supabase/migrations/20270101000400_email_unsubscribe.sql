-- Step 4 of the education sales automation: email, with an unsubscribe link. Nothing is sent: there is no email provider in the app yet (step 6).
-- A Timeline email step now uses an APPROVED email from the message library (same stage, same name as the step, the lead's language, this course or every course).
-- With none written, the step is skipped and says so. The text is written down in lead_emails as simulated, so a person can read what would go out.
-- "Unsubscribe" stops EMAIL only (leads.email_opted_out_at); WhatsApp and calls carry on. A WhatsApp "Stop" (leads.opted_out_at) still stops everything.
-- The public unsubscribe link is signed by the API (UNSUBSCRIBE_SECRET); the database only ever sees a lead id from the API's service role.
-- Rolling back: drop set_lead_email_opt_out, email_unsubscribe_status, email_unsubscribe, lead_emails; restore flow_tick and lead_list from 20270101000300_reply_rules.sql; drop leads.email_opted_out_at.

alter table public.leads add column email_opted_out_at timestamptz;

-- The lead lists carry the flag (a new column at the end of the view).
create or replace view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at,
       l.last_call_outcome, l.last_call_duration_sec, l.opted_out_at, l.email_opted_out_at
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null) and l.merged_into is null and l.deleted_at is null;

create table public.lead_emails (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  step_id bigint not null references public.lead_flow_steps on delete cascade,
  template_id uuid references public.message_templates on delete set null,
  language text not null check (language in ('en', 'hi', 'mr')),
  subject text not null check (char_length(subject) between 1 and 400),
  body text not null check (char_length(body) between 1 and 8000),
  simulated boolean not null default true check (simulated),   -- until a real provider exists (step 6) every row is a simulation
  created_at timestamptz not null default now(),
  unique (step_id)
);
create index lead_emails_lead_idx on public.lead_emails (lead_id, created_at desc);
create index lead_emails_business_idx on public.lead_emails (business_id);
create index lead_emails_template_idx on public.lead_emails (template_id);
alter table public.lead_emails enable row level security;
create policy lead_emails_read on public.lead_emails for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
revoke all on public.lead_emails from public, anon, authenticated;
grant select on public.lead_emails to authenticated;

-- Timeline: email steps use approved emails, and respect an unsubscribe.
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text;
begin
  if not pg_try_advisory_xact_lock(7340101) then return null; end if;   -- another pass is running: this one does nothing
  p_limit := greatest(1, least(coalesce(p_limit, 100), 500));

  for b in select id, demo_speed, call_window_start, call_window_end, flow_enabled_at from public.businesses where flow_enabled_at is not null and status = 'active' loop
    for l in
      select ll.id, ll.stage, ll.taken_over_by, ll.opted_out_at, fs.stage as cur, fs.plan_no, (fs.lead_id is not null) as has_state
      from public.leads ll left join public.lead_flow_state fs on fs.lead_id = ll.id
      where ll.business_id = b.id and ll.merged_into is null and ll.deleted_at is null and ll.created_at >= b.flow_enabled_at
        and (fs.lead_id is null or fs.stage is distinct from (case when ll.taken_over_by is not null or ll.opted_out_at is not null then null else private.flow_stage_of(ll.stage) end))
      order by ll.created_at limit p_limit
    loop
      v_want := case when l.taken_over_by is not null or l.opted_out_at is not null then null else private.flow_stage_of(l.stage) end;
      v_note := case when l.opted_out_at is not null then 'The lead asked not to be contacted' when l.taken_over_by is not null then 'A person took over' when v_want is null then 'The lead was closed or moved to Nurture' else 'The lead moved to another stage' end;
      if l.has_state then
        update public.lead_flow_steps set status = 'cancelled', note = v_note where lead_id = l.id and status in ('waiting', 'held');
        get diagnostics n = row_count; v_cancelled := v_cancelled + n;
        v_plan := l.plan_no + 1;
        update public.lead_flow_state set stage = v_want, plan_no = v_plan, updated_at = now() where lead_id = l.id;
      else
        v_plan := 1;
        insert into public.lead_flow_state (lead_id, business_id, stage, plan_no) values (l.id, b.id, v_want, v_plan);
      end if;
      if v_want is not null then
        v_planned := v_planned + private.flow_plan(l.id, b.id, v_want, v_plan, v_now, b.demo_speed, b.call_window_start, b.call_window_end);
      end if;
    end loop;
  end loop;

  for s in
    select st.id, st.business_id, st.lead_id, st.stage, st.day, st.channel, st.label, ll.stage as lead_stage, ll.taken_over_by, ll.opted_out_at, ll.email,
           ll.email_opted_out_at, ll.customer_name, ll.language, ll.course_id, co.name as course_name,
           ll.merged_into, ll.deleted_at, bz.demo_speed, bz.call_window_start, bz.call_window_end
    from public.lead_flow_steps st
    join public.businesses bz on bz.id = st.business_id and bz.flow_enabled_at is not null and bz.status = 'active'
    join public.leads ll on ll.id = st.lead_id
    left join public.courses co on co.id = ll.course_id
    where st.status in ('waiting', 'held') and st.due_at <= v_now
    order by st.due_at, st.id limit p_limit for update of st skip locked
  loop
    if s.merged_into is not null or s.deleted_at is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead was merged or deleted' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.opted_out_at is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead asked not to be contacted' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.taken_over_by is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'A person took over' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif private.flow_stage_of(s.lead_stage) is distinct from s.stage then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead moved to another stage' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.channel = 'email' and (s.email is null or btrim(s.email) = '') then
      update public.lead_flow_steps set status = 'skipped', note = 'No email address on this lead', done_at = v_now where id = s.id; v_skipped := v_skipped + 1;
    elsif s.channel = 'email' and s.email_opted_out_at is not null then
      update public.lead_flow_steps set status = 'skipped', note = 'The lead unsubscribed from email', done_at = v_now where id = s.id; v_skipped := v_skipped + 1;
    elsif s.channel in ('whatsapp', 'ai_call') and not s.demo_speed
          and private.flow_window_open(v_now, s.call_window_start, s.call_window_end) > v_now then
      update public.lead_flow_steps set status = 'held', note = 'Waiting for the calling hours', due_at = private.flow_window_open(v_now, s.call_window_start, s.call_window_end) where id = s.id;
      v_held := v_held + 1;
    elsif s.channel = 'email' then
      -- Only an APPROVED email (same stage, same name as the step, the lead's language, for this course or for every course) can be used. Nothing is sent: the text is written down as simulated.
      select t.id, t.subject, t.parts ->> 0 as body into v_t from public.message_templates t
        where t.business_id = s.business_id and t.channel = 'email' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      if v_t.id is null then
        update public.lead_flow_steps set status = 'skipped', done_at = v_now,
          note = 'No approved ' || case coalesce(nullif(s.language, ''), 'en') when 'hi' then 'Hindi' when 'mr' then 'Marathi' else 'English' end || ' email is written for this step' where id = s.id;
        v_skipped := v_skipped + 1;
      else
        v_first := coalesce(nullif(split_part(btrim(s.customer_name), ' ', 1), ''), 'there'); v_course := coalesce(s.course_name, 'your course');
        insert into public.lead_emails (business_id, lead_id, step_id, template_id, language, subject, body)
          values (s.business_id, s.lead_id, s.id, v_t.id, coalesce(nullif(s.language, ''), 'en'),
                  replace(replace(v_t.subject, '{first_name}', v_first), '{course}', v_course), replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course));
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: this email would go out now, with an unsubscribe link' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated email, %s (Day %s)', s.label, s.day));
        v_done := v_done + 1;
      end if;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message would go out now' when 'ai_call' then 'Simulated: an AI call would be queued now'
                              else 'Simulated: an email would go out now' end
        where id = s.id;
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
        values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)',
                format('Simulated %s, %s (Day %s)', case s.channel when 'whatsapp' then 'WhatsApp' when 'ai_call' then 'AI call' else 'email' end, s.label, s.day));
      v_done := v_done + 1;
    end if;
  end loop;
  return jsonb_build_object('planned', v_planned, 'done', v_done, 'held', v_held, 'skipped', v_skipped, 'cancelled', v_cancelled);
end $$;

-- The public unsubscribe link (the API checks its signature first and calls this as the service role). Safe to repeat. Returns whether the lead exists.
create function public.email_unsubscribe(p_lead uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead and merged_into is null and deleted_at is null for update;
  if l.id is null then return false; end if;
  if l.email_opted_out_at is null then
    update public.leads set email_opted_out_at = now() where id = l.id;
    update public.lead_flow_steps set status = 'cancelled', note = 'The lead unsubscribed from email' where lead_id = l.id and channel = 'email' and status in ('waiting', 'held');
    insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
    values (l.business_id, l.id, 'edit', 'The lead', 'Unsubscribed from email', 'Used the unsubscribe link. No more emails will go to this lead. WhatsApp and calls are not affected.');
  end if;
  return true;
end $$;

-- What the public page may show: the business name and whether the lead is already unsubscribed. Nothing about the lead. Null when there is no such lead.
create function public.email_unsubscribe_status(p_lead uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('business', b.name, 'already', l.email_opted_out_at is not null)
  from public.leads l join public.businesses b on b.id = l.business_id
  where l.id = p_lead and l.merged_into is null and l.deleted_at is null $$;

-- A person records (or undoes) an email unsubscribe: a lead who asks by phone, or who wants emails again.
create function public.set_lead_email_opt_out(p_lead uuid, p_out boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_role text := (select private.my_role()); v_name text := (select full_name from public.profiles where id = auth.uid());
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_out is null then raise exception 'Choose what to do' using errcode = '22023'; end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if p_out then
    if v_role = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can change your own leads' using errcode = '42501'; end if;
    if l.email_opted_out_at is not null then return; end if;
    update public.leads set email_opted_out_at = now() where id = l.id;
    update public.lead_flow_steps set status = 'cancelled', note = 'The lead unsubscribed from email' where lead_id = l.id and channel = 'email' and status in ('waiting', 'held');
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (l.business_id, l.id, 'edit', auth.uid(), v_name, 'Marked unsubscribed from email', 'No more emails will go to this lead.');
    insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Marked a lead unsubscribed from email', l.customer_name);
  else
    if v_role not in ('admin', 'manager') then raise exception 'Only a manager or an admin can allow email again' using errcode = '42501'; end if;
    if l.email_opted_out_at is null then return; end if;
    update public.leads set email_opted_out_at = null where id = l.id;
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (l.business_id, l.id, 'edit', auth.uid(), v_name, 'Email allowed again', 'Emails already skipped do not come back. Later steps will use email again.');
    insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Allowed email to a lead again', l.customer_name);
  end if;
end $$;

revoke execute on function public.email_unsubscribe(uuid), public.email_unsubscribe_status(uuid), public.set_lead_email_opt_out(uuid, boolean) from public, anon, authenticated;
grant execute on function public.email_unsubscribe(uuid), public.email_unsubscribe_status(uuid) to service_role;
grant execute on function public.set_lead_email_opt_out(uuid, boolean) to authenticated;
