-- Automation hand-off and results (step 2).
--  CRM -> engine: every new lead gets a row in engine_handoffs (written by a trigger, so a lead can never be saved without one).
--                 A worker sends pending rows through the adapter's single capture function, with retries.
--  engine -> CRM: the result webhook stores the raw event first (engine_events, idempotent by event id), then apply_engine_event()
--                 writes everything in one transaction: the call (transcript, duration, outcome), score, stage, WhatsApp messages,
--                 the follow-up cycle, counselling bookings and notifications.
-- Rollback: drop the tables and functions created below; drop trigger leads_handoff on public.leads; restore private.lead_audit
--   from 20261220000200_leads_capture.sql; alter table public.leads drop column last_call_outcome, drop column last_call_duration_sec.

alter table public.leads add column last_call_outcome text, add column last_call_duration_sec int;
-- Mock or live is a deployment setting (ENGINE_MODE), not a per-business one: the result webhook cannot know the business before it reads the event.
alter table public.businesses drop column engine_mode;
grant select (last_call_outcome, last_call_duration_sec) on public.leads to authenticated;

-- ── Hand-off queue ──
create table public.engine_handoffs (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  reason text not null check (reason in ('created', 'taken_over')),
  control text not null check (control in ('automation', 'human')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts int not null default 0,
  next_try_at timestamptz not null default now(),
  locked_until timestamptz,
  engine_ref text,
  last_error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index engine_handoffs_due_idx on public.engine_handoffs (seq) where status in ('pending', 'sending');
create index engine_handoffs_business_id_idx on public.engine_handoffs (business_id);
create index engine_handoffs_lead_id_idx on public.engine_handoffs (lead_id);

create function private.lead_handoff() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.engine_handoffs (business_id, lead_id, reason, control) values (new.business_id, new.id, 'created', case when new.taken_over_by is null then 'automation' else 'human' end);
  elsif new.taken_over_by is not null and old.taken_over_by is null then
    insert into public.engine_handoffs (business_id, lead_id, reason, control) values (new.business_id, new.id, 'taken_over', 'human');
  end if;
  return null;
end $$;
create trigger leads_handoff after insert or update of taken_over_by on public.leads for each row execute function private.lead_handoff();

-- ── Raw results from the engine, kept 30 days ──
create table public.engine_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses on delete cascade,   -- null when the lead id matched nothing
  event_id text not null unique,
  received_at timestamptz not null default now(),
  payload jsonb not null,
  result text not null default 'received' check (result in ('received', 'applied', 'unmatched', 'ignored', 'failed')),
  error text
);
create index engine_events_business_received_idx on public.engine_events (business_id, received_at desc);

-- ── What the results write ──
create table public.ai_calls (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  attempt int not null check (attempt >= 1),
  status text not null check (status in ('in_progress', 'answered', 'not_answered', 'failed')),
  outcome text check (outcome in ('interested_now', 'interested_later', 'callback', 'not_interested', 'wrong_number', 'unclear')),
  temperature text check (temperature in ('hot', 'warm', 'cool')),
  language text check (language in ('en', 'hi', 'mr')),
  started_at timestamptz,
  ended_at timestamptz,
  duration_sec int check (duration_sec is null or duration_sec >= 0),
  transcript text,
  summary text,
  recording_url text,
  simulated boolean not null default false,   -- made up by the mock engine: shown as "Simulated"
  created_at timestamptz not null default now(),
  unique (lead_id, attempt)
);
create index ai_calls_business_id_idx on public.ai_calls (business_id);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  direction text not null check (direction in ('out', 'in')),
  channel text not null default 'whatsapp' check (channel in ('whatsapp')),
  template text,
  body text not null,
  sender text not null check (sender in ('automation', 'lead', 'human')),
  sent_by uuid references public.profiles on delete set null,
  provider_ref text,
  meta jsonb not null default '{}',   -- offered_slot and state (offered, confirmed, change_requested) for slot offers; intent for replies
  simulated boolean not null default false,
  at timestamptz not null default now(),
  created_at timestamptz not null default now()
);
create unique index messages_lead_ref_idx on public.messages (lead_id, provider_ref) where provider_ref is not null;
create index messages_lead_at_idx on public.messages (lead_id, at desc);
create index messages_business_id_idx on public.messages (business_id);
create index messages_sent_by_idx on public.messages (sent_by);

create table public.follow_up_cycles (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  started_at timestamptz not null,
  last_day_sent int not null default 0,
  last_sent_at timestamptz,
  replied_at timestamptz,
  closed_at timestamptz,
  close_reason text check (close_reason in ('silent', 'replied', 'booked', 'taken_over')),
  simulated boolean not null default false
);
create unique index follow_up_cycles_one_open_idx on public.follow_up_cycles (lead_id) where closed_at is null;
create index follow_up_cycles_business_id_idx on public.follow_up_cycles (business_id);

create table public.counselling_sessions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  course_id uuid references public.courses on delete set null,
  batch_id uuid references public.batches on delete set null,
  kind text not null default 'counselling' check (kind in ('counselling', 'demo_lecture')),
  starts_at timestamptz not null,
  duration_min int not null default 30 check (duration_min between 10 and 240),
  status text not null default 'scheduled' check (status in ('scheduled', 'confirmed', 'completed', 'no_show', 'cancelled')),
  booked_via text not null check (booked_via in ('whatsapp_reply', 'ai_call', 'counsellor')),
  counsellor_id uuid references public.profiles on delete set null,
  note text check (length(note) <= 500),
  simulated boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One open session per lead: confirming again moves it, it does not add a second.
create unique index counselling_one_open_idx on public.counselling_sessions (lead_id, kind) where status in ('scheduled', 'confirmed');
create index counselling_business_starts_idx on public.counselling_sessions (business_id, starts_at);
create index counselling_course_id_idx on public.counselling_sessions (course_id);
create index counselling_batch_id_idx on public.counselling_sessions (batch_id);
create index counselling_counsellor_id_idx on public.counselling_sessions (counsellor_id);
create trigger counselling_touch before update on public.counselling_sessions for each row execute function private.touch_updated_at();

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  lead_id uuid references public.leads on delete cascade,
  kind text not null check (kind in ('hot_lead', 'lead_replied', 'counselling_booked', 'slot_change_requested', 'handoff_failed')),
  title text not null,
  body text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications (user_id, created_at desc);
create index notifications_business_id_idx on public.notifications (business_id);
create index notifications_lead_id_idx on public.notifications (lead_id);

alter table public.engine_handoffs enable row level security;
alter table public.engine_events enable row level security;
alter table public.ai_calls enable row level security;
alter table public.messages enable row level security;
alter table public.follow_up_cycles enable row level security;
alter table public.counselling_sessions enable row level security;
alter table public.notifications enable row level security;
revoke all on public.engine_handoffs, public.engine_events, public.ai_calls, public.messages, public.follow_up_cycles,
  public.counselling_sessions, public.notifications from anon, authenticated;
grant select on public.ai_calls, public.messages, public.follow_up_cycles, public.counselling_sessions to authenticated;
grant select on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
-- Everything about a lead is visible to whoever can see the lead (the subquery runs under the leads policy).
create policy ai_calls_read on public.ai_calls for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
create policy messages_read on public.messages for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
create policy cycles_read on public.follow_up_cycles for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
create policy counselling_read on public.counselling_sessions for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
create policy notifications_read on public.notifications for select to authenticated using (user_id = auth.uid());
create policy notifications_mark on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- The view gains the last call's outcome and length.
create or replace view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at,
       l.last_call_outcome, l.last_call_duration_sec
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null);

-- Automation's changes read "Automation" in the history, not "System".
create or replace function private.lead_audit() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  captured boolean := current_setting('crm.capture', true) = '1';  -- set only inside capture_row
  actor_name text := coalesce((select full_name from public.profiles where id = auth.uid()),
                              nullif(current_setting('crm.actor', true), ''), case when captured then 'Lead capture' else 'System' end);
  stage_label jsonb := '{"new_lead":"New lead","ai_calling":"AI calling","qualified":"Qualified","counselling_booked":"Counselling booked","admitted":"Admitted","lost":"Lost","nurture":"Nurture"}';
begin
  if tg_op = 'INSERT' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'created', auth.uid(), actor_name,
            case when captured then 'Received from ' || coalesce((select s.label from public.lead_sources s where s.id = new.source_id), new.source)
                 else 'Added manually' end);
    insert into public.audit_events (business_id, actor_id, action, target) values (new.business_id, auth.uid(), 'Created lead', new.customer_name);
    return new;
  end if;
  if new.stage is distinct from old.stage then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, meta)
    values (new.business_id, new.id, 'stage', auth.uid(), actor_name, 'Moved to ' || (stage_label ->> new.stage), jsonb_build_object('from', old.stage, 'to', new.stage));
  end if;
  if new.owner_id is distinct from old.owner_id then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'assignment', auth.uid(), actor_name,
            coalesce('Assigned to ' || (select full_name from public.profiles where id = new.owner_id), 'Moved to the unassigned pool'));
  end if;
  if (new.customer_name, new.email, new.language, new.course_id) is distinct from (old.customer_name, old.email, old.language, old.course_id) then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'edit', auth.uid(), actor_name, 'Details updated');
  end if;
  if new.temperature is distinct from old.temperature and new.temperature is not null then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'automation', auth.uid(), actor_name, 'Scored ' || initcap(new.temperature));
  end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (new.business_id, auth.uid(), 'Updated lead', new.customer_name);
  return new;
end $$;

-- ── Telling people ──
-- To the person in charge of the lead: whoever took it over, else its owner, else every active admin and manager.
create function private.notify(p_lead public.leads, p_kind text, p_title text, p_body text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_to uuid := coalesce(p_lead.taken_over_by, p_lead.owner_id);
begin
  if v_to is not null and exists (select 1 from public.profiles p where p.id = v_to and p.status = 'active') then
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body) values (p_lead.business_id, v_to, p_lead.id, p_kind, p_title, p_body);
  else
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    select p_lead.business_id, p.id, p_lead.id, p_kind, p_title, p_body from public.profiles p
    where p.business_id = p_lead.business_id and p.role in ('admin', 'manager') and p.status = 'active';
  end if;
end $$;

create function private.timeline(p_lead public.leads, p_kind text, p_title text, p_body text, p_at timestamptz) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body, at) values (p_lead.business_id, p_lead.id, p_kind, 'Automation', p_title, p_body, p_at) $$;

-- ── Sending hand-offs (the worker calls these as the service role) ──
create function public.claim_handoffs(p_limit int) returns table (handoff_id uuid, attempts int, reason text, control text, payload jsonb)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select h.id from public.engine_handoffs h
    where ((h.status = 'pending' and h.next_try_at <= now()) or (h.status = 'sending' and h.locked_until < now()))
      -- A lead's hand-offs go in order: nothing is sent while an earlier one for the same lead is still waiting.
      and not exists (select 1 from public.engine_handoffs e where e.lead_id = h.lead_id and e.seq < h.seq and e.status in ('pending', 'sending'))
    order by h.seq limit p_limit for update skip locked
  ), upd as (
    update public.engine_handoffs h set status = 'sending', locked_until = now() + interval '5 minutes', attempts = h.attempts + 1
    from picked where h.id = picked.id returning h.*
  )
  select u.id, u.attempts, u.reason, u.control,
    jsonb_build_object(
      'lead', jsonb_build_object('id', l.id, 'businessId', l.business_id, 'name', l.customer_name, 'phone', l.phone_e164, 'email', l.email,
        'language', l.language, 'courseId', l.course_id, 'courseName', c.name, 'brochureUrl', c.brochure_url, 'source', l.source,
        'enquiryMessage', l.enquiry ->> 'message'),
      'policy', jsonb_build_object(
        'callWindow', jsonb_build_object('start', to_char(b.call_window_start, 'HH24:MI'), 'end', to_char(b.call_window_end, 'HH24:MI')),
        'firstCallDelayMinutes', b.first_call_delay_minutes,
        'retries', jsonb_build_object('max', b.call_retry_max, 'spanHours', b.call_retry_span_hours),
        'followUpDays', '[1,3,7,15,21]'::jsonb, 'silenceCloseDays', 3, 'languages', '["en","hi","mr"]'::jsonb, 'demoSpeed', b.demo_speed))
  from upd u join public.leads l on l.id = u.lead_id join public.businesses b on b.id = u.business_id left join public.courses c on c.id = l.course_id
  order by u.seq;
end $$;

create function public.complete_handoff(p_id uuid, p_ref text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare h public.engine_handoffs; l public.leads;
begin
  update public.engine_handoffs set status = 'sent', sent_at = now(), engine_ref = left(p_ref, 200), locked_until = null, last_error = null where id = p_id returning * into h;
  if h.id is not null and h.reason = 'created' then
    select * into l from public.leads where id = h.lead_id;
    perform private.timeline(l, 'automation', 'Handed to automation', null, now());
  end if;
end $$;

-- Waits longer after each failure; after five the hand-off is marked failed and the admins and managers are told.
create function public.fail_handoff(p_id uuid, p_error text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare h public.engine_handoffs; l public.leads;
  waits interval[] := array['30 seconds', '2 minutes', '10 minutes', '1 hour', '6 hours']::interval[];
begin
  select * into h from public.engine_handoffs where id = p_id for update;
  if h.id is null then return; end if;
  if h.attempts >= 5 then
    update public.engine_handoffs set status = 'failed', locked_until = null, last_error = left(p_error, 300) where id = p_id;
    select * into l from public.leads where id = h.lead_id;
    perform private.timeline(l, 'automation', 'Could not hand this lead to automation', left(p_error, 300), now());
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    select h.business_id, p.id, h.lead_id, 'handoff_failed', 'A lead could not be handed to automation', l.customer_name from public.profiles p
    where p.business_id = h.business_id and p.role in ('admin', 'manager') and p.status = 'active';
  else
    update public.engine_handoffs set status = 'pending', locked_until = null, last_error = left(p_error, 300), next_try_at = now() + waits[h.attempts] where id = p_id;
  end if;
end $$;

-- ── The engine's results ──
-- Step 1, in its own transaction: keep the raw event. 'duplicate' means it was already applied: answer 200 and do nothing.
create function public.record_engine_event(p_event_id text, p_lead uuid, p_payload jsonb) returns table (id uuid, state text)
language plpgsql volatile security definer set search_path = '' as $$
declare e public.engine_events;
begin
  select * into e from public.engine_events where event_id = p_event_id for update;
  if e.id is not null then
    if e.result in ('applied', 'unmatched', 'ignored') then return query select e.id, 'duplicate'::text; return; end if;
    return query select e.id, 'retry'::text; return;   -- received but never applied, or failed: apply again
  end if;
  insert into public.engine_events (business_id, event_id, payload) values ((select l.business_id from public.leads l where l.id = p_lead), p_event_id, p_payload) returning * into e;
  return query select e.id, 'new'::text;
end $$;

create function public.fail_engine_event(p_id uuid, p_error text) returns void language sql volatile security definer set search_path = '' as $$
  update public.engine_events set result = 'failed', error = left(p_error, 300) where id = p_id $$;

-- Step 2: apply it. p_derived carries what the API decided with the shared rules: {temperature, move_to, reply_intent}.
create function public.apply_engine_event(p_id uuid, p_derived jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  ev public.engine_events; e jsonb; l public.leads; v_at timestamptz; v_human boolean; v_type text;
  v_temp text := p_derived ->> 'temperature'; v_move text := p_derived ->> 'move_to'; v_intent text := p_derived ->> 'reply_intent';
  v_offer public.messages; v_slot timestamptz; v_day int; v_status text; v_label text; v_dur int; v_lang text;
  v_may_move boolean;
begin
  select * into ev from public.engine_events where id = p_id for update;
  e := ev.payload; v_type := e ->> 'type';
  select * into l from public.leads where id = (e ->> 'lead_id')::uuid for update;
  if l.id is null then update public.engine_events set result = 'unmatched' where id = p_id; return 'unmatched'; end if;
  perform set_config('crm.actor', 'Automation', true);   -- the history says "Automation", not "System"
  v_at := (e ->> 'occurred_at')::timestamptz;
  v_human := l.taken_over_by is not null;
  v_may_move := not v_human and l.stage in ('new_lead', 'ai_calling', 'nurture', 'qualified');

  if v_type = 'call.started' then
    insert into public.ai_calls (business_id, lead_id, attempt, status, started_at, simulated)
    values (l.business_id, l.id, (e ->> 'attempt')::int, 'in_progress', v_at, coalesce((e ->> 'simulated')::boolean, false))
    on conflict (lead_id, attempt) do update set started_at = coalesce(public.ai_calls.started_at, excluded.started_at);
    update public.leads set call_attempts = greatest(call_attempts, (e ->> 'attempt')::int), last_call_at = greatest(coalesce(last_call_at, v_at), v_at),
      stage = case when stage = 'new_lead' and not v_human then 'ai_calling' else stage end where id = l.id;
    perform private.timeline(l, 'ai_call', 'AI call started', 'Attempt ' || (e ->> 'attempt'), v_at);

  elsif v_type = 'call.completed' then
    v_status := e ->> 'status'; v_dur := coalesce((e ->> 'duration_sec')::int, 0); v_lang := e ->> 'language';
    insert into public.ai_calls (business_id, lead_id, attempt, status, outcome, temperature, language, ended_at, duration_sec, transcript, summary, recording_url, simulated)
    values (l.business_id, l.id, (e ->> 'attempt')::int, v_status, e ->> 'outcome', v_temp, v_lang, v_at, v_dur, e ->> 'transcript', e ->> 'summary', e ->> 'recording_url',
            coalesce((e ->> 'simulated')::boolean, false))
    on conflict (lead_id, attempt) do update set status = excluded.status, outcome = excluded.outcome, temperature = excluded.temperature, language = excluded.language,
      ended_at = excluded.ended_at, duration_sec = excluded.duration_sec, transcript = excluded.transcript, summary = excluded.summary,
      recording_url = excluded.recording_url, simulated = excluded.simulated;
    update public.leads set call_attempts = greatest(call_attempts, (e ->> 'attempt')::int), last_call_at = greatest(coalesce(last_call_at, v_at), v_at),
      last_call_outcome = case when v_status = 'answered' then coalesce(e ->> 'outcome', 'unclear') else v_status end, last_call_duration_sec = v_dur,
      language = coalesce(language, case when v_status = 'answered' then v_lang end) where id = l.id;
    if v_status = 'answered' then
      if v_temp is not null then update public.leads set temperature = v_temp where id = l.id; end if;
      if v_move is not null and v_may_move then
        update public.leads set stage = v_move,
          next_step = case v_temp when 'hot' then 'Call this lead now' when 'warm' then 'Confirm a counselling slot' else case v_move when 'lost' then 'Wrong number' else 'Nurture' end end
        where id = l.id;
      end if;
      perform private.timeline(l, 'ai_call', 'AI call answered' || coalesce(' · ' || initcap(v_temp), ''), e ->> 'summary', v_at);
      if v_temp = 'hot' then
        select * into l from public.leads where id = l.id;
        perform private.notify(l, 'hot_lead', 'Hot lead: ' || l.customer_name, coalesce(e ->> 'summary', 'Ready to speak to a counsellor.'));
      end if;
    else
      perform private.timeline(l, 'ai_call', case v_status when 'failed' then 'AI call failed' else 'AI call not answered' end, 'Attempt ' || (e ->> 'attempt'), v_at);
    end if;

  elsif v_type = 'message.sent' then
    insert into public.messages (business_id, lead_id, direction, template, body, sender, provider_ref, meta, simulated, at)
    values (l.business_id, l.id, 'out', e ->> 'template', e ->> 'body', 'automation', e ->> 'message_id',
            jsonb_strip_nulls(jsonb_build_object('offered_slot', e ->> 'offered_slot', 'state', case when e ->> 'template' in ('slot_offer', 'slot_options') then 'offered' end)),
            coalesce((e ->> 'simulated')::boolean, false), v_at)
    on conflict (lead_id, provider_ref) where provider_ref is not null do nothing;
    if found then
      if (e ->> 'template') like 'followup_day_%' then
        v_day := substring(e ->> 'template' from 'followup_day_(\d+)')::int;
        update public.follow_up_cycles set last_day_sent = greatest(last_day_sent, v_day), last_sent_at = v_at where lead_id = l.id and closed_at is null;
      end if;
      v_label := case e ->> 'template' when 'thank_you_brochure' then 'Thank-you and brochure' when 'slot_offer' then 'Counselling slot offer' when 'slot_confirmed' then 'Slot confirmed'
                 when 'slot_options' then 'New slot options' else 'Follow-up Day ' || coalesce(v_day::text, '') end;
      perform private.timeline(l, 'whatsapp', 'WhatsApp sent: ' || v_label, e ->> 'body', v_at);
    end if;

  elsif v_type = 'message.received' then
    insert into public.messages (business_id, lead_id, direction, body, sender, provider_ref, meta, simulated, at)
    values (l.business_id, l.id, 'in', e ->> 'text', 'lead', e ->> 'message_id', jsonb_build_object('intent', v_intent), coalesce((e ->> 'simulated')::boolean, false), v_at)
    on conflict (lead_id, provider_ref) where provider_ref is not null do nothing;
    if found then
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body, at) values (l.business_id, l.id, 'whatsapp', l.customer_name, 'WhatsApp reply', left(e ->> 'text', 500), v_at);
      select * into v_offer from public.messages m where m.lead_id = l.id and m.template in ('slot_offer', 'slot_options') and m.meta ->> 'state' = 'offered' order by m.at desc limit 1;
      if v_intent = 'confirm' and v_offer.id is not null and l.stage <> 'admitted' then
        v_slot := (v_offer.meta ->> 'offered_slot')::timestamptz;
        update public.counselling_sessions set starts_at = v_slot, status = 'confirmed', booked_via = 'whatsapp_reply', counsellor_id = coalesce(l.owner_id, counsellor_id)
          where lead_id = l.id and kind = 'counselling' and status in ('scheduled', 'confirmed');
        if not found then
          insert into public.counselling_sessions (business_id, lead_id, course_id, kind, starts_at, status, booked_via, counsellor_id, simulated)
          values (l.business_id, l.id, l.course_id, 'counselling', v_slot, 'confirmed', 'whatsapp_reply', l.owner_id, coalesce((e ->> 'simulated')::boolean, false));
        end if;
        update public.messages set meta = meta || '{"state":"confirmed"}' where id = v_offer.id;
        update public.follow_up_cycles set replied_at = v_at, closed_at = v_at, close_reason = 'booked' where lead_id = l.id and closed_at is null;
        update public.leads set stage = 'counselling_booked', next_step = 'Counselling session booked' where id = l.id;
        perform private.timeline(l, 'counselling', 'Counselling confirmed by WhatsApp reply', to_char(v_slot at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || ' IST', v_at);
        select * into l from public.leads where id = l.id;
        perform private.notify(l, 'counselling_booked', 'Counselling booked: ' || l.customer_name, to_char(v_slot at time zone 'Asia/Kolkata', 'DD Mon, HH12:MI AM') || ' IST');
      elsif v_intent = 'change' and v_offer.id is not null then
        update public.messages set meta = meta || '{"state":"change_requested"}' where id = v_offer.id;
        update public.follow_up_cycles set replied_at = v_at, closed_at = v_at, close_reason = 'replied' where lead_id = l.id and closed_at is null;
        perform private.timeline(l, 'counselling', 'Asked to change the counselling slot', null, v_at);
        perform private.notify(l, 'slot_change_requested', 'Slot change requested: ' || l.customer_name, 'The lead replied 2 to the slot offer.');
      else
        -- Any other reply moves the lead on and ends the automatic follow-ups: a person takes it from here.
        update public.follow_up_cycles set replied_at = v_at, closed_at = v_at, close_reason = 'replied' where lead_id = l.id and closed_at is null;
        if v_may_move and l.stage in ('new_lead', 'ai_calling', 'nurture') then
          update public.leads set stage = 'qualified', next_step = 'Reply to the lead' where id = l.id;
        end if;
        select * into l from public.leads where id = l.id;
        perform private.notify(l, 'lead_replied', 'Reply from ' || l.customer_name, left(e ->> 'text', 200));
      end if;
    end if;

  elsif v_type = 'cycle.started' then
    if not v_human then
      insert into public.follow_up_cycles (business_id, lead_id, started_at, simulated)
      select l.business_id, l.id, v_at, coalesce((e ->> 'simulated')::boolean, false)
      where not exists (select 1 from public.follow_up_cycles c where c.lead_id = l.id and c.closed_at is null);
    end if;

  elsif v_type = 'cycle.closed' then
    update public.follow_up_cycles set closed_at = v_at, close_reason = 'silent' where lead_id = l.id and closed_at is null;
    if found and v_may_move then
      update public.leads set stage = 'lost', next_step = 'Closed: no reply' where id = l.id;
      perform private.timeline(l, 'automation', 'Closed: no reply 3 days after Day 21', null, v_at);
    end if;

  else
    update public.engine_events set result = 'ignored' where id = p_id; return 'ignored';
  end if;
  update public.engine_events set result = 'applied', error = null where id = p_id;
  return 'applied';
end $$;

-- ── A person takes over: automation stops talking to this lead ──
create function public.take_over_lead(p_lead uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_name text := (select full_name from public.profiles where id = auth.uid());
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can take over your own leads' using errcode = '42501'; end if;
  if l.taken_over_by is not null then raise exception 'Already taken over' using errcode = '22023'; end if;
  update public.leads set taken_over_by = auth.uid(), taken_over_at = now(), next_step = 'With ' || v_name where id = l.id;
  update public.follow_up_cycles set closed_at = now(), close_reason = 'taken_over' where lead_id = l.id and closed_at is null;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'takeover', auth.uid(), v_name, 'Taken over by ' || v_name, 'Automatic calls and messages to this lead have stopped.');
end $$;

create function private.purge_engine_events() returns void language sql security definer set search_path = '' as $$
  delete from public.engine_events where received_at < now() - interval '30 days' $$;

revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.claim_handoffs(int), public.complete_handoff(uuid, text), public.fail_handoff(uuid, text), public.record_engine_event(text, uuid, jsonb),
  public.fail_engine_event(uuid, text), public.apply_engine_event(uuid, jsonb), public.get_capture_source(uuid), public.record_capture_refusal(uuid), public.capture_lead(uuid, jsonb) to service_role;
grant execute on function public.create_lead_source(text, text, uuid, text), public.rotate_lead_source_secret(uuid, text), public.deactivate_lead_source(uuid),
  public.import_leads(uuid, jsonb), public.lead_source_stats(), public.reveal_phone(uuid), public.take_over_lead(uuid) to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_role(), private.my_business_id(), private.is_active(), private.can_see_lead(uuid, uuid), private.mask_phone(text) to authenticated, service_role;
