-- Hardening found when the schema was first applied to a real Supabase project (the local test shim does not hand out Supabase's default grants).
-- 1. public.lead_source_stats() was recreated by the merge migration without a revoke, so the anon role could call it (it refuses, but it should not be open).
-- 2. Supabase gives service_role REFERENCES, TRIGGER and TRUNCATE on every new table. This design has the service role work only through the
--    security-definer functions, so those rights are taken away, and the defaults are changed so future tables and functions start closed.
-- Rolling back: nothing to undo; grants the app needs are all explicit in the earlier migrations.

revoke execute on function public.lead_source_stats() from public, anon;
grant execute on function public.lead_source_stats() to authenticated;
revoke execute on function private.cycle_speed() from public, anon, authenticated;

revoke all on all tables in schema public from service_role;
alter default privileges in schema public revoke all on tables from service_role;
alter default privileges in schema public revoke all on tables from anon;
alter default privileges in schema public revoke execute on functions from anon;
