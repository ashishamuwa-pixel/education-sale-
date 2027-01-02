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

  campaignPlan: async (c: Context) => ok(c, await readCampaignPlan(c)),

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

export interface CampaignRow {
  stage: string; day: number; channel: string; label: string;
  /** False when leads were planned on a step that the Timeline no longer has. */
  onTimeline: boolean;
  leads: number; waiting: number; held: number; done: number; skipped: number; cancelled: number;
  doneSimulated: number; doneReal: number;
  nextDueAt: string | null;
  /** Why steps were held, skipped or cancelled, most common first (the server's own wording, never anything about a lead). */
  reasons: { status: 'held' | 'skipped' | 'cancelled'; note: string; count: number }[];
}

/**
 * GET /flow/campaign-plan: how the Timeline is going, counted for each step. Read-only, under the caller's own rights: the lead rows are
 * filtered by the same policy as the lead list, so a counsellor's counts cover their own leads. Counts and the server's reason text only.
 */
async function readCampaignPlan(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => {
    const num = (v: unknown) => Number(v ?? 0);
    const tl = (await tx.query<{ stage: string; day: number; channel: string; label: string }>('select stage, day, channel, label from public.flow_timeline order by day, stage, channel, lower(label)')).rows;
    const agg = (await tx.query<Record<string, unknown>>(
      `select stage, day, channel, min(label) as label, count(distinct lead_id) as leads,
              count(*) filter (where status = 'waiting') as waiting, count(*) filter (where status = 'held') as held, count(*) filter (where status = 'done') as done,
              count(*) filter (where status = 'skipped') as skipped, count(*) filter (where status = 'cancelled') as cancelled,
              count(*) filter (where status = 'done' and simulated) as done_simulated, count(*) filter (where status = 'done' and not simulated) as done_real,
              min(due_at) filter (where status in ('waiting', 'held')) as next_due
         from public.lead_flow_steps group by stage, day, channel, lower(label)`)).rows;
    const why = (await tx.query<{ stage: string; day: number; channel: string; label: string; status: 'held' | 'skipped' | 'cancelled'; note: string; n: string }>(
      `select stage, day, channel, lower(label) as label, status, note, count(*) as n from public.lead_flow_steps
        where status in ('held', 'skipped', 'cancelled') and note is not null group by stage, day, channel, lower(label), status, note`)).rows;
    const totals = (await tx.query<{ on_plan: string; active: string }>(
      `select count(distinct lead_id) as on_plan, count(distinct lead_id) filter (where status in ('waiting', 'held')) as active from public.lead_flow_steps`)).rows[0]!;
    const b = (await tx.query<{ on: boolean; at: Date | null }>('select flow_enabled_at is not null as on, flow_enabled_at as at from public.businesses limit 1')).rows[0];
    const role = (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null;
    return { tl, agg, why, totals, b, role, num };
  }).catch((e) => { throw fromDb(e, 'read the campaign plan'); });
  if (!r.b) throw new ApiError(404, 'NOT_FOUND', 'No business found for this account');
  const key = (s: { stage: string; day: number; channel: string; label: string }) => `${s.stage}|${s.day}|${s.channel}|${s.label.trim().toLowerCase()}`;
  const aggBy = new Map(r.agg.map((a) => [key(a as never), a]));
  const reasonsBy = new Map<string, CampaignRow['reasons']>();
  for (const w of r.why) { const k = key(w); reasonsBy.set(k, [...(reasonsBy.get(k) ?? []), { status: w.status, note: w.note, count: Number(w.n) }]); }
  const shape = (s: { stage: string; day: number; channel: string; label: string }, onTimeline: boolean): CampaignRow => {
    const a = aggBy.get(key(s)) as Record<string, unknown> | undefined;
    const n = (f: string) => r.num(a?.[f]);
    return {
      stage: s.stage, day: s.day, channel: s.channel, label: s.label, onTimeline,
      leads: n('leads'), waiting: n('waiting'), held: n('held'), done: n('done'), skipped: n('skipped'), cancelled: n('cancelled'),
      doneSimulated: n('done_simulated'), doneReal: n('done_real'),
      nextDueAt: a?.next_due ? new Date(a.next_due as string).toISOString() : null,
      reasons: (reasonsBy.get(key(s)) ?? []).sort((x, y) => y.count - x.count || x.note.localeCompare(y.note)).slice(0, 3),
    };
  };
  const steps = r.tl.map((s) => shape(s, true));
  const known = new Set(r.tl.map((s) => key(s)));
  for (const a of r.agg) if (!known.has(key(a as never))) steps.push(shape(a as never, false));
  steps.sort((x, y) => x.day - y.day || x.stage.localeCompare(y.stage) || x.channel.localeCompare(y.channel) || x.label.localeCompare(y.label));
  const sum = (f: (x: CampaignRow) => number) => steps.reduce((t, x) => t + f(x), 0);
  return {
    enabled: r.b.on,
    enabledAt: r.b.at ? new Date(r.b.at).toISOString() : null,
    /** A counsellor's counts cover their own leads only. */
    scope: r.role === 'counsellor' ? 'own' : 'all',
    leadsOnPlan: r.num(r.totals.on_plan), leadsActive: r.num(r.totals.active),
    totals: { waiting: sum((x) => x.waiting), held: sum((x) => x.held), done: sum((x) => x.done), skipped: sum((x) => x.skipped), cancelled: sum((x) => x.cancelled), doneReal: sum((x) => x.doneReal), doneSimulated: sum((x) => x.doneSimulated) },
    steps,
  };
}

/** The worker's pass: plan steps for leads, and run the ones that are due (this step: write them down as simulated). Counts only. */
export async function runFlow(limit = 100) {
  const r = await asService((tx) => tx.query<{ r: Record<string, number> | null }>('select public.flow_tick($1) as r', [limit]));
  return r.rows[0]?.r ?? null;
}
