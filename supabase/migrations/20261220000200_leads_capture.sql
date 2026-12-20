-- Leads, their history, and lead capture: five sources, each with a private address and a secret.
-- The secret is checked by the API (HMAC with the CAPTURE_SECRET environment variable, compared in constant time);
-- only then does the API call capture_lead(), which is executable by the service role alone. The database never holds a
-- usable secret, and a leaked database dump cannot be replayed against the capture address.
-- Rollback: drop view public.lead_list; drop table public.capture_events, public.lead_sources, public.timeline_events,
--   public.audit_events, public.leads cascade; drop the functions created below.

-- Same rule as toE164 in packages/shared/src/phone.ts (apps/api/test/phone-parity.test.ts keeps them equal).
create function private.normalize_phone(p text) returns text language sql immutable set search_path = '' as $$
  select case
    when v ~ '^(\+?91|0)?[6-9][0-9]{9}$' then '+91' || right(v, 10)
    when v ~ '^\+91' then null
    when v ~ '^\+[1-9][0-9]{7,14}$' then v
  end
  from (select regexp_replace(regexp_replace(regexp_replace(coalesce(p, ''), '[\s().-]', '', 'g'), '^[^0-9+]+', ''), '^00', '+') as v) n $$;

create function private.normalize_language(p text) returns text language sql immutable set search_path = '' as $$
  select case lower(trim(coalesce(p, '')))
    when 'en' then 'en' when 'eng' then 'en' when 'english' then 'en'
    when 'hi' then 'hi' when 'hin' then 'hi' when 'hindi' then 'hi' when 'हिन्दी' then 'hi' when 'हिंदी' then 'hi'
    when 'mr' then 'mr' when 'mar' then 'mr' when 'marathi' then 'mr' when 'मराठी' then 'mr'
  end $$;

-- Same form as maskPhone in packages/shared/src/phone.ts.
create function private.mask_phone(p text) returns text language sql immutable set search_path = '' as $$
  select case when p like '+91%' then '+91 ' || substr(right(p, 10), 1, 2) || '•• ••' || right(p, 4)
              else left(p, 3) || '•• ••' || right(p, 4) end $$;

create table public.lead_sources (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  kind text not null check (kind in ('meta_lead_ads', 'website_form', 'whatsapp_click_to_chat', 'google_business_profile', 'csv_import')),
  label text not null check (length(label) between 1 and 80),
  course_id uuid references public.courses on delete set null,  -- used when a lead does not name a course
  secret_hash text not null check (secret_hash ~ '^[0-9a-f]{64}$'),
  active boolean not null default true,
  last_lead_at timestamptz,
  is_sample boolean not null default false,
  created_at timestamptz not null default now()
);
create index lead_sources_business_id_idx on public.lead_sources (business_id);
create index lead_sources_course_id_idx on public.lead_sources (course_id);

create table public.leads (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  course_id uuid references public.courses on delete set null,   -- null: the lead did not say which course
  customer_name text not null check (length(customer_name) between 2 and 80),
  phone_e164 text not null check (phone_e164 ~ '^\+91[6-9][0-9]{9}$' or (phone_e164 ~ '^\+[1-9][0-9]{7,14}$' and phone_e164 !~ '^\+91')),
  email text,
  language text check (language in ('en', 'hi', 'mr')),
  source text not null check (source in ('meta_lead_ads', 'website_form', 'whatsapp_click_to_chat', 'google_business_profile', 'csv_import', 'manual')),
  source_id uuid references public.lead_sources on delete set null,
  stage text not null default 'new_lead' check (stage in ('new_lead', 'ai_calling', 'qualified', 'counselling_booked', 'admitted', 'lost', 'nurture')),
  -- Scored from the AI call result (set by the automation adapter, never typed in).
  temperature text check (temperature in ('hot', 'warm', 'cool')),
  owner_id uuid references public.profiles on delete set null,
  -- A human has taken over the call or chat: automation stops talking to this lead.
  taken_over_by uuid references public.profiles on delete set null,
  taken_over_at timestamptz,
  call_attempts int not null default 0,
  last_call_at timestamptz,
  next_step text not null default 'First contact',
  enquiry jsonb not null default '{}',   -- what the lead typed: message, and the course text if we did not recognise it
  last_activity_at timestamptz not null default now(),
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Not unique: the duplicate check runs in capture_row under a lock, and a person may save a known duplicate on purpose.
create index leads_business_phone_idx on public.leads (business_id, phone_e164);
create index leads_business_activity_idx on public.leads (business_id, last_activity_at desc);
create index leads_course_id_idx on public.leads (course_id);
create index leads_source_id_idx on public.leads (source_id);
create index leads_owner_open_idx on public.leads (owner_id) where stage not in ('admitted', 'lost');
create index leads_taken_over_by_idx on public.leads (taken_over_by);

create table public.timeline_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  kind text not null check (kind in ('created', 'stage', 'ai_call', 'call', 'whatsapp', 'note', 'assignment', 'counselling', 'edit', 'takeover', 'automation')),
  actor_id uuid references public.profiles on delete set null,
  actor_name text not null,
  title text not null,
  body text,
  meta jsonb,
  at timestamptz not null default now()
);
create index timeline_events_lead_at_idx on public.timeline_events (lead_id, at desc);
create index timeline_events_business_id_idx on public.timeline_events (business_id);
create index timeline_events_actor_id_idx on public.timeline_events (actor_id);

create table public.audit_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid references public.businesses on delete cascade,
  actor_id uuid references public.profiles on delete set null,
  action text not null,
  target text not null,
  severity text not null default 'info' check (severity in ('info', 'warning', 'critical')),
  at timestamptz not null default now()
);
create index audit_events_business_at_idx on public.audit_events (business_id, at desc);
create index audit_events_actor_id_idx on public.audit_events (actor_id);

-- Raw payloads kept 30 days for replay and support; read with the service role only.
create table public.capture_events (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  source_id uuid not null references public.lead_sources on delete cascade,
  received_at timestamptz not null default now(),
  payload jsonb not null,
  result text not null check (result in ('created', 'duplicate', 'refused', 'invalid')),
  lead_id uuid references public.leads on delete set null
);
create index capture_events_source_received_idx on public.capture_events (source_id, received_at desc);
create index capture_events_business_id_idx on public.capture_events (business_id);
create index capture_events_lead_id_idx on public.capture_events (lead_id);

create trigger leads_touch before update on public.leads for each row execute function private.touch_updated_at();

-- ── History: written by a trigger, in the same statement as the change, so it can't be skipped ──
create function private.lead_audit() returns trigger language plpgsql security definer set search_path = '' as $$
declare
  captured boolean := current_setting('crm.capture', true) = '1';  -- set only inside capture_row
  actor_name text := coalesce((select full_name from public.profiles where id = auth.uid()), case when captured then 'Lead capture' else 'System' end);
  stage_label jsonb := '{"new_lead":"New lead","ai_calling":"AI calling","qualified":"Qualified","counselling_booked":"Counselling booked","admitted":"Admitted","lost":"Lost","nurture":"Nurture"}';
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
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'edit', auth.uid(), actor_name, 'Details updated');
  end if;
  if new.temperature is distinct from old.temperature and new.temperature is not null then
    insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title)
    values (new.business_id, new.id, 'automation', auth.uid(), actor_name, 'Scored ' || initcap(new.temperature));
  end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (new.business_id, auth.uid(), 'Updated lead', new.customer_name);
  return new;
end $$;
create trigger leads_audit after insert or update on public.leads for each row execute function private.lead_audit();

-- ── Permissions ──
alter table public.lead_sources enable row level security;
alter table public.leads enable row level security;
alter table public.timeline_events enable row level security;
alter table public.audit_events enable row level security;
alter table public.capture_events enable row level security;
revoke all on public.lead_sources, public.leads, public.timeline_events, public.audit_events, public.capture_events from anon, authenticated;
-- Nobody reads the raw number (it comes through lead_list, masked unless you own the lead, or the audited reveal),
-- and nobody reads a source's secret hash. System fields (stage scoring, call counts, take-over) change through functions.
grant select (id, business_id, course_id, customer_name, email, language, source, source_id, stage, temperature, owner_id, taken_over_by,
              taken_over_at, call_attempts, last_call_at, next_step, enquiry, last_activity_at, is_sample, created_at, updated_at) on public.leads to authenticated;
grant update (customer_name, email, language, course_id, stage, next_step) on public.leads to authenticated;
grant select (id, business_id, kind, label, course_id, active, last_lead_at, is_sample, created_at) on public.lead_sources to authenticated;
grant select on public.timeline_events, public.audit_events to authenticated;

-- Can the caller see this lead? Admins and managers see every lead; a counsellor sees their own and the unassigned pool.
create function private.can_see_lead(p_business uuid, p_owner uuid) returns boolean language sql stable set search_path = '' as $$
  select (select private.is_active()) and p_business = (select private.my_business_id())
         and ((select private.my_role()) in ('admin', 'manager') or p_owner = auth.uid() or p_owner is null) $$;
grant execute on function private.can_see_lead(uuid, uuid) to authenticated, service_role;

create policy leads_read on public.leads for select to authenticated using (private.can_see_lead(business_id, owner_id));
create policy leads_update on public.leads for update to authenticated
  using ((select private.is_active()) and business_id = (select private.my_business_id())
         and ((select private.my_role()) in ('admin', 'manager') or owner_id = auth.uid()))
  with check (business_id = (select private.my_business_id()));
create policy lead_sources_read on public.lead_sources for select to authenticated using (
  (select private.is_active()) and business_id = (select private.my_business_id()) and (select private.my_role()) in ('admin', 'manager'));
create policy timeline_read on public.timeline_events for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));
create policy audit_read on public.audit_events for select to authenticated using (
  (select private.is_active()) and business_id = (select private.my_business_id()) and (select private.my_role()) in ('admin', 'manager'));

-- The list the screens read: the number is whole only for the lead's owner, masked for everyone else.
create view public.lead_list with (security_barrier = true) as
select l.id, l.business_id, l.course_id, l.customer_name,
       case when l.owner_id = auth.uid() then l.phone_e164 else private.mask_phone(l.phone_e164) end as phone,
       (l.owner_id is distinct from auth.uid()) as phone_masked,
       l.email, l.language, l.source, l.source_id, l.stage, l.temperature, l.owner_id, l.taken_over_by, l.taken_over_at,
       l.call_attempts, l.last_call_at, l.next_step, l.enquiry, l.last_activity_at, l.is_sample, l.created_at
from public.leads l
where (select private.is_active()) and l.business_id = (select private.my_business_id())
  and ((select private.my_role()) in ('admin', 'manager') or l.owner_id = auth.uid() or l.owner_id is null);
revoke all on public.lead_list from anon, authenticated;
grant select on public.lead_list to authenticated;

-- A manager or admin may look at a number they do not own; the owner needs no reveal. Each look is audited.
create function public.reveal_phone(p_lead uuid) returns text language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  if l.owner_id is distinct from auth.uid() then
    if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only the lead''s owner can see the number' using errcode = '42501'; end if;
    insert into public.audit_events (business_id, actor_id, action, target, severity) values (l.business_id, auth.uid(), 'Showed phone number', l.customer_name, 'warning');
  end if;
  return l.phone_e164;
end $$;

-- ── Taking turns: the active counsellor with the fewest open leads under the limit; a tie goes to whoever got one longest ago ──
create function private.assign_lead(p_business uuid) returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare picked uuid;
begin
  perform pg_advisory_xact_lock(hashtext('assign:' || p_business::text));  -- two captures at once can't pick the same person on stale counts
  select p.id into picked
  from public.profiles p join public.businesses b on b.id = p.business_id
  where b.id = p_business and b.assignment_rule = 'round_robin' and p.role = 'counsellor' and p.status = 'active'
    and (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost')) < b.max_open_leads
  order by (select count(*) from public.leads l where l.owner_id = p.id and l.stage not in ('admitted', 'lost')), p.last_assigned_at nulls first, p.id
  limit 1;
  if picked is not null then update public.profiles set last_assigned_at = clock_timestamp() where id = picked; end if;
  return picked;
end $$;

-- ── One incoming lead: clean it, find a duplicate, or create the lead and give it an owner ──
create function private.capture_row(s public.lead_sources, p_payload jsonb) returns table (result text, lead_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_name text; v_phone text; v_email text; v_course_text text; v_msg text; v_lang text;
  v_course uuid; v_existing uuid; v_created uuid; v_owner uuid; v_rule text;
begin
  -- Keep only the known fields, trimmed to size, whatever was sent (this function is also reached by file import).
  p_payload := jsonb_strip_nulls(jsonb_build_object('name', left(p_payload ->> 'name', 200), 'phone', left(p_payload ->> 'phone', 40),
    'email', left(p_payload ->> 'email', 200), 'course', left(p_payload ->> 'course', 120), 'language', left(p_payload ->> 'language', 40),
    'message', left(p_payload ->> 'message', 2000)));
  v_phone := private.normalize_phone(p_payload ->> 'phone');
  if v_phone is null then
    insert into public.capture_events (business_id, source_id, payload, result) values (s.business_id, s.id, p_payload, 'invalid');
    return query select 'invalid'::text, null::uuid; return;
  end if;
  -- A phone-only lead (a WhatsApp click-to-chat, say) is still a lead: it gets a placeholder name.
  v_name := left(trim(coalesce(p_payload ->> 'name', '')), 80);
  if length(v_name) < 2 then v_name := 'Lead ' || right(v_phone, 4); end if;
  v_email := nullif(trim(coalesce(p_payload ->> 'email', '')), '');
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then v_email := null; end if;
  v_msg := nullif(trim(coalesce(p_payload ->> 'message', '')), '');
  v_lang := private.normalize_language(p_payload ->> 'language');

  v_course_text := lower(trim(coalesce(p_payload ->> 'course', '')));
  if v_course_text <> '' then
    select c.id into v_course from public.courses c
    where c.business_id = s.business_id and c.active
      and (lower(c.name) = v_course_text or lower(c.code) = v_course_text or exists (select 1 from unnest(c.aliases) a where lower(a) = v_course_text))
    order by c.sort_order limit 1;
  end if;
  v_course := coalesce(v_course, s.course_id);

  -- One capture at a time per phone in a business, so two posts at once can't create two leads.
  perform pg_advisory_xact_lock(hashtext(s.business_id::text || v_phone));
  -- Same phone and same course is the same person asking again. No course named: any earlier lead of that phone. Another course: a new lead.
  select l.id into v_existing from public.leads l
  where l.business_id = s.business_id and l.phone_e164 = v_phone and (v_course is null or l.course_id is not distinct from v_course)
  order by l.created_at desc limit 1;
  if v_existing is not null then
    if not exists (select 1 from public.timeline_events t where t.lead_id = v_existing and t.title like 'Enquired again via %' and t.at > now() - interval '1 day') then
      insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
      values (s.business_id, v_existing, 'note', 'Lead capture', 'Enquired again via ' || s.label, left(v_msg, 1000));
    end if;
    update public.leads set last_activity_at = now() where id = v_existing;
    insert into public.capture_events (business_id, source_id, payload, result, lead_id) values (s.business_id, s.id, p_payload, 'duplicate', v_existing);
    return query select 'duplicate'::text, v_existing; return;
  end if;

  v_owner := private.assign_lead(s.business_id);
  perform set_config('crm.capture', '1', true);
  insert into public.leads (business_id, course_id, customer_name, phone_e164, email, language, source, source_id, owner_id, enquiry)
  values (s.business_id, v_course, v_name, v_phone, v_email, v_lang, s.kind, s.id, v_owner,
          jsonb_strip_nulls(jsonb_build_object('message', left(v_msg, 1000),
            'course_text', case when v_course_text <> '' and not exists (select 1 from public.courses c where c.id = v_course and
              (lower(c.name) = v_course_text or lower(c.code) = v_course_text or exists (select 1 from unnest(c.aliases) a where lower(a) = v_course_text)))
              then left(p_payload ->> 'course', 120) end)))
  returning id into v_created;
  perform set_config('crm.capture', '', true);
  select b.assignment_rule into v_rule from public.businesses b where b.id = s.business_id;
  if v_owner is null and v_rule = 'round_robin' then
    insert into public.timeline_events (business_id, lead_id, kind, actor_name, title, body)
    values (s.business_id, v_created, 'assignment', 'Lead capture', 'Left unassigned', 'Every counsellor is at the open-lead limit, or none is active.');
  end if;
  insert into public.capture_events (business_id, source_id, payload, result, lead_id) values (s.business_id, s.id, p_payload, 'created', v_created);
  return query select 'created'::text, v_created;
end $$;

-- ── The API's way in. Executable by the service role only; the API has already checked the secret ──
create function public.get_capture_source(p_id uuid) returns table (id uuid, business_id uuid, kind text, secret_hash text, active boolean)
language sql stable security definer set search_path = '' as $$
  select s.id, s.business_id, s.kind, s.secret_hash, s.active and b.status = 'active'
  from public.lead_sources s join public.businesses b on b.id = s.business_id where s.id = p_id $$;

-- A wrong secret is counted, but nothing the caller sent is stored.
create function public.record_capture_refusal(p_source uuid) returns void language sql volatile security definer set search_path = '' as $$
  insert into public.capture_events (business_id, source_id, payload, result)
  select s.business_id, s.id, '{}', 'refused' from public.lead_sources s where s.id = p_source $$;

create function public.capture_lead(p_source uuid, p_payload jsonb) returns table (result text, lead_id uuid)
language plpgsql volatile security definer set search_path = '' as $$
declare s public.lead_sources; r record;
begin
  select * into s from public.lead_sources where id = p_source and active
    and exists (select 1 from public.businesses b where b.id = business_id and b.status = 'active');
  if s.id is null then return query select 'refused'::text, null::uuid; return; end if;
  select * into r from private.capture_row(s, p_payload);
  update public.lead_sources set last_lead_at = now() where id = s.id;
  return query select r.result, r.lead_id;
end $$;

-- ── Sources: the business admin adds one and keeps its secret (the API makes and hashes it) ──
create function public.create_lead_source(p_kind text, p_label text, p_course uuid, p_secret_hash text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); new_id uuid;
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can add lead sources' using errcode = '42501';
  end if;
  if p_course is not null and not exists (select 1 from public.courses c where c.id = p_course and c.business_id = b) then
    raise exception 'Pick one of your courses' using errcode = '22023';
  end if;
  insert into public.lead_sources (business_id, kind, label, course_id, secret_hash) values (b, p_kind, left(trim(p_label), 80), p_course, p_secret_hash)
  returning id into new_id;
  insert into public.audit_events (business_id, actor_id, action, target, severity) values (b, auth.uid(), 'Added lead source', p_label, 'warning');
  return new_id;
end $$;

-- Rotating replaces the secret at once: the old one stops working.
create function public.rotate_lead_source_secret(p_source uuid, p_secret_hash text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can change lead sources' using errcode = '42501';
  end if;
  update public.lead_sources set secret_hash = p_secret_hash where id = p_source and business_id = b;
  if not found then raise exception 'Source not found' using errcode = '22023'; end if;
  insert into public.audit_events (business_id, actor_id, action, target, severity)
  values (b, auth.uid(), 'Changed lead source secret', (select label from public.lead_sources where id = p_source), 'warning');
end $$;

create function public.deactivate_lead_source(p_source uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) is distinct from 'admin' or b is null then
    raise exception 'Only an admin can turn off lead sources' using errcode = '42501';
  end if;
  update public.lead_sources set active = false where id = p_source and business_id = b;
  if not found then raise exception 'Source not found' using errcode = '22023'; end if;
  insert into public.audit_events (business_id, actor_id, action, target, severity)
  values (b, auth.uid(), 'Turned off lead source', (select label from public.lead_sources where id = p_source), 'warning');
end $$;

-- CSV import: the rows go through the same checks as a posted lead. An admin or manager imports into the CSV import source.
create function public.import_leads(p_source uuid, p_rows jsonb) returns table (created int, duplicate int, invalid int, invalid_rows int[])
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); s public.lead_sources; row_json jsonb; n int := 0; r record;
  c_created int := 0; c_dup int := 0; c_bad int := 0; bad int[] := '{}';
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') or b is null then
    raise exception 'Only an admin or manager can import leads' using errcode = '42501';
  end if;
  select * into s from public.lead_sources where id = p_source and business_id = b and active and kind = 'csv_import';
  if s.id is null then raise exception 'Pick a connected CSV import source' using errcode = '22023'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'The file has no rows' using errcode = '22023'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'Import at most 2000 rows at a time' using errcode = '22023'; end if;
  for row_json in select * from jsonb_array_elements(p_rows) loop
    n := n + 1;
    select * into r from private.capture_row(s, case when jsonb_typeof(row_json) = 'object' then row_json else '{}'::jsonb end);
    if r.result = 'created' then c_created := c_created + 1;
    elsif r.result = 'duplicate' then c_dup := c_dup + 1;
    else c_bad := c_bad + 1; bad := bad || n; end if;
  end loop;
  update public.lead_sources set last_lead_at = now() where id = s.id;
  insert into public.audit_events (business_id, actor_id, action, target) values (b, auth.uid(), 'Imported leads', c_created || ' new, ' || c_dup || ' known, ' || c_bad || ' invalid');
  return query select c_created, c_dup, c_bad, bad;
end $$;

-- Lead sources page: leads in the last 30 days, the share that reached Qualified or later, and the last lead.
create function public.lead_source_stats()
returns table (source_id uuid, kind text, label text, active boolean, leads_30d int, qualified_pct int, last_lead_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id());
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') then raise exception 'Not allowed' using errcode = '42501'; end if;
  return query
  select s.id, s.kind, s.label, s.active,
         count(l.id) filter (where l.created_at > now() - interval '30 days')::int,
         (case when count(l.id) filter (where l.created_at > now() - interval '30 days') = 0 then 0
               else round(100.0 * count(l.id) filter (where l.created_at > now() - interval '30 days' and l.stage in ('qualified', 'counselling_booked', 'admitted'))
                          / count(l.id) filter (where l.created_at > now() - interval '30 days')) end)::int,
         max(l.created_at)
  from public.lead_sources s left join public.leads l on l.source_id = s.id
  where s.business_id = b group by s.id order by s.created_at;
end $$;

create function private.purge_capture_events() returns void language sql security definer set search_path = '' as $$
  delete from public.capture_events where received_at < now() - interval '30 days' $$;

-- ── Who may call what ──
revoke execute on all functions in schema public from public, anon, authenticated;
grant execute on function public.get_capture_source(uuid), public.record_capture_refusal(uuid), public.capture_lead(uuid, jsonb) to service_role;
grant execute on function public.create_lead_source(text, text, uuid, text), public.rotate_lead_source_secret(uuid, text), public.deactivate_lead_source(uuid),
  public.import_leads(uuid, jsonb), public.lead_source_stats(), public.reveal_phone(uuid) to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.my_role(), private.my_business_id(), private.is_active(), private.can_see_lead(uuid, uuid), private.mask_phone(text) to authenticated, service_role;
