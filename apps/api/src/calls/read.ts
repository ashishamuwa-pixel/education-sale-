import type { Context } from 'hono';
import { z } from 'zod';
import { CALL_OUTCOMES, CALL_STATUSES, TEMPERATURES } from '@crm/shared';
import { asCaller } from '../db';
import { env } from '../env';
import { bolifyConfig, isConfigured, missingSettings } from '../engine/bolify/client';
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
const ATTEMPT_STATUSES = ['queued', 'sending', 'submitted', 'in_progress', 'completed', 'failed', 'retry_pending', 'cancelled'] as const;
const attemptQuery = z.object({
  status: z.enum(ATTEMPT_STATUSES).optional(),
  days: z.coerce.number().int().refine((d) => [0, 1, 7, 30, 90].includes(d), 'Pick 1, 7, 30 or 90 days, or 0 for all').default(30),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(10),
});
/** How AI calling is set up on this server: the mode, and for Bolify which settings are missing (names only). */
export function engineStatus() {
  const mode = env().ENGINE_MODE;
  const cfg = bolifyConfig();
  return { mode, ready: mode === 'bolify' ? isConfigured(cfg) : mode !== 'mock', missing: mode === 'bolify' ? missingSettings(cfg) : [] };
}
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
        `select ac.id, ac.lead_id, ac.attempt, ac.status, ac.outcome, ac.temperature, ac.language, ac.started_at, ac.ended_at, ac.duration_sec, ac.summary, ac.transcript, ac.recording_url,
                ac.meeting_notes, ac.outcome_analysis, ac.sentiment, ac.ai_score, ac.simulated, ll.customer_name, ll.stage, ll.is_sample, c.name as course_name, count(*) over() as total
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
        durationSec: r.duration_sec, summary: r.summary, transcript: r.transcript, recordingUrl: r.recording_url,
        meetingNotes: r.meeting_notes, outcomeAnalysis: r.outcome_analysis, sentiment: r.sentiment, aiScore: r.ai_score, simulated: r.simulated,
      })),
      total: Number(out.rows[0]?.total ?? 0), page: f.page, pageSize: f.pageSize,
      summary: { calls: out.sum.calls, answered: out.sum.answered, avgDurationSec: out.sum.avg_duration_sec, hot: out.sum.hot, leads: out.sum.leads, simulated: out.sum.simulated },
      engine: engineStatus(),
    });
  },

  /**
   * GET /calls/attempts: the call REQUESTS made through Bolify (queued, sent, finished or failed) on the leads the caller may see, newest first.
   * Phone numbers come from lead_list, so they are masked unless the caller owns the lead. Totals are by status only, never by person.
   * Rows exist only when ENGINE_MODE=bolify has queued calls: with the simulated engine this answers with zeros and an empty list.
   */
  attempts: async (c: Context) => {
    const p = attemptQuery.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) { const i = p.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const f = p.data;
    const args: unknown[] = []; const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (f.status) add('ca.status = ?', f.status);
    if (f.days > 0) add(`ca.created_at >= now() - make_interval(days => ?::int)`, f.days);
    const base = 'from public.call_attempts ca join public.lead_list ll on ll.id = ca.lead_id' + (where.length ? ' where ' + where.join(' and ') : '');

    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `select ca.id, ca.lead_id, ca.provider, ca.attempt, ca.status, ca.scheduled_at, ca.requested_at, ca.result, ca.failure_reason, ca.updated_at,
                ll.customer_name, ll.phone, ll.phone_masked, ll.is_sample, count(*) over() as total
         ${base} order by coalesce(ca.requested_at, ca.scheduled_at) desc, ca.id limit $${args.length + 1} offset $${args.length + 2}`,
        [...args, f.pageSize, (f.page - 1) * f.pageSize]);
      const sum = await tx.query(
        `select count(*)::int as total, count(*) filter (where ca.status in ('queued', 'retry_pending'))::int as queued,
                count(*) filter (where ca.status in ('sending', 'submitted', 'in_progress'))::int as submitted,
                count(*) filter (where ca.status = 'completed')::int as completed, count(*) filter (where ca.status = 'failed')::int as failed,
                count(*) filter (where ca.status = 'cancelled')::int as cancelled ${base}`, args);
      return { rows: rows.rows, sum: sum.rows[0] };
    }).catch((e) => { throw fromDb(e, 'list call requests'); });

    return ok(c, {
      items: out.rows.map((r) => ({
        id: r.id, leadId: r.lead_id, leadName: r.customer_name, leadIsSample: r.is_sample, phone: r.phone, phoneMasked: r.phone_masked, provider: r.provider,
        attempt: r.attempt, status: r.status, scheduledAt: r.scheduled_at, requestedAt: r.requested_at, result: r.result, failureReason: r.failure_reason, updatedAt: r.updated_at,
      })),
      total: Number(out.rows[0]?.total ?? 0), page: f.page, pageSize: f.pageSize,
      summary: out.sum,
    });
  },
};
