-- Counselling: a person books, moves, closes and annotates counselling sessions and demo lectures (step 7).
-- The rules live here, not in the screen:
--   * managers and admins act on any session; a counsellor only on sessions that are theirs or that belong to their own leads (never the unassigned pool);
--   * a session is booked in the future, 10 to 240 minutes, with an active person from the same business; one open session per lead per kind, so booking again moves it;
--   * booking a counselling session moves the lead to Counselling booked and stops automation (the same rule as the Pipeline, through move_lead_stage);
--     a demo lecture changes no stage;
--   * Completed and No show can be recorded once the session has started; Cancelled any time; all three are final;
--   * nothing changes the lead's stage when a session is completed, missed or cancelled: a person decides in the Pipeline;
--   * overlapping sessions for one counsellor are reported (warn), never refused;
--   * every change is audited (who, what, which lead), and the audit log never holds a note's text.
-- Rolling back: drop function public.book_session, public.reschedule_session, public.set_session_status, public.set_session_note, public.session_clashes, private.lock_session, private.slot_text.

create function private.slot_text(p_at timestamptz) returns text language sql immutable set search_path = '' as $$
  select to_char(p_at at time zone 'Asia/Kolkata', 'DD Mon YYYY, HH12:MI AM') || ' IST' $$;
revoke execute on function private.slot_text(timestamptz) from public, anon, authenticated;

-- Finds a session, locks it, and checks the caller may act on it.
create function private.lock_session(p_id uuid) returns public.counselling_sessions
language plpgsql volatile security definer set search_path = '' as $$
declare s public.counselling_sessions; l public.leads;
begin
  select * into s from public.counselling_sessions where id = p_id for update;
  if s.id is null then raise exception 'Session not found' using errcode = '42501'; end if;
  select * into l from public.leads where id = s.lead_id;
  if not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Session not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and s.counsellor_id is distinct from auth.uid() and l.owner_id is distinct from auth.uid() then
    raise exception 'You can change your own sessions' using errcode = '42501';
  end if;
  return s;
end $$;
revoke execute on function private.lock_session(uuid) from public, anon, authenticated;

-- How many other open sessions the counsellor has that overlap this time. A number only: no names, so it shows nothing about leads the caller cannot see.
create function public.session_clashes(p_counsellor uuid, p_starts_at timestamptz, p_duration int default 30, p_exclude uuid default null) returns int
language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_counsellor is null or p_starts_at is null or p_duration is null or p_duration not between 10 and 240 then raise exception 'Choose a counsellor, a time and a length' using errcode = '22023'; end if;
  return (select count(*)::int from public.counselling_sessions s
          where s.business_id = (select private.my_business_id()) and s.counsellor_id = p_counsellor and s.status in ('scheduled', 'confirmed')
            and (p_exclude is null or s.id <> p_exclude)
            and tstzrange(s.starts_at, s.starts_at + make_interval(mins => s.duration_min)) && tstzrange(p_starts_at, p_starts_at + make_interval(mins => p_duration)));
end $$;
revoke execute on function public.session_clashes(uuid, timestamptz, int, uuid) from public, anon, authenticated;
grant execute on function public.session_clashes(uuid, timestamptz, int, uuid) to authenticated;

create function public.book_session(p_lead uuid, p_kind text, p_starts_at timestamptz, p_duration int default 30, p_counsellor uuid default null, p_note text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.leads; s public.counselling_sessions; v_role text := (select private.my_role());
  v_name text; v_counsellor uuid; v_cname text; v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_duration int := coalesce(p_duration, 30);
  v_moved boolean := false; v_clash int; v_label text; v_next text;
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if v_role = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can book sessions for your own leads' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('counselling', 'demo_lecture') then raise exception 'Choose counselling or a demo lecture' using errcode = '22023'; end if;
  if p_starts_at is null or p_starts_at <= now() then raise exception 'Pick a time in the future' using errcode = '22023'; end if;
  if p_starts_at > now() + interval '1 year' then raise exception 'Pick a time within the next year' using errcode = '22023'; end if;
  if v_duration not between 10 and 240 then raise exception 'A session lasts 10 to 240 minutes' using errcode = '22023'; end if;
  if char_length(v_note) > 500 then raise exception 'A note can be up to 500 characters' using errcode = '22023'; end if;

  v_counsellor := coalesce(p_counsellor, l.owner_id, case when v_role = 'counsellor' then auth.uid() end);
  if v_counsellor is null then raise exception 'Choose a counsellor' using errcode = '22023'; end if;
  if v_role = 'counsellor' and v_counsellor <> auth.uid() then raise exception 'You can book sessions for yourself' using errcode = '42501'; end if;
  select p.full_name into v_cname from public.profiles p where p.id = v_counsellor and p.business_id = l.business_id and p.status = 'active';
  if v_cname is null then raise exception 'Choose an active person from your team' using errcode = '22023'; end if;
  select p.full_name into v_name from public.profiles p where p.id = auth.uid();

  select * into s from public.counselling_sessions where lead_id = l.id and kind = p_kind and status in ('scheduled', 'confirmed') for update;
  v_clash := (select count(*)::int from public.counselling_sessions x
              where x.business_id = l.business_id and x.counsellor_id = v_counsellor and x.status in ('scheduled', 'confirmed') and x.id is distinct from s.id
                and tstzrange(x.starts_at, x.starts_at + make_interval(mins => x.duration_min)) && tstzrange(p_starts_at, p_starts_at + make_interval(mins => v_duration)));

  if s.id is not null then
    -- One open session per lead per kind: booking again moves it.
    update public.counselling_sessions set starts_at = p_starts_at, duration_min = v_duration, counsellor_id = v_counsellor, status = 'confirmed', note = coalesce(v_note, note)
      where id = s.id returning * into s;
    v_moved := true;
  else
    insert into public.counselling_sessions (business_id, lead_id, course_id, kind, starts_at, duration_min, status, booked_via, counsellor_id, note)
    values (l.business_id, l.id, l.course_id, p_kind, p_starts_at, v_duration, 'confirmed', 'counsellor', v_counsellor, v_note) returning * into s;
  end if;

  v_label := case p_kind when 'counselling' then 'counselling session' else 'demo lecture' end;
  v_next := case p_kind when 'counselling' then 'Counselling session booked' else 'Demo lecture booked' end;
  update public.leads set next_step = v_next, last_activity_at = now() where id = l.id;
  -- A counselling session puts the lead in Counselling booked and stops automation, exactly as moving the card does. An admitted lead stays admitted.
  if p_kind = 'counselling' and l.stage not in ('counselling_booked', 'admitted') then perform public.move_lead_stage(l.id, 'counselling_booked'); end if;

  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'counselling', auth.uid(), v_name, (case when v_moved then 'Moved the ' else 'Booked a ' end) || v_label, private.slot_text(p_starts_at) || ' with ' || v_cname);
  insert into public.audit_events (business_id, actor_id, action, target)
  values (l.business_id, auth.uid(), (case when v_moved then 'Moved a ' else 'Booked a ' end) || v_label, l.customer_name);
  if v_counsellor <> auth.uid() then
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    values (l.business_id, v_counsellor, l.id, 'counselling_booked', 'A ' || v_label || ' was booked for you: ' || l.customer_name, private.slot_text(p_starts_at));
  end if;
  return jsonb_build_object('id', s.id, 'moved', v_moved, 'clash', v_clash > 0);
end $$;
revoke execute on function public.book_session(uuid, text, timestamptz, int, uuid, text) from public, anon, authenticated;
grant execute on function public.book_session(uuid, text, timestamptz, int, uuid, text) to authenticated;

create function public.reschedule_session(p_session uuid, p_starts_at timestamptz, p_duration int default null, p_counsellor uuid default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  s public.counselling_sessions; l public.leads; v_role text := (select private.my_role());
  v_duration int; v_counsellor uuid; v_cname text; v_name text; v_clash int; v_label text;
begin
  s := private.lock_session(p_session);
  select * into l from public.leads where id = s.lead_id;
  if s.status not in ('scheduled', 'confirmed') then raise exception 'This session is already closed' using errcode = '22023'; end if;
  if p_starts_at is null or p_starts_at <= now() then raise exception 'Pick a time in the future' using errcode = '22023'; end if;
  if p_starts_at > now() + interval '1 year' then raise exception 'Pick a time within the next year' using errcode = '22023'; end if;
  v_duration := coalesce(p_duration, s.duration_min);
  if v_duration not between 10 and 240 then raise exception 'A session lasts 10 to 240 minutes' using errcode = '22023'; end if;
  v_counsellor := coalesce(p_counsellor, s.counsellor_id);
  if v_counsellor is distinct from s.counsellor_id and v_role = 'counsellor' then raise exception 'Only a manager or admin can hand a session to someone else' using errcode = '42501'; end if;
  if v_counsellor is null then raise exception 'Choose a counsellor' using errcode = '22023'; end if;
  select p.full_name into v_cname from public.profiles p where p.id = v_counsellor and p.business_id = s.business_id and p.status = 'active';
  if v_cname is null then raise exception 'Choose an active person from your team' using errcode = '22023'; end if;
  select p.full_name into v_name from public.profiles p where p.id = auth.uid();
  v_clash := (select count(*)::int from public.counselling_sessions x
              where x.business_id = s.business_id and x.counsellor_id = v_counsellor and x.status in ('scheduled', 'confirmed') and x.id <> s.id
                and tstzrange(x.starts_at, x.starts_at + make_interval(mins => x.duration_min)) && tstzrange(p_starts_at, p_starts_at + make_interval(mins => v_duration)));

  update public.counselling_sessions set starts_at = p_starts_at, duration_min = v_duration, counsellor_id = v_counsellor, status = 'confirmed' where id = s.id;
  v_label := case s.kind when 'counselling' then 'counselling session' else 'demo lecture' end;
  update public.leads set last_activity_at = now() where id = l.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'counselling', auth.uid(), v_name, 'Rescheduled the ' || v_label, private.slot_text(p_starts_at) || ' with ' || v_cname);
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Rescheduled a ' || v_label, l.customer_name);
  if v_counsellor is distinct from s.counsellor_id and v_counsellor <> auth.uid() then
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    values (l.business_id, v_counsellor, l.id, 'counselling_booked', 'A ' || v_label || ' was handed to you: ' || l.customer_name, private.slot_text(p_starts_at));
  end if;
  return jsonb_build_object('id', s.id, 'clash', v_clash > 0);
end $$;
revoke execute on function public.reschedule_session(uuid, timestamptz, int, uuid) from public, anon, authenticated;
grant execute on function public.reschedule_session(uuid, timestamptz, int, uuid) to authenticated;

create function public.set_session_status(p_session uuid, p_status text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare s public.counselling_sessions; l public.leads; v_name text; v_label text;
begin
  if p_status is null or p_status not in ('completed', 'no_show', 'cancelled') then raise exception 'Choose completed, no show or cancelled' using errcode = '22023'; end if;
  s := private.lock_session(p_session);
  if s.status not in ('scheduled', 'confirmed') then raise exception 'This session is already closed' using errcode = '22023'; end if;
  if p_status in ('completed', 'no_show') and s.starts_at > now() then raise exception 'You can record how it went once the session has started' using errcode = '22023'; end if;
  select * into l from public.leads where id = s.lead_id;
  select p.full_name into v_name from public.profiles p where p.id = auth.uid();
  update public.counselling_sessions set status = p_status where id = s.id;
  v_label := case s.kind when 'counselling' then 'counselling session' else 'demo lecture' end;
  update public.leads set last_activity_at = now() where id = l.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'counselling', auth.uid(), v_name,
          case p_status when 'completed' then 'Marked the ' || v_label || ' completed' when 'no_show' then 'Marked the ' || v_label || ' as a no-show' else 'Cancelled the ' || v_label end,
          private.slot_text(s.starts_at));
  insert into public.audit_events (business_id, actor_id, action, target)
  values (l.business_id, auth.uid(), case p_status when 'completed' then 'Completed a ' when 'no_show' then 'Marked a no-show for a ' else 'Cancelled a ' end || v_label, l.customer_name);
end $$;
revoke execute on function public.set_session_status(uuid, text) from public, anon, authenticated;
grant execute on function public.set_session_status(uuid, text) to authenticated;

create function public.set_session_note(p_session uuid, p_note text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare s public.counselling_sessions; l public.leads; v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if char_length(v_note) > 500 then raise exception 'A note can be up to 500 characters' using errcode = '22023'; end if;
  s := private.lock_session(p_session);
  select * into l from public.leads where id = s.lead_id;
  update public.counselling_sessions set note = v_note where id = s.id;
  -- The audit line says a note was edited, never what it says.
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Edited a session note', l.customer_name);
end $$;
revoke execute on function public.set_session_note(uuid, text) from public, anon, authenticated;
grant execute on function public.set_session_note(uuid, text) to authenticated;
