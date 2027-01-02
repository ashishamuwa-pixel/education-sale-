import { asService } from '../../db';
import { callLog, warnNotConfigured } from '../calllog';
import { bolifyConfig, isConfigured, missingSettings, submitCall, type BolifyConfig, type FetchFn } from './client';

interface Claimed { a_id: string; a_lead_id: string; a_attempt: number; a_name: string; a_phone: string; a_email: string | null }

/**
 * Sends the Bolify call requests that are due. The database decides which (calling window, lead still callable, nothing else in flight)
 * and marks them "sending" first, so two workers can never send the same attempt. Returns counts only: never a name, number or reply.
 */
export async function dispatchCalls(fetchFn: FetchFn = fetch, cfg: BolifyConfig = bolifyConfig(), limit = 10, now?: Date): Promise<{ submitted: number; failed: number }> {
  // Without the key, assistant and dialer nothing is claimed: queued calls simply wait until it is set up.
  if (!isConfigured(cfg)) { warnNotConfigured(missingSettings(cfg)); return { submitted: 0, failed: 0 }; }
  const rows = await asService((tx) => tx.query<Claimed>('select * from public.claim_call_attempts($1, $2)', [limit, now ? now.toISOString() : null])).then((r) => r.rows);
  let submitted = 0, failed = 0;
  for (const r of rows) {
    const started = Date.now();
    callLog('info', 'call.sending', { correlationId: r.a_id, leadId: r.a_lead_id, attempt: r.a_attempt, executedAt: new Date(started).toISOString() });
    const res = await submitCall(cfg, { name: r.a_name, phone: r.a_phone, email: r.a_email }, fetchFn);
    const took = Date.now() - started;
    if (res.state === 'submitted') {
      callLog('info', 'call.submitted', { correlationId: r.a_id, leadId: r.a_lead_id, attempt: r.a_attempt, http: res.http, providerCallId: res.providerCallId ? 'present' : 'absent', responseKeys: res.responseKeys, tookMs: took });
      await asService((tx) => tx.query('select public.finish_call_attempt($1, $2, false, $3, $4, null)', [r.a_id, 'submitted', res.providerCallId, res.http]));
      submitted++;
    } else {
      callLog(res.retry ? 'warn' : 'error', 'call.failed', { correlationId: r.a_id, leadId: r.a_lead_id, attempt: r.a_attempt, category: res.category, http: res.http, retryScheduled: res.retry, tookMs: took });
      await asService((tx) => tx.query('select public.finish_call_attempt($1, $2, $3, null, $4, $5)', [r.a_id, 'failed', res.retry, res.http, res.reason]));
      failed++;
    }
  }
  return { submitted, failed };
}
