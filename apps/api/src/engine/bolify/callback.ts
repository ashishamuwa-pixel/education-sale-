import { createHash, timingSafeEqual } from 'node:crypto';
import { env } from '../../env';
import type { WebhookReply, WebhookRequest } from '../types';

const MAX_BODY = 256 * 1024;
const sha = (s: string) => createHash('sha256').update(s).digest();
const reply = (status: WebhookReply['status'], code: string, message: string): WebhookReply => ({ status, body: { success: false, error: { code, message } } });

/**
 * POST /api/v1/hooks/bolify: Bolify's result callback.
 *
 * What is built: the door. It is shut unless BOLIFY_WEBHOOK_SECRET is set, and it refuses a missing or wrong secret, a body that is
 * not JSON, and a body that is too large. The secret is read from "Authorization: Bearer <secret>" or "x-webhook-secret: <secret>"
 * (Bolify's own authentication scheme is not confirmed yet), and compared in constant time.
 *
 * What is NOT built: turning Bolify's callback fields into a call result. Bolify's callback format has not been given, and none was
 * invented, so an accepted callback is answered 202 and NOT applied (nothing is stored or changed). Until the format is confirmed,
 * results reach the CRM through the signed result webhook (POST /api/v1/hooks/engine), see docs/BOLIFY.md.
 * When the format is confirmed, translate it here into the CRM's call events and pass them to ingestEvent (engine/results.ts):
 * duplicates, scoring, stage moves and the call-request statuses then already work.
 */
/** Checks the shared secret. Returns the refusal to send, or null when the caller is accepted. */
export function authorize(req: WebhookRequest): WebhookReply | null {
  const secret = env().BOLIFY_WEBHOOK_SECRET;
  if (!secret) return reply(503, 'NOT_CONFIGURED', 'The Bolify callback is not set up');
  const auth = req.headers.get('authorization');
  const given = (auth?.match(/^Bearer\s+(.+)$/i)?.[1] ?? req.headers.get('x-webhook-secret') ?? '').trim();
  if (!given || !timingSafeEqual(sha(given), sha(secret))) return reply(401, 'UNAUTHORIZED', 'Not accepted');
  return null;
}
export const refuse = reply;

export async function handleBolifyCallback(req: WebhookRequest): Promise<WebhookReply> {
  const denied = authorize(req);
  if (denied) return denied;
  if (req.rawBody.length > MAX_BODY) return reply(400, 'INVALID', 'Body is too large');
  try { JSON.parse(req.rawBody); } catch { return reply(400, 'INVALID', 'Body is not JSON'); }
  return { status: 200, body: { success: true, data: { received: true, applied: false } } };
}
