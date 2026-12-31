import { CALL_OUTCOMES, toE164, type EngineEvent } from '@crm/shared';
import { asService } from '../../db';
import { ingestEvent } from '../results';
import type { IngestResult, WebhookReply, WebhookRequest } from '../types';
import { authorize, refuse } from './callback';

/**
 * POST /api/v1/hooks/bolify-tool: the report Bolify's in-call "Webhook Tool" sends. The AI sends it DURING a conversation, so it only
 * ever describes what the person said: it carries no recording, transcript or duration, and an unanswered call sends nothing.
 *
 * Body (JSON): { phone, outcome, language?, summary? }. Same secret as the callback address. Strict about what it accepts, because
 * the values are typed by an AI:
 *   phone    any way of writing the lead's number (+91 98765 43210, 9876543210, 09876543210 ...)
 *   outcome  interested_now | interested_later | callback | not_interested | wrong_number | unclear (case, spaces and hyphens are forgiven)
 *   language en | hi | mr, or English | Hindi | Marathi (anything else is ignored)
 *   summary  up to 1500 characters
 * It is matched to the lead's most recent call request that Bolify accepted and that has no result yet, then recorded as an ANSWERED call
 * through the same path as every other result (scoring, stage move, Hot notification, once per call). The summary says it was reported by
 * the AI, so staff know it is not a call log.
 */
const MAX_BODY = 16 * 1024;
const LANG: Record<string, 'en' | 'hi' | 'mr'> = { en: 'en', english: 'en', hi: 'hi', hindi: 'hi', mr: 'mr', marathi: 'mr' };
const bad = (message: string): WebhookReply => refuse(400, 'INVALID', message);

type Find = (phone: string) => Promise<{ a_id: string; a_lead_id: string; a_attempt: number } | undefined>;
const findAttempt: Find = (phone) => asService((tx) => tx.query('select * from public.find_call_attempt_by_phone($1)', [phone])).then((r) => r.rows[0]);

export async function handleBolifyToolReport(req: WebhookRequest, ingest: (e: EngineEvent) => Promise<IngestResult> = ingestEvent, find: Find = findAttempt): Promise<WebhookReply> {
  const denied = authorize(req);
  if (denied) return denied;
  if (req.rawBody.length > MAX_BODY) return bad('Body is too large');
  let json: unknown;
  try { json = JSON.parse(req.rawBody); } catch { return bad('Body is not JSON'); }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return bad('Send a JSON object');
  const b = json as Record<string, unknown>;

  const phone = toE164(b.phone);
  if (!phone) return bad('phone is missing or not a valid phone number');
  const outcome = typeof b.outcome === 'string' ? b.outcome.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (!(CALL_OUTCOMES as readonly string[]).includes(outcome)) return bad(`outcome must be one of: ${CALL_OUTCOMES.join(', ')}`);
  const language = typeof b.language === 'string' ? LANG[b.language.trim().toLowerCase()] : undefined;
  let summary: string | undefined;
  if (b.summary !== undefined && b.summary !== null) {
    if (typeof b.summary !== 'string') return bad('summary must be text');
    summary = b.summary.trim() || undefined;
    if (summary && summary.length > 1500) return bad('summary is too long (1500 characters at most)');
  }

  const a = await find(phone);
  if (!a) return refuse(404, 'NOT_FOUND', 'No call is waiting for this number');
  const event: EngineEvent = {
    type: 'call.completed', event_id: `bolify-tool-${a.a_id}`, lead_id: a.a_lead_id, occurred_at: new Date().toISOString(), simulated: false,
    attempt: a.a_attempt, status: 'answered', outcome: outcome as (typeof CALL_OUTCOMES)[number], duration_sec: 0, ...(language ? { language } : {}),
    summary: 'Reported by the AI during the call' + (summary ? ': ' + summary : '.'),
  };
  let result: IngestResult;
  try { result = await ingest(event); } catch { return refuse(500, 'INTERNAL', 'Could not record this, try again'); }
  return { status: 200, body: { success: true, data: { status: result === 'duplicate' ? 'already_recorded' : result === 'applied' ? 'recorded' : result } } };
}
