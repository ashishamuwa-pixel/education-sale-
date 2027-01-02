-- RCS, part 1 (simulated only): a third channel next to WhatsApp and email. An RCS message is one body of up to 1000 characters, an optional picture from the picture shelf
-- and up to three tap-reply buttons (each up to 25 characters), in one language, for one stage, optionally for one course; the same draft -> in review -> approved path, and
-- only the words {first_name} and {course}. A Timeline step can now use the RCS channel: with an approved RCS message the step is written down as simulated, without one it
-- is skipped with a reason, and it waits for the calling hours like WhatsApp. NOTHING is sent and there is no RCS provider: a later part adds a gated real send to test numbers.
-- The Timeline the business already has does not change; only an admin adds an RCS step.
--
-- Rolling back: restore flow_tick (20270101001100), save_flow_timeline (20270101000100), save_message_template (20270101000200), link_message_image (20270101001100); drop function
-- save_message_buttons; drop the buttons column and its rule; put back the two-channel rules on message_templates and flow_timeline (delete any RCS rows first).

alter table public.flow_timeline drop constraint flow_timeline_channel_check;
alter table public.flow_timeline add constraint flow_timeline_channel_check check (channel in ('whatsapp', 'ai_call', 'email', 'rcs'));
alter table public.message_templates drop constraint message_templates_channel_check;
alter table public.message_templates add constraint message_templates_channel_check check (channel in ('whatsapp', 'email', 'rcs'));

-- The tap-reply buttons of an RCS message. Changed only by save_message_buttons.
alter table public.message_templates add column buttons jsonb not null default '[]'::jsonb
  check (jsonb_typeof(buttons) = 'array' and jsonb_array_length(buttons) <= 3);
alter table public.message_templates add constraint message_templates_buttons_rcs_only check (channel = 'rcs' or jsonb_array_length(buttons) = 0);

-- Timeline: an admin may now choose RCS for a step.
create or replace function public.save_flow_timeline(p_steps jsonb) returns jsonb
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
    if v_channel is null or v_channel not in ('whatsapp', 'ai_call', 'email', 'rcs') then raise exception 'Choose WhatsApp, AI call, email or RCS' using errcode = '22023'; end if;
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

-- The message library: RCS is a third channel (one body of up to 1000 characters, line breaks allowed, no subject).
create or replace function public.save_message_template(p_id uuid, p_version int, p_channel text, p_stage text, p_name text, p_language text, p_course uuid, p_subject text, p_parts jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); v_name text := btrim(coalesce(p_name, '')); v_subject text := nullif(btrim(coalesce(p_subject, '')), '');
  v_email boolean := p_channel = 'email'; v_rcs boolean := p_channel = 'rcs'; v_clean jsonb := '[]'::jsonb; v_part text; v_i int := 0; v_problem text; v_row public.message_templates; v_was text;
  v_max int := case when p_channel = 'email' then 4000 when p_channel = 'rcs' then 1000 else 500 end;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change a message' using errcode = '42501'; end if;
  if p_channel is null or p_channel not in ('whatsapp', 'email', 'rcs') then raise exception 'Choose WhatsApp, email or RCS' using errcode = '22023'; end if;
  if p_stage is null or p_stage not in ('new_lead', 'interested', 'counselling_booked', 'admitted') then raise exception 'Choose one of the four stages' using errcode = '22023'; end if;
  if char_length(v_name) not between 1 and 40 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give it a name of 1 to 40 characters, like Follow-up' using errcode = '22023'; end if;
  if p_language is null or p_language not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi or Marathi' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz) then raise exception 'Choose a course from the list, or all courses' using errcode = '22023'; end if;
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' then raise exception 'Send the words as a list of texts' using errcode = '22023'; end if;
  if v_email then
    if v_subject is null or char_length(v_subject) > 120 or v_subject ~ '[\x00-\x1f\x7f]' then raise exception 'An email needs a subject of 1 to 120 characters on one line' using errcode = '22023'; end if;
    v_problem := private.message_text_problem(v_subject, 'subject'); if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;
    if jsonb_array_length(p_parts) <> 1 then raise exception 'An email has one body' using errcode = '22023'; end if;
  elsif v_rcs then
    if v_subject is not null then raise exception 'An RCS message has no subject' using errcode = '22023'; end if;
    if jsonb_array_length(p_parts) <> 1 then raise exception 'An RCS message has one body' using errcode = '22023'; end if;
  else
    if v_subject is not null then raise exception 'A WhatsApp message has no subject' using errcode = '22023'; end if;
    if jsonb_array_length(p_parts) not between 1 and 3 then raise exception 'A WhatsApp message has 1 to 3 parts' using errcode = '22023'; end if;
  end if;
  for v_i in 0 .. jsonb_array_length(p_parts) - 1 loop
    if jsonb_typeof(p_parts -> v_i) <> 'string' then raise exception 'Send the words as a list of texts' using errcode = '22023'; end if;
    v_part := btrim(p_parts ->> v_i);
    if char_length(v_part) < 1 then
      v_problem := case when v_email then 'The email body is empty' when v_rcs then 'The RCS message is empty' else format('Part %s is empty', v_i + 1) end;
      raise exception '%', v_problem using errcode = '22023';
    end if;
    if char_length(v_part) > v_max then
      v_problem := case when v_email then 'The body can be at most 4000 characters' when v_rcs then 'The body can be at most 1000 characters' else format('Part %s can be at most 500 characters', v_i + 1) end;
      raise exception '%', v_problem using errcode = '22023';
    end if;
    if v_part ~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]' then raise exception 'Remove the hidden characters' using errcode = '22023'; end if;
    if not v_email and not v_rcs and v_part ~ '[\r\n\t]' then raise exception 'Part % must be one line: WhatsApp does not allow line breaks inside a part', v_i + 1 using errcode = '22023'; end if;
    v_problem := private.message_text_problem(v_part, 'body'); if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;
    v_clean := v_clean || to_jsonb(v_part);
  end loop;

  if p_id is null then
    insert into public.message_templates (business_id, channel, stage, name, language, course_id, subject, parts, created_by, updated_by)
      values (v_biz, p_channel, p_stage, v_name, p_language, p_course, v_subject, v_clean, auth.uid(), auth.uid()) returning * into v_row;
  else
    select * into v_row from public.message_templates where id = p_id and business_id = v_biz for update;
    if not found then raise exception 'Message not found' using errcode = '42501'; end if;
    if p_version is distinct from v_row.version then raise exception 'Someone else changed this message. Reload it and try again' using errcode = '40001'; end if;
    if p_channel is distinct from v_row.channel and (v_row.video_id is not null or v_row.carousel_id is not null or v_row.image_id is not null or jsonb_array_length(v_row.buttons) > 0) then
      raise exception 'Take the video, carousel, picture or buttons off before changing the channel' using errcode = '22023'; end if;
    v_was := v_row.status;
    update public.message_templates set channel = p_channel, stage = p_stage, name = v_name, language = p_language, course_id = p_course, subject = v_subject, parts = v_clean,
      status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
      where id = p_id returning * into v_row;
  end if;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_id is null then 'Wrote a message' else 'Edited a message' end,
            format('%s, %s, %s, %s%s', p_channel, p_stage, v_name, p_language, case when v_was is not null and v_was <> 'draft' then ' (sent back to draft)' else '' end));
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

-- A picture can now also go on an RCS message (shown in the preview only: nothing is sent, and the public picture address still serves only WhatsApp and carousel pictures).
create or replace function public.link_message_image(p_template uuid, p_image uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); t public.message_templates; i public.media_images;
begin
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel not in ('whatsapp', 'rcs') then raise exception 'Only a WhatsApp or RCS message can carry a picture' using errcode = '22023'; end if;
  if p_image is not null then
    select * into i from public.media_images where id = p_image and business_id = v_biz;
    if not found then raise exception 'Picture not found' using errcode = '22023'; end if;
    if t.video_id is not null then raise exception 'This message carries a video. Take the video off first: a message carries a video, a carousel or a picture, only one' using errcode = '22023'; end if;
    if t.carousel_id is not null then raise exception 'This message carries a carousel. Take the carousel off first: a message carries a video, a carousel or a picture, only one' using errcode = '22023'; end if;
  end if;
  if t.image_id is not distinct from p_image then return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version); end if;
  update public.message_templates set image_id = p_image, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
    where id = p_template returning * into t;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_image is null then 'Took a picture off a message' else 'Put a picture on a message' end,
            format('%s, %s, %s%s', t.stage, t.name, t.language, case when i.name is not null then ', ' || i.name else '' end));
  return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version);
end $$;

-- Set the tap-reply buttons of an RCS message (an empty list takes them all off). Managers and admins; the message goes back to draft.
create function public.save_message_buttons(p_template uuid, p_buttons jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); t public.message_templates; v_clean jsonb := '[]'::jsonb; v_b text; v_i int; v_seen text[] := array[]::text[];
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change a message' using errcode = '42501'; end if;
  if p_buttons is null or jsonb_typeof(p_buttons) <> 'array' then raise exception 'Send the buttons as a list of texts' using errcode = '22023'; end if;
  if jsonb_array_length(p_buttons) > 3 then raise exception 'An RCS message has at most 3 buttons' using errcode = '22023'; end if;
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel <> 'rcs' then raise exception 'Only an RCS message has buttons' using errcode = '22023'; end if;
  for v_i in 0 .. jsonb_array_length(p_buttons) - 1 loop
    if jsonb_typeof(p_buttons -> v_i) <> 'string' then raise exception 'Send the buttons as a list of texts' using errcode = '22023'; end if;
    v_b := btrim(p_buttons ->> v_i);
    if char_length(v_b) < 1 then raise exception 'Button % is empty', v_i + 1 using errcode = '22023'; end if;
    if char_length(v_b) > 25 then raise exception 'Button % can be at most 25 characters', v_i + 1 using errcode = '22023'; end if;
    if v_b ~ '[\x00-\x1f\x7f]' then raise exception 'Button % must be one line of plain words', v_i + 1 using errcode = '22023'; end if;
    if v_b ~ '[{}]' then raise exception 'A button is plain words: it cannot hold {curly brackets}' using errcode = '22023'; end if;
    if v_b ~* 'https?://' then raise exception 'A tap-reply button is words only, not a link' using errcode = '22023'; end if;
    if lower(v_b) = any (v_seen) then raise exception 'Two buttons say the same thing: %', v_b using errcode = '22023'; end if;
    v_seen := v_seen || lower(v_b);
    v_clean := v_clean || to_jsonb(v_b);
  end loop;
  if t.buttons = v_clean then return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version); end if;
  update public.message_templates set buttons = v_clean, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
    where id = p_template returning * into t;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), 'Changed the buttons of an RCS message', format('%s, %s, %s, %s button(s)', t.stage, t.name, t.language, jsonb_array_length(v_clean)));
  return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version);
end $$;
revoke execute on function public.save_message_buttons(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_message_buttons(uuid, jsonb) to authenticated;

-- ── Timeline RCS steps: simulated, with an approved RCS message or skipped with a reason ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text; v_real boolean;
  v_has_video boolean; v_vid_id uuid; v_vid_name text; v_vid_ok boolean;
  v_has_car boolean; v_car_name text; v_car_ok boolean; v_car_n int; v_car_link_ok boolean;
  v_has_img boolean; v_img_name text;
  v_rcs_id uuid; v_rcs_img text; v_rcs_n int;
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
    select st.id, st.business_id, st.lead_id, st.stage, st.day, st.channel, st.label, ll.stage as lead_stage, ll.taken_over_by, ll.opted_out_at, ll.email, ll.phone_e164,
           ll.email_opted_out_at, ll.customer_name, ll.language, ll.course_id, co.name as course_name,
           ll.merged_into, ll.deleted_at, bz.demo_speed, bz.call_window_start, bz.call_window_end
    from public.lead_flow_steps st
    join public.businesses bz on bz.id = st.business_id and bz.flow_enabled_at is not null and bz.status = 'active'
    join public.leads ll on ll.id = st.lead_id
    left join public.courses co on co.id = ll.course_id
    where st.status in ('waiting', 'held') and st.due_at <= v_now
    order by st.due_at, st.id limit p_limit for update of st skip locked
  loop
    -- A WhatsApp step whose approved library message carries a video: find the video (same lookup as the message itself: stage, name, language, course).
    v_has_video := false; v_vid_id := null; v_vid_name := null; v_vid_ok := false; v_has_car := false; v_car_name := null; v_car_ok := false; v_car_n := 0; v_car_link_ok := false; v_has_img := false; v_img_name := null;
    if s.channel = 'whatsapp' then
      select t.video_id is not null, t.video_id, v.name, coalesce(v.status = 'approved', false) into v_has_video, v_vid_id, v_vid_name, v_vid_ok
        from public.message_templates t left join public.media_videos v on v.id = t.video_id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_video := coalesce(v_has_video, false); v_vid_ok := coalesce(v_vid_ok, false);
      -- The same lookup for a carousel (a message carries a video or a carousel, never both).
      -- v_car_link_ok: the Meta template linked to this message is approved and was linked for exactly this version of the message and of the carousel.
      select t.carousel_id is not null, k.name, coalesce(k.status = 'approved', false), coalesce((select count(*)::int from public.media_carousel_cards cc where cc.carousel_id = k.id), 0),
             coalesce(wl.provider_status = 'approved' and wl.template_version = t.version and wl.carousel_id = t.carousel_id and wl.carousel_version = k.version, false)
        into v_has_car, v_car_name, v_car_ok, v_car_n, v_car_link_ok
        from public.message_templates t left join public.media_carousels k on k.id = t.carousel_id left join public.whatsapp_template_links wl on wl.template_id = t.id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_car := coalesce(v_has_car, false); v_car_ok := coalesce(v_car_ok, false); v_car_link_ok := coalesce(v_car_link_ok, false);
      -- And for a picture (a message carries a video, a carousel or a picture, only one). A picture has no approval of its own: the approved message is what approves it.
      select t.image_id is not null, i.name into v_has_img, v_img_name
        from public.message_templates t left join public.media_images i on i.id = t.image_id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_img := coalesce(v_has_img, false);
    end if;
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
    elsif s.channel in ('whatsapp', 'rcs', 'ai_call') and not s.demo_speed
          and private.flow_window_open(v_now, s.call_window_start, s.call_window_end) > v_now then
      update public.lead_flow_steps set status = 'held', note = 'Waiting for the calling hours', due_at = private.flow_window_open(v_now, s.call_window_start, s.call_window_end) where id = s.id;
      v_held := v_held + 1;
    elsif s.channel = 'whatsapp' and v_has_video and not v_vid_ok then
      -- The message needs a video and none is approved: nothing goes out (never the message without its video).
      update public.lead_flow_steps set status = 'skipped', done_at = v_now,
        note = 'No approved video is ready for this step (the video "' || coalesce(v_vid_name, 'unknown') || '" is not approved)' where id = s.id;
      v_skipped := v_skipped + 1;
    elsif s.channel = 'whatsapp' and v_has_car and not v_car_ok then
      -- The message needs a carousel and none is approved: nothing goes out (never the intro without its cards).
      update public.lead_flow_steps set status = 'skipped', done_at = v_now,
        note = 'No approved carousel is ready for this step (the carousel "' || coalesce(v_car_name, 'unknown') || '" is not approved)' where id = s.id;
      v_skipped := v_skipped + 1;
    elsif s.channel = 'rcs' then
      -- Only an APPROVED RCS message (same stage, same name as the step, the lead's language, for this course or for every course) can be used.
      -- Nothing is sent in this version: the step is written down as simulated, naming the picture and the number of buttons the message carries.
      v_rcs_id := null; v_rcs_img := null; v_rcs_n := 0;
      select t.id, i.name, jsonb_array_length(t.buttons) into v_rcs_id, v_rcs_img, v_rcs_n
        from public.message_templates t left join public.media_images i on i.id = t.image_id
        where t.business_id = s.business_id and t.channel = 'rcs' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      if v_rcs_id is null then
        update public.lead_flow_steps set status = 'skipped', done_at = v_now,
          note = 'No approved ' || case coalesce(nullif(s.language, ''), 'en') when 'hi' then 'Hindi' when 'mr' then 'Marathi' else 'English' end || ' RCS message is written for this step' where id = s.id;
        v_skipped := v_skipped + 1;
      else
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
          note = 'Simulated: an RCS message' || case when v_rcs_img is not null then ' with the picture "' || v_rcs_img || '"' else '' end
                 || case when v_rcs_n > 0 then ' and ' || v_rcs_n || case when v_rcs_n = 1 then ' button' else ' buttons' end else '' end || ' would go out now'
          where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated RCS, %s (Day %s)', s.label, s.day));
        v_done := v_done + 1;
      end if;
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
        -- Real only when the address is on the admin's test list and email sending is on; the worker then sends it (footer and unsubscribe link added at send time).
        v_real := private.email_sending_open(s.business_id, s.email);
        insert into public.lead_emails (business_id, lead_id, step_id, template_id, language, subject, body, simulated, status, next_try_at)
          values (s.business_id, s.lead_id, s.id, v_t.id, coalesce(nullif(s.language, ''), 'en'),
                  replace(replace(v_t.subject, '{first_name}', v_first), '{course}', v_course), replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course),
                  not v_real, case when v_real then 'queued' else 'simulated' end, case when v_real then v_now end);
        if v_real then
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test address' where id = s.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (s.business_id, s.lead_id, 'automation', 'Automation', format('Email, %s (Day %s), to a test address', s.label, s.day));
          update public.leads set last_activity_at = v_now where id = s.lead_id;
        else
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: this email would go out now, with an unsubscribe link' where id = s.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated email, %s (Day %s)', s.label, s.day));
        end if;
        v_done := v_done + 1;
      end if;
    elsif s.channel = 'whatsapp' and (not v_has_car or v_car_link_ok) and private.sending_open(s.business_id, s.phone_e164) then   -- a carousel message is real only with a current approved Meta template
      -- Real sending, only to a number on the admin's test list, and only with an APPROVED library message that is linked to a template Meta approved
      -- (same stage, same name as the step, the lead's language, for this course or for every course). Without one, the step is simulated as before.
      select t.id, t.parts ->> 0 as body, k.provider_name, t.carousel_id, t.image_id, k.carousel_version as carousel_ver into v_t from public.message_templates t
        join public.whatsapp_template_links k on k.template_id = t.id and k.provider_status = 'approved' and k.template_version = t.version
          and (t.carousel_id is null or (k.carousel_id = t.carousel_id and k.carousel_version = (select c.version from public.media_carousels c where c.id = t.carousel_id and c.status = 'approved')))
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      if v_t.id is null then
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: no approved WhatsApp template is linked for this step' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated WhatsApp, %s (Day %s)', s.label, s.day));
      else
        v_first := coalesce(nullif(split_part(btrim(s.customer_name), ' ', 1), ''), 'there'); v_course := coalesce(s.course_name, 'your course');
        insert into public.messages (business_id, lead_id, direction, template, body, sender, status, next_try_at, meta, at)
          values (s.business_id, s.lead_id, 'out', v_t.provider_name, replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course), 'automation', 'queued', v_now,
                  jsonb_build_object('wa_template', v_t.provider_name, 'wa_lang', coalesce(nullif(s.language, ''), 'en'), 'wa_params', jsonb_build_array(v_first, v_course), 'step_id', s.id)
                  || case when v_has_video and v_t.carousel_id is null and v_t.image_id is null then jsonb_build_object('wa_video', v_vid_id) else '{}'::jsonb end
                  || case when v_t.image_id is not null then jsonb_build_object('wa_image', v_t.image_id) else '{}'::jsonb end
                  || case when v_t.carousel_id is not null then jsonb_build_object('wa_carousel', v_t.carousel_id, 'wa_carousel_version', v_t.carousel_ver) else '{}'::jsonb end, v_now);
        update public.leads set last_activity_at = v_now where id = s.lead_id;
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test number' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation', format('WhatsApp, %s (Day %s), to a test number', s.label, s.day));
      end if;
      v_done := v_done + 1;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message' || case when v_has_video then ' with the video "' || v_vid_name || '"' when v_has_car then ' with the carousel "' || v_car_name || '" (' || v_car_n || ' cards)' when v_has_img then ' with the picture "' || v_img_name || '"' else '' end || ' would go out now'
                                          || case when v_has_car and not v_car_link_ok and private.sending_open(s.business_id, s.phone_e164) then ' (not real: no current approved Meta template is linked for this carousel)' else '' end when 'ai_call' then 'Simulated: an AI call would be queued now'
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
