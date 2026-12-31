import type { Context } from 'hono';
import { z } from 'zod';
import { AUTOMATION_LIMITS, FOLLOW_UP_DAYS, LANGUAGES, SILENCE_CLOSE_DAYS, checkAutomationRules } from '@crm/shared';
import { asCaller } from '../db';
import { getEngine } from '../engine';
import { MockEngine } from '../engine/mock/engine';
import { ApiError, fromDb, ok } from '../http';
import { getWhatsApp } from '../whatsapp';
import { MockWhatsApp } from '../whatsapp/mock';

const num = z.number({ message: 'Use whole numbers' });
const Body = z.object({
  callWindow: z.object({ start: z.string({ message: 'Give the start as hours and minutes, like 09:00' }), end: z.string({ message: 'Give the end as hours and minutes, like 20:00' }) }, { message: 'Give the calling hours' }),
  firstCallDelayMinutes: num,
  retries: z.object({ max: num, spanHours: num }, { message: 'Give the retries' }),
});

/** What the rules are right now, read under the caller's own rights. */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => ({
    b: (await tx.query(
      `select to_char(call_window_start, 'HH24:MI') as start, to_char(call_window_end, 'HH24:MI') as "end", first_call_delay_minutes as delay, call_retry_max as retry_max,
              call_retry_span_hours as span, demo_speed,
              case when allow_duplicates_until > now() then allow_duplicates_until end as dup_until from public.businesses limit 1`)).rows[0],
    role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
    health: (await tx.query<{ h: { waiting: number; failed: number } | null }>('select public.handoff_health() as h')).rows[0]?.h ?? null,
  })).catch((e) => { throw fromDb(e, 'read the automation rules'); });
  if (!r.b) throw new ApiError(404, 'NOT_FOUND', 'No business found for this account');
  const manager = r.role === 'admin' || r.role === 'manager';
  return {
    settings: { callWindow: { start: r.b.start as string, end: r.b.end as string }, firstCallDelayMinutes: r.b.delay as number, retries: { max: r.b.retry_max as number, spanHours: r.b.span as number }, demoSpeed: !!r.b.demo_speed },
    // Fixed by the brief and owned by the engine: shown, never editable.
    fixed: { followUpDays: [...FOLLOW_UP_DAYS], silenceCloseDays: SILENCE_CLOSE_DAYS, languages: LANGUAGES.map((l) => l.label) },
    limits: AUTOMATION_LIMITS,
    // Duplicate test mode: while it is on, a repeat enquiry becomes a new lead (and a new call). It switches itself off.
    duplicateTest: { until: r.b.dup_until ? new Date(r.b.dup_until as string).toISOString() : null },
    canSetTestMode: r.role === 'admin',
    canEdit: r.role === 'admin',
    canChangeSpeed: manager,
    // Counts only, for managers and admins.
    engine: manager ? {
      engine: getEngine() instanceof MockEngine ? 'simulated' : 'live',
      whatsapp: getWhatsApp() instanceof MockWhatsApp ? 'simulated' : 'live',
      handoffs: { waiting: r.health?.waiting ?? 0, failed: r.health?.failed ?? 0 },
    } : null,
  };
}

/**
 * GET /automations: the calling hours, first-call delay, retry rules and demo speed, who may change them, and (managers and admins) whether the engine and
 * WhatsApp are simulated with the hand-overs waiting or failed. PUT /automations: an admin saves the three rule groups through public.save_automation_settings,
 * which checks them again and writes an audit line. Demo speed keeps its own route (PUT /settings/demo-speed).
 */
export const automations = {
  get: async (c: Context) => ok(c, await read(c)),

  save: async (c: Context) => {
    const b = Body.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, i.path.join('.')); }
    const bad = checkAutomationRules(b.data);
    if (bad) throw new ApiError(422, 'INVALID', bad.message, bad.field);
    const v = b.data;
    const changed = await asCaller(c.get('caller').claims, (tx) => tx.query<{ c: boolean }>(
      'select public.save_automation_settings($1, $2, $3, $4, $5) as c', [v.callWindow.start, v.callWindow.end, v.firstCallDelayMinutes, v.retries.max, v.retries.spanHours]))
      .then((r) => r.rows[0]!.c).catch((e) => { throw fromDb(e, 'save the automation rules'); });
    return ok(c, { changed, ...(await read(c)) });
  },

  /** PUT /settings/duplicate-test-mode: an admin turns duplicate test mode on (for 8 hours, then it switches itself off) or off. */
  setDuplicateTestMode: async (c: Context) => {
    const b = z.object({ on: z.boolean({ message: 'Choose on or off' }) }).safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'on');
    const until = await asCaller(c.get('caller').claims, (tx) => tx.query<{ u: Date | null }>('select public.set_duplicate_test_mode($1) as u', [b.data.on]))
      .then((r) => r.rows[0]!.u).catch((e) => { throw fromDb(e, 'change test mode'); });
    return ok(c, { duplicateTest: { until: until ? new Date(until).toISOString() : null } });
  },
};
