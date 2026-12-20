-- Step 6: Follow-ups.
-- 1. Each follow-up cycle remembers whether it started at demo speed, so the screen can work out when the next message is expected.
-- 2. A manager or admin can switch the business's demo speed from the app (it was only a database setting). Audited.
-- Rolling back: drop function public.set_demo_speed; drop trigger cycles_speed on public.follow_up_cycles; drop function private.cycle_speed;
-- alter table public.follow_up_cycles drop column demo_speed.

alter table public.follow_up_cycles add column demo_speed boolean not null default false;

create function private.cycle_speed() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  new.demo_speed := coalesce((select b.demo_speed from public.businesses b where b.id = new.business_id), false);
  return new;
end $$;
create trigger cycles_speed before insert on public.follow_up_cycles for each row execute function private.cycle_speed();

-- Only a manager or admin. It affects leads handed to the engine from now on; a lead already in the engine keeps the speed it started with.
create function public.set_demo_speed(p_on boolean) returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare v_biz uuid := (select private.my_business_id()); v_old boolean; v_name text;
begin
  if not (select private.is_active()) then raise exception 'Not allowed' using errcode = '42501'; end if;
  if (select private.my_role()) not in ('admin', 'manager') then raise exception 'Only a manager or admin can change demo speed' using errcode = '42501'; end if;
  if p_on is null then raise exception 'Choose on or off' using errcode = '22023'; end if;
  select demo_speed, name into v_old, v_name from public.businesses where id = v_biz for update;
  if v_old is distinct from p_on then
    update public.businesses set demo_speed = p_on where id = v_biz;
    insert into public.audit_events (business_id, actor_id, action, target) values (v_biz, auth.uid(), case when p_on then 'Turned demo speed on' else 'Turned demo speed off' end, v_name);
  end if;
  return p_on;
end $$;

revoke execute on function public.set_demo_speed(boolean) from public, anon, authenticated;
grant execute on function public.set_demo_speed(boolean) to authenticated;
