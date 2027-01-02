-- Pictures in emails: an email message can carry ONE picture from the picture shelf, shown above the words.
--
-- A picture has no approval of its own: approving the message approves it (same as a WhatsApp picture). Putting it on or taking it off sends the message back to draft.
-- An email never carries a video or a carousel (the one-attachment rule and link_message_video / link_message_carousel are unchanged: they accept WhatsApp only).
-- The footer and the unsubscribe link are not touched: they still end every real email.
--
--   lead_emails.image_id   the picture the message carried when the Timeline wrote the email (no foreign key on purpose: a picture taken off later makes the
--                          check below fail safe, so the words are never sent without their picture).
--   link_message_image     now also for email messages.
--   email_image_public_file  a picture for a mail app to fetch: ONLY while an approved email message carries it. Service role only (the API checks the signed address first).
--                          image_public_file is NOT widened: a one-hour WhatsApp address can never open an email picture.
--   email_image_send_info  what the worker checks just before sending: the picture's name (for the alternative text) while an approved email message still carries it, else null.
--   claim_emails           the claim also says which picture an email carries.
--   flow_tick              the email branch copies the picture onto the email and the simulated note names it.
--
-- Rolling back: restore flow_tick and link_message_image from 20270101001200_rcs.sql, claim_emails from 20270101000700_real_email.sql; drop email_image_send_info and
-- email_image_public_file; alter table public.lead_emails drop column image_id (after taking pictures off email messages).

alter table public.lead_emails add column image_id uuid;

create or replace function public.link_message_image(p_template uuid, p_image uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.carousel_actor(); t public.message_templates; i public.media_images;
begin
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel not in ('whatsapp', 'email', 'rcs') then raise exception 'Only a WhatsApp, email or RCS message can carry a picture' using errcode = '22023'; end if;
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

create function public.email_image_send_info(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('name', i.name) from public.media_images i
  where i.id = p_id and exists (select 1 from public.message_templates m where m.image_id = i.id and m.channel = 'email' and m.status = 'approved') $$;

create function public.email_image_public_file(p_id uuid) returns table (mime text, bytes bytea) language sql stable security definer set search_path = '' as $$
  select i.mime, f.bytes from public.media_images i join public.media_image_files f on f.image_id = i.id
  where i.id = p_id and exists (select 1 from public.message_templates m where m.image_id = i.id and m.channel = 'email' and m.status = 'approved') $$;

revoke execute on function public.email_image_send_info(uuid), public.email_image_public_file(uuid) from public, anon, authenticated;
grant execute on function public.email_image_send_info(uuid), public.email_image_public_file(uuid) to service_role;

-- The worker's claim also says which picture an email carries.
drop function public.claim_emails(int);
create function public.claim_emails(p_limit int)
returns table (email_id uuid, attempts int, lead_id uuid, to_email text, subject text, body text, allowed boolean, image_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.lead_emails e set status = 'cancelled', locked_until = null, next_try_at = null, last_error = 'The lead can no longer be emailed'
  from public.leads l
  where l.id = e.lead_id and e.simulated = false and (e.status = 'queued' or (e.status = 'sending' and e.locked_until < now()))
    and (l.opted_out_at is not null or l.email_opted_out_at is not null or l.email is null or btrim(l.email) = '' or l.merged_into is not null or l.deleted_at is not null);
  return query
  with picked as (
    select e.id from public.lead_emails e
    where e.simulated = false and ((e.status = 'queued' and e.next_try_at <= now()) or (e.status = 'sending' and e.locked_until < now()))
    order by e.created_at, e.id limit p_limit for update skip locked
  ), upd as (
    update public.lead_emails e set status = 'sending', locked_until = now() + interval '5 minutes', attempts = e.attempts + 1
    from picked where e.id = picked.id returning e.*
  ), x as (
    select u.*, lower(btrim(l.email)) as addr, private.email_sending_open(u.business_id, l.email) as open_now
    from upd u join public.leads l on l.id = u.lead_id
  )
  select x.id, x.attempts, x.lead_id, x.addr, x.subject, x.body,
         x.open_now and private.emails_sent_today(x.business_id) + row_number() over (partition by x.business_id, x.open_now order by x.created_at, x.id) <= b.email_daily_cap,
         x.image_id
  from x join public.businesses b on b.id = x.business_id order by x.created_at, x.id;
end $$;
revoke execute on function public.claim_emails(int) from public, anon, authenticated;
grant execute on function public.claim_emails(int) to service_role;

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
      select t.id, t.subject, t.parts ->> 0 as body, t.image_id, i.name as image_name into v_t from public.message_templates t left join public.media_images i on i.id = t.image_id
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
        insert into public.lead_emails (business_id, lead_id, step_id, template_id, language, subject, body, simulated, status, next_try_at, image_id)
          values (s.business_id, s.lead_id, s.id, v_t.id, coalesce(nullif(s.language, ''), 'en'),
                  replace(replace(v_t.subject, '{first_name}', v_first), '{course}', v_course), replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course),
                  not v_real, case when v_real then 'queued' else 'simulated' end, case when v_real then v_now end, v_t.image_id);
        if v_real then
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test address' where id = s.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (s.business_id, s.lead_id, 'automation', 'Automation', format('Email, %s (Day %s), to a test address', s.label, s.day));
          update public.leads set last_activity_at = v_now where id = s.lead_id;
        else
          update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: this email would go out now, with ' || case when v_t.image_id is not null then 'the picture "' || coalesce(v_t.image_name, 'unnamed') || '" and ' else '' end || 'an unsubscribe link' where id = s.id;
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
