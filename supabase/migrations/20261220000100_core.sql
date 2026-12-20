-- Core: the business, its people, courses and batches, and the helpers every policy uses.
-- One business today (JK Shah Classes) but every table carries business_id and row level security, so the database
-- stays the security boundary and a second business would not need a rewrite.
-- Every table has is_sample: rows made by the sample-data script are flagged and shown as "Sample data" on screen.
-- Rollback: drop schema public cascade; drop schema private cascade; (then recreate public).

create schema if not exists private;

create function private.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); return new; end $$;

create table public.businesses (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'active' check (status in ('active', 'suspended')),
  -- Lead sharing: "round_robin" gives each new lead to the counsellor with the fewest open leads under the limit.
  assignment_rule text not null default 'round_robin' check (assignment_rule in ('round_robin', 'manual')),
  max_open_leads int not null default 50 check (max_open_leads between 5 and 500),
  -- AI calls only go out inside this window (India time). The law's outer limit is 09:00 to 21:00.
  call_window_start time not null default '09:00' check (call_window_start >= '09:00'),
  call_window_end time not null default '20:00' check (call_window_end <= '21:00'),
  call_retry_max int not null default 3 check (call_retry_max between 1 and 5),
  call_retry_span_hours int not null default 48 check (call_retry_span_hours between 1 and 168),
  -- First call is queued this long after the lead arrives.
  first_call_delay_minutes int not null default 2 check (first_call_delay_minutes between 0 and 30),
  -- Demo speed: one follow-up cycle lasts about one minute, for client demos.
  demo_speed boolean not null default false,
  -- "mock" simulates the automation engine; "live" hands leads to the real one (needs its details).
  engine_mode text not null default 'mock' check (engine_mode in ('mock', 'live')),
  footer_text text not null default 'Powered by AI Studio by Amuwa Corporation',
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint businesses_window_order check (call_window_start < call_window_end)
);

create table public.profiles (
  id uuid primary key references auth.users on delete cascade,
  business_id uuid not null references public.businesses on delete cascade,
  full_name text not null,
  role text not null check (role in ('admin', 'manager', 'counsellor')),
  status text not null default 'active' check (status in ('active', 'suspended')),
  -- Used to break ties in round-robin: whoever was given a lead longest ago goes first.
  last_assigned_at timestamptz,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index profiles_business_id_idx on public.profiles (business_id);

-- Courses (what a lead enquires about). No fees here: the client enters those; nothing is invented.
create table public.courses (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  code text not null check (length(code) between 1 and 20),
  name text not null check (length(name) between 1 and 80),
  -- Other names a form or ad may send for it ("CLAT", "AILET" for "CLAT and AILET").
  aliases text[] not null default '{}',
  brochure_url text check (brochure_url is null or brochure_url ~ '^https://'),
  active boolean not null default true,
  sort_order int not null default 0,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (business_id, code)
);
create index courses_business_id_idx on public.courses (business_id);

-- Batches of a course. Dates and seats stay empty until the client enters them.
create table public.batches (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  course_id uuid not null references public.courses on delete cascade,
  name text not null check (length(name) between 1 and 80),
  mode text check (mode in ('online', 'offline', 'hybrid')),
  language text check (language in ('en', 'hi', 'mr')),
  starts_on date,
  seats int check (seats is null or seats >= 0),
  active boolean not null default true,
  is_sample boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index batches_business_id_idx on public.batches (business_id);
create index batches_course_id_idx on public.batches (course_id);

create trigger businesses_touch before update on public.businesses for each row execute function private.touch_updated_at();
create trigger profiles_touch before update on public.profiles for each row execute function private.touch_updated_at();
create trigger courses_touch before update on public.courses for each row execute function private.touch_updated_at();
create trigger batches_touch before update on public.batches for each row execute function private.touch_updated_at();

-- Helpers: security definer so policies can read profiles without recursing into profiles' own policies.
create function private.my_role() returns text language sql stable security definer set search_path = '' as $$
  select role from public.profiles where id = auth.uid() $$;
create function private.my_business_id() returns uuid language sql stable security definer set search_path = '' as $$
  select business_id from public.profiles where id = auth.uid() $$;
create function private.is_active() returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.profiles p join public.businesses b on b.id = p.business_id
    where p.id = auth.uid() and p.status = 'active' and b.status = 'active') $$;

revoke all on schema private from public;
grant usage on schema private to authenticated, service_role;
revoke all on all functions in schema private from public;
grant execute on function private.my_role(), private.my_business_id(), private.is_active() to authenticated, service_role;

alter table public.businesses enable row level security;
alter table public.profiles enable row level security;
alter table public.courses enable row level security;
alter table public.batches enable row level security;
revoke all on public.businesses, public.profiles, public.courses, public.batches from anon, authenticated;
grant select on public.businesses to authenticated;
grant update (name, assignment_rule, max_open_leads, call_window_start, call_window_end, call_retry_max, call_retry_span_hours,
              first_call_delay_minutes, demo_speed, footer_text) on public.businesses to authenticated;
grant select on public.profiles to authenticated;  -- profile changes go through functions only
grant select, insert, update, delete on public.courses, public.batches to authenticated;

-- Helpers are wrapped in (select ...) so they run once per query, not once per row.
create policy businesses_read on public.businesses for select to authenticated using (
  (select private.is_active()) and id = (select private.my_business_id()));
create policy businesses_update on public.businesses for update to authenticated
  using ((select private.is_active()) and id = (select private.my_business_id()) and (select private.my_role()) = 'admin')
  with check (id = (select private.my_business_id()));
create policy profiles_read on public.profiles for select to authenticated using (
  (select private.is_active()) and business_id = (select private.my_business_id()));
create policy courses_read on public.courses for select to authenticated using (
  (select private.is_active()) and business_id = (select private.my_business_id()));
create policy courses_write on public.courses for all to authenticated
  using ((select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and business_id = (select private.my_business_id()))
  with check ((select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and business_id = (select private.my_business_id()));
create policy batches_read on public.batches for select to authenticated using (
  (select private.is_active()) and business_id = (select private.my_business_id()));
create policy batches_write on public.batches for all to authenticated
  using ((select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and business_id = (select private.my_business_id()))
  with check ((select private.is_active()) and (select private.my_role()) in ('admin', 'manager') and business_id = (select private.my_business_id()));
