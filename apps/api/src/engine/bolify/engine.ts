import { nextWindowStart, type Handoff, type HandoffReceipt } from '@crm/shared';
import { asService } from '../../db';
import { handleCanonicalWebhook } from '../results';
import type { AutomationEngine, WebhookReply, WebhookRequest } from '../types';
import { bolifyConfig, isConfigured, leadProblem, missingSettings, type FetchFn } from './client';
import { handleBolifyCallback } from './callback';
import { dispatchCalls } from './dispatcher';
import { callLog, warnNotConfigured } from '../calllog';

export interface Clock { now(): Date }

/**
 * ENGINE_MODE=bolify. The CRM itself places the AI calls through Bolify (calls only: WhatsApp messages and the Day 1/3/7/15/21
 * cycle are not part of this engine).
 *
 * It is the same adapter as every other engine: the worker hands it each new lead through captureLead, and results come back
 * as engine events. Here captureLead only QUEUES the first call (in call_attempts); the worker's next step, dispatchDue,
 * sends what is due. Nothing is sent from captureLead itself, so a hand-off can be repeated safely.
 */
export class BolifyEngine implements AutomationEngine {
  constructor(private deps: { fetch?: FetchFn; clock?: Clock } = {}) {}

  async captureLead(h: Handoff): Promise<HandoffReceipt> {
    const cfg = bolifyConfig();
    // Not set up: refuse, so the hand-off waits and is retried with growing waits. Nothing is lost and nothing is sent.
    if (!isConfigured(cfg)) { warnNotConfigured(missingSettings(cfg)); throw new Error('Bolify is not set up (key or dialer is missing)'); }
    const ref = { engineRef: `bolify-${h.lead.id}` };

    // A person took over, or automation was stopped: cancel what is waiting.
    if (h.control === 'human' || h.reason !== 'created') {
      await asService((tx) => tx.query('select public.cancel_call_attempts($1, $2)', [h.lead.id, h.control === 'human' ? 'A person took over this lead' : 'Automation was stopped for this lead']));
      return ref;
    }

    // Consent: a lead exists here only because it arrived through a capture source or was added by hand with the
    // "this person asked to be contacted" confirmation, which is the CRM's consent rule. There is no separate flag to check.
    const problem = leadProblem({ name: h.lead.name, phone: h.lead.phone, email: h.lead.email });
    const now = (this.deps.clock ?? { now: () => new Date() }).now();
    const at = nextWindowStart(new Date(now.getTime() + h.policy.firstCallDelayMinutes * 60_000), h.policy.callWindow);
    const queued = await asService((tx) => tx.query<{ id: string | null }>('select public.queue_call_attempt($1, $2, $3) as id', [h.lead.id, at.toISOString(), problem]));
    const attemptId = queued.rows[0]?.id ?? null;
    const wanted = now.getTime() + h.policy.firstCallDelayMinutes * 60_000;
    callLog(problem ? 'warn' : 'info', problem ? 'call.refused' : attemptId ? 'call.scheduled' : 'call.duplicate_ignored', {
      correlationId: attemptId, leadId: h.lead.id, createdAt: now.toISOString(), scheduledAt: at.toISOString(), delayMinutes: h.policy.firstCallDelayMinutes,
      deferredByWindow: at.getTime() > wanted, category: problem ? 'invalid_lead' : undefined,
    });
    return ref;
  }

  /** The worker step: send the calls that are due. Real network calls happen only here, and only in this mode. */
  dispatchDue() { return dispatchCalls(this.deps.fetch, undefined, undefined, this.deps.clock?.now()); }

  /** The signed canonical result webhook (/hooks/engine): the path results take until Bolify's own callback format is confirmed. */
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply> { return handleCanonicalWebhook(req); }
  /** Bolify's own callback (/hooks/bolify). */
  handleBolifyCallback(req: WebhookRequest): Promise<WebhookReply> { return handleBolifyCallback(req); }
}
