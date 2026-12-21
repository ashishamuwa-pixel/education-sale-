-- Step 20: merging duplicate leads.
-- A manager or admin says "these two leads are the same person". The extra lead is not deleted: it is marked as merged into the lead that stays
-- (leads.merged_into), hidden from every list, count and search, its automation is stopped, and nothing is copied or moved (its calls, chats, notes and
-- history stay with it, so chats from two phone numbers never mix). It stays readable, read-only, for managers and admins through the lead that stayed,
-- and a merge can be undone (the lead comes back unchanged; its automation stays stopped).
-- Hiding is by default: the leads read policy and the lead_list view skip merged leads, so every screen that reads under the caller's own rights skips them
-- and so does anything that follows a lead from another table. Writes by people are refused by triggers, whichever function they came through.
-- Rollback: undo every merge first (public.unmerge_lead), then drop the functions below, the triggers, and the leads.merged_* columns, and restore
-- the earlier definitions of the functions changed at the end of this file.

alter table public.leads
  add column merged_into uuid references public.leads on delete restrict,
  add column merged_at timestamptz,
  add column merged_by uuid references public.profiles on delete set null,
  add column merged_by_name text,
  add constraint leads_merged_check check ((merged_into is null) = (merged_at is null) and merged_into is distinct from id);
create index leads_merged_into_idx on public.leads (merged_into) where merged_into is not null;
create index leads_merged_by_idx on public.leads (merged_by);
-- The policy below reads these two columns for the person asking, so they must be readable; they say nothing secret (always empty on a visible lead).
grant select (merged_into, merged_at) on public.leads to authenticated;

alter table public.timeline_events drop constraint timeline_events_kind_check;
alter table public.timeline_events add constraint timeline_events_kind_check
  check (kind in ('created', 'stage', 'ai_call', 'call', 'whatsapp', 'note', 'assignment', 'counselling', 'edit', 'takeover', 'automation', 'todo', 'merge'));
alter table public.follow_up_cycles drop constraint follow_up_cycles_close_reason_check;
alter table public.follow_up_cycles add constraint follow_up_cycles_close_reason_check
  check (close_reason in ('silent', 'replied', 'booked', 'taken_over', 'stage_changed', 'merged'));
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('hot_lead', 'lead_replied', 'counselling_booked', 'slot_change_requested', 'handoff_failed', 'message_failed', 'lead_assigned', 'lead_merged'));

-- ── Hidden by default ──
drop policy leads_read on public.leads;
create policy leads_read on public.leads for select to authenticated using (private.can_see_lead(business_id, owner_id) and merged_into is null);

create or replace view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at,
       l.last_call_outcome, l.last_call_duration_sec
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null) and l.merged_into is null;

-- ── Nobody writes to a merged lead (people's writes are refused whichever function they came through) ──
-- The merge and unmerge functions set crm.merging for their own transaction. Service-role plumbing (sending queued messages, finishing hand-offs) is not
-- a person's write and carries on; the engine's results are ignored for a merged lead (see apply_engine_event below).
create function private.guard_merged_lead() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.merged_into is not null and current_setting('crm.merging', true) is distinct from '1' then raise exception 'Lead not found' using errcode = '42501'; end if;
  return new;
end $$;
create trigger leads_guard_merged before update on public.leads for each row execute function private.guard_merged_lead();

create function private.guard_merged_child() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null and current_setting('crm.merging', true) is distinct from '1'
     and exists (select 1 from public.leads l where l.id = new.lead_id and l.merged_into is not null) then
    raise exception 'Lead not found' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger timeline_guard_merged before insert on public.timeline_events for each row execute function private.guard_merged_child();
create trigger notes_guard_merged before insert on public.lead_notes for each row execute function private.guard_merged_child();
create trigger ai_calls_guard_merged before insert or update on public.ai_calls for each row execute function private.guard_merged_child();
create trigger messages_guard_merged before insert or update on public.messages for each row execute function private.guard_merged_child();
create trigger cycles_guard_merged before insert or update on public.follow_up_cycles for each row execute function private.guard_merged_child();
create trigger counselling_guard_merged before insert or update on public.counselling_sessions for each row execute function private.guard_merged_child();
create trigger todos_guard_merged before insert or update on public.lead_todos for each row execute function private.guard_merged_child();

-- ── The engine's results for a merged lead are kept but not applied ──
alter function public.apply_engine_event(uuid, jsonb) rename to apply_engine_event_inner;
alter function public.apply_engine_event_inner(uuid, jsonb) set schema private;
create function public.apply_engine_event(p_id uuid, p_derived jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
begin
  if exists (select 1 from public.engine_events ev join public.leads l on l.id = (ev.payload ->> 'lead_id')::uuid where ev.id = p_id and l.merged_into is not null) then
    update public.engine_events set result = 'ignored' where id = p_id;
    return 'ignored';
  end if;
  return private.apply_engine_event_inner(p_id, p_derived);
end $$;

-- ── Merge ──
create function public.merge_leads(p_keep uuid, p_drop uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare k public.leads; d public.leads; v_me text; v_n int;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can merge leads' using errcode = '42501'; end if;
  if p_keep is null or p_drop is null or p_keep = p_drop then raise exception 'Pick two different leads' using errcode = '22023'; end if;
  if (select count(*) from public.audit_events a where a.business_id = (select private.my_business_id()) and a.actor_id = auth.uid() and a.action = 'Merged leads' and a.at > now() - interval '1 hour') >= 30 then
    raise exception 'That is a lot of merges in an hour. Try again later.' using errcode = '54000';
  end if;
  perform 1 from public.leads where id in (p_keep, p_drop) order by id for update;   -- both locked, always in the same order
  select * into k from public.leads where id = p_keep;
  select * into d from public.leads where id = p_drop;
  if k.id is null or d.id is null or not private.can_see_lead(k.business_id, k.owner_id) or not private.can_see_lead(d.business_id, d.owner_id) then
    raise exception 'Lead not found' using errcode = '42501';
  end if;
  if k.merged_into is not null or d.merged_into is not null then raise exception 'One of these leads is already merged' using errcode = '22023'; end if;
  if k.is_sample is distinct from d.is_sample then raise exception 'A sample lead cannot be merged with a real one' using errcode = '22023'; end if;
  if (select count(*) from public.leads m where m.merged_into = k.id) >= 20 then raise exception 'This lead already has 20 merged leads' using errcode = '22023'; end if;
  select count(*) into v_n from public.counselling_sessions s where s.lead_id = d.id and s.status in ('scheduled', 'confirmed');
  if v_n > 0 then raise exception '% has a booked counselling or demo session. Cancel or reschedule it first.', d.customer_name using errcode = '22023'; end if;
  select count(*) into v_n from public.lead_todos t where t.lead_id = d.id and t.status = 'open';
  if v_n > 0 then raise exception '% has % open to-do(s). Finish or cancel them first.', d.customer_name, v_n using errcode = '22023'; end if;
  if exists (select 1 from public.messages m where m.lead_id = d.id and m.status in ('queued', 'sending')) then
    raise exception 'A message to % is still being sent. Try again in a minute.', d.customer_name using errcode = '22023';
  end if;

  select full_name into v_me from public.profiles where id = auth.uid();
  perform set_config('crm.merging', '1', true);
  update public.leads set merged_into = k.id, merged_at = now(), merged_by = auth.uid(), merged_by_name = v_me where id = d.id;
  update public.leads set merged_into = k.id where merged_into = d.id;   -- anything merged into the hidden lead now points at the lead that stays
  -- Automation stops for the hidden lead, as when a person takes over.
  update public.follow_up_cycles set closed_at = now(), close_reason = 'merged' where lead_id = d.id and closed_at is null;
  if d.taken_over_by is null and not exists (select 1 from public.engine_handoffs h where h.lead_id = d.id and h.control = 'human' and h.status <> 'failed') then
    insert into public.engine_handoffs (business_id, lead_id, reason, control) values (d.business_id, d.id, 'stopped', 'human');
  end if;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (d.business_id, d.id, 'merge', auth.uid(), v_me, 'Merged into ' || k.customer_name, 'Automatic calls and messages to this lead have stopped.'),
         (k.business_id, k.id, 'merge', auth.uid(), v_me, 'Merged in ' || d.customer_name, 'A duplicate lead was merged into this one. Its history stays with it.');
  update public.notifications set read_at = now() where lead_id = d.id and read_at is null;
  if d.owner_id is not null and d.owner_id <> auth.uid() and exists (select 1 from public.profiles p where p.id = d.owner_id and p.status = 'active') then
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    values (d.business_id, d.owner_id, null, 'lead_merged', 'Lead merged: ' || d.customer_name, 'Merged into ' || k.customer_name || ' by ' || v_me);
  end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (k.business_id, auth.uid(), 'Merged leads', d.customer_name || ' into ' || k.customer_name);
  perform set_config('crm.merging', '', true);
  return jsonb_build_object('keepId', k.id, 'mergedId', d.id);
end $$;

-- ── Undo ──
create function public.unmerge_lead(p_lead uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare d public.leads; k public.leads; v_me text;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can undo a merge' using errcode = '42501'; end if;
  select * into d from public.leads where id = p_lead for update;
  if d.id is null or d.business_id is distinct from (select private.my_business_id()) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if d.merged_into is null then return false; end if;
  select * into k from public.leads where id = d.merged_into for update;
  select full_name into v_me from public.profiles where id = auth.uid();
  perform set_config('crm.merging', '1', true);
  update public.leads set merged_into = null, merged_at = null, merged_by = null, merged_by_name = null where id = d.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (d.business_id, d.id, 'merge', auth.uid(), v_me, 'Merge undone', 'The lead is back in the lists. Automatic calls and messages stay stopped.'),
         (k.business_id, k.id, 'merge', auth.uid(), v_me, 'Merge undone for ' || d.customer_name, null);
  insert into public.audit_events (business_id, actor_id, action, target) values (d.business_id, auth.uid(), 'Undid a merge', d.customer_name);
  perform set_config('crm.merging', '', true);
  return true;
end $$;

-- ── Finding the other lead (managers and admins; same business, not merged, sample with sample and real with real) ──
create function public.merge_candidates(p_lead uuid, p_q text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare l public.leads; v_q text := btrim(coalesce(p_q, ''));
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can merge leads' using errcode = '42501'; end if;
  if char_length(v_q) > 80 then raise exception 'Search for up to 80 characters' using errcode = '22023'; end if;
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or l.business_id is distinct from (select private.my_business_id()) then raise exception 'Lead not found' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.customer_name, 'courseName', t.course_name, 'stage', t.stage, 'ownerName', t.owner_name,
      'phone', t.phone, 'isSample', t.is_sample, 'samePhone', t.same_phone, 'createdAt', t.created_at) order by t.same_phone desc, t.created_at desc, t.id)
    from (select c.id, c.customer_name, co.name as course_name, c.stage, o.full_name as owner_name, private.mask_phone(c.phone_e164) as phone, c.is_sample,
                 (c.phone_e164 = l.phone_e164) as same_phone, c.created_at
          from public.leads c left join public.courses co on co.id = c.course_id left join public.profiles o on o.id = c.owner_id
          where c.business_id = l.business_id and c.id <> l.id and c.merged_into is null and c.is_sample = l.is_sample
            and (c.phone_e164 = l.phone_e164 or (char_length(v_q) >= 2 and c.customer_name ilike '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'))
          order by (c.phone_e164 = l.phone_e164) desc, c.created_at desc, c.id limit 8) t), '[]'::jsonb);
end $$;

-- ── What is merged into a lead (anyone who can see that lead) ──
create function public.merged_leads_of(p_lead uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.customer_name, 'courseName', co.name, 'stage', m.stage, 'isSample', m.is_sample,
      'mergedAt', m.merged_at, 'mergedByName', m.merged_by_name) order by m.merged_at desc, m.id)
    from public.leads m left join public.courses co on co.id = m.course_id where m.merged_into = l.id), '[]'::jsonb);
end $$;

-- ── May this person read a merged lead? Managers and admins of its business, read only. Gives the lead itself (number masked) and what it was merged into; null when not allowed. ──
create function public.merged_lead_head(p_lead uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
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
  from public.leads d join public.leads k on k.id = d.merged_into
    left join public.profiles o on o.id = d.owner_id left join public.profiles t on t.id = d.taken_over_by left join public.courses c on c.id = d.course_id
  where d.id = p_lead and (select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and d.business_id = (select private.my_business_id()) $$;

revoke execute on function private.guard_merged_lead(), private.guard_merged_child(), private.apply_engine_event_inner(uuid, jsonb) from public, anon, authenticated, service_role;
revoke execute on function public.apply_engine_event(uuid, jsonb), public.merge_leads(uuid, uuid), public.unmerge_lead(uuid), public.merge_candidates(uuid, text),
  public.merged_leads_of(uuid), public.merged_lead_head(uuid) from public, anon, authenticated;
grant execute on function public.apply_engine_event(uuid, jsonb) to service_role;
grant execute on function public.merge_leads(uuid, uuid), public.unmerge_lead(uuid), public.merge_candidates(uuid, text), public.merged_leads_of(uuid), public.merged_lead_head(uuid) to authenticated;

-- ── Existing functions, changed only where a merged lead must be skipped or followed to the lead it was merged into ──

-- Capture: a number that belongs to a merged lead counts as an enquiry on the lead it was merged into.

create or replace function private.capture_row(s public.lead_sources, p_payload jsonb) returns table (result text, lead_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_name text; v_phone text; v_email text; v_course_text text; v_msg text; v_lang text;
  v_course uuid; v_existing uuid; v_created uuid; v_owner uuid; v_rule text;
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
  select coalesce(l.merged_into, l.id) into v_existing from public.leads l
  where l.business_id = s.business_id and l.phone_e164 = v_phone and (v_course is null or l.course_id is not distinct from v_course)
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
  select b.assignment_rule into v_rule from public.businesses b where b.id = s.business_id;
  if v_owner is null and v_rule = 'round_robin' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
    values (s.business_id, v_created, 'assignment', 'Lead capture', 'Left unassigned', 'Every counsellor is at the open-lead limit, or none is active.');
  end if;
  insert into public.capture_events (business_id, source_id, payload, result, lead_id) values (s.business_id, s.id, p_payload, 'created', v_created);
  return query select 'created'::text, v_created;
end $$;

-- The round-robin counts open leads per counsellor: a merged lead is no longer open.

create or replace function private.assign_lead(p_business uuid) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare picked uuid;
begin
  perform pg_advisory_xact_lock(hashtext('assign:' || p_business::text));  -- two captures at once can't pick the same person on stale counts
  select p.id into picked
  from public.profiles p join public.businesses b on b.id = p.business_id
  where b.id = p_business and b.assignment_rule = 'round_robin' and p.role = 'counsellor' and p.status = 'active'
    and (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null) < b.max_open_leads
  order by (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null), p.last_assigned_at nulls first, p.id
  limit 1;
  if picked is not null then update public.profiles set last_assigned_at = clock_timestamp() where id = picked; end if;
  return picked;
end $$;

-- The audited phone reveal refuses a merged lead.

create or replace function public.reveal_phone(p_lead uuid) returns text language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or l.merged_into is not null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if l.owner_id is distinct from auth.uid() then
    if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only the lead''s owner can see the number' using errcode = '42501'; end if;
    insert into public.audit_events (business_id, actor_id, action, target, severity) values (l.business_id, auth.uid(), 'Showed phone number', l.customer_name, 'warning');
  end if;
  return l.phone_e164;
end $$;

-- Lead sources: a merged lead no longer counts as a lead that arrived.

create or replace function public.lead_source_stats()
returns table (source_id uuid, kind text, label text, active boolean, leads_30d int, qualified_pct int, last_lead_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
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
  from public.lead_sources s left join public.leads l on l.source_id = s.id and l.merged_into is null
  where s.business_id = b group by s.id order by s.created_at;
end $$;

create or replace function public.lead_source_overview()
returns table (source_id uuid, kind text, label text, active boolean, course_id uuid, course_name text, is_sample boolean, created_at timestamptz,
               leads_30d int, qualified_pct int, last_lead_at timestamptz, arrived_30d int, duplicate_30d int, refused_30d int, invalid_30d int)
language plpgsql stable security definer set search_path = '' as $$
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
    from public.leads l where l.business_id = b and l.source_id is not null and l.merged_into is null group by l.source_id),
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
end $$;

-- Team and the assignment picker: open-lead counts skip merged leads.

create or replace function public.team_open_leads(p_id uuid) returns int language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see this' using errcode = '42501'; end if;
  if not exists (select 1 from public.profiles where id = p_id and business_id = v_biz) then raise exception 'Person not found' using errcode = '22023'; end if;
  return (select count(*)::int from public.leads l where l.business_id = v_biz and l.owner_id = p_id and l.stage not in ('admitted', 'lost') and l.merged_into is null);
end $$;

create or replace function public.assignable_people() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'isSample', p.is_sample,
            'atLimit', (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost') and l.merged_into is null) >= b.max_open_leads) order by lower(p.full_name), p.id)
          from public.profiles p join public.businesses b on b.id = p.business_id where p.business_id = v_biz and p.status = 'active'), '[]'::jsonb);
end $$;

-- Add by hand: a number that belongs to a merged lead is a duplicate of the lead it was merged into.

create or replace function public.add_lead_by_hand(p_name text, p_phone text, p_email text, p_language text, p_course uuid, p_message text, p_owner uuid, p_confirmed boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); v_role text := (select private.my_role());
  v_name text := btrim(coalesce(p_name, '')); v_phone text := private.normalize_phone(p_phone);
  v_email text := nullif(btrim(coalesce(p_email, '')), ''); v_msg text := nullif(regexp_replace(coalesce(p_message, ''), '^\s+|\s+$', '', 'g'), '');
  v_existing public.leads; v_owner uuid; v_owner_name text; v_id uuid; v_me text; v_rule text;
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
  where l.business_id = v_biz and l.phone_e164 = v_phone and (p_course is null or l.course_id is not distinct from p_course)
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
end $$;
