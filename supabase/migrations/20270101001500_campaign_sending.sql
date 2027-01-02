-- Campaigns, part 2: a campaign message can go out for real, but ONLY through the two gates that already guard the Timeline, and only to the owner's test list.
--   WhatsApp: the admin's Sending switch is on, the lead's number is on the test list (private.sending_open), and the message is linked to a template Meta approved for
--             its exact current version (and, for a carousel, the exact current approved carousel). Without a current link the send stays simulated, with the reason.
--   Email:    the admin's Email sending switch is on and the lead's address is on the test list (private.email_sending_open). The worker adds the footer and the unsubscribe link.
--   RCS:      always simulated (there is no provider).
-- Every other lead stays simulated, even in live mode. The server's WHATSAPP_MODE / EMAIL_MODE and the daily caps are checked by the worker exactly as for the Timeline
-- (claim_messages and claim_emails decide "allowed"; a row that is not allowed is sent through the mock and ends up simulated).
-- A real campaign send is a queued row in messages or lead_emails, written by campaign_tick and carrying campaign_recipient_id, so the existing worker, delivery
-- webhooks and opt-out handling apply unchanged.
--
-- What changes:
--   campaign_recipients.real          true when the send was queued as a real message or email (the row in messages or lead_emails says how it ended)
--   lead_emails.step_id               may now be empty; lead_emails.campaign_recipient_id is the link for a campaign email. Exactly one of the two is set.
--   index on messages meta            so the campaign page can count what happened to its real messages
--   campaign_tick                     replaced: queues real rows through the gates, otherwise writes the simulated note as before
--   campaign_preview                  replaced: also says how many leads are on the test list (a count only)
--   campaign_real_outlook(p_id)       new: the same count for a saved campaign (the Start dialog), manager or admin
-- Rolling back: restore campaign_tick and campaign_preview from migration 1400, drop campaign_real_outlook and private.campaign_real_outlook, drop the messages index,
-- delete the lead_emails rows that have campaign_recipient_id, then drop that column and restore step_id not null and campaign_recipients.real.

alter table public.campaign_recipients add column real boolean not null default false;

alter table public.lead_emails alter column step_id drop not null;
alter table public.lead_emails add column campaign_recipient_id bigint references public.campaign_recipients on delete cascade;
alter table public.lead_emails add constraint lead_emails_one_origin check (num_nonnulls(step_id, campaign_recipient_id) = 1);
create unique index lead_emails_campaign_recipient_idx on public.lead_emails (campaign_recipient_id) where campaign_recipient_id is not null;
create index messages_campaign_recipient_idx on public.messages ((meta ->> 'campaign_recipient_id')) where meta ? 'campaign_recipient_id';

-- The Meta template a campaign's WhatsApp message would really go out as: approved for this exact version of the message, and (for a carousel) for the exact approved carousel.
create function private.campaign_wa_link(t public.message_templates) returns table (provider_name text, carousel_version int)
language sql stable security definer set search_path = '' as $$
  select k.provider_name, k.carousel_version from public.whatsapp_template_links k
  where k.template_id = t.id and k.provider_status = 'approved' and k.template_version = t.version
    and (t.carousel_id is null or (k.carousel_id = t.carousel_id and k.carousel_version = (select c.version from public.media_carousels c where c.id = t.carousel_id and c.status = 'approved')))
  limit 1 $$;

-- Counts only: how many of these leads are on the test list for this channel, and whether the admin's switch and the Meta link are in place. Never a name, number or address.
create function private.campaign_real_outlook(p_biz uuid, p_channel text, p_t public.message_templates, p_leads uuid[]) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_on int := 0; v_switch boolean := false; v_link boolean := true;
begin
  if p_channel = 'whatsapp' then
    select count(*) into v_on from public.leads l where l.id = any(p_leads)
      and exists (select 1 from public.test_recipients r where r.business_id = p_biz and r.channel = 'whatsapp' and r.value_norm = l.phone_e164);
    select b.sending_enabled_at is not null into v_switch from public.businesses b where b.id = p_biz;
    v_link := exists (select 1 from private.campaign_wa_link(p_t));
  elsif p_channel = 'email' then
    select count(*) into v_on from public.leads l where l.id = any(p_leads)
      and exists (select 1 from public.test_recipients r where r.business_id = p_biz and r.channel = 'email' and r.value_norm = lower(btrim(coalesce(l.email, ''))));
    select b.email_sending_enabled_at is not null into v_switch from public.businesses b where b.id = p_biz;
  end if;
  return jsonb_build_object('supported', p_channel in ('whatsapp', 'email'), 'testListLeads', v_on, 'switchOn', coalesce(v_switch, false), 'linkOk', v_link);
end $$;

create or replace function public.campaign_preview(p_channel text, p_template uuid, p_kind text, p_filters jsonb, p_upload jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := private.campaign_actor(false); t public.message_templates; f jsonb := '{}'::jsonb; u jsonb := '[]'::jsonb;
  v_total int; v_send int; v_left jsonb; v_up jsonb := null; v_matched int; v_ids uuid[];
begin
  t := private.campaign_message(v_biz, p_template, p_channel);
  if p_kind is null or p_kind not in ('filters', 'upload') then raise exception 'Choose filters or an uploaded list' using errcode = '22023'; end if;
  if p_kind = 'filters' then f := private.campaign_clean_filters(p_filters); else u := private.campaign_clean_upload(p_upload); end if;
  with a as materialized (select * from private.campaign_audience(v_biz, p_channel, t, p_kind, f, u)),
       r as (select reason, count(*) as c from a where reason is not null group by reason)
  select (select count(*) from a), (select count(*) from a where reason is null),
         coalesce((select jsonb_agg(jsonb_build_object('reason', reason, 'count', c) order by c desc, reason) from r), '[]'::jsonb),
         coalesce((select array_agg(lead_id) from a where reason is null), '{}'::uuid[])
    into v_total, v_send, v_left, v_ids;
  if p_kind = 'upload' then
    select count(*) into v_matched from jsonb_array_elements_text(u) x
      where exists (select 1 from public.leads l where l.business_id = v_biz and l.merged_into is null and l.deleted_at is null
                      and ((private.normalize_phone(x) is not null and l.phone_e164 = private.normalize_phone(x)) or (position('@' in x) > 1 and lower(btrim(l.email)) = lower(btrim(x)))));
    v_up := jsonb_build_object('entries', jsonb_array_length(u), 'unmatched', jsonb_array_length(u) - v_matched);
  end if;
  return jsonb_build_object('total', v_total, 'willSend', v_send, 'leftOut', v_left, 'upload', v_up,
                            'message', jsonb_build_object('id', t.id, 'name', t.name, 'language', t.language, 'version', t.version, 'courseId', t.course_id),
                            'real', private.campaign_real_outlook(v_biz, p_channel, t, v_ids));
end $$;

create function public.campaign_real_outlook(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := private.campaign_actor(false); c public.campaigns; t public.message_templates;
begin
  select * into c from public.campaigns where id = p_id and business_id = v_biz;
  if not found then raise exception 'Campaign not found' using errcode = '42501'; end if;
  select * into t from public.message_templates where id = c.template_id;
  return private.campaign_real_outlook(v_biz, c.channel, t, coalesce((select array_agg(r.lead_id) from public.campaign_recipients r where r.campaign_id = c.id and r.status = 'waiting'), '{}'::uuid[]));
end $$;

create or replace function public.campaign_tick(p_limit int default 100) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c record; t public.message_templates; b record; r record; l public.leads; v_prob text; v_budget int; v_sent int; v_att text; v_what text;
  v_now timestamptz := clock_timestamp(); v_done int := 0; v_cancelled int := 0; v_paused int := 0; v_held int := 0; v_finished int := 0; v_real_n int := 0;
  v_real boolean; v_link record; v_first text; v_course text; v_body text; v_why text; v_img_name text;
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
    v_img_name := (select i.name from public.media_images i where i.id = t.image_id);
    v_att := coalesce((select ' with the video "' || v.name || '"' from public.media_videos v where v.id = t.video_id),
                      (select ' with the carousel "' || k.name || '"' from public.media_carousels k where k.id = t.carousel_id),
                      ' with the picture "' || v_img_name || '"', '');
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

        -- Real only through the same gates as the Timeline. Anything else is the simulated note, exactly as in part 1.
        v_real := false; v_why := '';
        if c.channel = 'whatsapp' and private.sending_open(c.business_id, l.phone_e164) then
          select * into v_link from private.campaign_wa_link(t);
          if v_link.provider_name is not null then v_real := true; else v_why := ' (not real: no current approved Meta template is linked for this message)'; end if;
        elsif c.channel = 'email' and private.email_sending_open(c.business_id, l.email) then
          v_real := true;
        end if;

        if v_real then
          v_first := coalesce(nullif(split_part(btrim(l.customer_name), ' ', 1), ''), 'there');
          v_course := coalesce((select co.name from public.courses co where co.id = l.course_id), 'your course');
          if c.channel = 'whatsapp' then
            v_body := replace(replace(t.parts ->> 0, '{first_name}', v_first), '{course}', v_course);
            insert into public.messages (business_id, lead_id, direction, template, body, sender, status, next_try_at, meta, at)
              values (c.business_id, r.lead_id, 'out', v_link.provider_name, v_body, 'automation', 'queued', v_now,
                      jsonb_build_object('wa_template', v_link.provider_name, 'wa_lang', t.language, 'wa_params', jsonb_build_array(v_first, v_course), 'campaign_recipient_id', r.id)
                      || case when t.video_id is not null then jsonb_build_object('wa_video', t.video_id) else '{}'::jsonb end
                      || case when t.image_id is not null then jsonb_build_object('wa_image', t.image_id) else '{}'::jsonb end
                      || case when t.carousel_id is not null then jsonb_build_object('wa_carousel', t.carousel_id, 'wa_carousel_version', v_link.carousel_version) else '{}'::jsonb end, v_now);
          else
            insert into public.lead_emails (business_id, lead_id, step_id, campaign_recipient_id, template_id, language, subject, body, simulated, status, next_try_at, image_id)
              values (c.business_id, r.lead_id, null, r.id, t.id, t.language, replace(replace(t.subject, '{first_name}', v_first), '{course}', v_course),
                      replace(replace(t.parts ->> 0, '{first_name}', v_first), '{course}', v_course), false, 'queued', v_now, t.image_id);
          end if;
          update public.leads set last_activity_at = v_now where id = r.lead_id;
          update public.campaign_recipients set status = 'done', done_at = v_now, real = true,
            note = 'Queued to send to a test ' || case when c.channel = 'whatsapp' then 'number' else 'address' end where id = r.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (c.business_id, r.lead_id, 'automation', 'Automation',
                    format('%s, campaign "%s", to a test %s', case c.channel when 'whatsapp' then 'WhatsApp' else 'Email' end, c.name, case when c.channel = 'whatsapp' then 'number' else 'address' end));
          v_real_n := v_real_n + 1;
        else
          update public.campaign_recipients set status = 'done', done_at = v_now,
            note = 'Simulated: ' || v_what || v_att || case when c.channel = 'email' then ', with an unsubscribe link,' else '' end || ' would go out now' || v_why where id = r.id;
          insert into public.timeline_events (business_id, lead_id, kind, actor_name, title)
            values (c.business_id, r.lead_id, 'automation', 'Automation (simulated)',
                    format('Simulated %s, campaign "%s"', case c.channel when 'whatsapp' then 'WhatsApp' when 'email' then 'email' else 'RCS' end, c.name));
        end if;
        v_sent := v_sent + 1; v_done := v_done + 1;
      end loop;
    end if;
    if not exists (select 1 from public.campaign_recipients where campaign_id = c.id and status = 'waiting') then
      update public.campaigns set status = 'done', finished_at = now(), updated_at = now() where id = c.id;
      v_finished := v_finished + 1;
    end if;
  end loop;
  return jsonb_build_object('done', v_done, 'real', v_real_n, 'cancelled', v_cancelled, 'paused', v_paused, 'held', v_held, 'finished', v_finished);
end $$;

revoke execute on function public.campaign_preview(text, uuid, text, jsonb, jsonb), public.campaign_real_outlook(uuid), public.campaign_tick(int) from public, anon, authenticated;
grant execute on function public.campaign_preview(text, uuid, text, jsonb, jsonb), public.campaign_real_outlook(uuid) to authenticated;
grant execute on function public.campaign_tick(int) to service_role;
revoke execute on function private.campaign_wa_link(public.message_templates), private.campaign_real_outlook(uuid, text, public.message_templates, uuid[]) from public, anon, authenticated;
