-- Home charts: leads that arrived in each of the last N weeks (weeks start on Monday, India time), and how many of those are now at
-- Qualified or further (Qualified, Counselling booked or Admitted). Totals for the whole business, never per person.
-- Read-only, nothing stored. Runs with the caller's own rights (security invoker), so row-level security decides what is counted:
-- managers and admins see the business, a counsellor sees their own leads and the unassigned ones. Always N rows, zero when empty.
-- Rolling back: drop function public.home_weekly(int);

create function public.home_weekly(p_weeks int default 12) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_biz uuid := (select private.my_business_id());
  v_weeks int := least(greatest(coalesce(p_weeks, 12), 1), 26);
  v_this date := date_trunc('week', now() at time zone 'Asia/Kolkata')::date;   -- Monday of the current India week
  v_out jsonb;
begin
  if not (select private.is_active()) or v_biz is null then raise exception 'Not allowed' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('weekStart', w.d, 'leads', coalesce(c.leads, 0), 'reached', coalesce(c.reached, 0)) order by w.d), '[]')
  into v_out
  from generate_series(0, v_weeks - 1) as g(i)
  cross join lateral (select (v_this - (v_weeks - 1 - g.i) * 7) as d) w
  left join (
    select date_trunc('week', l.created_at at time zone 'Asia/Kolkata')::date as wk,
           count(*)::int as leads,
           count(*) filter (where l.stage in ('qualified', 'counselling_booked', 'admitted'))::int as reached
    from public.leads l where l.business_id = v_biz and l.created_at >= ((v_this - (v_weeks - 1) * 7)::timestamp at time zone 'Asia/Kolkata')
    group by 1) c on c.wk = w.d;
  return v_out;
end $$;

revoke execute on function public.home_weekly(int) from public, anon, authenticated;
grant execute on function public.home_weekly(int) to authenticated;
