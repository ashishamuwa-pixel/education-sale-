-- Step 3 of the education sales automation: what a lead's WhatsApp reply does. Words only, nothing real is sent.
--   Yes  -> Interested (Qualified); No -> Nurture; Stop -> "asked not to be contacted" (Lost, and every message and call stops).
-- The words are read by packages/shared/src/replies.ts (plain rules, no AI); this file applies the result.
-- A "Stop" (or a person marking a lead "do not contact") sets leads.opted_out_at. While it is set: no message is queued or claimed for sending, the Timeline plans nothing,
-- a person cannot send a WhatsApp message, and the engine is told to stop. Only a manager or an admin can clear it.
-- Rolling back: drop set_lead_opt_out, private.stop_contact, private.apply_reply_kind; restore apply_engine_event, flow_tick, send_human_message and claim_messages from the migrations they came from; drop leads.opted_out_at.

alter table public.leads add column opted_out_at timestamptz;
alter table public.follow_up_cycles drop constraint follow_up_cycles_close_reason_check;
alter table public.follow_up_cycles add constraint follow_up_cycles_close_reason_check
  check (close_reason in ('silent', 'replied', 'booked', 'taken_over', 'stage_changed', 'merged', 'deleted', 'opted_out'));

-- The lead lists carry the flag (a new column at the end of the view).
create or replace view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at,
       l.last_call_outcome, l.last_call_duration_sec, l.opted_out_at
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null) and l.merged_into is null and l.deleted_at is null;

-- Everything that "do not contact" means, in one place. p_move: a reply of Stop also moves an early-stage lead to Lost; a person marking it leaves the stage to themselves.
create function private.stop_contact(l public.leads, p_at timestamptz, p_move boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.leads set opted_out_at = coalesce(opted_out_at, p_at), next_step = 'Asked to stop: do not contact',
    stage = case when p_move and taken_over_by is null and stage in ('new_lead', 'ai_calling', 'nurture', 'qualified') then 'lost' else stage end
    where id = l.id;
  -- A Stop reply has just closed the cycle as "replied" (same moment); say the more exact thing.
  update public.follow_up_cycles set closed_at = coalesce(closed_at, p_at), close_reason = 'opted_out'
    where lead_id = l.id and (closed_at is null or (close_reason = 'replied' and closed_at = p_at));
  update public.messages set status = 'failed', next_try_at = null, locked_until = null, last_error = 'The lead asked to stop'
    where lead_id = l.id and direction = 'out' and status = 'queued';
  if l.taken_over_by is null and not exists (select 1 from public.engine_handoffs h where h.lead_id = l.id and h.control = 'human' and h.status <> 'failed') then
    insert into public.engine_handoffs (business_id, lead_id, reason, control) values (l.business_id, l.id, 'stopped', 'human');
  end if;
end $$;

-- What a Yes / No / Stop reply changes, after the general reply rules have run (they already stopped the follow-ups and moved an early lead to Qualified).
create function private.apply_reply_kind(p_lead uuid, p_kind text, p_at timestamptz) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_may boolean;
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null then return; end if;
  v_may := l.taken_over_by is null and l.stage in ('new_lead', 'ai_calling', 'nurture', 'qualified');
  if p_kind = 'stop' then
    perform private.stop_contact(l, p_at, true);
    perform private.timeline(l, 'whatsapp', 'Asked to stop', 'No more messages or calls will go to this lead. Only a manager or an admin can allow contact again.', p_at);
  elsif p_kind = 'no' then
    if v_may then update public.leads set stage = 'nurture', next_step = 'Said no: keep in touch later' where id = l.id; end if;
    perform private.timeline(l, 'whatsapp', 'Said no' || case when v_may then ': moved to Nurture' else '' end, null, p_at);
  elsif p_kind = 'yes' then
    perform private.timeline(l, 'whatsapp', 'Said yes' || case when v_may then ': moved to Interested' else '' end, null, p_at);
  end if;
end $$;

-- The engine's results: a reply is read by the shared rules first (API side, derived.reply_kind); this wrapper applies it.
create or replace function public.apply_engine_event(p_id uuid, p_derived jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  e jsonb; lr public.leads; v_kind text := p_derived ->> 'reply_kind'; v_intent text := coalesce(p_derived ->> 'reply_intent', 'other'); v_res text; v_at timestamptz; v_ref text; v_new uuid;
begin
  if exists (select 1 from public.engine_events ev join public.leads l on l.id = (ev.payload ->> 'lead_id')::uuid where ev.id = p_id and (l.merged_into is not null or l.deleted_at is not null)) then
    update public.engine_events set result = 'ignored' where id = p_id;
    return 'ignored';
  end if;
  select payload into e from public.engine_events where id = p_id;
  -- A shop-style automatic answer ("thanks for contacting us"): keep it in the chat, change nothing else.
  if e ->> 'type' = 'message.received' and v_intent = 'other' and v_kind = 'automated' then
    select * into lr from public.leads where id = (e ->> 'lead_id')::uuid for update;
    if lr.id is null then update public.engine_events set result = 'unmatched' where id = p_id; return 'unmatched'; end if;
    v_at := (e ->> 'occurred_at')::timestamptz;
    insert into public.messages (business_id, lead_id, direction, body, sender, provider_ref, meta, simulated, at)
    values (lr.business_id, lr.id, 'in', e ->> 'text', 'lead', e ->> 'message_id', jsonb_build_object('intent', v_intent, 'kind', 'automated'), coalesce((e ->> 'simulated')::boolean, false), v_at)
    on conflict (lead_id, provider_ref) where provider_ref is not null do nothing;
    if found then
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body, at)
      values (lr.business_id, lr.id, 'whatsapp', 'Automation', 'Automatic reply, ignored', left(e ->> 'text', 500), v_at);
    end if;
    update public.engine_events set result = 'applied', error = null where id = p_id;
    return 'applied';
  end if;
  v_res := private.apply_engine_event_inner(p_id, p_derived);
  if v_res = 'applied' and e ->> 'type' = 'message.received' and v_intent = 'other' and v_kind in ('yes', 'no', 'stop', 'unclear') then
    v_ref := e ->> 'message_id';
    -- Only for the message this event just wrote (a repeat of the same message finds the note already there and changes nothing).
    update public.messages set meta = meta || jsonb_build_object('kind', v_kind)
      where lead_id = (e ->> 'lead_id')::uuid and provider_ref = v_ref and direction = 'in' and not (meta ? 'kind') returning id into v_new;
    if v_new is not null and v_kind <> 'unclear' then
      perform set_config('crm.actor', 'Automation', true);
      perform private.apply_reply_kind((e ->> 'lead_id')::uuid, v_kind, (e ->> 'occurred_at')::timestamptz);
    end if;
  end if;
  return v_res;
end $$;

-- A person marks a lead "do not contact" (a phone call asking us to stop, for instance), or allows contact again.
create function public.set_lead_opt_out(p_lead uuid, p_out boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_role text := (select private.my_role()); v_name text := (select full_name from public.profiles where id = auth.uid());
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_out is null then raise exception 'Choose what to do' using errcode = '22023'; end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if p_out then
    if v_role = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can mark your own leads' using errcode = '42501'; end if;
    if l.opted_out_at is not null then return; end if;
    perform private.stop_contact(l, now(), false);
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (l.business_id, l.id, 'edit', auth.uid(), v_name, 'Marked do not contact', 'No more messages or calls will go to this lead.');
    insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Marked a lead do not contact', l.customer_name);
  else
    if v_role not in ('admin', 'manager') then raise exception 'Only a manager or an admin can allow contact again' using errcode = '42501'; end if;
    if l.opted_out_at is null then return; end if;
    update public.leads set opted_out_at = null, next_step = 'Contact allowed again: check with the lead first' where id = l.id;
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
    values (l.business_id, l.id, 'edit', auth.uid(), v_name, 'Contact allowed again', 'Automatic messages do not restart. A person reaches out.');
    insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Allowed contact with a lead again', l.customer_name);
  end if;
end $$;

-- Timeline: nothing is planned or run for a lead who asked not to be contacted.
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int;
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
           ll.merged_into, ll.deleted_at, bz.demo_speed, bz.call_window_start, bz.call_window_end
    from public.lead_flow_steps st
    join public.businesses bz on bz.id = st.business_id and bz.flow_enabled_at is not null and bz.status = 'active'
    join public.leads ll on ll.id = st.lead_id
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

-- A person cannot send a WhatsApp message to a lead who asked not to be contacted.
create or replace function public.send_human_message(p_lead uuid, p_body text, p_key text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.leads; v_id uuid; v_body text := btrim(coalesce(p_body, ''));
  v_name text := (select full_name from public.profiles where id = auth.uid());
  v_last_in timestamptz;
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if l.opted_out_at is not null then raise exception 'This lead asked not to be contacted. Do not message them.' using errcode = '22023'; end if;
  if l.taken_over_by is null then raise exception 'Take over this chat first. Automation is still in charge of it.' using errcode = '22023'; end if;
  if l.taken_over_by <> auth.uid() and (select private.my_role()) not in ('admin', 'manager') then
    raise exception 'This chat is with someone else' using errcode = '42501';
  end if;
  if p_key is not null then
    select m.id into v_id from public.messages m where m.lead_id = l.id and m.client_key = p_key;
    if v_id is not null then return v_id; end if;
  end if;
  if char_length(v_body) = 0 then raise exception 'Write a message first' using errcode = '22023'; end if;
  if char_length(v_body) > 1000 then raise exception 'A message can be up to 1000 characters' using errcode = '22023'; end if;
  select max(m.at) into v_last_in from public.messages m where m.lead_id = l.id and m.direction = 'in';
  if v_last_in is null or v_last_in < now() - interval '24 hours' then
    raise exception 'WhatsApp allows free messages only within 24 hours of the lead''s last message. Approved templates are not set up yet.' using errcode = '22023';
  end if;
  if (select count(*) from public.messages m where m.sent_by = auth.uid() and m.created_at > now() - interval '1 minute') >= 20 then
    raise exception 'You are sending too fast. Wait a moment.' using errcode = '54000';
  end if;
  insert into public.messages (business_id, lead_id, direction, body, sender, sent_by, status, next_try_at, client_key)
  values (l.business_id, l.id, 'out', v_body, 'human', auth.uid(), 'queued', now(), p_key) returning id into v_id;
  update public.leads set last_activity_at = now() where id = l.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'whatsapp', auth.uid(), v_name, 'WhatsApp message sent', left(v_body, 500));
  -- The audit line says who wrote to whom, never what was written.
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Sent WhatsApp message', l.customer_name);
  -- Whoever wrote has read what came before.
  insert into public.conversation_reads (user_id, lead_id, read_at) values (auth.uid(), l.id, now())
  on conflict (user_id, lead_id) do update set read_at = excluded.read_at;
  return v_id;
end $$;

-- Nothing queued is sent to such a lead.
create or replace function public.claim_messages(p_limit int) returns table (message_id uuid, attempts int, lead_id uuid, phone text, body text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select m.id from public.messages m
    where m.direction = 'out' and not exists (select 1 from public.leads ol where ol.id = m.lead_id and ol.opted_out_at is not null)
      and ((m.status = 'queued' and m.next_try_at <= now()) or (m.status = 'sending' and m.locked_until < now()))
      and not exists (select 1 from public.messages e where e.lead_id = m.lead_id and e.direction = 'out' and e.status in ('queued', 'sending') and (e.at, e.id) < (m.at, m.id))
    order by m.at, m.id limit p_limit for update skip locked
  ), upd as (
    update public.messages m set status = 'sending', locked_until = now() + interval '5 minutes', attempts = m.attempts + 1
    from picked where m.id = picked.id returning m.*
  )
  select u.id, u.attempts, u.lead_id, l.phone_e164, u.body from upd u join public.leads l on l.id = u.lead_id order by u.at, u.id;
end $$;

revoke execute on function private.stop_contact(public.leads, timestamptz, boolean), private.apply_reply_kind(uuid, text, timestamptz) from public, anon, authenticated;
revoke execute on function public.set_lead_opt_out(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_lead_opt_out(uuid, boolean) to authenticated;
