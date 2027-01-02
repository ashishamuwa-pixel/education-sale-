import { z } from 'zod';
import { CALL_OUTCOMES, CALL_STATUSES } from './rules';

/**
 * The contract between the CRM and the automation engine.
 *   CRM -> engine:  Handoff (one capture function: AutomationEngine.captureLead)
 *   engine -> CRM:  EngineEvent (one result webhook: AutomationEngine.handleResultWebhook)
 * A real engine's own formats are translated to these inside its adapter; nothing else in the CRM knows them.
 */

export interface HandoffLead {
  id: string;
  businessId: string;
  name: string;
  /** Full number: the engine has to dial it. Never shown in the UI. */
  phone: string;
  email: string | null;
  language: 'en' | 'hi' | 'mr' | null;
  courseId: string | null;
  courseName: string | null;
  brochureUrl: string | null;
  source: string;
  enquiryMessage: string | null;
}

export interface HandoffPolicy {
  /** India time. Calls and messages only from start up to end. */
  callWindow: { start: string; end: string };
  firstCallDelayMinutes: number;
  /** Tries after the first call, spread over spanHours. After the last one, send the WhatsApp message anyway. */
  retries: { max: number; spanHours: number };
  followUpDays: readonly number[];
  silenceCloseDays: number;
  languages: readonly ('en' | 'hi' | 'mr')[];
  demoSpeed: boolean;
}

export interface Handoff {
  /** Same key on a retry: the engine must treat a repeat as the same hand-off. */
  idempotencyKey: string;
  reason: 'created' | 'taken_over' | 'stopped';
  /** "human": a person has taken over, the engine must stop calling and messaging this lead. */
  control: 'automation' | 'human';
  lead: HandoffLead;
  policy: HandoffPolicy;
}
export interface HandoffReceipt { engineRef: string }

const base = z.object({
  event_id: z.string().min(1).max(128),
  lead_id: z.string().uuid(),
  occurred_at: z.string().datetime({ offset: true }),
  /** True for everything the mock engine makes up. Shown as "Simulated" on screen. */
  simulated: z.boolean().default(false),
});
export const TEMPLATES = ['thank_you_brochure', 'slot_offer', 'slot_confirmed', 'slot_options', 'followup_day_1', 'followup_day_3', 'followup_day_7', 'followup_day_15', 'followup_day_21'] as const;

export const engineEvent = z.discriminatedUnion('type', [
  base.extend({ type: z.literal('call.started'), attempt: z.number().int().min(1).max(10) }),
  base.extend({
    type: z.literal('call.completed'),
    attempt: z.number().int().min(1).max(10),
    status: z.enum(CALL_STATUSES),
    outcome: z.enum(CALL_OUTCOMES).optional(),
    duration_sec: z.number().int().min(0).max(7200).default(0),
    language: z.enum(['en', 'hi', 'mr']).optional(),
    transcript: z.string().max(50_000).optional(),
    summary: z.string().max(2000).optional(),
    recording_url: z.string().url().startsWith('https://').max(500).optional(),
    /** Bolify's own log of the call: notes, the outcome analysis, its sentiment word and AI score. */
    meeting_notes: z.string().max(20_000).optional(),
    outcome_analysis: z.string().max(20_000).optional(),
    sentiment: z.enum(['hot', 'warm', 'cold', 'negative']).optional(),
    ai_score: z.number().int().min(0).max(100).optional(),
  }),
  base.extend({
    type: z.literal('message.sent'),
    template: z.enum(TEMPLATES),
    body: z.string().min(1).max(4000),
    message_id: z.string().min(1).max(128),
    /** For slot_offer and slot_options: the time being offered. A reply of 1 books exactly this. */
    offered_slot: z.string().datetime({ offset: true }).optional(),
  }),
  base.extend({ type: z.literal('message.received'), text: z.string().max(4000), message_id: z.string().min(1).max(128) }),
  base.extend({ type: z.literal('cycle.started') }),
  base.extend({ type: z.literal('cycle.closed'), reason: z.literal('silent') }),
]);
export type EngineEvent = z.infer<typeof engineEvent>;
export type EngineEventType = EngineEvent['type'];
