-- Step 9: Lead sources screen.
-- Adds: turning a source back on, editing its name and default course, an overview with how each arrival ended
-- (counts only; the raw payloads stay unreadable), and two small tightenings of the existing functions.
-- Rolling back: drop public.lead_source_overview, public.update_lead_source and public.activate_lead_source; recreate public.lead_source_stats
-- from 20261220000200_leads_capture.sql; recreate create_lead_source and deactivate_lead_source from the same file.

drop function public.lead_source_stats();

create function public.lead_source_overview()
returns table (source_id uuid, kind text, label text, active boolean, course_id uuid, course_name text, is_sample boolean, created_at timestamptz,
               leads_30d int, qualified_pct int, last_lead_at timestamptz, arrived_30d int, duplicate_30d int, refused_30d int, invalid_30d int)
language plpgsql stable security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') or b is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return query
  with lead_n as (
    select l.source_id as sid,
           count(*) filter (where l.created_at > now() - interval '30 days')::int as n,
           count(*) filter (where l.created_at > now() - interval '30 days' and l.stage in ('qualified', 'counselling_booked', 'admitted'))::int as q,
           max(l.created_at) as last_at
    from public.leads l where l.business_id = b and l.source_id is not null group by l.source_id),
  ev as (
    select e.source_id as sid,
           count(*) filter (where e.result = 'created')::int as created,
           count(*) filter (where e.result = 'duplicate')::int as dup,
           count(*) filter (where e.result = 'refused')::int as refused,
           count(*) filter (where e.result = 'invalid')::int as invalid
    from public.capture_events e where e.business_id = b and e.received_at > now() - interval '30 days' group by e.source_id)
  select s.id, s.kind, s.label, s.active, s.course_id, c.name, s.is_sample, s.created_at,
         coalesce(ln.n, 0), case when coalesce(ln.n, 0) = 0 then 0 else round(100.0 * ln.q / ln.n)::int end, ln.last_at,
         coalesce(ev.created, 0), coalesce(ev.dup, 0), coalesce(ev.refused, 0), coalesce(ev.invalid, 0)
  from public.lead_sources s
  left join public.courses c on c.id = s.course_id
  left join lead_n ln on ln.sid = s.id
  left join ev on ev.sid = s.id
  where s.business_id = b order by s.created_at, s.id;
end $$;

-- Adding a source: the default course, if any, must be one of this business's active courses.
create or replace function public.create_lead_source(p_kind text, p_label text, p_course uuid, p_secret_hash text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); new_id uuid;
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can add lead sources' using errcode = '42501';
  end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = b and c.active) then
    raise exception 'Pick one of your active courses' using errcode = '22023';
  end if;
  insert into public.lead_sources (business_id, kind, label, course_id, secret_hash) values (b, p_kind, left(trim(p_label), 80), p_course, p_secret_hash)
  returning id into new_id;
  insert into public.audit_events (business_id, actor_id, action, target, severity) values (b, auth.uid(), 'Added lead source', p_label, 'warning');
  return new_id;
end $$;

create function public.update_lead_source(p_source uuid, p_label text, p_course uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); s public.lead_sources; v_label text := btrim(coalesce(p_label, ''));
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can change lead sources' using errcode = '42501';
  end if;
  if char_length(v_label) not between 1 and 80 then raise exception 'The name must be 1 to 80 characters' using errcode = '22023'; end if;
  select * into s from public.lead_sources where id = p_source and business_id = b for update;
  if s.id is null then raise exception 'Source not found' using errcode = '22023'; end if;
  -- Keeping the course it already has is always fine; choosing a different one needs an active course of this business.
  if p_course is not null and p_course is distinct from s.course_id
     and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = b and c.active) then
    raise exception 'Pick one of your active courses' using errcode = '22023';
  end if;
  if v_label = s.label and p_course is not distinct from s.course_id then return; end if;
  update public.lead_sources set label = v_label, course_id = p_course where id = s.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (b, auth.uid(), 'Edited lead source', v_label);
end $$;

create function public.activate_lead_source(p_source uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); s public.lead_sources;
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can turn on lead sources' using errcode = '42501';
  end if;
  select * into s from public.lead_sources where id = p_source and business_id = b for update;
  if s.id is null then raise exception 'Source not found' using errcode = '22023'; end if;
  if s.active then return; end if;
  update public.lead_sources set active = true where id = s.id;
  insert into public.audit_events (business_id, actor_id, action, target, severity) values (b, auth.uid(), 'Turned on lead source', s.label, 'warning');
end $$;

-- Turning off something already off does nothing and logs nothing.
create or replace function public.deactivate_lead_source(p_source uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); s public.lead_sources;
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can turn off lead sources' using errcode = '42501';
  end if;
  select * into s from public.lead_sources where id = p_source and business_id = b for update;
  if s.id is null then raise exception 'Source not found' using errcode = '22023'; end if;
  if not s.active then return; end if;
  update public.lead_sources set active = false where id = s.id;
  insert into public.audit_events (business_id, actor_id, action, target, severity) values (b, auth.uid(), 'Turned off lead source', s.label, 'warning');
end $$;

revoke execute on function public.lead_source_overview(), public.update_lead_source(uuid, text, uuid), public.activate_lead_source(uuid) from public, anon, authenticated;
grant execute on function public.lead_source_overview(), public.update_lead_source(uuid, text, uuid), public.activate_lead_source(uuid) to authenticated;
