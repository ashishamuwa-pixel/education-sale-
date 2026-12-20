import { createHmac, timingSafeEqual } from 'node:crypto';

/** Signature scheme for the canonical result webhook: HMAC-SHA256 over "<timestamp>.<raw body>", hex, in x-engine-signature as "sha256=...". */
export const SIGNATURE_HEADER = 'x-engine-signature';
export const TIMESTAMP_HEADER = 'x-engine-timestamp';
export const TOLERANCE_SECONDS = 300;

export const sign = (secret: string, timestamp: string, rawBody: string) =>
  'sha256=' + createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');

export function verify(secret: string, req: { headers: { get(n: string): string | null }; rawBody: string }, nowMs = Date.now()): boolean {
  const ts = req.headers.get(TIMESTAMP_HEADER);
  const sig = req.headers.get(SIGNATURE_HEADER);
  if (!ts || !sig || !/^\d{9,12}$/.test(ts)) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > TOLERANCE_SECONDS) return false;   // a replayed request is too old
  const a = Buffer.from(sign(secret, ts, req.rawBody));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}
