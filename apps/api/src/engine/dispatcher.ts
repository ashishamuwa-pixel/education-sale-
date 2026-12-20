import type { Handoff, HandoffLead, HandoffPolicy } from '@crm/shared';
import { asService } from '../db';
import type { AutomationEngine } from './types';

interface ClaimedRow { handoff_id: string; attempts: number; reason: Handoff['reason']; control: Handoff['control']; payload: { lead: HandoffLead; policy: HandoffPolicy } }

/** Never put a phone number, token or response body in a stored error: keep it short and generic. */
const safeError = (e: unknown) => (e instanceof Error ? e.message : 'unknown error').replace(/\+?\d[\d\s-]{8,}\d/g, '[number]').replace(/Bearer\s+\S+/gi, 'Bearer [hidden]').slice(0, 200);

/** Sends pending hand-offs through the adapter's capture function. Safe to run from several workers at once. Returns how many were sent. */
export async function dispatchHandoffs(engine: AutomationEngine, limit = 20): Promise<{ sent: number; failed: number }> {
  const rows = await asService((tx) => tx.query<ClaimedRow>('select * from public.claim_handoffs($1)', [limit])).then((r) => r.rows);
  let sent = 0, failed = 0;
  for (const r of rows) {
    const handoff: Handoff = { idempotencyKey: r.handoff_id, reason: r.reason, control: r.control, lead: r.payload.lead, policy: r.payload.policy };
    try {
      const receipt = await engine.captureLead(handoff);
      await asService((tx) => tx.query('select public.complete_handoff($1, $2)', [r.handoff_id, receipt.engineRef]));
      sent++;
    } catch (e) {
      await asService((tx) => tx.query('select public.fail_handoff($1, $2)', [r.handoff_id, safeError(e)]));
      failed++;
    }
  }
  return { sent, failed };
}
