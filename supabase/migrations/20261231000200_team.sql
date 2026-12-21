-- Step 15: Team screen.
-- Admins add people, change roles, rename and switch people off or on from the app. Every change goes through one of these functions (profiles are read-only
-- for the app's users), each checks who is asking, stays inside the caller's own business, and writes one audit line with a name and role (never an email address).
-- Rules the database holds: only an admin changes anything; nobody changes their own role or switches themselves off; the business always keeps an active admin
-- (team changes take turns on the business row, so two admins demoting each other at the same moment cannot both succeed).
-- Rolling back: drop function public.team_list(), public.team_open_leads(uuid), public.team_mail_check(uuid), public.team_add_profile(uuid, text, text),
--   public.team_rename(uuid, text), public.team_change_role(uuid, text), public.team_set_active(uuid, boolean), public.team_log_password_link(uuid);
--   drop function private.team_admin_guard();

-- Who is asking: an active admin. Locks the business row so team changes happen one at a time, then looks again (a fresh look after the lock, so a change
-- made a moment ago by another admin is seen). Returns the business id.
create function private.team_admin_guard() returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the team' using errcode = '42501'; end if;
  perform 1 from public.businesses where id = v_biz for update;
  if not (select private.is_active()) or (select private.my_role()) <> 'admin' then raise exception 'Only an admin can change the team' using errcode = '42501'; end if;
  return v_biz;
end $$;

-- Managers and admins: everyone in the business, alphabetical, plain facts only (no counts, no results, nothing that compares people).
create function public.team_list() returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'name', p.full_name, 'role', p.role, 'active', p.status = 'active', 'isSample', p.is_sample, 'createdAt', p.created_at)
                                    order by lower(p.full_name), p.id)
                   from public.profiles p where p.business_id = v_biz), '[]'::jsonb);
end $$;

-- Admins: how many open leads a person holds (shown before switching them off).
create function public.team_open_leads(p_id uuid) returns int language plpgsql stable security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can see this' using errcode = '42501'; end if;
  if not exists (select 1 from public.profiles where id = p_id and business_id = v_biz) then raise exception 'Person not found' using errcode = '22023'; end if;
  return (select count(*)::int from public.leads l where l.business_id = v_biz and l.owner_id = p_id and l.stage not in ('admitted', 'lost'));
end $$;

-- Before an email is sent (an invite or a new password link): the caller is an admin, the person (if one is named) is in this business, and not too many emails
-- have gone out this hour (30 per business), which protects the email sender.
create function public.team_mail_check(p_id uuid default null) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id());
begin
  if v_biz is null or not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) <> 'admin' then raise exception 'Only an admin can send invitations' using errcode = '42501'; end if;
  if p_id is not null and not exists (select 1 from public.profiles where id = p_id and business_id = v_biz) then raise exception 'Person not found' using errcode = '22023'; end if;
  if (select count(*) from public.audit_events where business_id = v_biz and action in ('Added a person', 'Sent a password link') and at > now() - interval '1 hour') >= 30 then
    raise exception 'Too many invitation emails this hour. Try again later.' using errcode = '54000';
  end if;
end $$;

-- After Supabase has created the sign-in account: the person's profile in the caller's business.
create function public.team_add_profile(p_user uuid, p_name text, p_role text) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid; v_name text := btrim(coalesce(p_name, '')); v_sample boolean;
begin
  v_biz := private.team_admin_guard();
  if length(v_name) not between 2 and 80 then raise exception 'The name must be 2 to 80 characters' using errcode = '22023'; end if;
  if p_role is null or p_role not in ('admin', 'manager', 'counsellor') then raise exception 'Choose admin, manager or counsellor' using errcode = '22023'; end if;
  select is_sample into v_sample from public.businesses where id = v_biz;
  insert into public.profiles (id, business_id, full_name, role, is_sample) values (p_user, v_biz, v_name, p_role, v_sample);
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Added a person', v_name || ' (' || p_role || ')');
end $$;

create function public.team_rename(p_id uuid, p_name text) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid; v_name text := btrim(coalesce(p_name, '')); v_old text;
begin
  v_biz := private.team_admin_guard();
  if length(v_name) not between 2 and 80 then raise exception 'The name must be 2 to 80 characters' using errcode = '22023'; end if;
  select full_name into v_old from public.profiles where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  if v_old = v_name then return false; end if;
  update public.profiles set full_name = v_name, updated_at = now() where id = p_id;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Renamed a person', v_old || ' to ' || v_name);
  return true;
end $$;

create function public.team_change_role(p_id uuid, p_role text) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid; p public.profiles;
begin
  v_biz := private.team_admin_guard();
  if p_role is null or p_role not in ('admin', 'manager', 'counsellor') then raise exception 'Choose admin, manager or counsellor' using errcode = '22023'; end if;
  if p_id = auth.uid() then raise exception 'You cannot change your own role. Ask another admin.' using errcode = '22023'; end if;
  select * into p from public.profiles where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  if p.role = p_role then return false; end if;
  update public.profiles set role = p_role, updated_at = now() where id = p_id;
  -- The business must always keep an active admin.
  if not exists (select 1 from public.profiles where business_id = v_biz and role = 'admin' and status = 'active') then
    raise exception 'The business must keep at least one active admin' using errcode = '22023';
  end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Changed a role', p.full_name || ': ' || p.role || ' to ' || p_role);
  return true;
end $$;

create function public.team_set_active(p_id uuid, p_active boolean) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid; p public.profiles; v_status text;
begin
  v_biz := private.team_admin_guard();
  if p_active is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  if p_id = auth.uid() then raise exception 'You cannot switch yourself off. Ask another admin.' using errcode = '22023'; end if;
  select * into p from public.profiles where id = p_id and business_id = v_biz for update;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  v_status := case when p_active then 'active' else 'suspended' end;
  if p.status = v_status then return false; end if;
  update public.profiles set status = v_status, updated_at = now() where id = p_id;
  if not exists (select 1 from public.profiles where business_id = v_biz and role = 'admin' and status = 'active') then
    raise exception 'The business must keep at least one active admin' using errcode = '22023';
  end if;
  insert into public.audit_events (business_id, actor_id, action, target)
    values (v_biz, auth.uid(), case when p_active then 'Switched a person back on' else 'Switched a person off' end, p.full_name || ' (' || p.role || ')');
  return true;
end $$;

create function public.team_log_password_link(p_id uuid) returns void language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid; p public.profiles;
begin
  v_biz := private.team_admin_guard();
  select * into p from public.profiles where id = p_id and business_id = v_biz;
  if not found then raise exception 'Person not found' using errcode = '22023'; end if;
  insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), 'Sent a password link', p.full_name || ' (' || p.role || ')');
end $$;

revoke execute on function private.team_admin_guard() from public, anon, authenticated;
revoke execute on function public.team_list(), public.team_open_leads(uuid), public.team_mail_check(uuid), public.team_add_profile(uuid, text, text),
  public.team_rename(uuid, text), public.team_change_role(uuid, text), public.team_set_active(uuid, boolean), public.team_log_password_link(uuid) from public, anon, authenticated;
grant execute on function public.team_list(), public.team_open_leads(uuid), public.team_mail_check(uuid), public.team_add_profile(uuid, text, text),
  public.team_rename(uuid, text), public.team_change_role(uuid, text), public.team_set_active(uuid, boolean), public.team_log_password_link(uuid) to authenticated;
