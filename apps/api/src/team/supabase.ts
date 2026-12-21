/**
 * The few Supabase Auth calls that need the service key (server only): invite a person by email, withdraw an account, look up an address, send a password link.
 * Shared by the Team screen's API and `npm run add-person`. The key is never printed, logged or put in an error message.
 */
export interface SupabaseAdmin { url: string; serviceKey: string; adminUrl: string; fetchFn?: typeof fetch }
/** `kind` lets a caller choose its own wording; `message` is already plain words and safe to show. */
export class SupabaseError extends Error { constructor(message: string, readonly kind: 'unreachable' | 'exists' | 'refused' | 'not_found') { super(message); } }

const base = (s: SupabaseAdmin) => s.url.replace(/\/+$/, '');
const headers = (s: SupabaseAdmin) => ({ apikey: s.serviceKey, Authorization: `Bearer ${s.serviceKey}`, 'Content-Type': 'application/json' });
const redirect = (s: SupabaseAdmin) => encodeURIComponent(s.adminUrl.replace(/\/+$/, '') + '/reset-password');
async function send(s: SupabaseAdmin, path: string, init: RequestInit): Promise<{ res: Response; body: Record<string, unknown> }> {
  let res: Response;
  try { res = await (s.fetchFn ?? fetch)(base(s) + path, init); } catch { throw new SupabaseError('Could not reach Supabase.', 'unreachable'); }
  return { res, body: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}
const refused = (what: string, res: Response, body: Record<string, unknown>) =>
  new SupabaseError(`Supabase refused ${what} (status ${res.status}${typeof body.error_code === 'string' ? ', ' + body.error_code : ''}).`, 'refused');

/** Creates the account and emails a link where the person chooses their own password. Returns the new account's id. */
export async function inviteByEmail(s: SupabaseAdmin, email: string): Promise<string> {
  const { res, body } = await send(s, `/auth/v1/invite?redirect_to=${redirect(s)}`, { method: 'POST', headers: headers(s), body: JSON.stringify({ email }) });
  if (res.status === 422 && body.error_code === 'email_exists') throw new SupabaseError('That email already has an account.', 'exists');
  if (!res.ok || typeof body.id !== 'string') throw refused('the invite', res, body);
  return body.id;
}

/** Best effort: removes an account made a moment ago whose profile could not be saved. Never throws. */
export async function withdrawUser(s: SupabaseAdmin, id: string): Promise<void> {
  await send(s, `/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE', headers: headers(s) }).catch(() => undefined);
}

/** The sign-in address of an account. Used only on the server, to send a link; it is never sent to the browser. */
export async function emailOf(s: SupabaseAdmin, id: string): Promise<string> {
  const { res, body } = await send(s, `/auth/v1/admin/users/${encodeURIComponent(id)}`, { method: 'GET', headers: headers(s) });
  if (res.status === 404) throw new SupabaseError('This person has no sign-in account (sample people do not).', 'not_found');
  if (!res.ok || typeof body.email !== 'string' || !body.email) throw refused('the request', res, body);
  return body.email;
}

/** Emails a link to choose a new password. */
export async function sendPasswordLink(s: SupabaseAdmin, email: string): Promise<void> {
  const { res, body } = await send(s, `/auth/v1/recover?redirect_to=${redirect(s)}`, { method: 'POST', headers: headers(s), body: JSON.stringify({ email }) });
  if (res.status === 429) throw new SupabaseError('Supabase is limiting emails right now. Try again in a few minutes.', 'refused');
  if (!res.ok) throw refused('the email', res, body);
}
