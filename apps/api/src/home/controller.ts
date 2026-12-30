import type { Context } from 'hono';
import { z } from 'zod';
import { STAGE_IDS } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const Read = z.object({ ids: z.array(z.string().regex(UUID, 'Pick notifications from the list')).min(1, 'Pick at least one notification').max(100, 'Mark at most 100 at a time').optional() });
const n = (v: unknown) => (typeof v === 'number' ? v : 0);

/**
 * GET /home: today at a glance, worked out live by public.home_summary under the caller's own rights (India day).
 * Totals only: nothing here is split or ranked by person. Notifications are always the caller's own.
 */
export const home = {
  summary: async (c: Context) => {
    const [r, td]: [any, any] = await asCaller(c.get('caller').claims, async (tx) => {
      const sum = await tx.query('select public.home_summary() as r');
      const todo = await tx.query('select public.todo_counts() as r');   // to-dos are counted apart, so the big summary query stays as it is
      return [sum.rows[0].r, todo.rows[0].r] as [any, any];
    }).catch((e) => { throw fromDb(e, 'build home'); });
    return ok(c, {
      today: r.today,
      tiles: { newToday: n(r.tiles.newToday), hotWaiting: n(r.tiles.hotWaiting), sessionsToday: n(r.tiles.sessionsToday), waitingReply: n(r.tiles.waitingReply), sessionsToClose: n(r.tiles.sessionsToClose), todosDue: n(td.overdue) + n(td.today), todosOverdue: n(td.overdue) },
      // Every stage, in the pipeline's order, zero when empty.
      stages: STAGE_IDS.map((id) => ({ stage: id, count: n(r.stages[id]) })),
      sessions: r.sessions,
      notifications: r.notifications,
      automation: r.automation ? { callsMade: n(r.automation.callsMade), callsAnswered: n(r.automation.callsAnswered), messagesSent: n(r.automation.messagesSent), cyclesRunning: n(r.automation.cyclesRunning) } : null,
      notes: { sampleLeads: n(r.notes.sampleLeads), simulatedCalls: n(r.notes.simulatedCalls), simulatedMessages: n(r.notes.simulatedMessages) },
    });
  },

  /** GET /home/weekly: leads that arrived each week (last 12, India weeks) and how many of them are now Qualified or further. Whole-business totals; never by person. */
  weekly: async (c: Context) => {
    const rows: any[] = await asCaller(c.get('caller').claims, (tx) => tx.query('select public.home_weekly(12) as r').then((r) => r.rows[0].r))
      .catch((e) => { throw fromDb(e, 'build the weekly chart'); });
    return ok(c, { weeks: rows.map((w) => ({ weekStart: String(w.weekStart), leads: n(w.leads), reached: n(w.reached) })) });
  },

  /** POST /notifications/read  { ids?: string[] }: marks the caller's own unread notifications read (the ones named, or all of them). */
  markRead: async (c: Context) => {
    const b = Read.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const marked = await asCaller(c.get('caller').claims, (tx) => tx.query<{ n: number }>('select public.mark_notifications_read($1::uuid[]) as n', [b.data.ids ?? null]))
      .then((r) => r.rows[0]!.n).catch((e) => { throw fromDb(e, 'mark notifications read'); });
    return ok(c, { marked });
  },
};
