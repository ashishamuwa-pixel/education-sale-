-- Step 6a: real WhatsApp sending, to test numbers only. Nothing can reach a person unless ALL of these hold:
--   the server runs WHATSAPP_MODE=live (the database cannot see this; the worker checks it), an admin switched Sending on, the lead's number is on the
--   admin's test list, the daily cap is not used up, the lead did not opt out, and (for Timeline steps) an APPROVED library message is linked to a template Meta approved.
-- Everything else stays simulated, even in live mode. Rolling back: restore flow_tick and claim_messages from the step 4 and step 3 migrations; drop
-- whatsapp_template_links, test_recipients, the public functions below and private.sending_*; drop messages.delivery and the two businesses columns.

alter table public.businesses
  add column sending_enabled_at timestamptz,
  add column sending_daily_cap int not null default 20 check (sending_daily_cap between 1 and 200);

alter table public.messages add column delivery text check (delivery in ('sent', 'delivered', 'read', 'failed'));

-- The admin's list of numbers real messages may go to. Reached only through the functions below (no policy: nobody reads the table directly).
create table public.test_recipients (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  channel text not null check (channel in ('whatsapp')),
  value_norm text not null check (value_norm ~ '^\+[1-9][0-9]{7,14}$'),
  label text not null check (char_length(label) between 1 and 40),
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  unique (business_id, channel, value_norm)
);
create index test_recipients_business_idx on public.test_recipients (business_id);
alter table public.test_recipients enable row level security;
revoke all on public.test_recipients from public, anon, authenticated;

-- Which approved library message uses which template at Meta. Valid only while the library message is approved and unchanged (its version is the one linked).
create table public.whatsapp_template_links (
  template_id uuid primary key references public.message_templates on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  provider_name text not null check (provider_name ~ '^[a-z0-9_]{1,100}$'),
  provider_status text not null default 'pending' check (provider_status in ('pending', 'approved', 'rejected')),
  template_version int not null,
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now()
);
create index whatsapp_template_links_business_idx on public.whatsapp_template_links (business_id);
alter table public.whatsapp_template_links enable row level security;
revoke all on public.whatsapp_template_links from public, anon, authenticated;

-- Is real sending open for this number? (switch on and the number is on the list). The daily cap is counted where messages are claimed.
create function private.sending_open(p_business uuid, p_phone text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select b.sending_enabled_at is not null and b.status = 'active'
                          and exists (select 1 from public.test_recipients r where r.business_id = b.id and r.channel = 'whatsapp' and r.value_norm = p_phone)
                   from public.businesses b where b.id = p_business), false) $$;

-- Real messages that actually went out today (India time).
create function private.sent_today(p_business uuid) returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.messages m
  where m.business_id = p_business and m.direction = 'out' and m.simulated = false and m.status = 'sent'
    and m.at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') $$;
revoke execute on function private.sending_open(uuid, text), private.sent_today(uuid) from public, anon, authenticated;

-- ── The admin's controls (every one is admin only and leaves an audit line that never holds a number) ──
create function public.sending_overview() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); b public.businesses;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see the sending settings' using errcode = '42501'; end if;
  select * into b from public.businesses where id = v_biz;
  return jsonb_build_object(
    'enabled', b.sending_enabled_at is not null, 'enabledAt', b.sending_enabled_at, 'dailyCap', b.sending_daily_cap, 'sentToday', private.sent_today(v_biz),
    'recipients', coalesce((select jsonb_agg(jsonb_build_object('id', r.id, 'channel', r.channel, 'masked', private.mask_phone(r.value_norm), 'label', r.label, 'createdAt', r.created_at) order by r.created_at)
                            from public.test_recipients r where r.business_id = v_biz), '[]'::jsonb),
    'templates', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'stage', t.stage, 'language', t.language, 'course', co.name, 'version', t.version,
                              'linkName', k.provider_name, 'linkStatus', k.provider_status, 'linkValid', (k.template_version = t.version and t.status = 'approved'))
                            order by t.stage, t.name, t.language)
                           from public.message_templates t left join public.courses co on co.id = t.course_id left join public.whatsapp_template_links k on k.template_id = t.id
                           where t.business_id = v_biz and t.channel = 'whatsapp' and t.status = 'approved'), '[]'::jsonb));
end $$;

create function public.set_sending_enabled(p_on boolean) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_was timestamptz;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can switch sending on or off' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  select sending_enabled_at into v_was from public.businesses where id = v_biz for update;
  if p_on and v_was is null then
    if not exists (select 1 from public.test_recipients where business_id = v_biz) then raise exception 'Add at least one test number first' using errcode = '22023'; end if;
    update public.businesses set sending_enabled_at = now() where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real sending on', 'Only to the test numbers on the list');
  elsif not p_on and v_was is not null then
    update public.businesses set sending_enabled_at = null where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real sending off', 'Everything is simulated again');
  end if;
  return p_on;
end $$;

create function public.set_sending_cap(p_cap int) returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the daily cap' using errcode = '42501'; end if;
  if p_cap is null or p_cap not between 1 and 200 then raise exception 'The daily cap can be 1 to 200 messages' using errcode = '22023'; end if;
  update public.businesses set sending_daily_cap = p_cap where id = v_biz;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Changed the daily sending cap', p_cap::text);
  return p_cap;
end $$;

create function public.add_test_recipient(p_value text, p_label text) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_phone text := private.normalize_phone(p_value); v_label text := btrim(coalesce(p_label, '')); v_id uuid;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the test numbers' using errcode = '42501'; end if;
  if v_phone is null then raise exception 'Enter a valid phone number (with the country code if it is not an Indian number)' using errcode = '22023'; end if;
  if char_length(v_label) not between 1 and 40 then raise exception 'Give the number a name of 1 to 40 characters, for example "My phone"' using errcode = '22023'; end if;
  if (select count(*) from public.test_recipients where business_id = v_biz) >= 10 then raise exception 'The list can hold 10 test numbers' using errcode = '22023'; end if;
  if exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'whatsapp' and value_norm = v_phone) then raise exception 'That number is already on the list' using errcode = '22023'; end if;
  insert into public.test_recipients (business_id, channel, value_norm, label, created_by) values (v_biz, 'whatsapp', v_phone, v_label, auth.uid()) returning id into v_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a WhatsApp test number', v_label);
  return v_id;
end $$;

create function public.remove_test_recipient(p_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the test numbers' using errcode = '42501'; end if;
  select * into r from public.test_recipients where id = p_id and business_id = v_biz for update;
  if r.id is null then raise exception 'Test number not found' using errcode = '42501'; end if;
  delete from public.test_recipients where id = r.id;
  -- Removing the last number closes real sending, so it cannot stay on with nobody to send to.
  if not exists (select 1 from public.test_recipients where business_id = v_biz) then update public.businesses set sending_enabled_at = null where id = v_biz and sending_enabled_at is not null; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Removed a WhatsApp test number', r.label);
end $$;

-- Links an approved library message to its Meta template (or, with an empty name, removes the link). The template text at Meta must say the same as the library message.
create function public.set_whatsapp_template_link(p_template uuid, p_name text, p_status text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); t public.message_templates; v_name text := btrim(coalesce(p_name, ''));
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
  insert into public.whatsapp_template_links (template_id, business_id, provider_name, provider_status, template_version, updated_by)
  values (t.id, v_biz, v_name, p_status, t.version, auth.uid())
  on conflict (template_id) do update set provider_name = excluded.provider_name, provider_status = excluded.provider_status, template_version = excluded.template_version, updated_by = excluded.updated_by, updated_at = now();
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Linked a WhatsApp template (' || p_status || ')', t.name);
end $$;

-- The number of a listed test recipient, for the "Send a test message" button. Admin only, only while sending is on; the audit line names the label, never the number.
create function public.sending_test_target(p_recipient uuid) returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can send a test message' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses where id = v_biz and sending_enabled_at is not null) then raise exception 'Switch sending on first' using errcode = '22023'; end if;
  if private.sent_today(v_biz) + (select count(*)::int from public.audit_events a where a.business_id = v_biz and a.action = 'Sent a WhatsApp test message' and a.at >= now() - interval '1 day')
     >= (select sending_daily_cap from public.businesses where id = v_biz) then raise exception 'The daily cap is used up' using errcode = '54000'; end if;
  select * into r from public.test_recipients where id = p_recipient and business_id = v_biz;
  if r.id is null then raise exception 'Test number not found' using errcode = '42501'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Sent a WhatsApp test message', r.label);
  return r.value_norm;
end $$;

-- ── For the worker and the webhook (service role only) ──
create function public.whatsapp_lead_for_phone(p_digits text) returns uuid language sql stable security definer set search_path = '' as $$
  select l.id from public.leads l join public.businesses b on b.id = l.business_id and b.status = 'active'
  where l.phone_e164 = private.normalize_phone('+' || regexp_replace(coalesce(p_digits, ''), '[^0-9]', '', 'g')) and l.merged_into is null and l.deleted_at is null
  order by l.created_at desc limit 1 $$;

create function public.whatsapp_delivery_update(p_ref text, p_status text, p_error text) returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') then return; end if;
  update public.messages set delivery = p_status,
         status = case when p_status = 'failed' then 'failed' else status end,
         last_error = case when p_status = 'failed' then left(coalesce(p_error, 'WhatsApp could not deliver this message'), 300) else last_error end
   where provider_ref = p_ref and direction = 'out' and simulated = false
     and (delivery is null or (delivery = 'sent' and p_status <> 'sent') or (delivery = 'delivered' and p_status in ('read', 'failed')));
end $$;
revoke execute on function public.whatsapp_lead_for_phone(text), public.whatsapp_delivery_update(text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_lead_for_phone(text), public.whatsapp_delivery_update(text, text, text) to service_role;

revoke execute on function public.sending_overview(), public.set_sending_enabled(boolean), public.set_sending_cap(int), public.add_test_recipient(text, text),
  public.remove_test_recipient(uuid), public.set_whatsapp_template_link(uuid, text, text), public.sending_test_target(uuid) from public, anon, authenticated;
grant execute on function public.sending_overview(), public.set_sending_enabled(boolean), public.set_sending_cap(int), public.add_test_recipient(text, text),
  public.remove_test_recipient(uuid), public.set_whatsapp_template_link(uuid, text, text), public.sending_test_target(uuid) to authenticated;

-- ── The worker claims queued messages with the decision "may this one really go out?" made here, beside the data ──
drop function public.claim_messages(int);
create function public.claim_messages(p_limit int)
returns table (message_id uuid, attempts int, lead_id uuid, phone text, body text, allowed boolean, template_name text, template_lang text, template_params jsonb)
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
         x.meta ->> 'wa_template', x.meta ->> 'wa_lang', x.meta -> 'wa_params'
  from x join public.businesses b on b.id = x.business_id order by x.at, x.id;
end $$;
revoke execute on function public.claim_messages(int) from public, anon, authenticated;
grant execute on function public.claim_messages(int) to service_role;

-- ── Timeline WhatsApp steps: real only to a test number with a linked, Meta-approved template; otherwise simulated as before ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text;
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
        insert into public.lead_emails (business_id, lead_id, step_id, template_id, language, subject, body)
          values (s.business_id, s.lead_id, s.id, v_t.id, coalesce(nullif(s.language, ''), 'en'),
                  replace(replace(v_t.subject, '{first_name}', v_first), '{course}', v_course), replace(replace(v_t.body, '{first_name}', v_first), '{course}', v_course));
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true, note = 'Simulated: this email would go out now, with an unsubscribe link' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation (simulated)', format('Simulated email, %s (Day %s)', s.label, s.day));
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
                  jsonb_build_object('wa_template', v_t.provider_name, 'wa_lang', coalesce(nullif(s.language, ''), 'en'), 'wa_params', jsonb_build_array(v_first, v_course), 'step_id', s.id), v_now);
        update public.leads set last_activity_at = v_now where id = s.lead_id;
        update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = false, note = 'Queued to send to a test number' where id = s.id;
        insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
          values (s.business_id, s.lead_id, 'automation', 'Automation', format('WhatsApp, %s (Day %s), to a test number', s.label, s.day));
      end if;
      v_done := v_done + 1;
    else
      update public.lead_flow_steps set status = 'done', done_at = v_now, simulated = true,
        note = case s.channel when 'whatsapp' then 'Simulated: a WhatsApp message would go out now' when 'ai_call' then 'Simulated: an AI call would be queued now'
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
