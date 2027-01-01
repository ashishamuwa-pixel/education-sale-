import { env } from '../env';
import type { EmailProvider, OutgoingEmail, SentEmail } from './types';

const ADDRESS = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,255}$/;

/**
 * Resend (https://resend.com), over its plain HTTPS API. Only ever called for an email the database cleared (`allowed: true`); anything else is refused here too.
 * Errors carry the status and Resend's short error name only: never the response text, the address or the key.
 * Resend remembers an `Idempotency-Key` for a day, so the same email sent twice (for example after a crash) goes out once.
 */
export class LiveEmail implements EmailProvider {
  constructor(private readonly doFetch: typeof fetch = (...a) => fetch(...a)) {}

  async send(m: OutgoingEmail): Promise<SentEmail> {
    if (m.allowed !== true) throw new Error('Refused: this email is not cleared for real sending');
    const e = env();
    if (!e.EMAIL_API_KEY || !e.EMAIL_FROM) throw new Error('The email provider is not configured (EMAIL_API_KEY, EMAIL_FROM)');
    if (!ADDRESS.test(m.to)) throw new Error('Not a valid email address');
    let res: Response;
    try {
      res = await this.doFetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${e.EMAIL_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': m.idempotencyKey.slice(0, 256) },
        body: JSON.stringify({ from: e.EMAIL_FROM, to: [m.to], subject: m.subject, text: m.text, html: m.html, headers: m.headers, ...(e.EMAIL_REPLY_TO ? { reply_to: e.EMAIL_REPLY_TO } : {}) }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch { throw new Error('Could not reach the email provider'); }
    const json = (await res.json().catch(() => null)) as { id?: unknown; name?: unknown } | null;
    if (!res.ok) throw new Error(`The email provider refused the email (HTTP ${res.status}${typeof json?.name === 'string' && /^[a-z_]{1,60}$/.test(json.name) ? `, ${json.name}` : ''})`);
    if (typeof json?.id !== 'string' || !json.id) throw new Error('The email provider gave no email id');
    return { providerRef: json.id, simulated: false };
  }
}
