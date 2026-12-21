-- Step 18: add a lead by hand (a walk-in, a phone enquiry, a referral).
-- One checked function is the only way in for the app's users. The lead then goes through the same door as every lead: it is handed to the
-- automation engine by the existing trigger (an automatic call and WhatsApp follow-up start), and the history says who added it.
-- Rollback: drop function public.add_lead_by_hand(text, text, text, text, uuid, text, uuid, boolean);

create function public.add_lead_by_hand(p_name text, p_phone text, p_email text, p_language text, p_course uuid, p_message text, p_owner uuid, p_confirmed boolean)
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
revoke execute on function public.add_lead_by_hand(text, text, text, text, uuid, text, uuid, boolean) from public, anon, authenticated;
grant execute on function public.add_lead_by_hand(text, text, text, text, uuid, text, uuid, boolean) to authenticated;
