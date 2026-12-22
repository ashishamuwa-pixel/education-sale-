import type { Handoff, HandoffReceipt } from '@crm/shared';
import { env } from '../env';
import { handleCanonicalWebhook } from './results';
import type { AutomationEngine, WebhookReply, WebhookRequest } from './types';

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])$/;

/**
 * The adapter for the sales automation engine (the owner's own backend).
 *
 *  CRM -> engine:  every hand-off is one POST of the `Handoff` JSON (packages/shared/src/engine.ts) to ENGINE_BASE_URL, which is the full address
 *                  of the engine's receiving endpoint. Headers: `Authorization: Bearer <ENGINE_API_KEY>` and `Idempotency-Key: <handoff.idempotencyKey>`
 *                  (a repeat with the same key must be treated as the same lead). Any 2xx is "received"; the reply may be JSON with `engineRef` (or `id`).
 *                  Anything else is an error and the worker tries again with growing waits. The address must be https (plain http only for localhost).
 *  engine -> CRM:  results come back to POST /api/v1/hooks/engine as signed canonical events (see docs/ENGINE.md).
 *
 * It is used only when ENGINE_MODE=live AND both settings are present. Until then it refuses, so nothing real can be sent by mistake.
 */
export class LiveEngine implements AutomationEngine {
  async captureLead(handoff: Handoff): Promise<HandoffReceipt> {
    const { ENGINE_BASE_URL: url, ENGINE_API_KEY: key } = env();
    if (!url || !key) throw new Error('The live engine is not configured (ENGINE_BASE_URL and ENGINE_API_KEY)');
    const target = new URL(url);
    if (target.protocol !== 'https:' && !(target.protocol === 'http:' && LOCAL.test(target.hostname))) throw new Error('ENGINE_BASE_URL must start with https://');

    const res = await fetch(target, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, 'idempotency-key': handoff.idempotencyKey },
      body: JSON.stringify(handoff),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    // Only the status goes into the error: the reply body could echo the lead's details into the log.
    if (!res.ok) throw new Error(`The engine refused the hand-off (HTTP ${res.status})`);
    const reply = await res.json().catch(() => null) as { engineRef?: unknown; id?: unknown } | null;
    const ref = [reply?.engineRef, reply?.id].find((v): v is string | number => (typeof v === 'string' && v.length > 0) || typeof v === 'number');
    return { engineRef: ref === undefined ? handoff.idempotencyKey : String(ref).slice(0, 200) };
  }
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply> {
    return handleCanonicalWebhook(req);
  }
}
