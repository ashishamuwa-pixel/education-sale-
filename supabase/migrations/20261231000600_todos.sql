-- Step 19: human follow-up to-dos.
-- A to-do belongs to a lead, so it is for whoever owns the lead (it moves with the lead when it is reassigned). People add, move, finish and cancel them
-- only through the checked functions below; nothing is ever deleted. The to-do's text lives only in this table: the history and audit log say
-- what happened and when, never what the to-do says. Nothing here changes a lead's stage, pauses automation or is sent to the engine.
-- Rollback: drop the functions below, drop table public.lead_todos, restore the timeline kind list without 'todo'.

alter table public.timeline_events drop constraint timeline_events_kind_check;
alter table public.timeline_events add constraint timeline_events_kind_check
  check (kind in ('created', 'stage', 'ai_call', 'call', 'whatsapp', 'note', 'assignment', 'counselling', 'edit', 'takeover', 'automation', 'todo'));

create table public.lead_todos (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  kind text not null check (kind in ('call', 'whatsapp', 'other')),
  body text not null check (char_length(body) between 1 and 200),
  due_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'done', 'cancelled')),
  created_by uuid references public.profiles on delete set null,
  created_by_name text not null,
  closed_by_name text,
  closed_at timestamptz,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  check ((status = 'open') = (closed_at is null))
);
create index lead_todos_lead_idx on public.lead_todos (lead_id, status, due_at);
create index lead_todos_business_open_idx on public.lead_todos (business_id, due_at) where status = 'open';
create index lead_todos_created_by_idx on public.lead_todos (created_by);

alter table public.lead_todos enable row level security;
revoke all on public.lead_todos from anon, authenticated;
grant select on public.lead_todos to authenticated;
create policy lead_todos_read on public.lead_todos for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));

-- ── Shared checks ──
create function private.todo_due_check(p_due timestamptz) returns void language plpgsql stable set search_path = '' as $$
begin
  if p_due is null then raise exception 'Pick a date and time' using errcode = '22023'; end if;
  if p_due < now() - interval '1 minute' then raise exception 'Pick a time that has not passed' using errcode = '22023'; end if;
  if p_due > now() + interval '366 days' then raise exception 'Pick a time within the next year' using errcode = '22023'; end if;
end $$;

create function private.todo_when(p_due timestamptz) returns text language sql immutable set search_path = '' as $$
  select to_char(p_due at time zone 'Asia/Kolkata', 'FMDD Mon, FMHH12:MI am') $$;

-- Finds a to-do the caller may change and locks it (the lead first, then the to-do). A counsellor may change to-dos on their own leads only.
create function private.todo_lock(p_todo uuid) returns table (business_id uuid, lead_id uuid, lead_name text, status text, due_at timestamptz)
language plpgsql volatile security definer set search_path = '' as $$
declare v_lead uuid; l public.leads; t public.lead_todos;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select x.lead_id into v_lead from public.lead_todos x where x.id = p_todo;
  select * into l from public.leads where id = v_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'To-do not found' using errcode = '42501'; end if;
  select * into t from public.lead_todos where id = p_todo for update;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can change to-dos on your own leads' using errcode = '42501'; end if;
  return query select l.business_id, l.id, l.customer_name, t.status, t.due_at;
end $$;

-- ── Add ──
create function public.add_lead_todo(p_lead uuid, p_kind text, p_body text, p_due timestamptz) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_id uuid; v_name text;
  v_body text := regexp_replace(replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n'), '^\s+|\s+$', '', 'g');
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into l from public.leads where id = p_lead for update;   -- the lock keeps the per-lead limit honest
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can add to-dos to your own leads' using errcode = '42501'; end if;
  if p_kind is null or p_kind not in ('call', 'whatsapp', 'other') then raise exception 'Choose Call, WhatsApp or Other' using errcode = '22023'; end if;
  if v_body = '' then raise exception 'Say what needs doing' using errcode = '22023'; end if;
  if char_length(v_body) > 200 then raise exception 'A to-do can be up to 200 characters' using errcode = '22023'; end if;
  if v_body ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' then raise exception 'A to-do can hold text only' using errcode = '22023'; end if;
  perform private.todo_due_check(p_due);
  if (select count(*) from public.lead_todos x where x.lead_id = l.id and x.status = 'open') >= 20 then raise exception 'This lead already has 20 open to-dos. Finish or cancel one first.' using errcode = '22023'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.lead_todos (business_id, lead_id, kind, body, due_at, created_by, created_by_name, is_sample)
  values (l.business_id, l.id, p_kind, v_body, p_due, auth.uid(), v_name, l.is_sample) returning id into v_id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
  values (l.business_id, l.id, 'todo', auth.uid(), v_name, 'Added a to-do (' || case p_kind when 'call' then 'Call' when 'whatsapp' then 'WhatsApp' else 'Other' end || ') due ' || private.todo_when(p_due));
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Added a to-do', l.customer_name);
  return v_id;
end $$;

-- ── Move the due time ──
create function public.set_todo_due(p_todo uuid, p_due timestamptz) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare r record; v_name text;
begin
  select * into r from private.todo_lock(p_todo);
  if r.status <> 'open' then raise exception 'This to-do is already closed' using errcode = '22023'; end if;
  perform private.todo_due_check(p_due);
  if date_trunc('minute', p_due) = date_trunc('minute', r.due_at) then return false; end if;
  update public.lead_todos set due_at = p_due where id = p_todo;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title) values (r.business_id, r.lead_id, 'todo', auth.uid(), v_name, 'Moved a to-do to ' || private.todo_when(p_due));
  insert into public.audit_events (business_id, actor_id, action, target) values (r.business_id, auth.uid(), 'Moved a to-do', r.lead_name);
  return true;
end $$;

-- ── Finish or cancel ──
create function private.todo_close(p_todo uuid, p_status text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare r record; v_name text;
begin
  select * into r from private.todo_lock(p_todo);
  if r.status = p_status then return false; end if;
  if r.status <> 'open' then raise exception 'This to-do is already closed' using errcode = '22023'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  update public.lead_todos set status = p_status, closed_at = now(), closed_by_name = v_name where id = p_todo;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
  values (r.business_id, r.lead_id, 'todo', auth.uid(), v_name, case p_status when 'done' then 'Marked a to-do done' else 'Cancelled a to-do' end);
  insert into public.audit_events (business_id, actor_id, action, target)
  values (r.business_id, auth.uid(), case p_status when 'done' then 'Finished a to-do' else 'Cancelled a to-do' end, r.lead_name);
  return true;
end $$;
create function public.complete_todo(p_todo uuid) returns boolean language sql volatile security definer set search_path = '' as $$ select private.todo_close(p_todo, 'done') $$;
create function public.cancel_todo(p_todo uuid) returns boolean language sql volatile security definer set search_path = '' as $$ select private.todo_close(p_todo, 'cancelled') $$;

-- ── Reading: totals for the tabs (and Home), and the list. Under the caller's own rights: a counsellor sees the to-dos on their own leads, managers and admins all. ──
create function public.todo_counts() returns jsonb language sql stable set search_path = '' as $$
  with b as (select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata') as tomorrow),
  s as (
    select t.status, t.due_at from public.lead_todos t join public.leads ll on ll.id = t.lead_id
    where (select private.my_role()) in ('admin', 'manager') or ll.owner_id = auth.uid())
  select jsonb_build_object(
    'overdue', count(*) filter (where s.status = 'open' and s.due_at < now()),
    'today', count(*) filter (where s.status = 'open' and s.due_at >= now() and s.due_at < b.tomorrow),
    'upcoming', count(*) filter (where s.status = 'open' and s.due_at >= b.tomorrow),
    'done', count(*) filter (where s.status in ('done', 'cancelled')))
  from s, b $$;

create function public.todo_list(p_tab text, p_q text, p_owner uuid, p_course uuid, p_limit int, p_offset int) returns jsonb
language sql stable set search_path = '' as $$
  with b as (select ((date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata') as tomorrow),
  base as (
    select t.id, t.lead_id, t.kind, t.body, t.due_at, t.status, t.created_by_name, t.closed_by_name, t.closed_at, t.is_sample,
           ll.customer_name, ll.stage, ll.is_sample as lead_sample, o.full_name as owner_name, c.name as course_name
    from public.lead_todos t join public.leads ll on ll.id = t.lead_id
      left join public.profiles o on o.id = ll.owner_id left join public.courses c on c.id = ll.course_id
    where ((select private.my_role()) in ('admin', 'manager') or ll.owner_id = auth.uid())
      and (p_owner is null or ll.owner_id = p_owner) and (p_course is null or ll.course_id = p_course)
      and (nullif(btrim(p_q), '') is null or ll.customer_name ilike '%' || replace(replace(replace(btrim(p_q), '\', '\\'), '%', '\%'), '_', '\_') || '%')),
  tabbed as (
    select base.* from base, b where case p_tab
      when 'overdue' then base.status = 'open' and base.due_at < now()
      when 'today' then base.status = 'open' and base.due_at >= now() and base.due_at < b.tomorrow
      when 'upcoming' then base.status = 'open' and base.due_at >= b.tomorrow
      when 'done' then base.status in ('done', 'cancelled')
      else base.status = 'open' end)
  select jsonb_build_object(
    'counts', (select jsonb_build_object(
        'all', count(*) filter (where base.status = 'open'),
        'overdue', count(*) filter (where base.status = 'open' and base.due_at < now()),
        'today', count(*) filter (where base.status = 'open' and base.due_at >= now() and base.due_at < b.tomorrow),
        'upcoming', count(*) filter (where base.status = 'open' and base.due_at >= b.tomorrow),
        'done', count(*) filter (where base.status in ('done', 'cancelled'))) from base, b),
    'total', (select count(*) from tabbed),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'leadId', x.lead_id, 'leadName', x.customer_name, 'leadStage', x.stage, 'leadIsSample', x.lead_sample,
        'courseName', x.course_name, 'ownerName', x.owner_name, 'kind', x.kind, 'body', x.body, 'dueAt', x.due_at, 'status', x.status,
        'createdByName', x.created_by_name, 'closedByName', x.closed_by_name, 'closedAt', x.closed_at) order by x.ord1 asc nulls last, x.closed_at desc nulls last, x.id)
      from (select tabbed.*, case when tabbed.status = 'open' then tabbed.due_at end as ord1 from tabbed
            order by case when tabbed.status = 'open' then tabbed.due_at end asc nulls last, tabbed.closed_at desc nulls last, tabbed.id
            limit greatest(p_limit, 0) offset greatest(p_offset, 0)) x), '[]'::jsonb)) $$;

revoke execute on function private.todo_due_check(timestamptz), private.todo_when(timestamptz), private.todo_lock(uuid), private.todo_close(uuid, text) from public, anon, authenticated;
revoke execute on function public.add_lead_todo(uuid, text, text, timestamptz), public.set_todo_due(uuid, timestamptz), public.complete_todo(uuid), public.cancel_todo(uuid),
  public.todo_counts(), public.todo_list(text, text, uuid, uuid, int, int) from public, anon, authenticated;
grant execute on function public.add_lead_todo(uuid, text, text, timestamptz), public.set_todo_due(uuid, timestamptz), public.complete_todo(uuid), public.cancel_todo(uuid),
  public.todo_counts(), public.todo_list(text, text, uuid, uuid, int, int) to authenticated;
