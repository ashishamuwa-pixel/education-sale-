-- Sample data stays marked: a lead that arrives in a sample business is itself sample data (the screens label it "Sample").
create function private.lead_inherit_sample() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select is_sample from public.businesses where id = new.business_id) then new.is_sample := true; end if;
  return new;
end $$;
create trigger leads_inherit_sample before insert on public.leads for each row execute function private.lead_inherit_sample();
revoke execute on function private.lead_inherit_sample() from public, anon, authenticated;
