import { asService } from '../db';
import { composeLeadEmail } from './compose';
import { loadEmailPicture } from './picture';
import type { EmailProvider } from './types';

interface ClaimedEmail { email_id: string; attempts: number; lead_id: string; to_email: string; subject: string; body: string; allowed: boolean; image_id: string | null }

/** Never put an address, key or response body in a stored error: keep it short and generic. */
const safeError = (e: unknown) => (e instanceof Error ? e.message : 'unknown error').replace(/[^\s@<>"]+@[^\s@<>"]+/g, '[address]').replace(/Bearer\s+\S+/gi, 'Bearer [hidden]').replace(/\bre_[A-Za-z0-9_]+/g, '[key]').slice(0, 200);

/** Sends the emails the Timeline queued, through the provider adapter. Safe to run from several workers at once. */
export async function dispatchEmails(provider: EmailProvider, limit = 20): Promise<{ sent: number; failed: number }> {
  const rows = await asService((tx) => tx.query<ClaimedEmail>('select * from public.claim_emails($1)', [limit])).then((r) => r.rows);
  let sent = 0, failed = 0;
  for (const r of rows) {
    try {
      // Only a cleared email is built in full (footer and unsubscribe link). Everything else is answered by the mock as simulated.
      const image = r.allowed && r.image_id ? await loadEmailPicture(r.image_id) : null;   // refuses (and the email is retried) rather than send the words without their picture
      const out = r.allowed
        ? await provider.send({ idempotencyKey: r.email_id, to: r.to_email, allowed: true, ...composeLeadEmail({ leadId: r.lead_id, subject: r.subject, body: r.body, image }) })
        : await provider.send({ idempotencyKey: r.email_id, to: r.to_email, subject: r.subject, text: r.body, html: '', headers: {} });
      await asService((tx) => tx.query('select public.complete_email($1, $2, $3)', [r.email_id, out.providerRef, out.simulated]));
      sent++;
    } catch (e) {
      await asService((tx) => tx.query('select public.fail_email($1, $2)', [r.email_id, safeError(e)]));
      failed++;
    }
  }
  return { sent, failed };
}
