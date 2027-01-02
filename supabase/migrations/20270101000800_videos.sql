-- Videos, step 7a of 7 (nothing is sent by this step alone). A manager or an admin adds an MP4 video, someone else approves it (draft -> in review -> approved, like
-- the message library), and a WhatsApp library message can carry one approved video. A Timeline step whose message needs a video is skipped, with the reason, while
-- no approved video is ready: the message never goes out without it. Real sending still goes only through the existing WhatsApp gate (test numbers, switch, cap).
-- The file itself is kept in the database (media_video_files, never readable by a signed-in person directly); WhatsApp fetches it from a short-lived signed address
-- of the API. Limits: MP4 only, at most 16 MB a file (WhatsApp's own limit), 200 MB a business. A real business starts with no videos: nothing is pre-filled.
--
-- Rolling back: restore flow_tick and claim_messages from 20270101000600/20270101000700; alter table message_templates drop column video_id;
-- drop functions add_video, update_video, set_video_status, delete_video, link_message_video, video_preview, video_public_info, video_file; drop tables media_video_files, media_videos.

create table public.media_videos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  name text not null check (char_length(name) between 1 and 60),
  course_id uuid references public.courses on delete set null,   -- null: for every course (a label only; a message decides where a video is used)
  file_name text not null check (char_length(file_name) between 1 and 200),
  size_bytes int not null check (size_bytes between 1 and 16777216),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'retired')),
  version int not null default 1,
  is_sample boolean not null default false,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now(),
  approved_by uuid references public.profiles on delete set null,
  approved_at timestamptz
);
create index media_videos_business_idx on public.media_videos (business_id, status);
create index media_videos_course_idx on public.media_videos (course_id);
create index media_videos_created_by_idx on public.media_videos (created_by);
create index media_videos_updated_by_idx on public.media_videos (updated_by);
create index media_videos_approved_by_idx on public.media_videos (approved_by);
alter table public.media_videos enable row level security;
create policy media_videos_read on public.media_videos for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
revoke all on public.media_videos from public, anon, authenticated;
grant select on public.media_videos to authenticated;

-- The bytes. Nobody reads this table directly (not even the service role): only the functions below, which check who is asking.
create table public.media_video_files (
  video_id uuid primary key references public.media_videos on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  bytes bytea not null
);
create index media_video_files_business_idx on public.media_video_files (business_id);
alter table public.media_video_files enable row level security;
revoke all on public.media_video_files from public, anon, authenticated, service_role;

alter table public.message_templates add column video_id uuid references public.media_videos on delete restrict;   -- a linked video can never be deleted from under a message
create index message_templates_video_idx on public.message_templates (video_id) where video_id is not null;

create function private.video_actor() returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change a video' using errcode = '42501'; end if;
  return (select private.my_business_id());
end $$;

create function public.add_video(p_name text, p_course uuid, p_file_name text, p_bytes bytea) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); v_name text := btrim(coalesce(p_name, '')); v_file text := btrim(coalesce(p_file_name, '')); v_size int; v_row public.media_videos;
begin
  if char_length(v_name) not between 1 and 60 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give the video a name of 1 to 60 characters' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz) then raise exception 'Choose a course from the list, or all courses' using errcode = '22023'; end if;
  if p_bytes is null or octet_length(p_bytes) = 0 then raise exception 'Choose a video file' using errcode = '22023'; end if;
  v_size := octet_length(p_bytes);
  if v_size > 16777216 then raise exception 'The video is bigger than 16 MB, which is the most WhatsApp accepts. Make it smaller and try again' using errcode = '22023'; end if;
  if v_size < 16 or substring(p_bytes from 5 for 4) <> '\x66747970'::bytea then raise exception 'This does not look like an MP4 video. Export it as MP4 (H.264 video, AAC sound) and try again' using errcode = '22023'; end if;
  if (select coalesce(sum(size_bytes), 0) from public.media_videos where business_id = v_biz) + v_size > 209715200 then
    raise exception 'The video space (200 MB) is full. Remove a retired video first' using errcode = '22023'; end if;
  v_file := regexp_replace(regexp_replace(v_file, '[\x00-\x1f\x7f]', '', 'g'), '^.*[\\/]', '');
  if v_file = '' then v_file := 'video.mp4'; end if;
  v_file := left(v_file, 200);
  insert into public.media_videos (business_id, name, course_id, file_name, size_bytes, sha256, created_by, updated_by)
    values (v_biz, v_name, p_course, v_file, v_size, encode(sha256(p_bytes), 'hex'), auth.uid(), auth.uid()) returning * into v_row;
  insert into public.media_video_files (video_id, business_id, bytes) values (v_row.id, v_biz, p_bytes);
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a video', format('%s (%s KB)', v_name, (v_size + 1023) / 1024));
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

-- Name and course only (the file cannot be replaced: add a new video instead). An approved video goes back to draft, and so do the library messages that carry it.
create function public.update_video(p_id uuid, p_version int, p_name text, p_course uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); v_name text := btrim(coalesce(p_name, '')); v_row public.media_videos;
begin
  if char_length(v_name) not between 1 and 60 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give the video a name of 1 to 60 characters' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz) then raise exception 'Choose a course from the list, or all courses' using errcode = '22023'; end if;
  select * into v_row from public.media_videos where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Video not found' using errcode = '42501'; end if;
  if p_version is distinct from v_row.version then raise exception 'Someone else changed this video. Reload it and try again' using errcode = '40001'; end if;
  update public.media_videos set name = v_name, course_id = p_course, status = case when status = 'retired' then 'retired' else 'draft' end,
    approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now() where id = p_id returning * into v_row;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Edited a video', v_name);
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

create function public.set_video_status(p_id uuid, p_to text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); v_role text := (select private.my_role()); v_row public.media_videos;
begin
  if p_to is null or p_to not in ('draft', 'in_review', 'approved', 'retired') then raise exception 'Choose draft, in review, approved or retired' using errcode = '22023'; end if;
  select * into v_row from public.media_videos where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Video not found' using errcode = '42501'; end if;
  if not ((v_row.status = 'draft' and p_to in ('in_review', 'retired')) or (v_row.status = 'in_review' and p_to in ('approved', 'draft'))
          or (v_row.status = 'approved' and p_to = 'retired') or (v_row.status = 'retired' and p_to = 'draft')) then
    raise exception 'A % video cannot become %', replace(v_row.status, '_', ' '), replace(p_to, '_', ' ') using errcode = '22023';
  end if;
  if p_to = 'approved' and v_row.updated_by = auth.uid() and v_role <> 'admin' then raise exception 'Someone else must approve a video you added' using errcode = '42501'; end if;
  update public.media_videos set status = p_to, updated_at = now(),
    approved_by = case when p_to = 'approved' then auth.uid() when p_to = 'draft' then null else approved_by end,
    approved_at = case when p_to = 'approved' then now() when p_to = 'draft' then null else approved_at end
    where id = p_id returning * into v_row;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Moved a video to ' || replace(p_to, '_', ' '), v_row.name);
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

-- Only a retired video that no message uses can be removed; the file goes with it.
create function public.delete_video(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); v_row public.media_videos;
begin
  select * into v_row from public.media_videos where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Video not found' using errcode = '42501'; end if;
  if v_row.status <> 'retired' then raise exception 'Retire the video first, then remove it' using errcode = '22023'; end if;
  if exists (select 1 from public.message_templates t where t.video_id = p_id) then raise exception 'A message still carries this video. Take the video off the message first' using errcode = '22023'; end if;
  delete from public.media_videos where id = p_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Removed a video', v_row.name);
end $$;

-- Puts one video on a WhatsApp library message, or (null) takes it off. The message goes back to draft, because its content changed, and must be approved again
-- (and its Meta template link, which is tied to the message version, stops counting until it is linked again).
create function public.link_message_video(p_template uuid, p_video uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.video_actor(); t public.message_templates; v public.media_videos;
begin
  select * into t from public.message_templates where id = p_template and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if t.channel <> 'whatsapp' then raise exception 'Only a WhatsApp message can carry a video' using errcode = '22023'; end if;
  if p_video is not null then
    select * into v from public.media_videos where id = p_video and business_id = v_biz;
    if not found then raise exception 'Video not found' using errcode = '22023'; end if;
    if v.status = 'retired' then raise exception 'A retired video cannot be used' using errcode = '22023'; end if;
  end if;
  if t.video_id is not distinct from p_video then return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version); end if;
  update public.message_templates set video_id = p_video, status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
    where id = p_template returning * into t;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_video is null then 'Took a video off a message' else 'Put a video on a message' end,
            format('%s, %s, %s%s', t.stage, t.name, t.language, case when v.name is not null then ', ' || v.name else '' end));
  return jsonb_build_object('id', t.id, 'status', t.status, 'version', t.version);
end $$;

-- The file for a person's own preview (any active member of the business, any status, so a reviewer can watch it before approving).
create function public.video_preview(p_id uuid) returns bytea language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  return (select f.bytes from public.media_video_files f where f.video_id = p_id and f.business_id = v_biz);
end $$;

-- For the API, as the service role: is this video still approved (and how big), and its bytes. The public address WhatsApp fetches uses the second one.
create function public.video_public_info(p_id uuid) returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('status', v.status, 'size', v.size_bytes) from public.media_videos v where v.id = p_id $$;
create function public.video_file(p_id uuid) returns bytea language sql stable security definer set search_path = '' as $$
  select f.bytes from public.media_video_files f join public.media_videos v on v.id = f.video_id where f.video_id = p_id and v.status = 'approved' $$;

revoke execute on function private.video_actor() from public, anon, authenticated;
revoke execute on function public.add_video(text, uuid, text, bytea), public.update_video(uuid, int, text, uuid), public.set_video_status(uuid, text), public.delete_video(uuid),
  public.link_message_video(uuid, uuid), public.video_preview(uuid), public.video_public_info(uuid), public.video_file(uuid) from public, anon, authenticated;
grant execute on function public.add_video(text, uuid, text, bytea), public.update_video(uuid, int, text, uuid), public.set_video_status(uuid, text), public.delete_video(uuid),
  public.link_message_video(uuid, uuid), public.video_preview(uuid) to authenticated;
grant execute on function public.video_public_info(uuid), public.video_file(uuid) to service_role;

-- ── Messages to send: a message that carries a video says which one (meta.wa_video), so the worker can attach it ──
drop function public.claim_messages(int);
create function public.claim_messages(p_limit int)
returns table (message_id uuid, attempts int, lead_id uuid, phone text, body text, allowed boolean, template_name text, template_lang text, template_params jsonb, template_video uuid)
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
         x.meta ->> 'wa_template', x.meta ->> 'wa_lang', x.meta -> 'wa_params', nullif(x.meta ->> 'wa_video', '')::uuid
  from x join public.businesses b on b.id = x.business_id order by x.at, x.id;
end $$;
revoke execute on function public.claim_messages(int) from public, anon, authenticated;
grant execute on function public.claim_messages(int) to service_role;

-- ── Timeline WhatsApp steps: a message that carries a video needs an approved one, or the step is skipped ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text; v_real boolean;
  v_has_video boolean; v_vid_id uuid; v_vid_name text; v_vid_ok boolean;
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
    v_has_video := false; v_vid_id := null; v_vid_name := null; v_vid_ok := false;
    if s.channel = 'whatsapp' then
      select t.video_id is not null, t.video_id, v.name, coalesce(v.status = 'approved', false) into v_has_video, v_vid_id, v_vid_name, v_vid_ok
        from public.message_templates t left join public.media_videos v on v.id = t.video_id
        where t.business_id = s.business_id and t.channel = 'whatsapp' and t.status = 'approved' and t.stage = s.stage and lower(t.name) = lower(s.label)
          and t.language = coalesce(nullif(s.language, ''), 'en') and (t.course_id is null or t.course_id = s.course_id)
        order by (t.course_id is not null) desc, t.approved_at desc nulls last, t.id limit 1;
      v_has_video := coalesce(v_has_video, false); v_vid_ok := coalesce(v_vid_ok, false);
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
    elsif s.channel = 'whatsapp' and private.sending_open(s.business_id, s.phone_e164) then
      -- Real sending, only to a number on the admin's test list, and only with an APPROVED library message that is linked to a template Meta approved
      -- (same stage, same name as the step, the lead's language, for this course or for every course). Without one, the step is simulated as before.
      select t.id, t.parts ->> 0 as body, k.provider_name into v_t from public.message_templates t
        join public.whatsapp_template_links k on k.template_id = t.id and k.provider_status = 'approved' and k.template_version = t.version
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
                  || case when v_has_video then jsonb_build_object('wa_video', v_vid_id) else '{}'::jsonb end, v_now);
        update public.leads set last_activity_at = v_now where id = s.lead_id;
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test number' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation', format('WhatsApp, %s (Day %s), to a test number', s.label, s.day));
      end if;
      v_done := v_done + 1;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message' || case when v_has_video then ' with the video "' || v_vid_name || '"' else '' end || ' would go out now' when 'ai_call' then 'Simulated: an AI call would be queued now'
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
