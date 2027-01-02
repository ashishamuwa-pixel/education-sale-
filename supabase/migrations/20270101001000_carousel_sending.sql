-- Carousels, step 7b part 2 of 2: a carousel message can now really go out, but only through the same gate as every other real WhatsApp message (the server in live mode,
-- the admin's Sending switch on, the number on the test list, the daily cap, the lead not opted out) AND only when the message is linked to a Meta template that Meta approved
-- FOR THIS VERSION of the carousel. Changing the carousel (its cards, pictures or words) sends it back to draft and makes the link out of date: the Timeline step stays
-- simulated, with the reason, until the carousel is approved again and its template is linked again. The pictures reach WhatsApp through short-lived signed addresses that
-- serve a picture only while an approved carousel uses it. An admin can also send one test carousel to a listed number (audited by label, counted against the daily cap).
-- Nothing is sent by this migration.
--
-- Rolling back: restore flow_tick, claim_messages, sending_overview and set_whatsapp_template_link from 20270101000900 and earlier;
-- drop functions image_public_file, carousel_send_info, sending_test_carousel_target; alter table whatsapp_template_links drop column carousel_id, drop column carousel_version.

alter table public.whatsapp_template_links add column carousel_id uuid references public.media_carousels on delete set null;
alter table public.whatsapp_template_links add column carousel_version int;
alter table public.whatsapp_template_links add constraint whatsapp_template_links_carousel_pair check ((carousel_id is null) = (carousel_version is null));
create index whatsapp_template_links_carousel_idx on public.whatsapp_template_links (carousel_id) where carousel_id is not null;

-- Linking now records which carousel (and which version of it) the Meta template was made for. The carousel must be approved.
create or replace function public.set_whatsapp_template_link(p_template uuid, p_name text, p_status text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); t public.message_templates; k public.media_carousels; v_name text := btrim(coalesce(p_name, ''));
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can link templates' using errcode = '42501'; end if;
  select * into t from public.message_templates where id = p_template and business_id = v_biz and channel = 'whatsapp';
  if t.id is null then raise exception 'Message not found' using errcode = '42501'; end if;
  if v_name = '' then
    delete from public.whatsapp_template_links where template_id = t.id;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Removed a WhatsApp template link', t.name);
    return;
  end if;
  if t.status <> 'approved' then raise exception 'Only an approved message can be linked' using errcode = '22023'; end if;
  if v_name !~ '^[a-z0-9_]{1,100}$' then raise exception 'A template name uses only small letters, numbers and underscores' using errcode = '22023'; end if;
  if p_status is null or p_status not in ('pending', 'approved', 'rejected') then raise exception 'Choose pending, approved or rejected' using errcode = '22023'; end if;
  if t.carousel_id is not null then
    select * into k from public.media_carousels where id = t.carousel_id and business_id = v_biz;
    if k.id is null or k.status <> 'approved' then raise exception 'Approve the carousel on this message first, then link its template' using errcode = '22023'; end if;
  end if;
  insert into public.whatsapp_template_links (template_id, business_id, provider_name, provider_status, template_version, carousel_id, carousel_version, updated_by)
  values (t.id, v_biz, v_name, p_status, t.version, k.id, k.version, auth.uid())
  on conflict (template_id) do update set provider_name = excluded.provider_name, provider_status = excluded.provider_status, template_version = excluded.template_version,
    carousel_id = excluded.carousel_id, carousel_version = excluded.carousel_version, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Linked a WhatsApp template (' || p_status || ')', t.name);
end $$;

-- The Sending screen: each approved WhatsApp message, its link, and for a message that carries a carousel what the Meta template has to match (words, cards, buttons, picture shape).
create or replace function public.sending_overview() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); b public.businesses;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see the sending settings' using errcode = '42501'; end if;
  select * into b from public.businesses where id = v_biz;
  return jsonb_build_object(
    'enabled', b.sending_enabled_at is not null, 'enabledAt', b.sending_enabled_at, 'dailyCap', b.sending_daily_cap, 'sentToday', private.sent_today(v_biz),
    'email', jsonb_build_object('enabled', b.email_sending_enabled_at is not null, 'enabledAt', b.email_sending_enabled_at, 'dailyCap', b.email_daily_cap, 'sentToday', private.emails_sent_today(v_biz)),
    'recipients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'channel', r.channel,
                                   'masked', case when r.channel = 'email' then private.mask_email(r.value_norm) else private.mask_phone(r.value_norm) end, 'label', r.label, 'createdAt', r.created_at) order by r.created_at)
                            from public.test_recipients r where r.business_id = v_biz), '[]'::jsonb),
    'templates', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'stage', t.stage, 'language', t.language, 'course', co.name, 'version', t.version,
                              'linkName', k.provider_name, 'linkStatus', k.provider_status,
                              'linkValid', (k.template_version = t.version and t.status = 'approved' and (t.carousel_id is null or (mc.status = 'approved' and k.carousel_id = t.carousel_id and k.carousel_version = mc.version))),
                              'intro', t.parts ->> 0,
                              'carousel', case when t.carousel_id is null then null else jsonb_build_object('id', mc.id, 'name', mc.name, 'status', mc.status, 'version', mc.version, 'linkedVersion', k.carousel_version,
                                'cards', (select coalesce(jsonb_agg(jsonb_build_object('text', cc.body, 'buttons', to_jsonb(array_remove(array[cc.button_1, cc.button_2], null))) order by cc.position), '[]'::jsonb)
                                          from public.media_carousel_cards cc where cc.carousel_id = mc.id),
                                'width', (select i.width from public.media_carousel_cards cc join public.media_images i on i.id = cc.image_id where cc.carousel_id = mc.id order by cc.position limit 1),
                                'height', (select i.height from public.media_carousel_cards cc join public.media_images i on i.id = cc.image_id where cc.carousel_id = mc.id order by cc.position limit 1)) end)
                            order by t.stage, t.name, t.language)
                           from public.message_templates t left join public.courses co on co.id = t.course_id left join public.whatsapp_template_links k on k.template_id = t.id
                           left join public.media_carousels mc on mc.id = t.carousel_id
                           where t.business_id = v_biz and t.channel = 'whatsapp' and t.status = 'approved'), '[]'::jsonb));
end $$;

-- A picture for WhatsApp to fetch: only while an approved carousel uses it. Service role only (the API checks the signed address first).
create function public.image_public_file(p_id uuid) returns table (mime text, bytes bytea) language sql stable security definer set search_path = '' as $$
  select i.mime, f.bytes from public.media_images i join public.media_image_files f on f.image_id = i.id
  where i.id = p_id and exists (select 1 from public.media_carousel_cards cc join public.media_carousels k on k.id = cc.carousel_id where cc.image_id = i.id and k.status = 'approved') $$;

-- What the worker needs to build a carousel message: null unless the carousel exists; it also says whether it is still approved and which version it is.
create function public.carousel_send_info(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select (select jsonb_build_object('status', k.status, 'version', k.version,
            'cards', (select coalesce(jsonb_agg(jsonb_build_object('imageId', cc.image_id, 'buttons', to_jsonb(array_remove(array[cc.button_1, cc.button_2], null))) order by cc.position), '[]'::jsonb)
                      from public.media_carousel_cards cc where cc.carousel_id = k.id))
          from public.media_carousels k where k.id = p_id) $$;

-- "Send a test carousel": which number, which Meta template. Admin only, only while sending is on, only for a message whose template is linked for the current carousel,
-- counted against the daily cap together with the plain test message. The audit line names the label, never the number.
create function public.sending_test_carousel_target(p_template uuid, p_recipient uuid) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients; t public.message_templates; k public.media_carousels; l public.whatsapp_template_links;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can send a test carousel' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses where id = v_biz and sending_enabled_at is not null) then raise exception 'Switch sending on first' using errcode = '22023'; end if;
  select * into t from public.message_templates where id = p_template and business_id = v_biz and channel = 'whatsapp';
  if t.id is null then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.carousel_id is null then raise exception 'This message does not carry a carousel' using errcode = '22023'; end if;
  select * into k from public.media_carousels where id = t.carousel_id and business_id = v_biz;
  select * into l from public.whatsapp_template_links where template_id = t.id;
  if t.status <> 'approved' or k.status <> 'approved' then raise exception 'The message and its carousel must both be approved' using errcode = '22023'; end if;
  if l.template_id is null or l.provider_status <> 'approved' or l.template_version <> t.version or l.carousel_id is distinct from t.carousel_id or l.carousel_version is distinct from k.version then
    raise exception 'Link the Meta template for the current carousel first (it says "Approved" at Meta)' using errcode = '22023'; end if;
  select * into r from public.test_recipients where id = p_recipient and business_id = v_biz and channel = 'whatsapp';
  if r.id is null then raise exception 'Test number not found' using errcode = '42501'; end if;
  if private.sent_today(v_biz) + (select count(*)::int from public.audit_events a where a.business_id = v_biz and a.action in ('Sent a WhatsApp test message', 'Sent a WhatsApp test carousel') and a.at >= now() - interval '1 day')
     >= (select sending_daily_cap from public.businesses where id = v_biz) then raise exception 'The daily cap is used up' using errcode = '54000'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Sent a WhatsApp test carousel', r.label || ', ' || k.name);
  return jsonb_build_object('phone', r.value_norm, 'template', l.provider_name, 'lang', t.language, 'carousel', k.id, 'version', k.version);
end $$;

revoke execute on function public.image_public_file(uuid), public.carousel_send_info(uuid), public.sending_test_carousel_target(uuid, uuid) from public, anon, authenticated;
grant execute on function public.image_public_file(uuid), public.carousel_send_info(uuid) to service_role;
grant execute on function public.sending_test_carousel_target(uuid, uuid) to authenticated;

-- The worker's claim now also says which carousel (and version) a message carries.
drop function public.claim_messages(int);
create function public.claim_messages(p_limit int)
returns table (message_id uuid, attempts int, lead_id uuid, phone text, body text, allowed boolean, template_name text, template_lang text, template_params jsonb, template_video uuid, template_carousel uuid, template_carousel_version int)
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
  ), x as (
    select u.*, l.phone_e164, private.sending_open(u.business_id, l.phone_e164) as open_now
    from upd u join public.leads l on l.id = u.lead_id
  )
  select x.id, x.attempts, x.lead_id, x.phone_e164, x.body,
         x.open_now and private.sent_today(x.business_id) + row_number() over (partition by x.business_id, x.open_now order by x.at, x.id) <= b.sending_daily_cap,
         x.meta ->> 'wa_template', x.meta ->> 'wa_lang', x.meta -> 'wa_params', nullif(x.meta ->> 'wa_video', '')::uuid,
         nullif(x.meta ->> 'wa_carousel', '')::uuid, nullif(x.meta ->> 'wa_carousel_version', '')::int
  from x join public.businesses b on b.id = x.business_id order by x.at, x.id;
end $$;
revoke execute on function public.claim_messages(int) from public, anon, authenticated;
grant execute on function public.claim_messages(int) to service_role;

-- ── Timeline WhatsApp steps: a carousel message is real only with a current approved Meta template; otherwise it stays simulated, with the reason ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text; v_real boolean;
  v_has_video boolean; v_vid_id uuid; v_vid_name text; v_vid_ok boolean;
  v_has_car boolean; v_car_name text; v_car_ok boolean; v_car_n int; v_car_link_ok boolean;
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
    v_has_video := false; v_vid_id := null; v_vid_name := null; v_vid_ok := false; v_has_car := false; v_car_name := null; v_car_ok := false; v_car_n := 0; v_car_link_ok := false;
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
    elsif s.channel in ('whatsapp', 'ai_call') and not s.demo_speed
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
      select t.id, t.parts ->> 0 as body, k.provider_name, t.carousel_id, k.carousel_version as carousel_ver into v_t from public.message_templates t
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
                  || case when v_has_video and v_t.carousel_id is null then jsonb_build_object('wa_video', v_vid_id) else '{}'::jsonb end
                  || case when v_t.carousel_id is not null then jsonb_build_object('wa_carousel', v_t.carousel_id, 'wa_carousel_version', v_t.carousel_ver) else '{}'::jsonb end, v_now);
        update public.leads set last_activity_at = v_now where id = s.lead_id;
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test number' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation', format('WhatsApp, %s (Day %s), to a test number', s.label, s.day));
      end if;
      v_done := v_done + 1;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message' || case when v_has_video then ' with the video "' || v_vid_name || '"' when v_has_car then ' with the carousel "' || v_car_name || '" (' || v_car_n || ' cards)' else '' end || ' would go out now'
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
