import { createHmac, timingSafeEqual } from 'node:crypto';
import { asService } from '../db';
import { env } from '../env';
import type { WebhookReply } from '../engine/types';

const refuse = (status: 400 | 401 | 503, code: string, message: string): WebhookReply => ({ status, body: { success: false, error: { code, message } } });
const TOLERANCE_SECONDS = 300;

/**
 * Resend signs every webhook call the way Svix does: HMAC-SHA256 over "<svix-id>.<svix-timestamp>.<exact body>", with the key inside the signing secret (whsec_...).
 * A call older or newer than five minutes is refused, so a captured call cannot be replayed later.
 */
function signatureOk(secret: string, h: { get(name: string): string | null }, raw: string): boolean {
  const id = h.get('svix-id'), ts = h.get('svix-timestamp'), sigs = h.get('svix-signature');
  if (!id || !ts || !sigs || !/^[0-9]{9,12}$/.test(ts) || id.length > 200) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > TOLERANCE_SECONDS) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const want = createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest();
  return sigs.split(' ').some((part) => {
    const [version, value] = part.split(',');
    if (version !== 'v1' || !value) return false;
    const got = Buffer.from(value, 'base64');
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

const EVENT: Record<string, string> = { 'email.sent': 'sent', 'email.delivered': 'delivered', 'email.bounced': 'bounced', 'email.complained': 'complained', 'email.failed': 'failed' };

/**
 * POST /api/v1/hooks/email: what Resend tells us. Public; checked with the webhook's signing secret over the exact bytes received. Fail closed.
 * A delivery, bounce, complaint or failure is written onto the email we sent (never moving it backwards); a bounce or complaint also stops further email to that lead.
 * Everything else (opens, clicks, delays) is ignored. Nothing in the body is logged: the address in the call is never read.
 */
export async function handleEmailWebhook(req: { headers: { get(name: string): string | null }; rawBody: string }): Promise<WebhookReply> {
  const secret = env().EMAIL_WEBHOOK_SECRET;
  if (!secret) return refuse(503, 'NOT_CONFIGURED', 'The email webhook is not set up');
  if (!signatureOk(secret, req.headers, req.rawBody)) return refuse(401, 'UNAUTHORIZED', 'Not accepted');
  let json: { type?: unknown; data?: { email_id?: unknown } };
  try { json = JSON.parse(req.rawBody); } catch { return refuse(400, 'INVALID', 'Body is not JSON'); }
  const event = typeof json?.type === 'string' ? EVENT[json.type] : undefined, ref = json?.data?.email_id;
  if (!event || typeof ref !== 'string' || !ref) return { status: 200, body: { success: true, data: { ignored: true } } };
  try {
    await asService((tx) => tx.query('select public.email_delivery_update($1, $2, $3)', [ref.slice(0, 200), event, event === 'failed' ? 'The email provider could not deliver this email' : null]));
  } catch {
    // Resend sends the same call again when it gets a 500, and the update can safely run twice.
    return { status: 500, body: { success: false, error: { code: 'INTERNAL', message: 'Could not apply the update, try again' } } };
  }
  return { status: 200, body: { success: true, data: { applied: event } } };
}
