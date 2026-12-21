-- Step 17: notes on a lead.
-- Free-text notes people write about a lead. Written only through public.add_lead_note (checked); never edited or deleted by the app's users.
-- The note text lives only here: the history gets a line "Added a note" and the audit log says a note was added, never what it says.
-- Rollback: drop function public.add_lead_note(uuid, text); drop table public.lead_notes;

create table public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  author_id uuid references public.profiles on delete set null,
  author_name text not null,
  body text not null check (char_length(body) between 1 and 1000),
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index lead_notes_lead_created_idx on public.lead_notes (lead_id, created_at desc);
create index lead_notes_business_id_idx on public.lead_notes (business_id);
create index lead_notes_author_id_idx on public.lead_notes (author_id);

alter table public.lead_notes enable row level security;
revoke all on public.lead_notes from anon, authenticated;
grant select on public.lead_notes to authenticated;
-- Anyone who can see the lead can read its notes (the leads policy decides, so a counsellor never reads notes on someone else's lead).
create policy lead_notes_read on public.lead_notes for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));

create function public.add_lead_note(p_lead uuid, p_body text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_id uuid; v_name text;
  v_body text := regexp_replace(replace(replace(coalesce(p_body, ''), E'\r\n', E'\n'), E'\r', E'\n'), '^\s+|\s+$', '', 'g');   -- trims spaces and blank lines at both ends
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into l from public.leads where id = p_lead for update;   -- the lock keeps the per-lead limit honest when two notes arrive together
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then
    raise exception 'You can add notes to your own leads' using errcode = '42501';
  end if;
  if v_body = '' then raise exception 'Write something first' using errcode = '22023'; end if;
  if char_length(v_body) > 1000 then raise exception 'A note can be up to 1000 characters' using errcode = '22023'; end if;
  if v_body ~ '[\x01-\x08\x0B\x0C\x0E-\x1F\x7F]' then raise exception 'A note can hold text only' using errcode = '22023'; end if;
  if (select count(*) from public.lead_notes n where n.lead_id = l.id) >= 200 then raise exception 'This lead already has 200 notes' using errcode = '22023'; end if;
  select full_name into v_name from public.profiles where id = auth.uid();
  insert into public.lead_notes (business_id, lead_id, author_id, author_name, body, is_sample) values (l.business_id, l.id, auth.uid(), v_name, v_body, l.is_sample) returning id into v_id;
  insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title) values (l.business_id, l.id, 'note', auth.uid(), v_name, 'Added a note');
  insert into public.audit_events (business_id, actor_id, action, target) values (l.business_id, auth.uid(), 'Added a note', l.customer_name);
  return v_id;
end $$;
revoke execute on function public.add_lead_note(uuid, text) from public, anon, authenticated;
grant execute on function public.add_lead_note(uuid, text) to authenticated;
