-- Bolify AI calling: one row per call REQUEST, so every attempt is tracked on its own.
--
-- ai_calls stays what it was: the RESULT of a call (answered or not, outcome, transcript), written only by engine events.
-- call_attempts is the REQUEST side: queued, sent to the provider, and what the provider has said since.
-- Nothing here changes an existing table, policy or function. Only ENGINE_MODE=bolify ever writes to it, so while the
-- deployment runs in mock or pull mode this table stays empty and inert.
--
-- Safety rules built into the functions below:
--   * unique (lead_id, attempt): the same attempt can never be queued twice.
--   * a lead has at most one call in flight (sending, submitted or in_progress) at a time.
--   * a call stuck in "sending" (the server died mid-request) is NEVER sent again: it becomes "failed" with an
--     "outcome unknown" reason and the managers are told, because the provider may already have placed the call.
--   * nothing is claimed outside the business's calling window, or for a lead that is merged, taken over, admitted or lost.
-- Rollback: drop the trigger, the functions and the table (nothing else refers to them).

create table public.call_attempts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses on delete cascade,
  lead_id uuid not null references public.leads on delete cascade,
  provider text not null default 'bolify' check (provider in ('bolify')),
  attempt int not null check (attempt between 1 and 10),
  status text not null check (status in ('queued', 'sending', 'submitted', 'in_progress', 'completed', 'failed', 'retry_pending', 'cancelled')),
  scheduled_at timestamptz not null,
  requested_at timestamptz,
  locked_until timestamptz,
  provider_call_id text check (provider_call_id is null or length(provider_call_id) <= 200),
  http_status int,
  result text check (result is null or length(result) <= 60),
  failure_reason text check (failure_reason is null or length(failure_reason) <= 300),   -- always one of our own fixed sentences, never the provider's text
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (lead_id, attempt)
);
create unique index call_attempts_provider_call_idx on public.call_attempts (provider, provider_call_id) where provider_call_id is not null;
create index call_attempts_business_id_idx on public.call_attempts (business_id);
create index call_attempts_due_idx on public.call_attempts (scheduled_at) where status in ('queued', 'retry_pending');
create index call_attempts_busy_idx on public.call_attempts (lead_id) where status in ('sending', 'submitted', 'in_progress');

alter table public.call_attempts enable row level security;
revoke all on public.call_attempts from anon, authenticated;
grant select on public.call_attempts to authenticated;
-- Whoever can see the lead can see its call requests (the subquery runs under the leads policy). No phone number is stored here.
create policy call_attempts_read on public.call_attempts for select to authenticated using (exists (select 1 from public.leads l where l.id = lead_id));

-- ── Helpers ──
create function private.notify_managers(p_lead public.leads, p_title text, p_body text) returns void
language sql volatile security definer set search_path = '' as $$
  insert into public.notifications (business_id, user_id, lead_id, kind, title, body)
  select p_lead.business_id, p.id, p_lead.id, 'handoff_failed', p_title, p_body from public.profiles p
  where p.business_id = p_lead.business_id and p.role in ('admin', 'manager') and p.status = 'active' $$;

-- Why a lead must not be called right now (null = fine). Same rules the rest of the automation follows.
create function private.call_blocker(p_lead public.leads) returns text
language sql immutable set search_path = '' as $$
  select case
    when p_lead.merged_into is not null then 'This lead was merged into another lead'
    when p_lead.taken_over_by is not null then 'A person took over this lead'
    when p_lead.stage = 'admitted' then 'This lead is already admitted'
    when p_lead.stage = 'lost' then 'This lead is marked lost'
  end $$;

-- ── Queueing (called by the Bolify adapter when a lead is handed over) ──
-- p_refuse_reason set: record WHY no call will be made (bad phone, missing name...) as a cancelled attempt instead of queueing one.
-- Safe to call twice: the second call changes nothing.
create function public.queue_call_attempt(p_lead uuid, p_at timestamptz, p_refuse_reason text default null) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads; v_id uuid;
begin
  select * into l from public.leads where id = p_lead;
  if l.id is null then return null; end if;
  insert into public.call_attempts (business_id, lead_id, attempt, status, scheduled_at, failure_reason)
  values (l.business_id, l.id, 1, case when p_refuse_reason is null then 'queued' else 'cancelled' end, coalesce(p_at, now()), left(p_refuse_reason, 300))
  on conflict (lead_id, attempt) do nothing returning id into v_id;
  if v_id is not null and p_refuse_reason is not null then
    perform private.timeline(l, 'ai_call', 'AI call not made', left(p_refuse_reason, 300), now());
  end if;
  return v_id;
end $$;

-- A person took over, or automation was stopped: nothing waiting may go out. A call already with the provider is not touched.
create function public.cancel_call_attempts(p_lead uuid, p_reason text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  update public.call_attempts set status = 'cancelled', failure_reason = left(p_reason, 300), locked_until = null, updated_at = now()
  where lead_id = p_lead and status in ('queued', 'retry_pending');
  get diagnostics n = row_count;
  return n;
end $$;

-- ── Sending (the worker) ──
-- Returns the calls that are due AND allowed, already marked "sending" (locked for 5 minutes). Everything else it looked at is settled here:
--   outside the calling window -> moved to the next window start;  lead not callable -> cancelled;  another call in flight for the lead -> left alone.
-- p_now is for tests (a pretend clock); the worker leaves it empty and the database clock is used.
-- First it settles calls stuck in "sending": those are never sent again (see the header).
create function public.claim_call_attempts(p_limit int, p_now timestamptz default null) returns table (a_id uuid, a_lead_id uuid, a_business_id uuid, a_attempt int, a_name text, a_phone text, a_email text)
language plpgsql volatile security definer set search_path = '' as $$
declare s record; r record; l public.leads; b public.businesses; v_blocker text; v_t time; v_next timestamptz; v_n int := 0; v_now timestamptz := coalesce(p_now, now());
begin
  for s in select * from public.call_attempts where status = 'sending' and locked_until < v_now order by created_at limit 50 for update skip locked loop
    update public.call_attempts set status = 'failed', locked_until = null, updated_at = v_now,
      failure_reason = 'Outcome unknown: the server stopped while sending. Check Bolify before calling this lead again.' where id = s.id;
    select * into l from public.leads where id = s.lead_id;
    if l.id is not null then
      perform private.timeline(l, 'ai_call', 'AI call may not have gone out', 'Attempt ' || s.attempt || '. Check Bolify before calling again.', v_now);
      perform private.notify_managers(l, 'An AI call may or may not have been placed', l.customer_name);
    end if;
  end loop;

  for r in
    select ca.* from public.call_attempts ca
    where ca.status in ('queued', 'retry_pending') and ca.scheduled_at <= v_now
      and not exists (select 1 from public.call_attempts o where o.lead_id = ca.lead_id and o.id <> ca.id and o.status in ('sending', 'submitted', 'in_progress'))
    order by ca.scheduled_at, ca.created_at limit greatest(p_limit, 0) for update skip locked
  loop
    exit when v_n >= p_limit;
    select * into l from public.leads where id = r.lead_id for update;
    select * into b from public.businesses where id = r.business_id;
    v_blocker := case when l.id is null then 'Lead not found' else private.call_blocker(l) end;
    if v_blocker is not null then
      update public.call_attempts set status = 'cancelled', failure_reason = v_blocker, updated_at = v_now where id = r.id;
      continue;
    end if;
    -- Calling window, India time.
    v_t := (v_now at time zone 'Asia/Kolkata')::time;
    if v_t < b.call_window_start or v_t >= b.call_window_end then
      v_next := (((v_now at time zone 'Asia/Kolkata')::date + case when v_t < b.call_window_start then 0 else 1 end) + b.call_window_start) at time zone 'Asia/Kolkata';
      update public.call_attempts set scheduled_at = v_next, updated_at = v_now where id = r.id;
      continue;
    end if;
    update public.call_attempts set status = 'sending', locked_until = v_now + interval '5 minutes', requested_at = v_now, updated_at = v_now where id = r.id;
    v_n := v_n + 1;
    return query select r.id, l.id, l.business_id, r.attempt, l.customer_name, l.phone_e164, l.email;
  end loop;
end $$;

-- ── After the provider answered the request ──
-- p_state 'submitted': the provider accepted it.  'failed': it did not; p_retry says whether trying again is safe
-- (only when the provider said "not processed", for example too many requests). The reason is our own fixed sentence.
create function public.finish_call_attempt(p_id uuid, p_state text, p_retry boolean, p_provider_call_id text, p_http int, p_reason text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare a public.call_attempts; l public.leads; b public.businesses;
begin
  if p_state not in ('submitted', 'failed') then raise exception 'bad state' using errcode = '22023'; end if;
  select * into a from public.call_attempts where id = p_id for update;
  if a.id is null or a.status <> 'sending' then return; end if;   -- already settled: a second report changes nothing
  select * into l from public.leads where id = a.lead_id for update;
  select * into b from public.businesses where id = a.business_id;

  if p_state = 'submitted' then
    -- An id the provider already gave to another attempt cannot identify this one: keep the request as submitted and leave the id empty, never fail after the call went out.
    update public.call_attempts set status = 'submitted', locked_until = null, http_status = p_http, failure_reason = null, updated_at = now(),
      provider_call_id = case when exists (select 1 from public.call_attempts o where o.provider = a.provider and o.provider_call_id = left(p_provider_call_id, 200)) then null else left(p_provider_call_id, 200) end
    where id = a.id;
    update public.leads set call_attempts = greatest(call_attempts, a.attempt), last_call_at = greatest(coalesce(last_call_at, now()), now()),
      stage = case when stage = 'new_lead' and taken_over_by is null then 'ai_calling' else stage end where id = l.id;
    perform private.timeline(l, 'ai_call', 'AI call requested', 'Attempt ' || a.attempt, now());
    return;
  end if;

  update public.call_attempts set status = 'failed', locked_until = null, http_status = p_http, failure_reason = left(p_reason, 300), updated_at = now() where id = a.id;
  if p_retry and a.attempt <= b.call_retry_max then
    insert into public.call_attempts (business_id, lead_id, attempt, status, scheduled_at)
    values (a.business_id, a.lead_id, a.attempt + 1, 'retry_pending', now() + make_interval(mins => greatest(5, (b.call_retry_span_hours * 60 / b.call_retry_max)::int)))
    on conflict (lead_id, attempt) do nothing;
    perform private.timeline(l, 'ai_call', 'AI call will be tried again', 'Attempt ' || a.attempt || ' was not accepted.', now());
  else
    perform private.timeline(l, 'ai_call', 'AI call could not be placed', 'Attempt ' || a.attempt || '. ' || left(p_reason, 200), now());
    perform private.notify_managers(l, 'An AI call could not be placed', l.customer_name);
  end if;
end $$;

-- ── Results ──
-- The provider's results arrive as engine events and land in ai_calls. This keeps the request row in step, nothing more:
--   a call started -> in_progress (only now, because only now has the provider said so);  answered / not answered -> completed;  failed -> failed.
--   A call nobody answered is retried while the business's retry limit allows (the next attempt waits for the retry gap).
-- Only requests made through Bolify are touched: with no matching row (mock mode) it does nothing.
create function private.sync_call_attempt() returns trigger language plpgsql security definer set search_path = '' as $$
declare a public.call_attempts; b public.businesses;
begin
  select * into a from public.call_attempts where lead_id = new.lead_id and attempt = new.attempt and status in ('submitted', 'in_progress', 'sending') for update;
  if a.id is null then return new; end if;
  if new.status = 'in_progress' then
    update public.call_attempts set status = 'in_progress', updated_at = now() where id = a.id and status = 'submitted';
  elsif new.status in ('answered', 'not_answered') then
    update public.call_attempts set status = 'completed', result = coalesce(new.outcome, new.status), updated_at = now() where id = a.id;
    if new.status = 'not_answered' then
      select * into b from public.businesses where id = a.business_id;
      if a.attempt <= b.call_retry_max then
        insert into public.call_attempts (business_id, lead_id, attempt, status, scheduled_at)
        values (a.business_id, a.lead_id, a.attempt + 1, 'retry_pending', now() + make_interval(mins => greatest(5, (b.call_retry_span_hours * 60 / b.call_retry_max)::int)))
        on conflict (lead_id, attempt) do nothing;
      end if;
    end if;
  elsif new.status = 'failed' then
    update public.call_attempts set status = 'failed', failure_reason = 'The provider reported that the call failed', updated_at = now() where id = a.id;
  end if;
  return new;
end $$;
create trigger ai_calls_sync_attempt after insert or update of status on public.ai_calls for each row execute function private.sync_call_attempt();

-- ── Who may run what ──
revoke execute on function public.queue_call_attempt(uuid, timestamptz, text), public.cancel_call_attempts(uuid, text), public.claim_call_attempts(int, timestamptz),
  public.finish_call_attempt(uuid, text, boolean, text, int, text) from public, anon, authenticated;
grant execute on function public.queue_call_attempt(uuid, timestamptz, text), public.cancel_call_attempts(uuid, text), public.claim_call_attempts(int, timestamptz),
  public.finish_call_attempt(uuid, text, boolean, text, int, text) to service_role;
revoke execute on function private.notify_managers(public.leads, text, text), private.call_blocker(public.leads), private.sync_call_attempt() from public, anon, authenticated;
