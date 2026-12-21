import type { Context } from 'hono';
import { z } from 'zod';
import { SOURCE_IDS } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const realDay = (d: string) => { const t = Date.parse(d + 'T00:00:00Z'); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; };
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a real date').refine(realDay, 'Enter a real date');
const Query = z.object({
  from: Day.optional(), to: Day.optional(),
  courseId: z.string().regex(UUID, 'Pick one of your courses').optional(),
  source: z.enum([...SOURCE_IDS, 'manual'], { message: 'Pick one of the listed sources' }).optional(),
});

const istToday = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date());
const shiftDay = (day: string, by: number) => new Date(Date.parse(day + 'T00:00:00Z') + by * 86_400_000).toISOString().slice(0, 10);
const SESSION_KINDS = ['counselling', 'demo_lecture'] as const;
type SessionCounts = { notClosed: number; completed: number; noShow: number; cancelled: number };
const n = (v: unknown) => (typeof v === 'number' ? v : 0);

/**
 * GET /reports?from=YYYY-MM-DD&to=YYYY-MM-DD&courseId=&source=
 * Every number is worked out live by public.report_summary under the caller's own rights. The last 30 India days when no dates are given.
 * Totals only. The people list is alphabetical and has no score, rank or comparison, whatever the counts are.
 */
export const reports = {
  summary: async (c: Context) => {
    const q = Query.safeParse(c.req.query());
    if (!q.success) { const i = q.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const to = q.data.to ?? istToday();
    const from = q.data.from ?? shiftDay(to, -29);
    const r: any = await asCaller(c.get('caller').claims, (tx) => tx.query('select public.report_summary($1, $2, $3, $4) as r', [from, to, q.data.courseId ?? null, q.data.source ?? null]))
      .then((x) => x.rows[0].r).catch((e) => { throw fromDb(e, 'build the report'); });

    const f = r.funnel, calls = r.calls, ses = r.sessions ?? {};
    const sessions = Object.fromEntries(SESSION_KINDS.map((k) => [k, { notClosed: n(ses[k]?.not_closed), completed: n(ses[k]?.completed), noShow: n(ses[k]?.no_show), cancelled: n(ses[k]?.cancelled) }])) as Record<(typeof SESSION_KINDS)[number], SessionCounts>;
    const row = (x: any) => ({ leads: x.leads, qualified: x.qualified, booked: x.booked, admitted: x.admitted });
    // Sources keep the order of the brief (then Manual), never an order by results.
    const bySource = [...SOURCE_IDS, 'manual']
      .filter((id) => !q.data.source || id === q.data.source)
      .map((id) => ({ source: id, ...row(r.bySource.find((x: any) => x.source === id) ?? { leads: 0, qualified: 0, booked: 0, admitted: 0 }) }));
    return ok(c, {
      range: { from, to },
      tiles: { newLeads: f.arrived, callsMade: calls.total, callsAnswered: calls.answered, sessionsCompleted: sessions.counselling.completed, admissions: r.admissions },
      funnel: { arrived: f.arrived, aiCalling: f.ai_calling, qualified: f.qualified, counsellingBooked: f.counselling_booked, admitted: f.admitted, lost: f.lost, nurture: f.nurture },
      bySource,
      byCourse: r.byCourse.map((x: any) => ({ id: x.id, code: x.code, name: x.name, active: x.active, ...row(x) })),
      noCourse: r.noCourse ? row(r.noCourse) : null,
      calls: {
        total: calls.total, answered: calls.answered, notAnswered: calls.not_answered, failed: calls.failed, inProgress: calls.in_progress, avgAnsweredSec: calls.avg_answered_sec,
        outcomes: calls.outcomes, temperatures: calls.temperatures,
        firstCall: { leads: calls.firstCall.leads, withoutCall: f.arrived - calls.firstCall.leads, medianMinutes: calls.firstCall.medianMinutes },
      },
      messages: { byAutomation: r.messages.by_automation, byPerson: r.messages.by_person, replies: r.messages.replies },
      cycles: { started: r.cycles.started, stillOpen: r.cycles.still_open, replied: r.cycles.replied, booked: r.cycles.booked, silent: r.cycles.silent, takenOver: r.cycles.taken_over, stageChanged: r.cycles.stage_changed },
      sessions,
      team: r.team.map((p: any) => ({ id: p.id, name: p.full_name, role: p.role, isSample: p.is_sample, suspended: p.status !== 'active',
        messagesSent: p.messages_sent, stageMoves: p.stage_moves, takeOvers: p.take_overs, sessionsBooked: p.sessions_booked, sessionsCompleted: p.sessions_completed, noShows: p.no_shows, openLeads: p.open_leads })),
      notes: { sampleLeads: f.sample_leads, simulatedCalls: calls.simulated, simulatedMessages: r.messages.simulated },
    });
  },
};
