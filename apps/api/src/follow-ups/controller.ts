import type { Context } from 'hono';
import { z } from 'zod';
import { followUpPlan } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const STATES = ['running', 'replied', 'booked', 'no_reply', 'stopped'] as const;
const Query = z.object({
  tab: z.enum(['all', ...STATES]).default('all'),
  q: z.string().trim().max(80).optional(),
  courseId: z.string().regex(UUID, 'Pick a course from the list').optional(),
  /** How far back to look, by when the cycle started. 0 means all time. Cycles still running always show. */
  days: z.coerce.number().int().refine((d) => [0, 7, 30, 90].includes(d), 'Pick 7, 30 or 90 days, or 0 for all').default(30),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/**
 * GET /follow-ups: follow-up cycles on the leads the caller may see (the database decides which). A cycle is Running, or it ended because the lead
 * Replied, Counselling was Booked, nobody replied (No reply), or a person stepped in (Stopped). Counts are for the cycles only, never split by person.
 * "Expected" times come from the standard Day 1/3/7/15/21 schedule: the engine owns the real clock.
 */
export const followUps = {
  list: async (c: Context) => {
    const p = Query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) { const i = p.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const f = p.data;
    const args: unknown[] = []; const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (f.q) add(`ll.customer_name ilike ?`, '%' + likeEscape(f.q) + '%');
    if (f.courseId) add('ll.course_id = ?', f.courseId);
    if (f.days > 0) add(`(fc.closed_at is null or fc.started_at >= now() - make_interval(days => ?::int))`, f.days);
    const cyc = `with cyc as (
      select fc.id, fc.lead_id, fc.started_at, fc.last_day_sent, fc.last_sent_at, fc.replied_at, fc.closed_at, fc.close_reason, fc.simulated, fc.demo_speed,
             case when fc.closed_at is null then 'running' when fc.close_reason = 'replied' then 'replied' when fc.close_reason = 'booked' then 'booked'
                  when fc.close_reason = 'silent' then 'no_reply' else 'stopped' end as state,
             ll.customer_name, ll.stage, ll.is_sample, ll.owner_id, ll.taken_over_by, ll.course_id
      from public.follow_up_cycles fc join public.lead_list ll on ll.id = fc.lead_id ${where.length ? 'where ' + where.join(' and ') : ''})`;
    const tab = f.tab === 'all' ? '' : `where cy.state = $${args.length + 1}`;
    const tabArgs = f.tab === 'all' ? [] : [f.tab];

    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `${cyc} select cy.*, co.name as course_name, o.full_name as owner_name, t.full_name as taken_over_by_name, count(*) over() as total
         from cyc cy left join public.courses co on co.id = cy.course_id left join public.profiles o on o.id = cy.owner_id left join public.profiles t on t.id = cy.taken_over_by
         ${tab} order by greatest(coalesce(cy.last_sent_at, cy.started_at), cy.closed_at, cy.started_at) desc, cy.id
         limit $${args.length + tabArgs.length + 1} offset $${args.length + tabArgs.length + 2}`,
        [...args, ...tabArgs, f.pageSize, (f.page - 1) * f.pageSize]);
      const counts = await tx.query(`${cyc} select state, count(*)::int as n from cyc group by state`, args);
      const biz = await tx.query(
        `select to_char(b.call_window_start, 'HH24:MI') as start, to_char(b.call_window_end, 'HH24:MI') as "end", b.demo_speed
         from public.businesses b where b.id = (select business_id from public.profiles where id = auth.uid())`).then((r) => r.rows[0]);
      return { rows: rows.rows, counts: counts.rows, biz };
    }).catch((e) => { throw fromDb(e, 'list follow-ups'); });

    const count = Object.fromEntries(STATES.map((s) => [s, out.counts.find((r) => r.state === s)?.n ?? 0])) as Record<(typeof STATES)[number], number>;
    const window = { start: out.biz?.start ?? '09:00', end: out.biz?.end ?? '20:00' };
    return ok(c, {
      items: out.rows.map((r) => {
        // What is expected next, from the standard schedule. Only for a running cycle.
        let next: { kind: 'day'; day: number; at: string } | { kind: 'close'; at: string } | null = null;
        if (r.state === 'running') {
          const plan = followUpPlan(new Date(r.started_at), r.demo_speed ? 'demo' : 'normal', window);
          const d = plan.days.find((x) => x.day > r.last_day_sent);
          next = d ? { kind: 'day', day: d.day, at: d.at.toISOString() } : { kind: 'close', at: plan.closeAt.toISOString() };
        }
        return {
          cycleId: r.id, leadId: r.lead_id, name: r.customer_name, stage: r.stage, isSample: r.is_sample, courseName: r.course_name, ownerName: r.owner_name,
          takenOverByName: r.taken_over_by_name, state: r.state, startedAt: r.started_at, lastDaySent: r.last_day_sent, lastSentAt: r.last_sent_at, repliedAt: r.replied_at,
          closedAt: r.closed_at, closeReason: r.close_reason, simulated: r.simulated, demoSpeed: r.demo_speed, next,
        };
      }),
      total: out.rows[0] ? Number(out.rows[0].total) : 0, page: f.page, pageSize: f.pageSize,
      counts: { all: STATES.reduce((n, s) => n + count[s], 0), ...count },
      days: f.days,
      demoSpeed: !!out.biz?.demo_speed,
    });
  },

  /** PUT /settings/demo-speed: a manager or admin turns demo speed on or off. */
  setDemoSpeed: async (c: Context) => {
    const b = z.object({ on: z.boolean({ message: 'Choose on or off' }) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'on');
    const on = await asCaller(c.get('caller').claims, (tx) => tx.query<{ on: boolean }>('select public.set_demo_speed($1) as on', [b.data.on])).then((r) => r.rows[0]!.on)
      .catch((e) => { throw fromDb(e, 'change demo speed'); });
    return ok(c, { demoSpeed: on });
  },
};
