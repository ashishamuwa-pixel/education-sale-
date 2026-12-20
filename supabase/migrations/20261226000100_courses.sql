-- Courses and batches: managers and admins add and edit them (step 8). The rules live here, not in the screen:
--   * only a manager or admin changes a course or batch; everyone in the business can read them;
--   * a course's code, name and aliases must not collide with another course's: new leads are matched to a course by exactly those words, so a clash would make the match depend on luck;
--   * the brochure link must start with https:// (it is the link the thank-you WhatsApp sends);
--   * nothing is deleted: a course or batch is switched inactive, and leads that already have the course keep it (capture simply stops matching an inactive course);
--   * a batch's date and seats stay empty until someone enters them (a past start date is allowed, so a running batch can be recorded);
--   * every change is audited (who, what, which course), and a changed brochure link gets its own line.
-- The tables used to accept direct writes from managers. That path is closed here (insert, update and delete are revoked) so nothing can skip these checks or the audit log.
-- Rolling back: drop the four functions and private.course_editor; re-grant insert, update, delete on public.courses and public.batches to authenticated and recreate courses_write and batches_write.

drop policy courses_write on public.courses;
drop policy batches_write on public.batches;
revoke insert, update, delete on public.courses, public.batches from authenticated;

create function private.course_editor() returns uuid language plpgsql stable security definer set search_path = '' as $$
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or admin can change courses' using errcode = '42501'; end if;
  return (select private.my_business_id());
end $$;
revoke execute on function private.course_editor() from public, anon, authenticated;

create function public.save_course(p_id uuid, p_code text, p_name text, p_aliases text[] default '{}', p_brochure_url text default null, p_sort_order int default null) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_biz uuid := private.course_editor(); old public.courses; v_id uuid;
  v_code text := btrim(coalesce(p_code, '')); v_name text := btrim(coalesce(p_name, '')); v_brochure text := nullif(btrim(coalesce(p_brochure_url, '')), '');
  v_aliases text[]; v_key text; v_other text; v_order int;
begin
  if char_length(v_code) not between 1 and 20 then raise exception 'The code must be 1 to 20 characters' using errcode = '22023'; end if;
  if char_length(v_name) not between 1 and 80 then raise exception 'The name must be 1 to 80 characters' using errcode = '22023'; end if;
  if v_brochure is not null and (v_brochure !~ '^https://[^[:space:]]+$' or char_length(v_brochure) > 500) then raise exception 'The brochure link must start with https:// and have no spaces' using errcode = '22023'; end if;
  if p_sort_order is not null and p_sort_order not between 0 and 1000 then raise exception 'The order must be between 0 and 1000' using errcode = '22023'; end if;
  select coalesce(array_agg(a order by a), '{}') into v_aliases from (select distinct lower(btrim(x)) as a from unnest(coalesce(p_aliases, '{}')) x) t where a <> '';
  if cardinality(v_aliases) > 10 then raise exception 'A course can have up to 10 other names' using errcode = '22023'; end if;
  if exists (select 1 from unnest(v_aliases) a where char_length(a) > 60) then raise exception 'An other name can be up to 60 characters' using errcode = '22023'; end if;

  if p_id is not null then
    select * into old from public.courses where id = p_id and business_id = v_biz for update;
    if old.id is null then raise exception 'Course not found' using errcode = '42501'; end if;
  end if;
  -- New leads are matched to a course by name, code or one of these other names, so none may be shared with another course.
  foreach v_key in array array[lower(v_name), lower(v_code)] || v_aliases loop
    select c.name into v_other from public.courses c
      where c.business_id = v_biz and c.id is distinct from p_id and (lower(c.name) = v_key or lower(c.code) = v_key or v_key = any(c.aliases)) limit 1;
    if v_other is not null then raise exception '"%" is already used by the course %', v_key, v_other using errcode = '22023'; end if;
  end loop;

  if p_id is null then
    v_order := coalesce(p_sort_order, (select coalesce(max(sort_order), 0) + 10 from public.courses where business_id = v_biz));
    insert into public.courses (business_id, code, name, aliases, brochure_url, sort_order) values (v_biz, v_code, v_name, v_aliases, v_brochure, v_order) returning id into v_id;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a course', v_name);
  else
    v_id := p_id;
    update public.courses set code = v_code, name = v_name, aliases = v_aliases, brochure_url = v_brochure, sort_order = coalesce(p_sort_order, sort_order) where id = p_id;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Edited a course', v_name);
    -- The brochure link goes out to leads on WhatsApp, so a change to it is recorded on its own.
    if old.brochure_url is distinct from v_brochure then
      insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Changed a course brochure link', v_name);
    end if;
  end if;
  return v_id;
end $$;
revoke execute on function public.save_course(uuid, text, text, text[], text, int) from public, anon, authenticated;
grant execute on function public.save_course(uuid, text, text, text[], text, int) to authenticated;

create function public.set_course_active(p_id uuid, p_active boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.course_editor(); c public.courses;
begin
  if p_active is null then raise exception 'Choose active or inactive' using errcode = '22023'; end if;
  select * into c from public.courses where id = p_id and business_id = v_biz for update;
  if c.id is null then raise exception 'Course not found' using errcode = '42501'; end if;
  if c.active = p_active then return; end if;
  update public.courses set active = p_active where id = c.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), case when p_active then 'Reactivated a course' else 'Deactivated a course' end, c.name);
end $$;
revoke execute on function public.set_course_active(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_course_active(uuid, boolean) to authenticated;

create function public.save_batch(p_id uuid, p_course uuid, p_name text, p_mode text default null, p_language text default null, p_starts_on date default null, p_seats int default null) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.course_editor(); b public.batches; c public.courses; v_name text := btrim(coalesce(p_name, '')); v_id uuid;
begin
  if char_length(v_name) not between 1 and 80 then raise exception 'The batch name must be 1 to 80 characters' using errcode = '22023'; end if;
  if p_mode is not null and p_mode not in ('online', 'offline', 'hybrid') then raise exception 'Choose online, offline or hybrid' using errcode = '22023'; end if;
  if p_language is not null and p_language not in ('en', 'hi', 'mr') then raise exception 'Choose English, Hindi or Marathi' using errcode = '22023'; end if;
  if p_starts_on is not null and p_starts_on not between date '2000-01-01' and date '2100-12-31' then raise exception 'Enter a real start date' using errcode = '22023'; end if;
  if p_seats is not null and p_seats not between 0 and 100000 then raise exception 'Seats must be a number from 0 to 100000' using errcode = '22023'; end if;
  if p_id is not null then
    select * into b from public.batches where id = p_id and business_id = v_biz for update;
    if b.id is null then raise exception 'Batch not found' using errcode = '42501'; end if;
  end if;
  select * into c from public.courses where id = coalesce(b.course_id, p_course) and business_id = v_biz;
  if c.id is null then raise exception 'Course not found' using errcode = '42501'; end if;
  if exists (select 1 from public.batches x where x.course_id = c.id and lower(x.name) = lower(v_name) and x.id is distinct from p_id) then
    raise exception 'This course already has a batch called %', v_name using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.batches (business_id, course_id, name, mode, language, starts_on, seats) values (v_biz, c.id, v_name, p_mode, p_language, p_starts_on, p_seats) returning id into v_id;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a batch', c.name || ' / ' || v_name);
  else
    v_id := p_id;
    update public.batches set name = v_name, mode = p_mode, language = p_language, starts_on = p_starts_on, seats = p_seats where id = p_id;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Edited a batch', c.name || ' / ' || v_name);
  end if;
  return v_id;
end $$;
revoke execute on function public.save_batch(uuid, uuid, text, text, text, date, int) from public, anon, authenticated;
grant execute on function public.save_batch(uuid, uuid, text, text, text, date, int) to authenticated;

create function public.set_batch_active(p_id uuid, p_active boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := private.course_editor(); b public.batches; c public.courses;
begin
  if p_active is null then raise exception 'Choose active or inactive' using errcode = '22023'; end if;
  select * into b from public.batches where id = p_id and business_id = v_biz for update;
  if b.id is null then raise exception 'Batch not found' using errcode = '42501'; end if;
  if b.active = p_active then return; end if;
  select * into c from public.courses where id = b.course_id;
  update public.batches set active = p_active where id = b.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), case when p_active then 'Reactivated a batch' else 'Deactivated a batch' end, c.name || ' / ' || b.name);
end $$;
revoke execute on function public.set_batch_active(uuid, boolean) from public, anon, authenticated;
grant execute on function public.set_batch_active(uuid, boolean) to authenticated;
