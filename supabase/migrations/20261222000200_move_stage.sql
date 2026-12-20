-- A person moves a lead to another stage (the Pipeline board). Moving to Counselling booked, Admitted or Lost also stops automation for that lead:
-- the open follow-up cycle is closed and the engine is told (a hand-off with control "human"), so a lost lead never gets Day 15 on WhatsApp.

alter table public.follow_up_cycles drop constraint follow_up_cycles_close_reason_check;
alter table public.follow_up_cycles add constraint follow_up_cycles_close_reason_check
  check (close_reason in ('silent', 'replied', 'booked', 'taken_over', 'stage_changed'));
alter table public.engine_handoffs drop constraint engine_handoffs_reason_check;
alter table public.engine_handoffs add constraint engine_handoffs_reason_check check (reason in ('created', 'taken_over', 'stopped'));

create function public.move_lead_stage(p_lead uuid, p_stage text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare l public.leads;
begin
  if p_stage is null or p_stage not in ('new_lead', 'ai_calling', 'qualified', 'counselling_booked', 'admitted', 'lost', 'nurture') then
    raise exception 'Pick a stage' using errcode = '22023';
  end if;
  select * into l from public.leads where id = p_lead for update;
  if l.id is null or not private.can_see_lead(l.business_id, l.owner_id) then raise exception 'Lead not found' using errcode = '42501'; end if;
  -- Managers and admins move any lead; a counsellor moves their own (not the unassigned pool).
  if (select private.my_role()) = 'counsellor' and l.owner_id is distinct from auth.uid() then raise exception 'You can move your own leads' using errcode = '42501'; end if;
  if l.stage = p_stage then return; end if;

  update public.leads set stage = p_stage, last_activity_at = now() where id = l.id;

  if p_stage in ('counselling_booked', 'admitted', 'lost') then
    update public.follow_up_cycles set closed_at = now(), close_reason = 'stage_changed' where lead_id = l.id and closed_at is null;
    -- Tell the engine once; a lead a person already took over has been stopped already.
    if l.taken_over_by is null and not exists (select 1 from public.engine_handoffs h where h.lead_id = l.id and h.control = 'human' and h.status <> 'failed') then
      insert into public.engine_handoffs (business_id, lead_id, reason, control) values (l.business_id, l.id, 'stopped', 'human');
    end if;
  end if;
end $$;

revoke execute on function public.move_lead_stage(uuid, text) from public, anon, authenticated;
grant execute on function public.move_lead_stage(uuid, text) to authenticated;
