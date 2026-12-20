-- Step 5: WhatsApp and Inbox.
-- A person (not automation) can send a WhatsApp message to a lead they have taken over. The message is saved as "queued"; a worker sends it
-- through the WhatsApp provider adapter, so a message is never lost and never sent twice. Reading a conversation is tracked per person.
-- Rolling back: drop function public.send_human_message, public.mark_conversation_read, public.retry_message, public.claim_messages,
-- public.complete_message, public.fail_message; drop table public.conversation_reads; drop the added messages columns.

-- ── Messages: a delivery state for what people send ──
alter table public.messages
  add column status text not null default 'sent' check (status in ('queued', 'sending', 'sent', 'failed')),   -- automation and lead messages are 'sent' (they already happened)
  add column attempts int not null default 0,
  add column next_try_at timestamptz,
  add column locked_until timestamptz,
  add column last_error text,
  add column client_key text;                                    -- the screen's own key for one send, so a double click saves one message
create index messages_queue_idx on public.messages (next_try_at) where status in ('queued', 'sending');
create unique index messages_client_key_idx on public.messages (lead_id, client_key) where client_key is not null;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('hot_lead', 'lead_replied', 'counselling_booked', 'slot_change_requested', 'handoff_failed', 'message_failed'));

-- ── What each person has read ──
create table public.conversation_reads (
  user_id uuid not null references public.profiles on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  read_at timestamptz not null default now(),
  primary key (user_id, lead_id)
);
create index conversation_reads_lead_idx on public.conversation_reads (lead_id);
alter table public.conversation_reads enable row level security;
revoke all on public.conversation_reads from anon, authenticated;
grant select on public.conversation_reads to authenticated;
create policy conversation_reads_own on public.conversation_reads for select to authenticated using (user_id = auth.uid());

-- ── Reading marks a conversation read, for the person reading only ──
create function public.mark_conversation_read(p_lead uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  insert into public.conversation_reads (user_id, lead_id, read_at) values (auth.uid(), l.id, now())
  on conflict (user_id, lead_id) do update set read_at = excluded.read_at;
end $$;

-- ── A person sends a WhatsApp message ──
-- Rules (the screen shows them too, but they hold here): the lead must be taken over, by the sender or (for a manager or admin) by anyone;
-- WhatsApp allows free text only within 24 hours of the lead's last message (after that only approved templates, which are not set up yet);
-- 1 to 1000 characters; at most 20 a minute per person. The same client key returns the message already saved.
create function public.send_human_message(p_lead uuid, p_body text, p_key text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.leads; v_id uuid; v_body text := btrim(coalesce(p_body, ''));
  v_name text := (select full_name from public.profiles where id = auth.uid());
  v_last_in timestamptz;
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if l.taken_over_by is null then raise exception 'Take over this chat first. Automation is still in charge of it.' using errcode = '22023'; end if;
  if l.taken_over_by <> auth.uid() and (select private.my_role()) not in ('admin', 'manager') then
    raise exception 'This chat is with someone else' using errcode = '42501';
  end if;
  if p_key is not null then
    select m.id into v_id from public.messages m where m.lead_id = l.id and m.client_key = p_key;
    if v_id is not null then return v_id; end if;
  end if;
  if char_length(v_body) = 0 then raise exception 'Write a message first' using errcode = '22023'; end if;
  if char_length(v_body) > 1000 then raise exception 'A message can be up to 1000 characters' using errcode = '22023'; end if;
  select max(m.at) into v_last_in from public.messages m where m.lead_id = l.id and m.direction = 'in';
  if v_last_in is null or v_last_in < now() - interval '24 hours' then
    raise exception 'WhatsApp allows free messages only within 24 hours of the lead''s last message. Approved templates are not set up yet.' using errcode = '22023';
  end if;
  if (select count(*) from public.messages m where m.sent_by = auth.uid() and m.created_at > now() - interval '1 minute') >= 20 then
    raise exception 'You are sending too fast. Wait a moment.' using errcode = '54000';
  end if;
  insert into public.messages (business_id, lead_id, direction, body, sender, sent_by, status, next_try_at, client_key)
  values (l.business_id, l.id, 'out', v_body, 'human', auth.uid(), 'queued', now(), p_key) returning id into v_id;
  update public.leads set last_activity_at = now() where id = l.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, body)
  values (l.business_id, l.id, 'whatsapp', auth.uid(), v_name, 'WhatsApp message sent', left(v_body, 500));
  -- The audit line says who wrote to whom, never what was written.
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Sent WhatsApp message', l.customer_name);
  -- Whoever wrote has read what came before.
  insert into public.conversation_reads (user_id, lead_id, read_at) values (auth.uid(), l.id, now())
  on conflict (user_id, lead_id) do update set read_at = excluded.read_at;
  return v_id;
end $$;

-- ── Try a failed message again (the sender, or a manager or admin) ──
create function public.retry_message(p_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare m public.messages; l public.leads;
begin
  select * into m from public.messages where id = p_id for update;
  select * into l from public.leads where id = m.lead_id;
  if m.id is null or l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Message not found' using errcode = '42501'; end if;
  if m.sender <> 'human' or (m.sent_by is distinct from auth.uid() and (select private.my_role()) not in ('admin', 'manager')) then
    raise exception 'You can retry your own messages' using errcode = '42501';
  end if;
  if m.status <> 'failed' then raise exception 'Only a message that failed can be retried' using errcode = '22023'; end if;
  update public.messages set status = 'queued', attempts = 0, next_try_at = now(), locked_until = null, last_error = null where id = m.id;
end $$;

-- ── Sending (the worker calls these as the service role) ──
-- The phone number leaves the database here and nowhere else. A lead's messages go out in the order they were written.
create function public.claim_messages(p_limit int) returns table (message_id uuid, attempts int, lead_id uuid, phone text, body text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with picked as (
    select m.id from public.messages m
    where m.direction = 'out' and ((m.status = 'queued' and m.next_try_at <= now()) or (m.status = 'sending' and m.locked_until < now()))
      and not exists (select 1 from public.messages e where e.lead_id = m.lead_id and e.direction = 'out' and e.status in ('queued', 'sending') and (e.at, e.id) < (m.at, m.id))
    order by m.at, m.id limit p_limit for update skip locked
  ), upd as (
    update public.messages m set status = 'sending', locked_until = now() + interval '5 minutes', attempts = m.attempts + 1
    from picked where m.id = picked.id returning m.*
  )
  select u.id, u.attempts, u.lead_id, l.phone_e164, u.body from upd u join public.leads l on l.id = u.lead_id order by u.at, u.id;
end $$;

create function public.complete_message(p_id uuid, p_ref text, p_simulated boolean) returns void language sql volatile security definer set search_path = '' as $$
  update public.messages set status = 'sent', provider_ref = left(p_ref, 200), simulated = p_simulated, locked_until = null, last_error = null, next_try_at = null
  where id = p_id and status = 'sending' $$;

-- Waits longer after each failure; after five the message is marked failed and the sender is told.
create function public.fail_message(p_id uuid, p_error text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare m public.messages; l public.leads;
  waits interval[] := array['30 seconds', '2 minutes', '10 minutes', '1 hour', '6 hours']::interval[];
begin
  select * into m from public.messages where id = p_id for update;
  if m.id is null or m.status <> 'sending' then return; end if;
  if m.attempts >= 5 then
    update public.messages set status = 'failed', locked_until = null, next_try_at = null, last_error = left(p_error, 300) where id = p_id;
    select * into l from public.leads where id = m.lead_id;
    if m.sent_by is not null then
      insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
      values (m.business_id, m.sent_by, m.lead_id, 'message_failed', 'A WhatsApp message could not be sent', l.customer_name);
    end if;
  else
    update public.messages set status = 'queued', locked_until = null, last_error = left(p_error, 300), next_try_at = now() + waits[m.attempts] where id = p_id;
  end if;
end $$;

revoke execute on function public.mark_conversation_read(uuid), public.send_human_message(uuid, text, text), public.retry_message(uuid),
  public.claim_messages(int), public.complete_message(uuid, text, boolean), public.fail_message(uuid, text) from public, anon, authenticated;
grant execute on function public.mark_conversation_read(uuid), public.send_human_message(uuid, text, text), public.retry_message(uuid) to authenticated;
grant execute on function public.claim_messages(int), public.complete_message(uuid, text, boolean), public.fail_message(uuid, text) to service_role;
