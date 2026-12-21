import type { Context } from 'hono';
import { z } from 'zod';
import { emailProblem, isRole, personNameProblem } from '@crm/shared';
import { asCaller } from '../db';
import { env } from '../env';
import { ApiError, UUID, fromDb, ok } from '../http';
import { SupabaseError, emailOf, inviteByEmail, sendPasswordLink, withdrawUser, type SupabaseAdmin } from './supabase';

const bad = (message: string, field?: string) => new ApiError(422, 'INVALID', message, field);
const body = async (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, unknown>>;
const idOf = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Person not found'); return id; };
const problem = (fn: (v: string) => string | null) => (v: string, ctx: z.RefinementCtx) => { const p = fn(v); if (p) ctx.addIssue({ code: 'custom', message: p }); };
const Role = z.object({ role: z.string({ message: 'Choose admin, manager or counsellor' }).refine(isRole, 'Choose admin, manager or counsellor') });
const Active = z.object({ active: z.boolean({ message: 'Choose on or off' }) });
const Name = z.object({ name: z.string({ message: 'Give the name' }).superRefine(problem(personNameProblem)) });
const Add = Name.extend({
  email: z.string({ message: 'Give an email address' }).superRefine(problem(emailProblem)),
  role: z.string({ message: 'Choose admin, manager or counsellor' }).refine(isRole, 'Choose admin, manager or counsellor'),
});
const parse = <T extends z.ZodTypeAny>(s: T, v: unknown): z.infer<T> => { const r = s.safeParse(v); if (!r.success) { const i = r.error.issues[0]!; throw bad(i.message, String(i.path[0] ?? '')); } return r.data; };

/** The Supabase calls need the service key; without it the Team screen still works, but invitations are done with `npm run add-person`. */
const supabase = (): SupabaseAdmin | null => { const e = env(); return e.SUPABASE_URL && e.SUPABASE_SERVICE_ROLE_KEY ? { url: e.SUPABASE_URL, serviceKey: e.SUPABASE_SERVICE_ROLE_KEY, adminUrl: e.ADMIN_URL } : null; };
const needSupabase = (): SupabaseAdmin => {
  const s = supabase();
  if (!s) throw new ApiError(503, 'NOT_CONFIGURED', 'Sending emails from here is not set up on this server. Use `npm run add-person` instead.');
  return s;
};
type Tx = Parameters<Parameters<typeof asCaller>[1]>[0];
const db = <T>(c: Context, what: string, fn: (tx: Tx) => Promise<T>) => asCaller(c.get('caller').claims, fn).catch((e) => { throw fromDb(e, what); });
const asApiError = (e: unknown, conflict?: SupabaseError['kind']) => {
  if (!(e instanceof SupabaseError)) return e;
  return e.kind === conflict ? new ApiError(409, 'CONFLICT', e.message) : new ApiError(502, 'UPSTREAM', e.message);
};

/**
 * The Team screen. Managers and admins see the list (names, roles, on or off: nothing that compares people); only admins change anything, and the database
 * functions re-check that, keep the business's last active admin, and write one audit line per change (a name and role, never an email address).
 * Email addresses live only in Supabase: the browser never receives one.
 */
export const team = {
  /** GET /team */
  list: async (c: Context) => {
    const r = await db(c, 'read the team', async (tx) => ({
      people: (await tx.query<{ t: unknown[] | null }>('select public.team_list() as t')).rows[0]!.t,
      role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
    }));
    if (!r.people) throw new ApiError(403, 'FORBIDDEN', 'Only managers and admins can see the team');
    return ok(c, { people: r.people, me: c.get('caller').userId, canEdit: r.role === 'admin', canInvite: r.role === 'admin' && supabase() !== null });
  },

  /** POST /team: invite by email, then save the profile; if saving fails the invite is withdrawn so no account is left without a profile. */
  add: async (c: Context) => {
    const v = parse(Add, await body(c));
    const s = needSupabase();
    await db(c, 'add a person', (tx) => tx.query('select public.team_mail_check()'));
    let userId: string;
    try { userId = await inviteByEmail(s, v.email.trim().toLowerCase()); } catch (e) { throw asApiError(e, 'exists'); }
    try { await db(c, 'add a person', (tx) => tx.query('select public.team_add_profile($1, $2, $3)', [userId, v.name, v.role])); }
    catch (e) { await withdrawUser(s, userId); throw e; }
    return ok(c, { added: true }, 201);
  },

  /** PUT /team/:id  { name } */
  rename: async (c: Context) => {
    const id = idOf(c); const v = parse(Name, await body(c));
    const changed = await db(c, 'rename a person', (tx) => tx.query<{ c: boolean }>('select public.team_rename($1, $2) as c', [id, v.name])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /team/:id/role  { role } */
  setRole: async (c: Context) => {
    const id = idOf(c); const v = parse(Role, await body(c));
    const changed = await db(c, 'change a role', (tx) => tx.query<{ c: boolean }>('select public.team_change_role($1, $2) as c', [id, v.role])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /team/:id/active  { active } */
  setActive: async (c: Context) => {
    const id = idOf(c); const v = parse(Active, await body(c));
    const changed = await db(c, 'switch a person', (tx) => tx.query<{ c: boolean }>('select public.team_set_active($1, $2) as c', [id, v.active])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** GET /team/:id/open-leads: how many open leads the person holds (shown before switching them off). */
  openLeads: async (c: Context) => {
    const id = idOf(c);
    const n = await db(c, 'count leads', (tx) => tx.query<{ n: number }>('select public.team_open_leads($1) as n', [id])).then((r) => r.rows[0]!.n);
    return ok(c, { openLeads: n });
  },

  /** POST /team/:id/password-link: emails the person a link to choose a new password. The address is looked up here and never leaves the server. */
  passwordLink: async (c: Context) => {
    const id = idOf(c); const s = needSupabase();
    await db(c, 'send a link', (tx) => tx.query('select public.team_mail_check($1)', [id]));
    try { await sendPasswordLink(s, await emailOf(s, id)); } catch (e) { throw asApiError(e); }
    await db(c, 'send a link', (tx) => tx.query('select public.team_log_password_link($1)', [id]));
    return ok(c, { sent: true });
  },
};
