-- Duplicate test mode.
-- While testing AI calls with one's own number, a repeat enquiry must become a NEW lead (and so a new call). An admin can turn this on for 8 hours;
-- it switches itself off after that, so it cannot be left on by mistake. Turning it on or off is written to the audit trail, and a lead created
-- while it was on for a number that already had a lead says so in its history. Everything else is unchanged: one call in flight per lead,
-- calling hours, and a lead without a usable number or name is still not called. Merging still works to tidy up afterwards.
-- Rolling back: restore capture_row and add_lead_by_hand from 20261231000700_merge_leads.sql, then
--   drop function public.set_duplicate_test_mode(boolean); drop function private.duplicates_allowed(uuid); alter table public.businesses drop column allow_duplicates_until;

alter table public.businesses add column allow_duplicates_until timestamptz;
-- The app reads it through the session; nobody writes it except through set_duplicate_test_mode (no column grant is given).
revoke update (allow_duplicates_until) on public.businesses from authenticated;

create function private.duplicates_allowed(p_business uuid) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select b.allow_duplicates_until > now() from public.businesses b where b.id = p_business), false) $$;

create function public.set_duplicate_test_mode(p_on boolean) returns timestamptz language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_until timestamptz;
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change test mode' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  perform 1 from public.businesses where id = v_biz for update;
  v_until := case when p_on then now() + interval '8 hours' end;
  update public.businesses set allow_duplicates_until = v_until where id = v_biz;
  insert into public.audit_events (business_id, actor_id, action, target, severity)
  values (v_biz, auth.uid(), case when p_on then 'Turned duplicate test mode on' else 'Turned duplicate test mode off' end,
          case when p_on then 'Repeat enquiries become new leads until ' || to_char(v_until at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || ' India time' else 'Repeat enquiries are duplicates again' end,
          case when p_on then 'warning' else 'info' end);
  return v_until;
end $$;
revoke execute on function private.duplicates_allowed(uuid) from public, anon, authenticated;
revoke execute on function public.set_duplicate_test_mode(boolean) from public, anon, authenticated;
grant execute on function public.set_duplicate_test_mode(boolean) to authenticated;

create or replace function private.capture_row(s public.lead_sources, p_payload jsonb) returns table (result text, lead_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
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
  where not v_test and l.business_id = s.business_id and l.phone_e164 = v_phone and (v_course is null or l.course_id is not distinct from v_course)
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
end $$;

create or replace function public.add_lead_by_hand(p_name text, p_phone text, p_email text, p_language text, p_course uuid, p_message text, p_owner uuid, p_confirmed boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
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
  where not v_test and l.business_id = v_biz and l.phone_e164 = v_phone and (p_course is null or l.course_id is not distinct from p_course)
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
end $$;
