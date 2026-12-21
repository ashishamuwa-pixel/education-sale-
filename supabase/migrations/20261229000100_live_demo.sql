-- Live demo screen. Two small things, both for made-up demo leads only:
--   1. A lead is sample data if its BUSINESS is sample (as before) or if the SOURCE it came through is sample. That is how a demo lead
--      stays marked as sample even in a real business.
--   2. demo_prepare(): the one door the Live demo screen goes through. Managers and admins only. It finds (or makes) the business's
--      "Live demo (sample)" lead source, picks a made-up phone number, and writes one audit line. It does not create the lead:
--      the API does that through capture_lead(), the same function every real lead goes through.
-- Made-up numbers: +91 90000 00000 to +91 90000 99999. They look like Indian mobiles because the phone rules need that. They are only
-- ever used while the engine and WhatsApp are both simulated (the API refuses otherwise), so nothing is called or sent.
-- Rolling back: drop function public.demo_prepare(uuid); restore private.lead_inherit_sample from 20261222000100_sample_inherit.sql.

create or replace function private.lead_inherit_sample() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if coalesce((select is_sample from public.businesses where id = new.business_id), false)
     or coalesce((select s.is_sample from public.lead_sources s where s.id = new.source_id), false) then
    new.is_sample := true;
  end if;
  return new;
end $$;

create function public.demo_prepare(p_repeat_of uuid default null) returns table (source_id uuid, phone text, repeated boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare b uuid := (select private.my_business_id()); s uuid; v_phone text; n int := 0;
begin
  if not (select private.is_active()) or (select private.my_role()) not in ('admin', 'manager') or b is null then
    raise exception 'Only a manager or an admin can start a demo lead' using errcode = '42501';
  end if;

  -- The demo source: a sample website-form source nobody holds a secret for (the stored hash matches no secret). Kept switched on.
  select ls.id into s from public.lead_sources ls where ls.business_id = b and ls.is_sample and ls.kind = 'website_form' and ls.label = 'Live demo (sample)' limit 1;
  if s is null then
    insert into public.lead_sources (business_id, kind, label, secret_hash, is_sample)
    values (b, 'website_form', 'Live demo (sample)', md5(random()::text || clock_timestamp()::text) || md5(random()::text || gen_random_uuid()::text), true)
    returning id into s;
  else
    update public.lead_sources set active = true where id = s and not active;
  end if;

  if p_repeat_of is not null then
    -- "Send the same lead again": only a lead the demo itself made, in this business.
    select l.phone_e164 into v_phone from public.leads l
    where l.id = p_repeat_of and l.business_id = b and l.is_sample and l.source_id = s and l.phone_e164 like '+9190000_____';
    if v_phone is null then raise exception 'Pick a lead made by the Live demo' using errcode = '22023'; end if;
  else
    loop
      v_phone := '+9190000' || lpad(floor(random() * 100000)::int::text, 5, '0');
      exit when not exists (select 1 from public.leads l where l.business_id = b and l.phone_e164 = v_phone);
      n := n + 1;
      if n > 60 then raise exception 'The made-up demo numbers are used up' using errcode = '22023'; end if;
    end loop;
  end if;

  insert into public.audit_events (business_id, actor_id, action, target)
  values (b, auth.uid(), case when p_repeat_of is null then 'Started a demo lead' else 'Sent a demo lead again' end, 'Live demo (sample)');
  return query select s, v_phone, p_repeat_of is not null;
end $$;

revoke execute on function public.demo_prepare(uuid) from public, anon, authenticated;
grant execute on function public.demo_prepare(uuid) to authenticated;
