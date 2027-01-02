-- Campaigns, part 1 (simulated only): a one-off message to a group of leads, chosen by a manager or an admin, started by an admin.
--   * A campaign uses ONE approved library message (WhatsApp, email or RCS) and an AUDIENCE: existing leads chosen by filters (stage, course, language, where they came from,
--     the dates they came in) or matched from an uploaded list of phone numbers and email addresses. An upload never creates a lead.
--   * The audience is frozen when the campaign is saved: each lead becomes a row that is either waiting or "left out" with a plain reason (asked not to be contacted, unsubscribed,
--     a person took over, booked/admitted/lost, no email address, another language or course than the message, or already got a message on this channel in the last 24 hours).
--   * Only an admin starts it (now or at a chosen time) and chooses the pace per hour. Messages are only "sent" inside the calling hours (unless the demo speed is on).
--     Before each one the lead is checked again: opted out, taken over, booked/admitted/lost, merged or deleted leads are dropped with the reason.
--   * If the message is edited or stops being approved after the start (or a video/carousel on it is not approved), the campaign pauses itself with the reason; an admin resumes it
--     once the message is approved again (the new approved wording is then used).
--   * NOTHING is sent. Each "send" is a note on the lead's timeline ("Simulated: ..."). Real sending through the existing gates to test numbers and addresses is a later part.
-- Limits: 5,000 leads in one audience, 1 to 1,000 an hour.
--
-- Rolling back: drop functions campaign_preview, create_campaign, start_campaign, pause_campaign, resume_campaign, cancel_campaign, campaign_tick and the private.campaign_* helpers;
-- drop tables campaign_recipients and campaigns; drop index leads_business_email_lower_idx.

create index leads_business_email_lower_idx on public.leads (business_id, lower(btrim(email))) where email is not null;

create table public.campaigns (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  name text not null check (char_length(name) between 1 and 60 and name !~ '[[:cntrl:]]'),
  channel text not null check (channel in ('whatsapp', 'email', 'rcs')),
  template_id uuid not null references public.message_templates on delete restrict,
  template_version int not null,
  audience_kind text not null check (audience_kind in ('filters', 'upload')),
  audience jsonb not null default '{}'::jsonb,   -- the filters, or for an upload the number of entries and how many matched no lead (never the entries themselves)
  status text not null default 'draft' check (status in ('draft', 'running', 'paused', 'done', 'cancelled')),
  paused_reason text,
  pace_per_hour int not null default 50 check (pace_per_hour between 1 and 1000),
  start_at timestamptz,
  started_at timestamptz,
  started_by uuid references public.profiles on delete set null,
  finished_at timestamptz,
  is_sample boolean not null default false,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index campaigns_business_idx on public.campaigns (business_id, created_at desc);
create index campaigns_running_idx on public.campaigns (status) where status = 'running';
create index campaigns_template_idx on public.campaigns (template_id);

create table public.campaign_recipients (
  id bigint generated always as identity primary key,
  campaign_id uuid not null references public.campaigns on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  status text not null default 'waiting' check (status in ('waiting', 'done', 'left_out', 'cancelled')),
  note text,
  done_at timestamptz,
  created_at timestamptz not null default now(),
  unique (campaign_id, lead_id),
  check (status <> 'done' or done_at is not null)
);
create index campaign_recipients_campaign_idx on public.campaign_recipients (campaign_id, status, id);
create index campaign_recipients_lead_idx on public.campaign_recipients (lead_id, done_at) where status = 'done';
create index campaign_recipients_business_idx on public.campaign_recipients (business_id);

alter table public.campaigns enable row level security;
alter table public.campaign_recipients enable row level security;
create policy campaigns_read on public.campaigns for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
-- A lead's row is visible to whoever may see the lead (the leads policy decides: a counsellor's counts cover their own leads).
create policy campaign_recipients_read on public.campaign_recipients for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()) and exists (select 1 from public.leads l where l.id = lead_id));
revoke all on public.campaigns, public.campaign_recipients from public, anon, authenticated;
grant select on public.campaigns, public.campaign_recipients to authenticated;

-- ── helpers (only the server's own functions call these) ──
create function private.campaign_actor(p_admin_only boolean default false) returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_admin_only then
    if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can do this' using errcode = '42501'; end if;
  elsif (select private.my_role()) not in ('admin', 'manager') then
    raise exception 'Only a manager or an admin can manage campaigns' using errcode = '42501';
  end if;
  return (select private.my_business_id());
end $$;

-- Why a message cannot go out because of what it carries (null: nothing in the way).
create function private.campaign_attachment_problem(t public.message_templates) returns text language sql stable security definer set search_path = '' as $$
  select case
    when t.video_id is not null and not exists (select 1 from public.media_videos v where v.id = t.video_id and v.status = 'approved') then 'The video on this message is not approved'
    when t.carousel_id is not null and not exists (select 1 from public.media_carousels k where k.id = t.carousel_id and k.status = 'approved') then 'The carousel on this message is not approved'
  end $$;

create function private.campaign_message(p_biz uuid, p_template uuid, p_channel text) returns public.message_templates
language plpgsql stable security definer set search_path = '' as $$
declare t public.message_templates;
begin
  if p_channel is null or p_channel not in ('whatsapp', 'email', 'rcs') then raise exception 'Choose WhatsApp, email or RCS' using errcode = '22023'; end if;
  select * into t from public.message_templates where id = p_template and business_id = p_biz;
  if not found or t.channel <> p_channel then raise exception 'Choose an approved message for this channel' using errcode = '22023'; end if;
  if t.status <> 'approved' then raise exception 'Only an approved message can be used in a campaign' using errcode = '22023'; end if;
  if private.campaign_attachment_problem(t) is not null then raise exception '%', private.campaign_attachment_problem(t) using errcode = '22023'; end if;
  return t;
end $$;

-- The audience filters, checked. Anything not listed here is refused.
create function private.campaign_clean_filters(p_filters jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare k text; v jsonb; e jsonb; x text; d date;
begin
  if p_filters is null then return '{}'::jsonb; end if;
  if jsonb_typeof(p_filters) <> 'object' then raise exception 'Send the audience filters as an object' using errcode = '22023'; end if;
  for k, v in select * from jsonb_each(p_filters) loop
    if k not in ('stages', 'courses', 'languages', 'sources', 'createdFrom', 'createdTo') then raise exception 'Unknown audience filter: %', left(k, 30) using errcode = '22023'; end if;
    if k in ('stages', 'courses', 'languages', 'sources') then
      if jsonb_typeof(v) <> 'array' or jsonb_array_length(v) > 50 then raise exception 'Each audience filter must be a short list' using errcode = '22023'; end if;
      for e in select * from jsonb_array_elements(v) loop
        if jsonb_typeof(e) <> 'string' then raise exception 'Each audience filter must be a list of words' using errcode = '22023'; end if;
        x := e #>> '{}';
        if k = 'stages' and x not in ('new_lead', 'ai_calling', 'qualified', 'nurture') then raise exception 'A campaign can only go to New lead, AI calling, Qualified or Nurture leads' using errcode = '22023'; end if;
        if k = 'languages' and x not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi or Marathi' using errcode = '22023'; end if;
        if k = 'sources' and x not in ('meta_lead_ads', 'website_form', 'whatsapp_click_to_chat', 'google_business_profile', 'csv_import', 'manual') then raise exception 'Unknown lead source' using errcode = '22023'; end if;
        if k = 'courses' and x !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then raise exception 'Unknown course' using errcode = '22023'; end if;
      end loop;
    else
      if jsonb_typeof(v) <> 'string' or (v #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'Dates must look like 2027-01-31' using errcode = '22023'; end if;
      begin d := (v #>> '{}')::date; exception when others then raise exception 'Dates must look like 2027-01-31' using errcode = '22023'; end;
    end if;
  end loop;
  return (select coalesce(jsonb_object_agg(k2, v2), '{}'::jsonb) from jsonb_each(p_filters) as f(k2, v2) where not (jsonb_typeof(v2) = 'array' and jsonb_array_length(v2) = 0));
end $$;

-- The uploaded list (phone numbers or email addresses), checked and trimmed.
create function private.campaign_clean_upload(p_upload jsonb) returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_out jsonb;
begin
  if p_upload is null or jsonb_typeof(p_upload) <> 'array' then raise exception 'Send the list as an array of phone numbers or email addresses' using errcode = '22023'; end if;
  if jsonb_array_length(p_upload) > 5000 then raise exception 'A list can hold at most 5,000 entries' using errcode = '22023'; end if;
  if exists (select 1 from jsonb_array_elements(p_upload) e where jsonb_typeof(e) <> 'string' or char_length(e #>> '{}') > 120) then
    raise exception 'Each entry must be a phone number or an email address' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x order by x), '[]'::jsonb) into v_out from (select distinct btrim(e #>> '{}') as x from jsonb_array_elements(p_upload) e where btrim(e #>> '{}') <> '') s;
  if jsonb_array_length(v_out) = 0 then raise exception 'The list is empty' using errcode = '22023'; end if;
  return v_out;
end $$;

-- The leads an audience points at (before any "left out" rule). Merged and deleted leads are never in it.
create function private.campaign_candidates(p_biz uuid, p_kind text, p_filters jsonb, p_upload jsonb) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select l.id from public.leads l
  where l.business_id = p_biz and l.merged_into is null and l.deleted_at is null
    and case when p_kind = 'upload' then
      (l.phone_e164 in (select private.normalize_phone(x) from jsonb_array_elements_text(p_upload) x where private.normalize_phone(x) is not null)
       or lower(btrim(l.email)) in (select lower(btrim(x)) from jsonb_array_elements_text(p_upload) x where position('@' in x) > 1))
    else
      (not (p_filters ? 'stages') or l.stage in (select jsonb_array_elements_text(p_filters -> 'stages')))
      and (not (p_filters ? 'courses') or l.course_id::text in (select jsonb_array_elements_text(p_filters -> 'courses')))
      and (not (p_filters ? 'languages') or coalesce(l.language, 'en') in (select jsonb_array_elements_text(p_filters -> 'languages')))
      and (not (p_filters ? 'sources') or l.source in (select jsonb_array_elements_text(p_filters -> 'sources')))
      and (not (p_filters ? 'createdFrom') or l.created_at >= ((p_filters ->> 'createdFrom')::date)::timestamp at time zone 'Asia/Kolkata')
      and (not (p_filters ? 'createdTo') or l.created_at < (((p_filters ->> 'createdTo')::date + 1)::timestamp at time zone 'Asia/Kolkata'))
    end $$;

-- Why a lead must not get a campaign message right now (null: fine). Used again just before each one is "sent".
create function private.campaign_stop_reason(l public.leads, p_channel text) returns text language sql immutable set search_path = '' as $$
  select case
    when l.merged_into is not null or l.deleted_at is not null then 'The lead was merged or deleted'
    when l.opted_out_at is not null then 'The lead asked not to be contacted'
    when p_channel = 'email' and l.email_opted_out_at is not null then 'The lead unsubscribed from email'
    when l.taken_over_by is not null then 'A person took over'
    when l.stage in ('counselling_booked', 'admitted', 'lost') then 'The lead is booked, admitted or lost'
    when p_channel = 'email' and (l.email is null or btrim(l.email) = '') then 'No email address on this lead'
  end $$;

create function private.campaign_recent_contact(p_lead uuid, p_channel text) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.lead_flow_steps s where s.lead_id = p_lead and s.channel = p_channel and s.status = 'done' and s.done_at > now() - interval '24 hours')
      or exists (select 1 from public.campaign_recipients r join public.campaigns c on c.id = r.campaign_id
                 where r.lead_id = p_lead and c.channel = p_channel and r.status = 'done' and r.done_at > now() - interval '24 hours') $$;

create function private.campaign_leave_reason(l public.leads, p_channel text, p_language text, p_course uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(private.campaign_stop_reason(l, p_channel),
    case when coalesce(l.language, 'en') <> p_language then 'The lead''s language is different from this message'
         when p_course is not null and l.course_id is distinct from p_course then 'The lead asked about a different course'
         when private.campaign_recent_contact(l.id, p_channel) then 'The lead already got a message on this channel in the last 24 hours'
    end) $$;

create function private.campaign_audience(p_biz uuid, p_channel text, p_t public.message_templates, p_kind text, p_filters jsonb, p_upload jsonb)
returns table (lead_id uuid, reason text) language plpgsql stable security definer set search_path = '' as $$
declare n int;
begin
  select count(*) into n from private.campaign_candidates(p_biz, p_kind, p_filters, p_upload);
  if n > 5000 then raise exception 'This audience has % leads. A campaign can hold at most 5,000: narrow it down', n using errcode = '22023'; end if;
  return query select l.id, private.campaign_leave_reason(l, p_channel, p_t.language, p_t.course_id)
    from public.leads l where l.id in (select private.campaign_candidates(p_biz, p_kind, p_filters, p_upload));
end $$;

-- ── what a manager or an admin sees before saving: counts only, never a name or a number ──
create function public.campaign_preview(p_channel text, p_template uuid, p_kind text, p_filters jsonb, p_upload jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := private.campaign_actor(false); t public.message_templates; f jsonb := '{}'::jsonb; u jsonb := '[]'::jsonb;
  v_total int; v_send int; v_left jsonb; v_up jsonb := null; v_matched int;
begin
  t := private.campaign_message(v_biz, p_template, p_channel);
  if p_kind is null or p_kind not in ('filters', 'upload') then raise exception 'Choose filters or an uploaded list' using errcode = '22023'; end if;
  if p_kind = 'filters' then f := private.campaign_clean_filters(p_filters); else u := private.campaign_clean_upload(p_upload); end if;
  with a as materialized (select * from private.campaign_audience(v_biz, p_channel, t, p_kind, f, u)),
       r as (select reason, count(*) as c from a where reason is not null group by reason)
  select (select count(*) from a), (select count(*) from a where reason is null),
         coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'count', c) order by c desc, reason) from r), '[]'::jsonb)
    into v_total, v_send, v_left;
  if p_kind = 'upload' then
    select count(*) into v_matched from jsonb_array_elements_text(u) x
      where exists (select 1 from public.leads l where l.business_id = v_biz and l.merged_into is null and l.deleted_at is null
                      and ((private.normalize_phone(x) is not null and l.phone_e164 = private.normalize_phone(x)) or (position('@' in x) > 1 and lower(btrim(l.email)) = lower(btrim(x)))));
    v_up := jsonb_build_object('entries', jsonb_array_length(u), 'unmatched', jsonb_array_length(u) - v_matched);
  end if;
  return jsonb_build_object('total', v_total, 'willSend', v_send, 'leftOut', v_left, 'upload', v_up,
                            'message', jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'version', t.version, 'courseId', t.course_id));
end $$;

create function public.create_campaign(p_name text, p_channel text, p_template uuid, p_kind text, p_filters jsonb, p_upload jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := private.campaign_actor(false); t public.message_templates; f jsonb := '{}'::jsonb; u jsonb := '[]'::jsonb; v_name text := btrim(coalesce(p_name, ''));
  c public.campaigns; v_send int; v_aud jsonb; v_matched int;
begin
  if char_length(v_name) not between 1 and 60 or v_name ~ '[[:cntrl:]]' then raise exception 'Give the campaign a name of 1 to 60 characters' using errcode = '22023'; end if;
  t := private.campaign_message(v_biz, p_template, p_channel);
  if p_kind is null or p_kind not in ('filters', 'upload') then raise exception 'Choose filters or an uploaded list' using errcode = '22023'; end if;
  if p_kind = 'filters' then f := private.campaign_clean_filters(p_filters); v_aud := f;
  else
    u := private.campaign_clean_upload(p_upload);
    select count(*) into v_matched from jsonb_array_elements_text(u) x
      where exists (select 1 from public.leads l where l.business_id = v_biz and l.merged_into is null and l.deleted_at is null
                      and ((private.normalize_phone(x) is not null and l.phone_e164 = private.normalize_phone(x)) or (position('@' in x) > 1 and lower(btrim(l.email)) = lower(btrim(x)))));
    v_aud := jsonb_build_object('entries', jsonb_array_length(u), 'unmatched', jsonb_array_length(u) - v_matched);
  end if;
  insert into public.campaigns (business_id, name, channel, template_id, template_version, audience_kind, audience, created_by)
    values (v_biz, v_name, p_channel, t.id, t.version, p_kind, v_aud, auth.uid()) returning * into c;
  insert into public.campaign_recipients (campaign_id, business_id, lead_id, status, note)
    select c.id, v_biz, a.lead_id, case when a.reason is null then 'waiting' else 'left_out' end, a.reason from private.campaign_audience(v_biz, p_channel, t, p_kind, f, u) a;
  select count(*) into v_send from public.campaign_recipients where campaign_id = c.id and status = 'waiting';
  if v_send = 0 then raise exception 'No lead can be messaged with this audience' using errcode = '22023'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Created a campaign', format('%s, %s, %s leads', v_name, p_channel, v_send));
  return jsonb_build_object('id', c.id, 'willSend', v_send);
end $$;

create function public.start_campaign(p_id uuid, p_start_at timestamptz, p_pace int) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.campaign_actor(true); c public.campaigns; t public.message_templates; v_prob text; v_wait int;
begin
  select * into c from public.campaigns where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Campaign not found' using errcode = '42501'; end if;
  if c.status <> 'draft' then raise exception 'Only a campaign that has not started can be started' using errcode = '22023'; end if;
  if p_pace is null or p_pace not between 1 and 1000 then raise exception 'Choose a pace from 1 to 1,000 messages an hour' using errcode = '22023'; end if;
  if p_start_at is not null and (p_start_at < now() - interval '1 minute' or p_start_at > now() + interval '60 days') then raise exception 'Choose a start time within the next 60 days' using errcode = '22023'; end if;
  select * into t from public.message_templates where id = c.template_id;
  v_prob := case when t.status <> 'approved' then 'The message is no longer approved' when t.version <> c.template_version then 'The message was changed after this campaign was saved' else private.campaign_attachment_problem(t) end;
  if v_prob is not null then raise exception '%', v_prob using errcode = '22023'; end if;
  select count(*) into v_wait from public.campaign_recipients where campaign_id = c.id and status = 'waiting';
  if v_wait = 0 then raise exception 'No lead is waiting in this campaign' using errcode = '22023'; end if;
  update public.campaigns set status = 'running', pace_per_hour = p_pace, start_at = coalesce(p_start_at, now()), started_at = now(), started_by = auth.uid(), updated_at = now() where id = c.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Started a campaign', format('%s, %s, %s leads, %s an hour', c.name, c.channel, v_wait, p_pace));
  return jsonb_build_object('id', c.id, 'status', 'running', 'waiting', v_wait);
end $$;

create function public.pause_campaign(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.campaign_actor(false); c public.campaigns;
begin
  select * into c from public.campaigns where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Campaign not found' using errcode = '42501'; end if;
  if c.status <> 'running' then raise exception 'Only a running campaign can be paused' using errcode = '22023'; end if;
  update public.campaigns set status = 'paused', paused_reason = 'Paused by a person', updated_at = now() where id = c.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Paused a campaign', c.name);
  return jsonb_build_object('id', c.id, 'status', 'paused');
end $$;

-- Resume: the message must be approved now; the campaign then uses the current approved wording.
create function public.resume_campaign(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.campaign_actor(true); c public.campaigns; t public.message_templates; v_prob text;
begin
  select * into c from public.campaigns where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Campaign not found' using errcode = '42501'; end if;
  if c.status <> 'paused' then raise exception 'Only a paused campaign can be resumed' using errcode = '22023'; end if;
  select * into t from public.message_templates where id = c.template_id;
  v_prob := case when t.status <> 'approved' then 'The message is not approved: approve it again before resuming' else private.campaign_attachment_problem(t) end;
  if v_prob is not null then raise exception '%', v_prob using errcode = '22023'; end if;
  update public.campaigns set status = 'running', paused_reason = null, template_version = t.version, updated_at = now() where id = c.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Resumed a campaign', c.name);
  return jsonb_build_object('id', c.id, 'status', 'running');
end $$;

create function public.cancel_campaign(p_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.campaign_actor(false); c public.campaigns; n int;
begin
  select * into c from public.campaigns where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Campaign not found' using errcode = '42501'; end if;
  if c.status not in ('draft', 'running', 'paused') then raise exception 'This campaign has already finished' using errcode = '22023'; end if;
  update public.campaign_recipients set status = 'cancelled', note = 'The campaign was cancelled' where campaign_id = c.id and status = 'waiting';
  get diagnostics n = row_count;
  update public.campaigns set status = 'cancelled', finished_at = now(), updated_at = now() where id = c.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Cancelled a campaign', format('%s, %s leads not messaged', c.name, n));
  return jsonb_build_object('id', c.id, 'status', 'cancelled', 'cancelled', n);
end $$;

-- ── the worker's pass (simulated): for each running campaign, write down the messages that are due, at its pace, inside the calling hours ──
create function public.campaign_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c record; t public.message_templates; b record; r record; l public.leads; v_prob text; v_budget int; v_sent int; v_att text; v_what text;
  v_now timestamptz := clock_timestamp(); v_done int := 0; v_cancelled int := 0; v_paused int := 0; v_held int := 0; v_finished int := 0;
begin
  if not pg_try_advisory_xact_lock(7340102) then return null; end if;   -- another pass is running: this one does nothing
  p_limit := greatest(1, least(coalesce(p_limit, 100), 500));
  for c in
    select cc.* from public.campaigns cc join public.businesses bz on bz.id = cc.business_id and bz.status = 'active'
    where cc.status = 'running' and cc.start_at <= v_now order by cc.started_at, cc.id for update of cc skip locked
  loop
    select * into t from public.message_templates where id = c.template_id;
    v_prob := case when t.status <> 'approved' then 'The message is no longer approved' when t.version <> c.template_version then 'The message was changed after this campaign was started'
                   else private.campaign_attachment_problem(t) end;
    if v_prob is not null then
      update public.campaigns set status = 'paused', paused_reason = v_prob, updated_at = now() where id = c.id;
      insert into public.audit_events (business_id, actor_id, action, target, severity) values (c.business_id, null, 'A campaign paused itself', c.name || ': ' || v_prob, 'warning');
      v_paused := v_paused + 1; continue;
    end if;
    select demo_speed, call_window_start, call_window_end into b from public.businesses where id = c.business_id;
    if not b.demo_speed and private.flow_window_open(v_now, b.call_window_start, b.call_window_end) > v_now then v_held := v_held + 1; continue; end if;
    v_budget := least(p_limit, c.pace_per_hour - (select count(*)::int from public.campaign_recipients x where x.campaign_id = c.id and x.status = 'done' and x.done_at > v_now - interval '1 hour'));
    v_sent := 0;
    v_att := coalesce((select ' with the video "' || v.name || '"' from public.media_videos v where v.id = t.video_id),
                      (select ' with the carousel "' || k.name || '"' from public.media_carousels k where k.id = t.carousel_id),
                      (select ' with the picture "' || i.name || '"' from public.media_images i where i.id = t.image_id), '');
    v_what := case c.channel when 'whatsapp' then 'a WhatsApp message' when 'email' then 'an email' else 'an RCS message' end;
    if v_budget > 0 then
      for r in select id, lead_id from public.campaign_recipients where campaign_id = c.id and status = 'waiting' order by id limit p_limit for update skip locked loop
        exit when v_sent >= v_budget;
        select * into l from public.leads where id = r.lead_id;
        v_prob := private.campaign_stop_reason(l, c.channel);
        if v_prob is not null then
          update public.campaign_recipients set status = 'cancelled', note = v_prob where id = r.id;
          v_cancelled := v_cancelled + 1; continue;
        end if;
        update public.campaign_recipients set status = 'done', done_at = v_now,
          note = 'Simulated: ' || v_what || v_att || case when c.channel = 'email' then ', with an unsubscribe link,' else '' end || ' would go out now' where id = r.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (c.business_id, r.lead_id, 'automation', 'Automation (simulated)',
                  format('Simulated %s, campaign "%s"', case c.channel when 'whatsapp' then 'WhatsApp' when 'email' then 'email' else 'RCS' end, c.name));
        v_sent := v_sent + 1; v_done := v_done + 1;
      end loop;
    end if;
    if not exists (select 1 from public.campaign_recipients where campaign_id = c.id and status = 'waiting') then
      update public.campaigns set status = 'done', finished_at = now(), updated_at = now() where id = c.id;
      v_finished := v_finished + 1;
    end if;
  end loop;
  return jsonb_build_object('done', v_done, 'cancelled', v_cancelled, 'paused', v_paused, 'held', v_held, 'finished', v_finished);
end $$;

revoke execute on function public.campaign_preview(text, uuid, text, jsonb, jsonb), public.create_campaign(text, text, uuid, text, jsonb, jsonb),
  public.start_campaign(uuid, timestamptz, int), public.pause_campaign(uuid), public.resume_campaign(uuid), public.cancel_campaign(uuid),
  public.campaign_tick(int) from public, anon, authenticated;
grant execute on function public.campaign_preview(text, uuid, text, jsonb, jsonb), public.create_campaign(text, text, uuid, text, jsonb, jsonb),
  public.start_campaign(uuid, timestamptz, int), public.pause_campaign(uuid), public.resume_campaign(uuid), public.cancel_campaign(uuid) to authenticated;
grant execute on function public.campaign_tick(int) to service_role;
