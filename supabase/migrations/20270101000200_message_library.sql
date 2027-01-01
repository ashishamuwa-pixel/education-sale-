-- The message library, step 2 of 6 (nothing is sent in this step). The words of the WhatsApp and email steps on the Timeline are written here, checked by a person
-- (draft -> in review -> approved) and kept. From step 3 on, only APPROVED messages can ever be used; editing an approved message sends it back to draft.
-- A message has one to three short parts (WhatsApp) or a subject and a body (email), in one language, for one stage, optionally for one course. The only words that
-- change from lead to lead are {first_name} and {course}: there is no fee, date or offer placeholder, so the CRM can never make one up.
-- Changed only through the audited functions below (managers and admins); everybody in the business can read.
--
-- Rolling back: drop function public.save_message_template(uuid, int, text, text, text, text, uuid, text, jsonb), public.set_message_status(uuid, text); drop table public.message_templates.

create table public.message_templates (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  channel text not null check (channel in ('whatsapp', 'email')),
  stage text not null check (stage in ('new_lead', 'interested', 'counselling_booked', 'admitted')),
  name text not null check (char_length(name) between 1 and 40),
  language text not null check (language in ('en', 'hi', 'mr')),
  course_id uuid references public.courses on delete set null,   -- null: for every course
  subject text check (subject is null or char_length(subject) between 1 and 120),
  parts jsonb not null check (jsonb_typeof(parts) = 'array' and jsonb_array_length(parts) between 1 and 3),
  status text not null default 'draft' check (status in ('draft', 'in_review', 'approved', 'retired')),
  version int not null default 1,
  is_sample boolean not null default false,
  created_by uuid references public.profiles on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references public.profiles on delete set null,
  updated_at timestamptz not null default now(),
  approved_by uuid references public.profiles on delete set null,
  approved_at timestamptz,
  check ((channel = 'email') = (subject is not null))
);
create index message_templates_business_idx on public.message_templates (business_id, channel, stage);
create index message_templates_course_idx on public.message_templates (course_id);
create index message_templates_created_by_idx on public.message_templates (created_by);
create index message_templates_updated_by_idx on public.message_templates (updated_by);
create index message_templates_approved_by_idx on public.message_templates (approved_by);

alter table public.message_templates enable row level security;
create policy message_templates_read on public.message_templates for select to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id()));
revoke all on public.message_templates from public, anon, authenticated;
grant select on public.message_templates to authenticated;

-- Checks one piece of text the same way packages/shared/src/messages.ts does. Returns the plain-words problem, or null.
create function private.message_text_problem(p_text text, p_label text) returns text language sql immutable set search_path = '' as $$
  select case
    when regexp_replace(p_text, '\{(first_name|course)\}', '', 'g') ~ '\{[^{}]*\}'
      then substring(regexp_replace(p_text, '\{(first_name|course)\}', '', 'g') from '\{[^{}]*\}') || ' is not one of the words that can change. Use {first_name} or {course}'
    when regexp_replace(p_text, '\{(first_name|course)\}', '', 'g') ~ '[{}]' then 'A curly bracket is left open. Each { needs a } after it'
    when p_text ~* 'http://' then 'Use https links only'
    else null end $$;

create function public.save_message_template(p_id uuid, p_version int, p_channel text, p_stage text, p_name text, p_language text, p_course uuid, p_subject text, p_parts jsonb)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id()); v_name text := btrim(coalesce(p_name, '')); v_subject text := nullif(btrim(coalesce(p_subject, '')), '');
  v_email boolean := p_channel = 'email'; v_clean jsonb := '[]'::jsonb; v_part text; v_i int := 0; v_problem text; v_row public.message_templates; v_was text; v_max int := case when p_channel = 'email' then 4000 else 500 end;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change a message' using errcode = '42501'; end if;
  if p_channel is null or p_channel not in ('whatsapp', 'email') then raise exception 'Choose WhatsApp or email' using errcode = '22023'; end if;
  if p_stage is null or p_stage not in ('new_lead', 'interested', 'counselling_booked', 'admitted') then raise exception 'Choose one of the four stages' using errcode = '22023'; end if;
  if char_length(v_name) not between 1 and 40 or v_name ~ '[\x00-\x1f\x7f]' then raise exception 'Give it a name of 1 to 40 characters, like Follow-up' using errcode = '22023'; end if;
  if p_language is null or p_language not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi or Marathi' using errcode = '22023'; end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = v_biz) then raise exception 'Choose a course from the list, or all courses' using errcode = '22023'; end if;
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' then raise exception 'Send the words as a list of texts' using errcode = '22023'; end if;
  if v_email then
    if v_subject is null or char_length(v_subject) > 120 or v_subject ~ '[\x00-\x1f\x7f]' then raise exception 'An email needs a subject of 1 to 120 characters on one line' using errcode = '22023'; end if;
    v_problem := private.message_text_problem(v_subject, 'subject'); if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;
    if jsonb_array_length(p_parts) <> 1 then raise exception 'An email has one body' using errcode = '22023'; end if;
  else
    if v_subject is not null then raise exception 'A WhatsApp message has no subject' using errcode = '22023'; end if;
    if jsonb_array_length(p_parts) not between 1 and 3 then raise exception 'A WhatsApp message has 1 to 3 parts' using errcode = '22023'; end if;
  end if;
  for v_i in 0 .. jsonb_array_length(p_parts) - 1 loop
    if jsonb_typeof(p_parts -> v_i) <> 'string' then raise exception 'Send the words as a list of texts' using errcode = '22023'; end if;
    v_part := btrim(p_parts ->> v_i);
    if char_length(v_part) < 1 then
      v_problem := case when v_email then 'The email body is empty' else format('Part %s is empty', v_i + 1) end;
      raise exception '%', v_problem using errcode = '22023';
    end if;
    if char_length(v_part) > v_max then
      v_problem := case when v_email then 'The body can be at most 4000 characters' else format('Part %s can be at most 500 characters', v_i + 1) end;
      raise exception '%', v_problem using errcode = '22023';
    end if;
    if v_part ~ '[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]' then raise exception 'Remove the hidden characters' using errcode = '22023'; end if;
    if not v_email and v_part ~ '[\r\n\t]' then raise exception 'Part % must be one line: WhatsApp does not allow line breaks inside a part', v_i + 1 using errcode = '22023'; end if;
    v_problem := private.message_text_problem(v_part, 'body'); if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;
    v_clean := v_clean || to_jsonb(v_part);
  end loop;

  if p_id is null then
    insert into public.message_templates (business_id, channel, stage, name, language, course_id, subject, parts, created_by, updated_by)
      values (v_biz, p_channel, p_stage, v_name, p_language, p_course, v_subject, v_clean, auth.uid(), auth.uid()) returning * into v_row;
  else
    select * into v_row from public.message_templates where id = p_id and business_id = v_biz for update;
    if not found then raise exception 'Message not found' using errcode = '42501'; end if;
    if p_version is distinct from v_row.version then raise exception 'Someone else changed this message. Reload it and try again' using errcode = '40001'; end if;
    v_was := v_row.status;
    update public.message_templates set channel = p_channel, stage = p_stage, name = v_name, language = p_language, course_id = p_course, subject = v_subject, parts = v_clean,
      status = 'draft', approved_by = null, approved_at = null, version = version + 1, updated_by = auth.uid(), updated_at = now()
      where id = p_id returning * into v_row;
  end if;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_id is null then 'Wrote a message' else 'Edited a message' end,
            format('%s, %s, %s, %s%s', p_channel, p_stage, v_name, p_language, case when v_was is not null and v_was <> 'draft' then ' (sent back to draft)' else '' end));
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

create function public.set_message_status(p_id uuid, p_to text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_role text := (select private.my_role()); v_row public.message_templates;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v_role not in ('admin', 'manager') then raise exception 'Only a manager or an admin can change a message' using errcode = '42501'; end if;
  if p_to is null or p_to not in ('draft', 'in_review', 'approved', 'retired') then raise exception 'Choose draft, in review, approved or retired' using errcode = '22023'; end if;
  select * into v_row from public.message_templates where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Message not found' using errcode = '42501'; end if;
  if not ((v_row.status = 'draft' and p_to in ('in_review', 'retired')) or (v_row.status = 'in_review' and p_to in ('approved', 'draft'))
          or (v_row.status = 'approved' and p_to = 'retired') or (v_row.status = 'retired' and p_to = 'draft')) then
    raise exception 'A % message cannot become %', replace(v_row.status, '_', ' '), replace(p_to, '_', ' ') using errcode = '22023';
  end if;
  if p_to = 'approved' and v_row.updated_by = auth.uid() and v_role <> 'admin' then raise exception 'Someone else must approve a message you wrote' using errcode = '42501'; end if;
  update public.message_templates set status = p_to, updated_at = now(),
    approved_by = case when p_to = 'approved' then auth.uid() when p_to = 'draft' then null else approved_by end,
    approved_at = case when p_to = 'approved' then now() when p_to = 'draft' then null else approved_at end
    where id = p_id returning * into v_row;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), 'Moved a message to ' || replace(p_to, '_', ' '), format('%s, %s, %s, %s', v_row.channel, v_row.stage, v_row.name, v_row.language));
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'version', v_row.version);
end $$;

revoke execute on function private.message_text_problem(text, text) from public, anon, authenticated;
revoke execute on function public.save_message_template(uuid, int, text, text, text, text, uuid, text, jsonb), public.set_message_status(uuid, text) from public, anon, authenticated;
grant execute on function public.save_message_template(uuid, int, text, text, text, text, uuid, text, jsonb), public.set_message_status(uuid, text) to authenticated;
