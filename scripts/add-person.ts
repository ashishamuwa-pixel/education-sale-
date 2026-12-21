/**
 * Adds a real person to the CRM: invites them by email through Supabase (they choose their own password from the email link), then creates their profile and role.
 * The first time, it also creates the one real business (give it with --business-name; nothing else about the business is invented).
 *
 *   npm run add-person -- --email asha@example.com --name "Asha Rao" --role admin --business-name "JK Shah Classes"
 *   npm run add-person -- --email ravi@example.com --name "Ravi Kumar" --role counsellor
 *
 * Needs, in the environment: DATABASE_URL, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (server only; never put it in the browser build), and ADMIN_URL (where the CRM's pages are,
 * default http://localhost:3000). That address must be in the Supabase project's allowed redirect addresses. Nothing secret is printed.
 */
import pg from 'pg';

export const ROLES = ['admin', 'manager', 'counsellor'] as const;
export interface AddPersonInput { email: string; name: string; role: (typeof ROLES)[number]; businessName?: string }
export interface AddPersonEnv {
  supabaseUrl: string; serviceKey: string; adminUrl: string; db: pg.Pool; fetchFn?: typeof fetch;
}
export class AddPersonError extends Error {}

export function checkInput(i: Partial<AddPersonInput>): AddPersonInput {
  const email = (i.email ?? '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) throw new AddPersonError('Give a proper email address with --email');
  const name = (i.name ?? '').trim();
  if (name.length < 2 || name.length > 80) throw new AddPersonError('Give the person\'s name (2 to 80 letters) with --name');
  if (!ROLES.includes(i.role as never)) throw new AddPersonError('Give --role admin, manager or counsellor');
  const businessName = i.businessName?.trim();
  if (businessName !== undefined && (businessName.length < 2 || businessName.length > 80)) throw new AddPersonError('The business name must be 2 to 80 letters');
  return { email, name, role: i.role as AddPersonInput['role'], businessName: businessName || undefined };
}

export async function addPerson(raw: Partial<AddPersonInput>, e: AddPersonEnv): Promise<{ userId: string; businessCreated: boolean; businessName: string }> {
  const i = checkInput(raw);
  const f = e.fetchFn ?? fetch;
  // 1. Which business? There is exactly one real business: the client's.
  const real = (await e.db.query<{ id: string; name: string }>(`select id, name from public.businesses where not is_sample order by created_at`)).rows;
  if (real.length > 1) throw new AddPersonError('There is more than one real business; this CRM serves a single client. Nothing was changed.');
  if (real.length === 0 && !i.businessName) throw new AddPersonError('There is no real business yet. Add --business-name "Your business name" to create it with the first person.');
  if (real.length === 1 && i.businessName && i.businessName !== real[0]!.name) throw new AddPersonError(`The real business already exists as "${real[0]!.name}". Leave --business-name off.`);

  // 2. Invite: Supabase creates the account and emails a link where the person chooses their own password.
  const base = e.supabaseUrl.replace(/\/+$/, '');
  let res: Response;
  try {
    res = await f(`${base}/auth/v1/invite?redirect_to=${encodeURIComponent(e.adminUrl.replace(/\/+$/, '') + '/reset-password')}`, {
      method: 'POST', headers: { apikey: e.serviceKey, Authorization: `Bearer ${e.serviceKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: i.email }),
    });
  } catch { throw new AddPersonError('Could not reach Supabase. Nothing was changed.'); }
  const body = (await res.json().catch(() => ({}))) as { id?: string; error_code?: string };
  if (res.status === 422 && body.error_code === 'email_exists') throw new AddPersonError('That email already has an account. Nothing was changed.');
  if (!res.ok || !body.id) throw new AddPersonError(`Supabase refused the invite (status ${res.status}${body.error_code ? ', ' + body.error_code : ''}). Nothing was changed.`);
  const userId = body.id;

  // 3. The profile (and, the first time, the business) in one step. If this fails the invite is withdrawn, so no account is left without a profile.
  const tx = await e.db.connect();
  try {
    await tx.query('begin');
    let businessId = real[0]?.id; let businessName = real[0]?.name ?? ''; let created = false;
    if (!businessId) {
      businessId = (await tx.query<{ id: string }>(`insert into public.businesses (name, is_sample) values ($1, false) returning id`, [i.businessName])).rows[0]!.id;
      businessName = i.businessName!; created = true;
      await tx.query(`insert into public.audit_events (business_id, actor_id, action, target) values ($1, null, 'Created the business', $2)`, [businessId, businessName]);
    }
    await tx.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, $3, $4, false)`, [userId, businessId, i.name, i.role]);
    // No email address in the log: the name and the role are enough.
    await tx.query(`insert into public.audit_events (business_id, actor_id, action, target) values ($1, null, 'Added a person', $2)`, [businessId, `${i.name} (${i.role})`]);
    await tx.query('commit');
    return { userId, businessCreated: created, businessName };
  } catch (err) {
    await tx.query('rollback').catch(() => undefined);
    await f(`${base}/auth/v1/admin/users/${userId}`, { method: 'DELETE', headers: { apikey: e.serviceKey, Authorization: `Bearer ${e.serviceKey}` } }).catch(() => undefined);
    throw new AddPersonError('The invite was sent but the profile could not be saved, so the invite was withdrawn. Nothing was changed.');
  } finally { tx.release(); }
}

// Run from the command line.
if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = (n: string) => { const k = process.argv.indexOf('--' + n); return k > 0 ? process.argv[k + 1] : undefined; };
  const need = (n: string) => { const v = process.env[n]; if (!v) { console.error(`${n} is not set (see .env.example)`); process.exit(1); } return v; };
  const db = new pg.Pool({ connectionString: need('DATABASE_URL'), max: 2 });
  addPerson({ email: arg('email'), name: arg('name'), role: arg('role') as never, businessName: arg('business-name') },
    { supabaseUrl: need('SUPABASE_URL'), serviceKey: need('SUPABASE_SERVICE_ROLE_KEY'), adminUrl: process.env.ADMIN_URL ?? 'http://localhost:3000', db })
    .then((r) => { console.log(`${r.businessCreated ? `Created the business "${r.businessName}". ` : ''}Invited ${arg('email')} as ${arg('role')}. They choose their password from the email.`); })
    .catch((e) => { console.error(e instanceof AddPersonError ? e.message : 'Something went wrong. Nothing was changed.'); process.exitCode = 1; })
    .finally(() => db.end());
}
