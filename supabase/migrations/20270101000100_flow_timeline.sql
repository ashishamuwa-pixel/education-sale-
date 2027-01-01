-- The automation timeline, step 1 of 6 (simulated only). One schedule for the whole business says which channel goes on which day for each stage a lead is in
-- (WhatsApp, AI call, email). The CRM itself plans those steps for each lead and runs them when they are due. In this step every step is SIMULATED: it is
-- written down as done ("Simulated: nothing was really sent") and nothing is sent, called or queued. Real sending comes in later steps and is switched on last.
--
-- It is off until an admin turns it on (businesses.flow_enabled_at), and it never goes back to leads that arrived before that moment.
-- A lead's steps are planned when it enters a stage and cancelled when it leaves it, when a person takes over, or when it is merged or deleted.
-- The first AI call after a lead arrives is NOT a step here: it follows the calling rules on the Automations screen (and the Bolify engine).
--
-- Rolling back: drop function public.flow_tick(int), public.save_flow_timeline(jsonb), public.set_flow_enabled(boolean); drop trigger businesses_seed_flow on public.businesses;
-- drop table public.lead_flow_steps, public.lead_flow_state, public.flow_timeline; alter table public.businesses drop column flow_enabled_at; (then the private.flow_* functions).

alter table public.businesses add column flow_enabled_at timestamptz;
grant select (flow_enabled_at) on public.businesses to authenticated;

-- The schedule: one row for each channel on each day of each stage. Changed only by save_flow_timeline.
create table public.flow_timeline (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  stage text not null check (stage in ('new_lead', 'interested', 'counselling_booked', 'admitted')),
  day int not null check (day between 0 and 60),
  channel text not null check (channel in ('whatsapp', 'ai_call', 'email')),
  label text not null check (char_length(label) between 1 and 40),
  unique (business_id, stage, day, channel, label)
);
create index flow_timeline_business_idx on public.flow_timeline (business_id);

-- Where each lead is in the timeline: the stage it was last planned for (null: nothing is planned, for example it is closed or a person took over).
create table public.lead_flow_state (
  lead_id uuid primary key references public.leads on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  stage text check (stage in ('new_lead', 'interested', 'counselling_booked', 'admitted')),
  plan_no int not null default 1,
  updated_at timestamptz not null default now()
);
create index lead_flow_state_business_idx on public.lead_flow_state (business_id);

-- One planned step for one lead. `simulated` is always true in this step.
create table public.lead_flow_steps (
  id bigint generated always as identity primary key,
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  plan_no int not null,
  stage text not null,
  day int not null,
  channel text not null,
  label text not null,
  due_at timestamptz not null,
  status text not null default 'waiting' check (status in ('waiting', 'held', 'done', 'skipped', 'cancelled')),
  note text,
  done_at timestamptz,
  simulated boolean not null default true,
  created_at timestamptz not null default now(),
  unique (lead_id, plan_no, stage, day, channel, label)
);
create index lead_flow_steps_lead_idx on public.lead_flow_steps (lead_id, due_at);
create index lead_flow_steps_due_idx on public.lead_flow_steps (due_at) where status in ('waiting', 'held');
create index lead_flow_steps_business_idx on public.lead_flow_steps (business_id);

alter table public.flow_timeline enable row level security;
alter table public.lead_flow_state enable row level security;
alter table public.lead_flow_steps enable row level security;
create policy flow_timeline_read on public.flow_timeline for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
-- A lead's steps are visible to whoever may see the lead (the leads policy decides: own leads for a counsellor, hidden leads for nobody).
create policy lead_flow_steps_read on public.lead_flow_steps for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()) and exists (select 1 from public.leads l where l.id = lead_id));
revoke all on public.flow_timeline, public.lead_flow_state, public.lead_flow_steps from public, anon, authenticated;
grant select on public.flow_timeline, public.lead_flow_steps to authenticated;

-- ── helpers (no one but the server's own functions calls these) ──
create function private.flow_stage_of(p_lead_stage text) returns text language sql immutable set search_path = '' as $$
  select case p_lead_stage when 'new_lead' then 'new_lead' when 'ai_calling' then 'new_lead' when 'qualified' then 'interested'
    when 'counselling_booked' then 'counselling_booked' when 'admitted' then 'admitted' else null end $$;

create function private.flow_window_open(p_at timestamptz, p_start time, p_end time) returns timestamptz language sql immutable set search_path = '' as $$
  select case
    when (p_at at time zone 'Asia/Kolkata')::time >= p_start and (p_at at time zone 'Asia/Kolkata')::time < p_end then p_at
    when (p_at at time zone 'Asia/Kolkata')::time < p_start then ((p_at at time zone 'Asia/Kolkata')::date + p_start) at time zone 'Asia/Kolkata'
    else (((p_at at time zone 'Asia/Kolkata')::date + 1) + p_start) at time zone 'Asia/Kolkata' end $$;

-- What a new business starts with. Labels are plain descriptions; the words of each message are written later (step 2).
create function private.seed_flow_timeline(p_biz uuid) returns void language sql volatile security definer set search_path = '' as $$
  insert into public.flow_timeline (business_id, stage, day, channel, label)
  select p_biz, s.stage, s.day, s.channel, s.label from (values
    ('new_lead', 0, 'whatsapp', 'Welcome'), ('new_lead', 1, 'whatsapp', 'Follow-up'), ('new_lead', 3, 'whatsapp', 'Follow-up'), ('new_lead', 4, 'email', 'Email'),
    ('new_lead', 7, 'whatsapp', 'Follow-up'), ('new_lead', 8, 'email', 'Email'), ('new_lead', 15, 'whatsapp', 'Follow-up'), ('new_lead', 21, 'whatsapp', 'Follow-up'),
    ('interested', 0, 'whatsapp', 'Course details'), ('interested', 1, 'whatsapp', 'Book a session'), ('interested', 3, 'ai_call', 'Call back'),
    ('interested', 4, 'email', 'Email'), ('interested', 7, 'whatsapp', 'Follow-up'), ('interested', 8, 'email', 'Email'),
    ('counselling_booked', 0, 'whatsapp', 'Confirmation'), ('admitted', 0, 'whatsapp', 'Welcome note')
  ) as s(stage, day, channel, label) on conflict do nothing $$;
create function private.flow_seed_trigger() returns trigger language plpgsql security definer set search_path = '' as $$
begin perform private.seed_flow_timeline(new.id); return new; end $$;
create trigger businesses_seed_flow after insert on public.businesses for each row execute function private.flow_seed_trigger();
select private.seed_flow_timeline(id) from public.businesses;

-- Plans one lead's steps for a stage, starting at p_now. Normal speed: Day N is N days later, two minutes apart within a day, WhatsApp and calls moved into the
-- calling hours. Demo speed: Day N is N x 10 seconds later, two seconds apart.
create function private.flow_plan(p_lead uuid, p_biz uuid, p_stage text, p_plan int, p_now timestamptz, p_demo boolean, p_start time, p_end time) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare v_n int;
begin
  insert into public.lead_flow_steps (business_id, lead_id, plan_no, stage, day, channel, label, due_at)
  select p_biz, p_lead, p_plan, t.stage, t.day, t.channel, t.label,
    case when p_demo then p_now + make_interval(secs => t.day * 10 + t.ord * 2)
         when t.channel = 'email' then p_now + make_interval(days => t.day, mins => t.ord * 2)
         else private.flow_window_open(p_now + make_interval(days => t.day, mins => t.ord * 2), p_start, p_end) end
  from (select ft.*, (row_number() over (partition by ft.day order by ft.channel, ft.label) - 1)::int as ord
        from public.flow_timeline ft where ft.business_id = p_biz and ft.stage = p_stage) t
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ── the worker's pass (service role only) ──
-- 1. Lets each lead's plan follow its stage (plan when it enters one, cancel what is waiting when it leaves).
-- 2. Runs every step that is due. In this step "run" means: write it down as simulated. Returns counts only.
create function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int;
begin
  if not pg_try_advisory_xact_lock(7340101) then return null; end if;   -- another pass is running: this one does nothing
  p_limit := greatest(1, least(coalesce(p_limit, 100), 500));

  for b in select id, demo_speed, call_window_start, call_window_end, flow_enabled_at from public.businesses where flow_enabled_at is not null and status = 'active' loop
    for l in
      select ll.id, ll.stage, ll.taken_over_by, fs.stage as cur, fs.plan_no, (fs.lead_id is not null) as has_state
      from public.leads ll left join public.lead_flow_state fs on fs.lead_id = ll.id
      where ll.business_id = b.id and ll.merged_into is null and ll.deleted_at is null and ll.created_at >= b.flow_enabled_at
        and (fs.lead_id is null or fs.stage is distinct from (case when ll.taken_over_by is not null then null else private.flow_stage_of(ll.stage) end))
      order by ll.created_at limit p_limit
    loop
      v_want := case when l.taken_over_by is not null then null else private.flow_stage_of(l.stage) end;
      v_note := case when l.taken_over_by is not null then 'A person took over' when v_want is null then 'The lead was closed or moved to Nurture' else 'The lead moved to another stage' end;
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
    select st.id, st.business_id, st.lead_id, st.stage, st.day, st.channel, st.label, ll.stage as lead_stage, ll.taken_over_by, ll.email,
           ll.merged_into, ll.deleted_at, bz.demo_speed, bz.call_window_start, bz.call_window_end
    from public.lead_flow_steps st
    join public.businesses bz on bz.id = st.business_id and bz.flow_enabled_at is not null and bz.status = 'active'
    join public.leads ll on ll.id = st.lead_id
    where st.status in ('waiting', 'held') and st.due_at <= v_now
    order by st.due_at, st.id limit p_limit for update of st skip locked
  loop
    if s.merged_into is not null or s.deleted_at is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead was merged or deleted' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.taken_over_by is not null then
      update public.lead_flow_steps set status = 'cancelled', note = 'A person took over' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif private.flow_stage_of(s.lead_stage) is distinct from s.stage then
      update public.lead_flow_steps set status = 'cancelled', note = 'The lead moved to another stage' where id = s.id; v_cancelled := v_cancelled + 1;
    elsif s.channel = 'email' and (s.email is null or btrim(s.email) = '') then
      update public.lead_flow_steps set status = 'skipped', note = 'No email address on this lead', done_at = v_now where id = s.id; v_skipped := v_skipped + 1;
    elsif s.channel in ('whatsapp', 'ai_call') and not s.demo_speed
          and private.flow_window_open(v_now, s.call_window_start, s.call_window_end) > v_now then
      update public.lead_flow_steps set status = 'held', note = 'Waiting for the calling hours', due_at = private.flow_window_open(v_now, s.call_window_start, s.call_window_end) where id = s.id;
      v_held := v_held + 1;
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

-- ── what an admin can change ──
-- Replaces the whole schedule. Steps already planned for leads keep what they had; only leads planned afterwards follow the new schedule.
create function public.save_flow_timeline(p_steps jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); e jsonb; v_stage text; v_channel text; v_label text; v_day int; v_seen text[] := array[]::text[]; v_key text;
  v_added int; v_removed int; v_count int; v_norm jsonb := '[]'::jsonb;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the timeline' using errcode = '42501'; end if;
  if p_steps is null or jsonb_typeof(p_steps) <> 'array' then raise exception 'Send the timeline as a list of steps' using errcode = '22023'; end if;
  v_count := jsonb_array_length(p_steps);
  if v_count > 80 then raise exception 'The timeline can hold at most 80 steps' using errcode = '22023'; end if;

  for e in select * from jsonb_array_elements(p_steps) loop
    if jsonb_typeof(e) <> 'object' then raise exception 'Each step needs a stage, a day, a channel and a name' using errcode = '22023'; end if;
    v_stage := e ->> 'stage'; v_channel := e ->> 'channel'; v_label := btrim(coalesce(e ->> 'label', ''));
    if v_stage is null or v_stage not in ('new_lead', 'interested', 'counselling_booked', 'admitted') then raise exception 'Choose one of the four stages' using errcode = '22023'; end if;
    if v_channel is null or v_channel not in ('whatsapp', 'ai_call', 'email') then raise exception 'Choose WhatsApp, AI call or email' using errcode = '22023'; end if;
    if jsonb_typeof(e -> 'day') is distinct from 'number' or (e ->> 'day') !~ '^[0-9]{1,3}$' then raise exception 'The day must be a whole number from 0 to 60' using errcode = '22023'; end if;
    v_day := (e ->> 'day')::int;
    if v_day not between 0 and 60 then raise exception 'The day must be a whole number from 0 to 60' using errcode = '22023'; end if;
    if char_length(v_label) not between 1 and 40 or v_label ~ '[[:cntrl:]]' then raise exception 'Each step needs a name of 1 to 40 characters' using errcode = '22023'; end if;
    if v_stage = 'new_lead' and v_day = 0 and v_channel = 'ai_call' then
      raise exception 'The first AI call is set on the Automations screen, not here' using errcode = '22023';
    end if;
    v_key := v_stage || '|' || v_day || '|' || v_channel || '|' || lower(v_label);
    if v_key = any (v_seen) then raise exception 'The same step is listed twice: % day %', v_label, v_day using errcode = '22023'; end if;
    v_seen := v_seen || v_key;
    v_norm := v_norm || jsonb_build_object('stage', v_stage, 'day', v_day, 'channel', v_channel, 'label', v_label);
  end loop;

  select count(*) into v_added from jsonb_to_recordset(v_norm) as n(stage text, day int, channel text, label text)
    where not exists (select 1 from public.flow_timeline t where t.business_id = v_biz and t.stage = n.stage and t.day = n.day and t.channel = n.channel and t.label = n.label);
  select count(*) into v_removed from public.flow_timeline t
    where t.business_id = v_biz and not exists (select 1 from jsonb_to_recordset(v_norm) as n(stage text, day int, channel text, label text)
                                                where t.stage = n.stage and t.day = n.day and t.channel = n.channel and t.label = n.label);
  if v_added = 0 and v_removed = 0 then return jsonb_build_object('changed', false); end if;

  delete from public.flow_timeline where business_id = v_biz;
  insert into public.flow_timeline (business_id, stage, day, channel, label)
    select v_biz, n.stage, n.day, n.channel, n.label from jsonb_to_recordset(v_norm) as n(stage text, day int, channel text, label text);
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), 'Changed the automation timeline', format('%s step(s) added, %s removed, %s in all', v_added, v_removed, v_count));
  return jsonb_build_object('changed', true, 'added', v_added, 'removed', v_removed);
end $$;

-- An admin switches the timeline on or off. On: only leads that arrive from this moment follow it. Off: waiting steps stay where they are.
create function public.set_flow_enabled(p_on boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_was timestamptz;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can switch the timeline on or off' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  select flow_enabled_at into v_was from public.businesses where id = v_biz for update;
  if p_on and v_was is null then
    update public.businesses set flow_enabled_at = now() where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned the automation timeline on', 'Simulated: nothing is sent');
  elsif not p_on and v_was is not null then
    update public.businesses set flow_enabled_at = null where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned the automation timeline off', 'Waiting steps stay as they are');
  end if;
  return p_on;
end $$;

revoke execute on function private.flow_stage_of(text), private.flow_window_open(timestamptz, time, time), private.seed_flow_timeline(uuid), private.flow_seed_trigger(),
  private.flow_plan(uuid, uuid, text, int, timestamptz, boolean, time, time) from public, anon, authenticated;
revoke execute on function public.flow_tick(int), public.save_flow_timeline(jsonb), public.set_flow_enabled(boolean) from public, anon, authenticated;
grant execute on function public.flow_tick(int) to service_role;
grant execute on function public.save_flow_timeline(jsonb), public.set_flow_enabled(boolean) to authenticated;
