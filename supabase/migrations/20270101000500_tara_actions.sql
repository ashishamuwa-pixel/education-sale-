-- Step 5 of the education sales automation: the Tara assistant. Tara answers questions from totals and first names and may SUGGEST a change; a suggestion is a "card"
-- stored here. Nothing changes until the person taps Approve, and then it is done with the person's OWN rights through the same functions as the normal buttons
-- (add_lead_note, add_lead_todo, move_lead_stage). A card works once, for 10 minutes, and only while it is still true (a stage move is refused if the lead has moved since).
-- Typing "yes" in the chat is not approval: only tara_resolve approves. Tara never sends a message, starts a call, approves wording, changes settings or deletes anything.
-- Rolling back: drop function public.tara_resolve(uuid, boolean), public.tara_propose(uuid, text, jsonb, text); drop table public.tara_actions.

create table public.tara_actions (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  user_id uuid not null references public.profiles on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  action text not null check (action in ('add_note', 'add_todo', 'move_stage')),
  params jsonb not null check (jsonb_typeof(params) = 'object'),
  card text not null check (char_length(card) between 1 and 1500),          -- exactly what the person was shown
  expect_stage text,                                                          -- the lead's stage when the card was made
  status text not null default 'pending' check (status in ('pending', 'approved', 'dismissed', 'expired', 'changed')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  decided_at timestamptz
);
create index tara_actions_user_idx on public.tara_actions (user_id, created_at desc);
create index tara_actions_lead_idx on public.tara_actions (lead_id);
create index tara_actions_business_idx on public.tara_actions (business_id);
alter table public.tara_actions enable row level security;
create policy tara_actions_own on public.tara_actions for select to authenticated using (user_id = auth.uid());
revoke all on public.tara_actions from public, anon, authenticated;
grant select on public.tara_actions to authenticated;

-- Stores a card for the caller. The API has already checked the words of the suggestion; the database checks who may do it and that the values are ones the buttons would accept.
create function public.tara_propose(p_lead uuid, p_action text, p_params jsonb, p_card text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_id uuid; v_text text;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into l from public.leads where id = p_lead and merged_into is null and deleted_at is null;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can change your own leads' using errcode = '42501'; end if;
  if p_action is null or p_action not in ('add_note', 'add_todo', 'move_stage') or p_params is null or jsonb_typeof(p_params) <> 'object' then raise exception 'Unknown suggestion' using errcode = '22023'; end if;
  if p_card is null or btrim(p_card) = '' then raise exception 'A card needs its words' using errcode = '22023'; end if;
  if p_action = 'add_note' then
    v_text := p_params ->> 'text';
    if v_text is null or btrim(v_text) = '' or char_length(v_text) > 1000 then raise exception 'A note can be 1 to 1000 characters' using errcode = '22023'; end if;
  elsif p_action = 'add_todo' then
    v_text := p_params ->> 'body';
    if v_text is null or btrim(v_text) = '' or char_length(v_text) > 200 then raise exception 'A to-do can be 1 to 200 characters' using errcode = '22023'; end if;
    if coalesce(p_params ->> 'kind', '') not in ('call', 'whatsapp', 'other') then raise exception 'Choose Call, WhatsApp or Other' using errcode = '22023'; end if;
    if coalesce(p_params ->> 'due_in_days', '') !~ '^[0-9]{1,2}$' or (p_params ->> 'due_in_days')::int not between 1 and 14 then raise exception 'A to-do can be due in 1 to 14 days' using errcode = '22023'; end if;
  else
    if coalesce(p_params ->> 'to', '') not in ('qualified', 'nurture') then raise exception 'Tara can move a lead to Qualified or Nurture only' using errcode = '22023'; end if;
    if l.opted_out_at is not null then raise exception 'This lead asked not to be contacted' using errcode = '22023'; end if;
    if l.stage = p_params ->> 'to' then raise exception 'The lead is already there' using errcode = '22023'; end if;
  end if;
  -- Cards nobody answered do not pile up: at most 10 waiting for one person.
  update public.tara_actions set status = 'expired', decided_at = now() where user_id = auth.uid() and status = 'pending' and expires_at < now();
  if (select count(*) from public.tara_actions where user_id = auth.uid() and status = 'pending') >= 10 then raise exception 'Answer or dismiss the waiting cards first' using errcode = '54000'; end if;
  insert into public.tara_actions (business_id, user_id, lead_id, action, params, card, expect_stage, expires_at)
  values (l.business_id, auth.uid(), l.id, p_action, p_params, p_card, l.stage, now() + interval '10 minutes') returning id into v_id;
  return v_id;
end $$;

-- The person's answer to a card. Returns {"result": "approved" | "dismissed" | "expired" | "changed" | "used"}. Approving does the change in the same transaction,
-- so a refusal by the normal rules (for example a counsellor and someone else's lead) leaves the card waiting and raises the normal error.
create function public.tara_resolve(p_id uuid, p_approve boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.tara_actions; l public.leads; v_name text := (select full_name from public.profiles where id = auth.uid()); v_what text;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if p_approve is null then raise exception 'Approve or dismiss' using errcode = '22023'; end if;
  select * into a from public.tara_actions where id = p_id and user_id = auth.uid() for update;
  if a.id is null then raise exception 'Card not found' using errcode = '42501'; end if;
  if a.status <> 'pending' then return jsonb_build_object('result', 'used'); end if;
  if a.expires_at < now() then update public.tara_actions set status = 'expired', decided_at = now() where id = a.id; return jsonb_build_object('result', 'expired'); end if;
  if not p_approve then update public.tara_actions set status = 'dismissed', decided_at = now() where id = a.id; return jsonb_build_object('result', 'dismissed'); end if;

  select * into l from public.leads where id = a.lead_id and merged_into is null and deleted_at is null for update;
  if l.id is null or (a.action = 'move_stage' and (l.stage is distinct from a.expect_stage or l.opted_out_at is not null)) then
    update public.tara_actions set status = 'changed', decided_at = now() where id = a.id;
    return jsonb_build_object('result', 'changed');
  end if;
  if a.action = 'add_note' then
    perform public.add_lead_note(a.lead_id, a.params ->> 'text'); v_what := 'added a note';
  elsif a.action = 'add_todo' then
    perform public.add_lead_todo(a.lead_id, a.params ->> 'kind', a.params ->> 'body', now() + make_interval(days => (a.params ->> 'due_in_days')::int)); v_what := 'added a to-do';
  else
    perform public.move_lead_stage(a.lead_id, a.params ->> 'to'); v_what := 'moved the lead';
  end if;
  update public.tara_actions set status = 'approved', decided_at = now() where id = a.id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
  values (a.business_id, a.lead_id, 'edit', auth.uid(), v_name, 'Approved a Tara suggestion: ' || v_what);
  insert into public.audit_events (business_id, actor_id, action, target) values (a.business_id, auth.uid(), 'Approved a Tara suggestion (' || a.action || ')', l.customer_name);
  return jsonb_build_object('result', 'approved');
end $$;

revoke execute on function public.tara_propose(uuid, text, jsonb, text), public.tara_resolve(uuid, boolean) from public, anon, authenticated;
grant execute on function public.tara_propose(uuid, text, jsonb, text), public.tara_resolve(uuid, boolean) to authenticated;
