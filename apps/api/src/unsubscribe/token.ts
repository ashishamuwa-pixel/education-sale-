import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../env';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sign = (secret: string, leadId: string) => createHmac('sha256', secret).update(`unsubscribe:${leadId.toLowerCase()}`).digest('base64url');

/**
 * The unsubscribe link carries the lead's id and a signature made with UNSUBSCRIBE_SECRET, so nobody can make a link for a lead they do not have.
 * It has no expiry (an old email must still work). Returns null while the secret is not set.
 */
export function unsubscribeToken(leadId: string): string | null {
  const secret = env().UNSUBSCRIBE_SECRET;
  return secret && UUID.test(leadId) ? `${leadId.toLowerCase()}.${sign(secret, leadId)}` : null;
}

/** The lead id inside a genuine token, or null for anything else (wrong shape, wrong signature, no secret). */
export function readUnsubscribeToken(token: string): string | null {
  const secret = env().UNSUBSCRIBE_SECRET;
  if (!secret || token.length > 120) return null;
  const [id, sig, extra] = token.split('.');
  if (!id || !sig || extra !== undefined || !UUID.test(id)) return null;
  const want = Buffer.from(sign(secret, id)), got = Buffer.from(sig);
  return want.length === got.length && timingSafeEqual(want, got) ? id.toLowerCase() : null;
}

/** The address a real email would carry (step 6 uses it; nothing is sent today). It opens a page of the admin app. */
export function unsubscribeUrl(leadId: string): string | null {
  const t = unsubscribeToken(leadId);
  return t ? `${env().ADMIN_URL.replace(/\/+$/, '')}/unsubscribe/${t}` : null;
}
