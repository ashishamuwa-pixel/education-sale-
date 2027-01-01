import type { Context } from 'hono';
import { z } from 'zod';
import { FLOW_LIMITS, checkFlowSteps, sortSteps, type FlowStep } from '@crm/shared';
import { asCaller, asService } from '../db';
import { ApiError, fromDb, ok } from '../http';

/** What the timeline is right now, read under the caller's own rights. */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => ({
    b: (await tx.query<{ on: boolean; at: Date | null; demo: boolean; start: string; end: string; delay: number }>(
      `select flow_enabled_at is not null as on, flow_enabled_at as at, demo_speed as demo, to_char(call_window_start, 'HH24:MI') as start, to_char(call_window_end, 'HH24:MI') as "end",
              first_call_delay_minutes as delay from public.businesses limit 1`)).rows[0],
    steps: (await tx.query<FlowStep>(`select stage, day, channel, label from public.flow_timeline order by day, channel, label`)).rows,
    role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
  })).catch((e) => { throw fromDb(e, 'read the timeline'); });
  if (!r.b) throw new ApiError(404, 'NOT_FOUND', 'No business found for this account');
  return {
    enabled: r.b.on,
    enabledAt: r.b.at ? new Date(r.b.at).toISOString() : null,
    // Step 1: every step is written down as simulated. Nothing is sent, called or queued.
    simulated: true,
    demoSpeed: r.b.demo,
    firstCall: { delayMinutes: r.b.delay, callWindow: { start: r.b.start, end: r.b.end } },
    steps: sortSteps(r.steps),
    limits: FLOW_LIMITS,
    canEdit: r.role === 'admin',
  };
}

const Body = z.object({ steps: z.array(z.unknown(), { message: 'Send the timeline as a list of steps' }) });
const Switch = z.object({ on: z.boolean({ message: 'Choose on or off' }) });

/**
 * GET /flow/timeline: the schedule (which channel goes on which day for each stage), whether it is switched on, and who may change it.
 * PUT /flow/timeline: an admin replaces the schedule through public.save_flow_timeline (checked again there, with an audit line).
 * PUT /flow/enabled: an admin switches it on or off (public.set_flow_enabled). On means: only leads that arrive from then on follow it.
 */
export const flow = {
  get: async (c: Context) => ok(c, await read(c)),

  save: async (c: Context) => {
    const b = Body.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'steps');
    const bad = checkFlowSteps(b.data.steps);
    if (bad) throw new ApiError(422, 'INVALID', bad.message, bad.field);
    const steps = (b.data.steps as FlowStep[]).map((s) => ({ stage: s.stage, day: s.day, channel: s.channel, label: s.label.trim() }));
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { changed: boolean; added?: number; removed?: number } }>('select public.save_flow_timeline($1::jsonb) as r', [JSON.stringify(steps)]))
      .then((x) => x.rows[0]!.r).catch((e) => { throw fromDb(e, 'save the timeline'); });
    return ok(c, { ...r, ...(await read(c)) });
  },

  setEnabled: async (c: Context) => {
    const b = Switch.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'on');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_flow_enabled($1)', [b.data.on])).catch((e) => { throw fromDb(e, 'switch the timeline'); });
    return ok(c, await read(c));
  },
};

/** The worker's pass: plan steps for leads, and run the ones that are due (this step: write them down as simulated). Counts only. */
export async function runFlow(limit = 100) {
  const r = await asService((tx) => tx.query<{ r: Record<string, number> | null }>('select public.flow_tick($1) as r', [limit]));
  return r.rows[0]?.r ?? null;
}
