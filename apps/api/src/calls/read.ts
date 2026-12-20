import type { Context } from 'hono';
import { z } from 'zod';
import { CALL_OUTCOMES, CALL_STATUSES, TEMPERATURES } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, fromDb, ok } from '../http';

const query = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(CALL_STATUSES).optional(),
  outcome: z.enum(CALL_OUTCOMES).optional(),
  temperature: z.enum(TEMPERATURES).optional(),
  /** How far back to look. 0 means all time. */
  days: z.coerce.number().int().refine((d) => [0, 1, 7, 30, 90].includes(d), 'Pick 1, 7, 30 or 90 days, or 0 for all').default(30),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/**
 * GET /calls: AI calls on the leads the caller may see (the database decides which), newest first, with totals for the same filters.
 * The totals describe the calls only. They are never split by person, so nothing here can be read as a ranking of the team.
 */
export const callsRead = {
  list: async (c: Context) => {
    const p = query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) { const i = p.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const f = p.data;

    const args: unknown[] = []; const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (f.q) add(`ll.customer_name ilike ? `, '%' + likeEscape(f.q) + '%');
    if (f.status) add('ac.status = ?', f.status);
    if (f.outcome) add('ac.outcome = ?', f.outcome);
    if (f.temperature) add('ac.temperature = ?', f.temperature);
    if (f.days > 0) add(`coalesce(ac.started_at, ac.created_at) >= now() - make_interval(days => ?::int)`, f.days);
    const base = 'from public.ai_calls ac join public.lead_list ll on ll.id = ac.lead_id left join public.courses c on c.id = ll.course_id' + (where.length ? ' where ' + where.join(' and ') : '');

    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `select ac.id, ac.lead_id, ac.attempt, ac.status, ac.outcome, ac.temperature, ac.language, ac.started_at, ac.ended_at, ac.duration_sec, ac.summary, ac.transcript,
                ac.simulated, ll.customer_name, ll.stage, ll.is_sample, c.name as course_name, count(*) over() as total
         ${base} order by coalesce(ac.started_at, ac.created_at) desc, ac.id limit $${args.length + 1} offset $${args.length + 2}`,
        [...args, f.pageSize, (f.page - 1) * f.pageSize]);
      const sum = await tx.query(
        `select count(*)::int as calls, count(*) filter (where ac.status = 'answered')::int as answered,
                coalesce(round(avg(ac.duration_sec) filter (where ac.status = 'answered')), 0)::int as avg_duration_sec,
                count(*) filter (where ac.temperature = 'hot')::int as hot, count(distinct ac.lead_id)::int as leads,
                count(*) filter (where ac.simulated)::int as simulated ${base}`, args);
      return { rows: rows.rows, sum: sum.rows[0] };
    }).catch((e) => { throw fromDb(e, 'list calls'); });

    return ok(c, {
      items: out.rows.map((r) => ({
        id: r.id, leadId: r.lead_id, leadName: r.customer_name, leadStage: r.stage, leadIsSample: r.is_sample, courseName: r.course_name, attempt: r.attempt,
        status: r.status, outcome: r.outcome, temperature: r.temperature, language: r.language, startedAt: r.started_at, endedAt: r.ended_at,
        durationSec: r.duration_sec, summary: r.summary, transcript: r.transcript, simulated: r.simulated,
      })),
      total: Number(out.rows[0]?.total ?? 0), page: f.page, pageSize: f.pageSize,
      summary: { calls: out.sum.calls, answered: out.sum.answered, avgDurationSec: out.sum.avg_duration_sec, hot: out.sum.hot, leads: out.sum.leads, simulated: out.sum.simulated },
    });
  },
};
