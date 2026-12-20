/**
 * Phone rules, shared by the API and the screens. The SQL twin is private.normalize_phone in the first migration;
 * both must agree (apps/api/test/phone-parity.test.ts checks it).
 *  - Indian mobiles (10 digits starting 6-9, with or without 91 / +91 / 0) become +91XXXXXXXXXX.
 *  - Any other country must come with its country code (+ and 8 to 15 digits).
 *  - Anything else is not a phone number: null.
 */
export function toE164(raw: unknown): string | null {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  // Spaces, brackets, dots and dashes go; so does a label in front ("p:+91..." from Meta); a leading 00 means "+".
  const v = String(raw)
    .replace(/[\s().-]/g, '')
    .replace(/^[^0-9+]+/, '')
    .replace(/^00/, '+');
  if (/^(\+?91|0)?[6-9][0-9]{9}$/.test(v)) return '+91' + v.slice(-10);
  if (/^\+91/.test(v)) return null; // looks Indian but is not a valid mobile
  if (/^\+[1-9][0-9]{7,14}$/.test(v)) return v;
  return null;
}

/** "+91 98•• ••3210": only the owner of a lead sees the full number. */
export function maskPhone(e164: string): string {
  if (e164.startsWith('+91')) return `+91 ${e164.slice(-10, -8)}•• ••${e164.slice(-4)}`;
  return `${e164.slice(0, 3)}•• ••${e164.slice(-4)}`;
}

/** Indian numbers only: AI calls are India-only (the others still get WhatsApp). */
export const isIndianNumber = (e164: string) => e164.startsWith('+91');
