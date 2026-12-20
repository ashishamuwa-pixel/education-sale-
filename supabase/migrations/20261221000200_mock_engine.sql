-- The MOCK automation engine's own state. It lives in its own schema because it stands in for a separate system
-- (the existing sales automation engine). When the real engine is wired, run:  drop schema mock_engine cascade;
-- Nothing in the CRM's own tables refers to it.

create schema mock_engine;

create table mock_engine.leads (
  lead_id uuid primary key,
  business_id uuid not null,
  name text not null,
  phone text not null,
  language text,
  course_name text,
  brochure_url text,
  scenario jsonb not null,
  policy jsonb not null,
  control text not null default 'automation' check (control in ('automation', 'human')),
  state jsonb not null default '{}',   -- attempt times, whether a follow-up cycle is open, the slot on offer
  created_at timestamptz not null default now()
);

create table mock_engine.tasks (
  id bigint generated always as identity primary key,
  lead_id uuid not null references mock_engine.leads on delete cascade,
  kind text not null,
  due_at timestamptz not null,
  payload jsonb not null default '{}',
  locked_until timestamptz,
  done_at timestamptz,
  cancelled boolean not null default false
);
create index mock_engine_tasks_due_idx on mock_engine.tasks (due_at, id) where done_at is null and not cancelled;
create index mock_engine_tasks_lead_idx on mock_engine.tasks (lead_id);

-- The Live demo screen picks a scenario for the next lead that arrives with this phone number.
create table mock_engine.presets (
  phone text primary key,
  scenario jsonb not null,
  created_at timestamptz not null default now()
);

grant usage on schema mock_engine to service_role;
grant select, insert, update, delete on all tables in schema mock_engine to service_role;
