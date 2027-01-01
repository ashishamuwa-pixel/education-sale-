import { classifyReply, engineEvent, interpretReply, scoreCall, type EngineEvent } from '@crm/shared';
import { asService } from '../db';
import { env } from '../env';
import type { IngestResult, WebhookReply, WebhookRequest } from './types';
import { verify } from './signature';

/**
 * The CRM's side of a result: store the raw event (idempotent), decide with the shared rules, write it all in one transaction.
 * Engine-agnostic: every adapter ends up here.
 */
export async function ingestEvent(ev: EngineEvent): Promise<IngestResult> {
  const rec = await asService((tx) => tx.query<{ id: string; state: 'new' | 'retry' | 'duplicate' }>(
    'select * from public.record_engine_event($1, $2, $3::jsonb)', [ev.event_id, ev.lead_id, JSON.stringify(ev)])).then((r) => r.rows[0]!);
  if (rec.state === 'duplicate') return 'duplicate';

  const derived: Record<string, unknown> = {};
  if (ev.type === 'call.completed') {
    const s = scoreCall(ev.status, ev.outcome);
    derived.temperature = s.temperature; derived.move_to = s.moveTo;
  }
  if (ev.type === 'message.received') { derived.reply_intent = interpretReply(ev.text); derived.reply_kind = classifyReply(ev.text); }

  try {
    const res = await asService((tx) => tx.query<{ r: IngestResult }>('select public.apply_engine_event($1, $2::jsonb) as r', [rec.id, JSON.stringify(derived)])).then((r) => r.rows[0]!.r);
    return res;
  } catch (e) {
    // Keep the raw event and say why it failed; the engine's retry of the same event id will apply it again.
    await asService((tx) => tx.query('select public.fail_engine_event($1, $2)', [rec.id, e instanceof Error ? e.message : 'unknown'])).catch(() => undefined);
    throw e;
  }
}

const KNOWN = new Set(['call.started', 'call.completed', 'message.sent', 'message.received', 'cycle.started', 'cycle.closed']);

/**
 * The canonical webhook: signed JSON, one event or { "events": [...] }. The mock engine speaks this; a real adapter
 * can reuse it when the engine can be configured to send this shape, or write its own translation and call ingestEvent.
 * Unknown event types are ignored (so the engine can add new ones); a known type with bad fields is refused with 400.
 */
export async function handleCanonicalWebhook(req: WebhookRequest, ingest: (e: EngineEvent) => Promise<IngestResult> = ingestEvent): Promise<WebhookReply> {
  const secret = env().ENGINE_WEBHOOK_SECRET;
  if (!secret) return { status: 503, body: { success: false, error: { code: 'NOT_CONFIGURED', message: 'Result webhook is not set up' } } };
  if (!verify(secret, req)) return { status: 401, body: { success: false, error: { code: 'UNAUTHORIZED', message: 'Not accepted' } } };

  let json: unknown;
  try { json = JSON.parse(req.rawBody); } catch { return { status: 400, body: { success: false, error: { code: 'INVALID', message: 'Body is not JSON' } } }; }
  const raw: unknown[] = Array.isArray((json as { events?: unknown })?.events) ? (json as { events: unknown[] }).events : [json];
  if (raw.length === 0 || raw.length > 100) return { status: 400, body: { success: false, error: { code: 'INVALID', message: 'Send between 1 and 100 events' } } };

  const events: EngineEvent[] = []; let ignored = 0;
  for (const [i, r] of raw.entries()) {
    const type = (r as { type?: unknown } | null)?.type;
    if (typeof type !== 'string' || !KNOWN.has(type)) { ignored++; continue; }
    const p = engineEvent.safeParse(r);
    if (!p.success) return { status: 400, body: { success: false, error: { code: 'INVALID', message: `Event ${i + 1}: ${p.error.issues[0]!.path.join('.')} ${p.error.issues[0]!.message}` } } };
    events.push(p.data);
  }
  const counts = { applied: 0, duplicate: 0, unmatched: 0, ignored };
  try {
    for (const e of events) counts[await ingest(e)]++;   // in order: a later event may depend on an earlier one
  } catch {
    // The raw event is kept; 500 makes the engine send it again.
    return { status: 500, body: { success: false, error: { code: 'INTERNAL', message: 'Could not apply the result, try again' } } };
  }
  return { status: 200, body: { success: true, data: counts } };
}
