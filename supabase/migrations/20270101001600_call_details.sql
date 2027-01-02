-- AI Calls: the same detail Bolify shows for a call. Meeting notes, the outcome analysis, Bolify's own sentiment word (hot, warm, cold, negative)
-- and the AI score sit beside the transcript and recording. They are written only through apply_engine_event, with the rest of the call result.
-- Nothing here reads or changes who may see a call: ai_calls keeps its row rules by business.
alter table public.ai_calls
  add column meeting_notes text check (meeting_notes is null or char_length(meeting_notes) <= 20000),
  add column outcome_analysis text check (outcome_analysis is null or char_length(outcome_analysis) <= 20000),
  add column sentiment text check (sentiment is null or sentiment in ('hot', 'warm', 'cold', 'negative')),
  add column ai_score int check (ai_score is null or ai_score between 0 and 100);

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
  -- What Bolify's own log shows beside the transcript. A value the event does not carry keeps what the call already holds.
  if v_res = 'applied' and e ->> 'type' = 'call.completed' then
    update public.ai_calls set
      meeting_notes = coalesce(nullif(e ->> 'meeting_notes', ''), meeting_notes),
      outcome_analysis = coalesce(nullif(e ->> 'outcome_analysis', ''), outcome_analysis),
      sentiment = coalesce(nullif(e ->> 'sentiment', ''), sentiment),
      ai_score = coalesce((e ->> 'ai_score')::int, ai_score)
    where lead_id = (e ->> 'lead_id')::uuid and attempt = (e ->> 'attempt')::int;
  end if;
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
