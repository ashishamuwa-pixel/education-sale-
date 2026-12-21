import { randomInt } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import { DEMO_FIRST_NAMES, DEMO_SCENARIOS, DEMO_SCENARIO_IDS, type CaptureResult } from '@crm/shared';
import { asCaller, asService } from '../db';
import { env } from '../env';
import { getEngine } from '../engine';
import { MockEngine } from '../engine/mock/engine';
import { ApiError, UUID, fromDb, ok } from '../http';
import { getWhatsApp } from '../whatsapp';
import { MockWhatsApp } from '../whatsapp/mock';

/**
 * The Live demo screen's door. It exists only while BOTH the automation engine and WhatsApp are simulated: with either one real, every
 * request is refused, so a demo can never call or message a real person. The lead itself is made by capture_lead(), the same function
 * every real lead goes through; the made-up phone number comes from the database (public.demo_prepare), never from the screen.
 */
export const demoAvailable = () => getEngine() instanceof MockEngine && getWhatsApp() instanceof MockWhatsApp;

const LANGUAGE = { en: 'English', hi: 'Hindi', mr: 'Marathi' } as const;
const body = z.object({
  name: z.string().trim().min(2, 'Give the lead a name of at least 2 letters').max(80, 'Keep the name under 80 letters').optional(),
  courseId: z.string().regex(UUID, 'Pick a course from the list').optional(),
  language: z.enum(['en', 'hi', 'mr'], { message: 'Pick English, Hindi or Marathi' }).optional(),
  scenario: z.enum(DEMO_SCENARIO_IDS, { message: 'Pick what the lead will do' }).optional(),
  /** "Send the same lead again": the id of a lead the demo made. Its (made-up) phone number is reused so the duplicate check shows. */
  repeatOf: z.string().regex(UUID, 'Pick a lead from the demo').optional(),
}).refine((b) => b.repeatOf || b.scenario, { message: 'Pick what the lead will do', path: ['scenario'] });

const off = () => new ApiError(409, 'DEMO_OFF', 'The Live demo only runs while the automation engine and WhatsApp are both simulated. This server is connected to a real one, so nothing was started.');

export const demo = {
  /** GET /demo: whether the demo can run here, who may start one, and what the screen offers. */
  status: async (c: Context) => {
    const out = await asCaller(c.get('caller').claims, async (tx) => ({
      me: (await tx.query<{ role: string }>(`select role from public.profiles where id = auth.uid() and status = 'active'`)).rows[0],
      biz: (await tx.query<{ demo_speed: boolean }>(`select demo_speed from public.businesses limit 1`)).rows[0],
    })).catch((e) => { throw fromDb(e, 'read demo'); });
    if (!out.me) throw new ApiError(401, 'UNAUTHORIZED', 'Sign in again');
    const available = demoAvailable();
    return ok(c, {
      available,
      canStart: available && out.me.role !== 'counsellor',
      demoSpeed: !!out.biz?.demo_speed,
      /** False when the background worker is switched off: nothing would move after a lead is sent. */
      workerRunning: env().WORKER_INTERVAL_MS > 0,
      scenarios: DEMO_SCENARIOS,
    });
  },

  /** POST /demo/leads: send a made-up lead in, and choose what it will do. Answers with the new lead's id. */
  start: async (c: Context) => {
    if (!demoAvailable()) throw off();
    const parsed = body.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) { const i = parsed.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const b = parsed.data;
    const claims = c.get('caller').claims;

    let courseName: string | undefined;
    if (b.courseId) {
      courseName = await asCaller(claims, (tx) => tx.query<{ name: string }>('select name from public.courses where id = $1 and active', [b.courseId])).then((r) => r.rows[0]?.name);
      if (!courseName) throw new ApiError(422, 'INVALID', 'Pick a course from the list', 'courseId');
    }
    const prep = await asCaller(claims, (tx) => tx.query<{ source_id: string; phone: string; repeated: boolean }>('select * from public.demo_prepare($1)', [b.repeatOf ?? null]))
      .then((r) => r.rows[0]!).catch((e) => { throw fromDb(e, 'start demo'); });

    const name = b.name ?? `${DEMO_FIRST_NAMES[randomInt(DEMO_FIRST_NAMES.length)]} Demo`;
    // The scenario is set before the lead exists, because the mock engine reads it when the lead is handed over. A repeat creates no lead, so it sets none.
    const engine = getEngine() as MockEngine;
    if (!prep.repeated && b.scenario) await engine.presetScenario(prep.phone, b.scenario);
    const result = await asService((tx) => tx.query<{ result: CaptureResult; lead_id: string | null }>('select * from public.capture_lead($1, $2::jsonb)', [prep.source_id, JSON.stringify({
      name, phone: prep.phone, course: courseName, language: b.language ? LANGUAGE[b.language] : undefined, message: 'Made by the Live demo screen. A sample enquiry: nothing here is real.',
    })])).then((r) => r.rows[0]).catch((e) => { throw fromDb(e, 'start demo'); });

    if (!result?.lead_id || (result.result !== 'created' && result.result !== 'duplicate')) {
      if (!prep.repeated) await asService((tx) => tx.query('delete from mock_engine.presets where phone = $1', [prep.phone]));
      throw new ApiError(422, 'INVALID', 'The demo lead could not be made', 'name');
    }
    // A new number that turned out to be taken (two demos at the same instant) would leave a scenario waiting for the wrong lead: clear it.
    if (result.result === 'duplicate' && !prep.repeated) await asService((tx) => tx.query('delete from mock_engine.presets where phone = $1', [prep.phone]));
    return ok(c, { leadId: result.lead_id, outcome: result.result }, 202);
  },
};
