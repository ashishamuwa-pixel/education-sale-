import { asService } from '../db';
import type { WhatsAppProvider } from './types';

interface ClaimedMessage { message_id: string; attempts: number; lead_id: string; phone: string; body: string }

/** Never put a phone number, token or response body in a stored error: keep it short and generic. */
const safeError = (e: unknown) => (e instanceof Error ? e.message : 'unknown error').replace(/\+?\d[\d\s-]{8,}\d/g, '[number]').replace(/Bearer\s+\S+/gi, 'Bearer [hidden]').slice(0, 200);

/** Sends queued messages a person wrote, through the provider adapter. Safe to run from several workers at once. */
export async function dispatchMessages(provider: WhatsAppProvider, limit = 20): Promise<{ sent: number; failed: number }> {
  const rows = await asService((tx) => tx.query<ClaimedMessage>('select * from public.claim_messages($1)', [limit])).then((r) => r.rows);
  let sent = 0, failed = 0;
  for (const r of rows) {
    try {
      const out = await provider.sendText({ idempotencyKey: r.message_id, leadId: r.lead_id, to: r.phone, body: r.body });
      await asService((tx) => tx.query('select public.complete_message($1, $2, $3)', [r.message_id, out.providerRef, out.simulated]));
      sent++;
    } catch (e) {
      await asService((tx) => tx.query('select public.fail_message($1, $2)', [r.message_id, safeError(e)]));
      failed++;
    }
  }
  return { sent, failed };
}
