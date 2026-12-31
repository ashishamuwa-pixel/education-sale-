import type { Context } from 'hono';
import { asCaller } from '../db';
import { env } from '../env';
import { ApiError, fromDb, ok } from '../http';

/** GET /me: who is signed in, and the business settings the screens show (name, footer line, demo speed). */
export const me = async (c: Context) => {
  const row = await asCaller(c.get('caller').claims, (tx) => tx.query(
    `select p.id, p.full_name, p.role, p.is_sample as person_is_sample, b.name as business_name, b.footer_text, b.demo_speed, b.is_sample as business_is_sample,
            case when b.allow_duplicates_until > now() then b.allow_duplicates_until end as duplicate_test_until
     from public.profiles p join public.businesses b on b.id = p.business_id where p.id = auth.uid() and p.status = 'active'`)).then((r) => r.rows[0])
    .catch((e) => { throw fromDb(e, 'read me'); });
  // A valid Supabase account with no profile here, or one that has been switched off: same answer for both, so it says nothing about which accounts exist.
  if (!row) throw new ApiError(403, 'NOT_SET_UP', 'This account is not set up for the CRM, or has been switched off. Ask an admin.');
  return ok(c, {
    id: row.id, name: row.full_name, role: row.role, isSample: row.person_is_sample,
    business: { name: row.business_name, isSample: row.business_is_sample, demoSpeed: row.demo_speed, duplicateTestUntil: row.duplicate_test_until ? new Date(row.duplicate_test_until).toISOString() : null, footerText: row.footer_text?.trim() || env().FOOTER_TEXT },
    engineMode: env().ENGINE_MODE,
  });
};
