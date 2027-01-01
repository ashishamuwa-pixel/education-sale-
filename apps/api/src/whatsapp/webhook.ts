import { createHmac, timingSafeEqual } from 'node:crypto';
import { engineEvent, type EngineEvent } from '@crm/shared';
import { asService } from '../db';
import { env } from '../env';
import { ingestEvent } from '../engine/results';
import type { WebhookReply } from '../engine/types';

const refuse = (status: 400 | 401 | 503, code: string, message: string): WebhookReply => ({ status, body: { success: false, error: { code, message } } });

/** Meta checks the address once, with GET: it sends a text we chose (WHATSAPP_VERIFY_TOKEN) and expects its challenge back. */
export function verifyWhatsAppChallenge(q: { mode?: string; token?: string; challenge?: string }): { status: 200 | 403 | 503; text: string } {
  const want = env().WHATSAPP_VERIFY_TOKEN;
  if (!want) return { status: 503, text: 'Not set up' };
  const a = Buffer.from(q.token ?? ''), b = Buffer.from(want);
  if (q.mode !== 'subscribe' || a.length !== b.length || !timingSafeEqual(a, b) || !q.challenge) return { status: 403, text: 'Not accepted' };
  return { status: 200, text: q.challenge };
}

function signatureOk(secret: string, header: string | null, raw: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? '');
  if (!m) return false;
  const want = createHmac('sha256', secret).update(raw).digest();
  return timingSafeEqual(want, Buffer.from(m[1]!, 'hex'));
}

interface WaMessage { id?: unknown; from?: unknown; timestamp?: unknown; type?: unknown; text?: { body?: unknown }; button?: { text?: unknown }; interactive?: { button_reply?: { title?: unknown }; list_reply?: { title?: unknown } } }
interface WaStatus { id?: unknown; status?: unknown; errors?: { code?: unknown }[] }

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);
const textOf = (m: WaMessage) => str(m.text?.body) ?? str(m.button?.text) ?? str(m.interactive?.button_reply?.title) ?? str(m.interactive?.list_reply?.title);

/**
 * POST /api/v1/hooks/whatsapp: what Meta tells us. Public; checked with the app secret over the exact bytes received. Fail closed.
 *  - a lead's message becomes a `message.received` event and goes through the same path as every engine result (Stop always wins there)
 *  - a delivery update (sent, delivered, read, failed) is written onto the message we sent
 * Anything else is ignored. Nothing in the body is logged; a message id is the only thing kept about a message beyond what the CRM stores.
 */
export async function handleWhatsAppWebhook(req: { headers: { get(name: string): string | null }; rawBody: string }): Promise<WebhookReply> {
  const secret = env().WHATSAPP_APP_SECRET;
  if (!secret) return refuse(503, 'NOT_CONFIGURED', 'The WhatsApp webhook is not set up');
  if (!signatureOk(secret, req.headers.get('x-hub-signature-256'), req.rawBody)) return refuse(401, 'UNAUTHORIZED', 'Not accepted');
  let json: { object?: unknown; entry?: { changes?: { value?: { metadata?: { phone_number_id?: unknown }; messages?: WaMessage[]; statuses?: WaStatus[] } }[] }[] };
  try { json = JSON.parse(req.rawBody); } catch { return refuse(400, 'INVALID', 'Body is not JSON'); }
  if (json?.object !== 'whatsapp_business_account') return { status: 200, body: { success: true, data: { ignored: true } } };

  const mine = env().WHATSAPP_PHONE_NUMBER_ID;
  const counts = { received: 0, duplicate: 0, unmatched: 0, statuses: 0, ignored: 0 };
  try {
    for (const entry of Array.isArray(json.entry) ? json.entry : []) for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const v = change?.value; if (!v) continue;
      if (mine && v.metadata?.phone_number_id !== undefined && String(v.metadata.phone_number_id) !== mine) { counts.ignored++; continue; }
      for (const m of Array.isArray(v.messages) ? v.messages : []) {
        const id = str(m?.id), from = str(m?.from), text = m ? textOf(m) : null;
        if (!id || !from || !text) { counts.ignored++; continue; }
        const lead = await asService((tx) => tx.query<{ id: string | null }>('select public.whatsapp_lead_for_phone($1) as id', [from])).then((r) => r.rows[0]?.id ?? null);
        if (!lead) { counts.unmatched++; continue; }
        const secs = Number(m.timestamp);
        const ev: EngineEvent = engineEvent.parse({ type: 'message.received', event_id: `wa:${id}`.slice(0, 128), lead_id: lead, simulated: false, message_id: id.slice(0, 128), text: text.slice(0, 4000),
          occurred_at: Number.isFinite(secs) && secs > 0 ? new Date(secs * 1000).toISOString() : new Date().toISOString() });
        const r = await ingestEvent(ev);
        if (r === 'duplicate') counts.duplicate++; else if (r === 'applied') counts.received++; else counts.unmatched++;
      }
      for (const s of Array.isArray(v.statuses) ? v.statuses : []) {
        const id = str(s?.id), status = str(s?.status);
        if (!id || !status) { counts.ignored++; continue; }
        const code = typeof s.errors?.[0]?.code === 'number' ? s.errors[0].code : null;
        await asService((tx) => tx.query('select public.whatsapp_delivery_update($1, $2, $3)', [id, status, code === null ? null : `WhatsApp could not deliver this message (code ${code})`]));
        counts.statuses++;
      }
    }
  } catch {
    // Meta sends the same call again when it gets a 500, and every step above can safely run twice.
    return { status: 500, body: { success: false, error: { code: 'INTERNAL', message: 'Could not apply the update, try again' } } };
  }
  return { status: 200, body: { success: true, data: counts } };
}
