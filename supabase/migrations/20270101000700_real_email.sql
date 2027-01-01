-- Step 6b: real email, to test addresses only. Nothing can reach a person unless ALL of these hold:
--   the server runs EMAIL_MODE=live (the database cannot see this; the worker checks it), an admin switched Email sending on, the lead's address is on the
--   admin's test list, the daily email cap is not used up, the lead did not unsubscribe or opt out, and an APPROVED library email exists for the Timeline step.
-- Everything else stays simulated, even in live mode. Every real email ends with the business footer and a signed unsubscribe link (added by the API at send time).
-- A bounce or a spam complaint stops all further email to that lead, the same way an unsubscribe does. WhatsApp and calls are not affected.
-- Rolling back: restore flow_tick, sending_overview, set_sending_enabled, remove_test_recipient and sending_test_target from 20270101000600_real_sending.sql;
-- drop claim_emails, complete_email, fail_email, email_delivery_update, email_sending_test_target, add_test_email, set_email_sending_cap, set_email_sending_enabled,
-- private.email_sending_open, private.emails_sent_today, private.mask_email; delete the email rows of test_recipients and restore its two checks; drop the new lead_emails
-- columns and restore its simulated check; drop the two businesses columns.

alter table public.businesses
  add column email_sending_enabled_at timestamptz,
  add column email_daily_cap int not null default 20 check (email_daily_cap between 1 and 200);

-- The test list now holds email addresses as well as phone numbers (10 entries in total).
alter table public.test_recipients drop constraint test_recipients_channel_check;
alter table public.test_recipients drop constraint test_recipients_value_norm_check;
alter table public.test_recipients add constraint test_recipients_channel_check check (channel in ('whatsapp', 'email'));
alter table public.test_recipients add constraint test_recipients_value_norm_check check (
  (channel = 'whatsapp' and value_norm ~ '^\+[1-9][0-9]{7,14}$')
  or (channel = 'email' and char_length(value_norm) <= 254 and value_norm = lower(value_norm)
      and value_norm ~ '^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$'));

-- A written email can now be a real one. Until now every row had to be a simulation.
alter table public.lead_emails drop constraint lead_emails_simulated_check;
alter table public.lead_emails
  add column status text not null default 'simulated' check (status in ('simulated', 'queued', 'sending', 'sent', 'failed', 'cancelled')),
  add column attempts int not null default 0,
  add column next_try_at timestamptz,
  add column locked_until timestamptz,
  add column last_error text,
  add column provider_ref text,
  add column sent_at timestamptz,
  add column delivery text check (delivery in ('sent', 'delivered', 'bounced', 'complained', 'failed'));
alter table public.lead_emails add constraint lead_emails_real_or_simulated check ((simulated and status = 'simulated') or (not simulated and status <> 'simulated'));
create index lead_emails_queue_idx on public.lead_emails (next_try_at) where status in ('queued', 'sending');
create unique index lead_emails_provider_ref_idx on public.lead_emails (provider_ref) where provider_ref is not null and not simulated;

-- a•••@example.com: enough for the owner to recognise their own address, never the whole thing.
create function private.mask_email(p_email text) returns text language sql immutable set search_path = '' as $$
  select left(split_part(p_email, '@', 1), 1) || '•••@' || split_part(p_email, '@', 2) $$;

-- Is real email open for this address? (switch on and the address is on the list). The daily cap is counted where emails are claimed.
create function private.email_sending_open(p_business uuid, p_email text) returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select b.email_sending_enabled_at is not null and b.status = 'active'
                          and exists (select 1 from public.test_recipients r where r.business_id = b.id and r.channel = 'email' and r.value_norm = lower(btrim(coalesce(p_email, ''))))
                   from public.businesses b where b.id = p_business), false) $$;

-- Real emails that actually went out today (India time).
create function private.emails_sent_today(p_business uuid) returns int language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.lead_emails e
  where e.business_id = p_business and e.simulated = false and e.status = 'sent'
    and e.sent_at >= (date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') $$;
revoke execute on function private.mask_email(text), private.email_sending_open(uuid, text), private.emails_sent_today(uuid) from public, anon, authenticated;

-- ── The admin's controls (every one is admin only and leaves an audit line that never holds an address) ──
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
                              'linkName', k.provider_name, 'linkStatus', k.provider_status, 'linkValid', (k.template_version = t.version and t.status = 'approved'))
                            order by t.stage, t.name, t.language)
                           from public.message_templates t left join public.courses co on co.id = t.course_id left join public.whatsapp_template_links k on k.template_id = t.id
                           where t.business_id = v_biz and t.channel = 'whatsapp' and t.status = 'approved'), '[]'::jsonb));
end $$;

-- The WhatsApp switch needs a WhatsApp number on the list (an email address no longer counts).
create or replace function public.set_sending_enabled(p_on boolean) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_was timestamptz;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can switch sending on or off' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  select sending_enabled_at into v_was from public.businesses where id = v_biz for update;
  if p_on and v_was is null then
    if not exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'whatsapp') then raise exception 'Add at least one test number first' using errcode = '22023'; end if;
    update public.businesses set sending_enabled_at = now() where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real sending on', 'Only to the test numbers on the list');
  elsif not p_on and v_was is not null then
    update public.businesses set sending_enabled_at = null where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real sending off', 'Everything is simulated again');
  end if;
  return p_on;
end $$;

create function public.set_email_sending_enabled(p_on boolean) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_was timestamptz;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can switch email sending on or off' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  select email_sending_enabled_at into v_was from public.businesses where id = v_biz for update;
  if p_on and v_was is null then
    if not exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'email') then raise exception 'Add at least one test email address first' using errcode = '22023'; end if;
    update public.businesses set email_sending_enabled_at = now() where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real email sending on', 'Only to the test addresses on the list');
  elsif not p_on and v_was is not null then
    update public.businesses set email_sending_enabled_at = null where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Turned real email sending off', 'Every email is simulated again');
  end if;
  return p_on;
end $$;

create function public.set_email_sending_cap(p_cap int) returns int language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the daily email cap' using errcode = '42501'; end if;
  if p_cap is null or p_cap not between 1 and 200 then raise exception 'The daily cap can be 1 to 200 emails' using errcode = '22023'; end if;
  update public.businesses set email_daily_cap = p_cap where id = v_biz;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Changed the daily email cap', p_cap::text);
  return p_cap;
end $$;

create function public.add_test_email(p_value text, p_label text) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_addr text := lower(btrim(coalesce(p_value, ''))); v_label text := btrim(coalesce(p_label, '')); v_id uuid;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the test addresses' using errcode = '42501'; end if;
  if char_length(v_addr) > 254 or v_addr !~ '^[a-z0-9._%+-]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,24}$' then raise exception 'Enter a valid email address' using errcode = '22023'; end if;
  if char_length(v_label) not between 1 and 40 then raise exception 'Give the address a name of 1 to 40 characters, for example "My email"' using errcode = '22023'; end if;
  if (select count(*) from public.test_recipients where business_id = v_biz) >= 10 then raise exception 'The list can hold 10 test entries in total (numbers and addresses)' using errcode = '22023'; end if;
  if exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'email' and value_norm = v_addr) then raise exception 'That address is already on the list' using errcode = '22023'; end if;
  insert into public.test_recipients (business_id, channel, value_norm, label, created_by) values (v_biz, 'email', v_addr, v_label, auth.uid()) returning id into v_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added an email test address', v_label);
  return v_id;
end $$;

-- Removing the last entry of a kind closes real sending of that kind, so it cannot stay on with nobody to send to.
create or replace function public.remove_test_recipient(p_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the test numbers' using errcode = '42501'; end if;
  select * into r from public.test_recipients where id = p_id and business_id = v_biz for update;
  if r.id is null then raise exception 'Test number not found' using errcode = '42501'; end if;
  delete from public.test_recipients where id = r.id;
  if r.channel = 'whatsapp' and not exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'whatsapp') then
    update public.businesses set sending_enabled_at = null where id = v_biz and sending_enabled_at is not null;
  elsif r.channel = 'email' and not exists (select 1 from public.test_recipients where business_id = v_biz and channel = 'email') then
    update public.businesses set email_sending_enabled_at = null where id = v_biz and email_sending_enabled_at is not null;
  end if;
  insert into public.audit_events (business_id, actor_id, action, target)
  values (v_biz, auth.uid(), case r.channel when 'email' then 'Removed an email test address' else 'Removed a WhatsApp test number' end, r.label);
end $$;

-- The WhatsApp test button may only ever be given a WhatsApp number.
create or replace function public.sending_test_target(p_recipient uuid) returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can send a test message' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses where id = v_biz and sending_enabled_at is not null) then raise exception 'Switch sending on first' using errcode = '22023'; end if;
  if private.sent_today(v_biz) + (select count(*)::int from public.audit_events a where a.business_id = v_biz and a.action = 'Sent a WhatsApp test message' and a.at >= now() - interval '1 day')
     >= (select sending_daily_cap from public.businesses where id = v_biz) then raise exception 'The daily cap is used up' using errcode = '54000'; end if;
  select * into r from public.test_recipients where id = p_recipient and business_id = v_biz and channel = 'whatsapp';
  if r.id is null then raise exception 'Test number not found' using errcode = '42501'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Sent a WhatsApp test message', r.label);
  return r.value_norm;
end $$;

-- The address of a listed test recipient, for the "Send a test email" button. Admin only, only while email sending is on; the audit line names the label, never the address.
create function public.email_sending_test_target(p_recipient uuid) returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); r public.test_recipients;
begin
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can send a test email' using errcode = '42501'; end if;
  if not exists (select 1 from public.businesses where id = v_biz and email_sending_enabled_at is not null) then raise exception 'Switch email sending on first' using errcode = '22023'; end if;
  if private.emails_sent_today(v_biz) + (select count(*)::int from public.audit_events a where a.business_id = v_biz and a.action = 'Sent a test email' and a.at >= now() - interval '1 day')
     >= (select email_daily_cap from public.businesses where id = v_biz) then raise exception 'The daily email cap is used up' using errcode = '54000'; end if;
  select * into r from public.test_recipients where id = p_recipient and business_id = v_biz and channel = 'email';
  if r.id is null then raise exception 'Test address not found' using errcode = '42501'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Sent a test email', r.label);
  return r.value_norm;
end $$;

revoke execute on function public.set_email_sending_enabled(boolean), public.set_email_sending_cap(int), public.add_test_email(text, text), public.email_sending_test_target(uuid) from public, anon, authenticated;
grant execute on function public.set_email_sending_enabled(boolean), public.set_email_sending_cap(int), public.add_test_email(text, text), public.email_sending_test_target(uuid) to authenticated;

-- ── For the worker and the webhook (service role only) ──
-- Claims queued emails with the decision "may this one really go out?" made here, beside the data. An email whose lead has since unsubscribed, opted out,
-- lost the address or been merged or deleted is cancelled instead of sent.
create function public.claim_emails(p_limit int)
returns table (email_id uuid, attempts int, lead_id uuid, to_email text, subject text, body text, allowed boolean)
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
         x.open_now and private.emails_sent_today(x.business_id) + row_number() over (partition by x.business_id, x.open_now order by x.created_at, x.id) <= b.email_daily_cap
  from x join public.businesses b on b.id = x.business_id order by x.created_at, x.id;
end $$;

-- A provider answer of "simulated" (the mock) turns the row into a plain simulation, and the Timeline step says so.
create function public.complete_email(p_id uuid, p_ref text, p_simulated boolean) returns void language plpgsql volatile security definer set search_path = '' as $$
declare e public.lead_emails;
begin
  select * into e from public.lead_emails where id = p_id and status = 'sending' for update;
  if e.id is null then return; end if;
  update public.lead_emails set status = case when p_simulated then 'simulated' else 'sent' end, simulated = p_simulated, provider_ref = left(p_ref, 200),
         sent_at = case when p_simulated then null else now() end, locked_until = null, next_try_at = null, last_error = null
   where id = e.id;
  if p_simulated then
    update public.lead_flow_steps set simulated = true, note = 'Simulated: email sending was off, or the daily cap was reached, before this email went out' where id = e.step_id;
  end if;
end $$;

create function public.fail_email(p_id uuid, p_error text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare e public.lead_emails;
  waits interval[] := array['30 seconds', '2 minutes', '10 minutes', '1 hour', '6 hours']::interval[];
begin
  select * into e from public.lead_emails where id = p_id and status = 'sending' for update;
  if e.id is null then return; end if;
  if e.attempts >= 5 then
    update public.lead_emails set status = 'failed', locked_until = null, next_try_at = null, last_error = left(p_error, 300) where id = e.id;
    update public.lead_flow_steps set note = 'The email could not be sent' where id = e.step_id;
  else
    update public.lead_emails set status = 'queued', locked_until = null, last_error = left(p_error, 300), next_try_at = now() + waits[e.attempts] where id = e.id;
  end if;
end $$;

-- What the email provider tells us: delivered, bounced, complained, failed. Never moves backwards. A bounce or a complaint stops all further email to the lead.
create function public.email_delivery_update(p_ref text, p_event text, p_detail text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare e public.lead_emails; v_new text; v_rank constant jsonb := '{"sent":1,"delivered":2,"failed":3,"bounced":3,"complained":4}';
begin
  v_new := case p_event when 'sent' then 'sent' when 'delivered' then 'delivered' when 'bounced' then 'bounced' when 'complained' then 'complained' when 'failed' then 'failed' else null end;
  if v_new is null or p_ref is null then return; end if;
  select * into e from public.lead_emails where provider_ref = p_ref and simulated = false for update;
  if e.id is null then return; end if;
  if (v_rank ->> v_new)::int <= coalesce((v_rank ->> e.delivery)::int, 0) then return; end if;
  update public.lead_emails set delivery = v_new,
         last_error = case when v_new = 'failed' then left(coalesce(p_detail, 'The email could not be delivered'), 300) else last_error end
   where id = e.id;
  if v_new in ('bounced', 'complained') then
    update public.leads set email_opted_out_at = now() where id = e.lead_id and email_opted_out_at is null and merged_into is null;
    if found then
      update public.lead_flow_steps set status = 'cancelled', note = case v_new when 'bounced' then 'The email address bounced' else 'The lead reported an email as spam' end
       where lead_id = e.lead_id and channel = 'email' and status in ('waiting', 'held');
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
      values (e.business_id, e.lead_id, 'edit', 'Email provider', case v_new when 'bounced' then 'Email address bounced' else 'Reported an email as spam' end,
              'No more emails will go to this lead. WhatsApp and calls are not affected.');
    end if;
  end if;
end $$;
revoke execute on function public.claim_emails(int), public.complete_email(uuid, text, boolean), public.fail_email(uuid, text), public.email_delivery_update(text, text, text) from public, anon, authenticated;
grant execute on function public.claim_emails(int), public.complete_email(uuid, text, boolean), public.fail_email(uuid, text), public.email_delivery_update(text, text, text) to service_role;

-- ── Timeline email steps: real only to a listed test address; otherwise simulated as before ──
create or replace function public.flow_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b record; l record; s record; v_want text; v_plan int; v_now timestamptz := clock_timestamp(); v_note text;
  v_planned int := 0; v_cancelled int := 0; v_done int := 0; v_held int := 0; v_skipped int := 0; n int; v_t record; v_first text; v_course text; v_real boolean;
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
