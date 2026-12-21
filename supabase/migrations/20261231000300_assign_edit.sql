-- Step 16: assigning an owner and editing a lead.
-- 1. A lead's owner changes only through assign_lead_owner (one lead) or assign_leads (up to 100, managers and admins). Managers and admins assign anyone
--    active in the business, or put the lead back in the unassigned pool; a counsellor can only take an unassigned lead for themselves. A person who has taken over
--    a chat passes that with the lead (automation stays stopped); a lead with a taken-over chat cannot go to the pool.
-- 2. A lead's name, email, language and course change only through update_lead_details (managers and admins any lead, a counsellor their own).
--    The phone number cannot be edited. The direct-edit door (UPDATE on those columns) is closed for the app's users.
-- 3. The history line for an edit now says what changed (never the email address itself).
-- 4. The new owner gets a notification (kind lead_assigned) unless they assigned the lead to themselves.
-- Rolling back: drop the functions below; restore private.lead_audit from 20261220000200_leads_capture.sql; restore the notifications_kind_check from
--   20261223000100_whatsapp_inbox.sql; grant update (customer_name, email, language, course_id, stage, next_step) on public.leads to authenticated;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('hot_lead', 'lead_replied', 'counselling_booked', 'slot_change_requested', 'handoff_failed', 'message_failed', 'lead_assigned'));

revoke update (customer_name, email, language, course_id, stage, next_step) on public.leads from authenticated;

-- ── History: the edit line says what changed ──
create or replace function private.lead_audit() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  captured boolean := current_setting('crm.capture', true) = '1';  -- set only inside capture_row
  actor_name text := coalesce((select full_name from public.profiles where id = auth.uid()), case when captured then 'Lead capture' else 'System' end);
  stage_label jsonb := '{"new_lead":"New lead","ai_calling":"AI calling","qualified":"Qualified","counselling_booked":"Counselling booked","admitted":"Admitted","lost":"Lost","nurture":"Nurture"}';
  lang_label jsonb := '{"en":"English","hi":"Hindi","mr":"Marathi"}';
  parts text[] := array[]::text[];
begin
  if tg_op = 'INSERT' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'created', auth.uid(), actor_name,
            case when captured then 'Received from ' || coalesce((select s.label from public.lead_sources s where s.id = new.source_id), new.source)
                 else 'Added manually' end);
    insert into public.audit_events (business_id, actor_id, action, target) values (new.business_id, auth.uid(), 'Created lead', new.customer_name);
    return new;
  end if;
  if new.stage is distinct from old.stage then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, meta)
    values (new.business_id, new.id, 'stage', auth.uid(), actor_name, 'Moved to ' || (stage_label ->> new.stage), jsonb_build_object('from', old.stage, 'to', new.stage));
  end if;
  if new.owner_id is distinct from old.owner_id then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'assignment', auth.uid(), actor_name,
            coalesce('Assigned to ' || (select full_name from public.profiles where id = new.owner_id), 'Moved to the unassigned pool'));
  end if;
  if (new.customer_name, new.email, new.language, new.course_id) is distinct from (old.customer_name, old.email, old.language, old.course_id) then
    if new.customer_name is distinct from old.customer_name then parts := parts || ('Name changed from ' || old.customer_name || ' to ' || new.customer_name)::text; end if;
    if new.email is distinct from old.email then parts := parts || 'Email updated'::text; end if;   -- never the address itself
    if new.language is distinct from old.language then parts := parts || ('Language ' || coalesce('changed to ' || (lang_label ->> new.language), 'cleared')); end if;
    if new.course_id is distinct from old.course_id then
      parts := parts || ('Course changed from ' || coalesce((select name from public.courses where id = old.course_id), 'none') || ' to ' || coalesce((select name from public.courses where id = new.course_id), 'none'));
    end if;
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'edit', auth.uid(), actor_name, array_to_string(parts, '. '));
  end if;
  if new.temperature is distinct from old.temperature and new.temperature is not null then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'automation', auth.uid(), actor_name, 'Scored ' || initcap(new.temperature));
  end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (new.business_id, auth.uid(), 'Updated lead', new.customer_name);
  return new;
end $$;

-- ── Who can be chosen: active people in the caller's business, alphabetical. Managers and admins only. ──
-- atLimit says only whether the person already holds the business's open-lead limit (a warning, not a ranking: no counts leave the database).
create function public.assignable_people() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'isSample', p.is_sample,
            'atLimit', (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost')) >= b.max_open_leads) order by lower(p.full_name), p.id)
          from public.profiles p join public.businesses b on b.id = p.business_id where p.business_id = v_biz and p.status = 'active'), '[]'::jsonb);
end $$;

-- An active person in the caller's business, or an error. Returns their name.
create function private.assign_target(p_owner uuid) returns text language plpgsql stable security definer set search_path = '' as $$
declare v text;
begin
  select full_name into v from public.profiles where id = p_owner and business_id = (select private.my_business_id()) and status = 'active';
  if v is null then raise exception 'Pick an active person from this business' using errcode = '22023'; end if;
  return v;
end $$;

-- Gives one lead to a person (or the pool). Locks the lead. Returns whether anything changed.
create function private.assign_apply(p_lead uuid, p_owner uuid, p_owner_name text, p_notify boolean, p_claim boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_me text := (select full_name from public.profiles where id = auth.uid());
begin
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if p_claim and l.owner_id is not null and l.owner_id <> auth.uid() then raise exception 'This lead already has an owner' using errcode = '42501'; end if;
  if l.owner_id is not distinct from p_owner then return false; end if;
  if p_owner is null and l.taken_over_by is not null then raise exception 'Someone has taken over this chat. Assign the lead to a person instead.' using errcode = '22023'; end if;
  -- A person who took over the chat hands that over with the lead; automation stays stopped.
  update public.leads set owner_id = p_owner, last_activity_at = now(),
    taken_over_by = case when l.taken_over_by is null then null else p_owner end,
    next_step = case when l.taken_over_by is null then next_step else 'With ' || p_owner_name end
  where id = l.id;
  if p_notify and p_owner is not null and p_owner <> auth.uid() then
    insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
    values (l.business_id, p_owner, l.id, 'lead_assigned', 'Lead assigned to you: ' || l.customer_name, 'Assigned by ' || v_me);
  end if;
  return true;
end $$;

create function public.assign_lead_owner(p_lead uuid, p_owner uuid) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_role text := (select private.my_role()); v_name text; v_lead text; v_changed boolean;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if v_role = 'counsellor' and p_owner is distinct from auth.uid() then
    raise exception 'You can take an unassigned lead for yourself. Ask a manager to assign leads to other people.' using errcode = '42501';
  end if;
  v_name := case when p_owner is null then null else private.assign_target(p_owner) end;
  v_changed := private.assign_apply(p_lead, p_owner, v_name, true, v_role = 'counsellor');
  if v_changed then
    select customer_name into v_lead from public.leads where id = p_lead;
    insert into public.audit_events (business_id, actor_id, action, target)
    values ((select private.my_business_id()), auth.uid(), 'Assigned a lead', v_lead || ' to ' || coalesce(v_name, 'the unassigned pool'));
  end if;
  return v_changed;
end $$;

-- Managers and admins: up to 100 leads at once. A lead that cannot move (not found, or its chat is taken over and the target is the pool) is counted, not fatal.
create function public.assign_leads(p_leads uuid[], p_owner uuid) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_name text; v_id uuid; v_changed int := 0; v_same int := 0; v_blocked int := 0; v_me text := (select full_name from public.profiles where id = auth.uid()); v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only managers and admins can assign leads' using errcode = '42501'; end if;
  if p_leads is null or cardinality(p_leads) = 0 then raise exception 'Pick at least one lead' using errcode = '22023'; end if;
  if cardinality(p_leads) > 100 then raise exception 'Assign up to 100 leads at a time' using errcode = '22023'; end if;
  v_name := case when p_owner is null then null else private.assign_target(p_owner) end;
  for v_id in select distinct x from unnest(p_leads) as x order by x loop
    begin
      if private.assign_apply(v_id, p_owner, v_name, false, false) then v_changed := v_changed + 1; else v_same := v_same + 1; end if;
    exception when sqlstate '22023' or sqlstate '42501' then v_blocked := v_blocked + 1;
    end;
  end loop;
  if v_changed > 0 then
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Assigned leads', v_changed || ' leads to ' || coalesce(v_name, 'the unassigned pool'));
    if p_owner is not null and p_owner <> auth.uid() then
      insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
      values (v_biz, p_owner, null, 'lead_assigned', case when v_changed = 1 then '1 lead assigned to you' else v_changed || ' leads assigned to you' end, 'Assigned by ' || v_me);
    end if;
  end if;
  return jsonb_build_object('changed', v_changed, 'unchanged', v_same, 'blocked', v_blocked);
end $$;

-- ── Edit name, email, language and course ──
create function public.update_lead_details(p_lead uuid, p_name text, p_email text, p_language text, p_course uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_name text := btrim(coalesce(p_name, '')); v_email text := nullif(btrim(coalesce(p_email, '')), '');
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can edit your own leads' using errcode = '42501'; end if;
  if length(v_name) not between 2 and 80 then raise exception 'The name must be 2 to 80 characters' using errcode = '22023'; end if;
  if v_email is not null and (length(v_email) > 200 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$') then raise exception 'Give a proper email address, or leave it empty' using errcode = '22023'; end if;
  if p_language is not null and p_language not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi, Marathi or not known' using errcode = '22023'; end if;
  if p_course is distinct from l.course_id and p_course is not null
     and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = l.business_id and c.active) then
    raise exception 'Choose an active course, or none' using errcode = '22023';
  end if;
  if (v_name, v_email, p_language, p_course) is not distinct from (l.customer_name, l.email, l.language, l.course_id) then return false; end if;
  update public.leads set customer_name = v_name, email = v_email, language = p_language, course_id = p_course where id = l.id;
  return true;
end $$;

revoke execute on function private.assign_target(uuid), private.assign_apply(uuid, uuid, text, boolean, boolean) from public, anon, authenticated;
revoke execute on function public.assignable_people(), public.assign_lead_owner(uuid, uuid), public.assign_leads(uuid[], uuid), public.update_lead_details(uuid, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function public.assignable_people(), public.assign_lead_owner(uuid, uuid), public.assign_leads(uuid[], uuid), public.update_lead_details(uuid, text, text, text, uuid) to authenticated;
