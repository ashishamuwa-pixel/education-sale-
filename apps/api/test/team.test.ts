import { randomUUID } from 'node:crypto';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asCaller, closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { createFakeAuth } from '../../../scripts/fake-supabase-auth';
import { admin, app, makeWorld, post, q, type World } from './support/helpers';

const SECRET = process.env.SUPABASE_JWT_SECRET!;
const URL_ = 'http://auth.test'; const KEY = 'service-key-for-tests-only';
let w: World, other: World;
let fake: Awaited<ReturnType<typeof createFakeAuth>>;
let mode: 'ok' | 'down' | 'refuse' = 'ok'; let sabotage = false; const sent: { path: string; body: string }[] = [];
const saved: Record<string, string | undefined> = {};
const realFetch = globalThis.fetch;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tok = (id: string) => new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setSubject(id).setAudience('authenticated').setIssuer(`${URL_}/auth/v1`).setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
async function call(method: string, path: string, who: string | null, body?: unknown) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }; if (who) h.Authorization = `Bearer ${await tok(who)}`;
  const r = await app.request('/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
}
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = (n: number) => w.people[`c${n}`]!.id;
const auditFor = (biz: string) => q<{ action: string; target: string }>(`select action, target from public.audit_events where business_id = $1 order by at, action, target`, [biz]);
const profile = async (id: string) => (await q(`select full_name, role, status, is_sample from public.profiles where id = $1`, [id]))[0];
const setEnv = (v: Record<string, string | undefined>) => { for (const [k, x] of Object.entries(v)) { if (!(k in saved)) saved[k] = process.env[k]; if (x === undefined) delete process.env[k]; else process.env[k] = x; } resetEnvForTests(); };

beforeAll(async () => {
  w = await makeWorld({ counsellors: 3 }); other = await makeWorld({ counsellors: 1 });
  setEnv({ SUPABASE_URL: URL_, SUPABASE_SERVICE_ROLE_KEY: KEY, ADMIN_URL: 'http://crm.test' });
  fake = await createFakeAuth({
    baseUrl: URL_, siteUrl: 'http://crm.test/reset-password', anonKey: 'anon', serviceKey: KEY, jwtSecret: SECRET,
    onUserCreated: async (u) => {
      await admin.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [u.id, u.email]);
      if (sabotage) await admin.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, 'Squatter', 'counsellor', true)`, [u.id, other.businessId]);
    },
  });
  vi.stubGlobal('fetch', (u: string | URL, init?: RequestInit) => {
    const x = new URL(String(u));
    if (x.host !== 'auth.test') return realFetch(u, init);
    if (mode === 'down') return Promise.reject(new Error('connect ECONNREFUSED'));
    if (mode === 'refuse') return Promise.resolve(new Response(JSON.stringify({ error_code: 'not_admin' }), { status: 403 }));
    sent.push({ path: x.pathname, body: String(init?.body ?? '') });
    return fake.app.request(x.pathname + x.search, init);
  });
});
beforeEach(() => { mode = 'ok'; sabotage = false; });
afterAll(async () => {
  vi.unstubAllGlobals(); setEnv(Object.fromEntries(Object.entries(saved))); await closePool(); await admin.end();
});

describe('who can see the team', () => {
  it('shows managers and admins everyone in the business alphabetically, with plain facts only', async () => {
    for (const who of [A(), M()]) {
      const r = await call('GET', '/team', who);
      expect(r.status).toBe(200);
      const names = r.json.data.people.map((p: any) => p.name);
      expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
      expect(names).toHaveLength(5);
      expect(r.json.data.people.every((p: any) => Object.keys(p).sort().join() === 'active,createdAt,id,isSample,name,role')).toBe(true);   // nothing that compares people, no address
      expect(JSON.stringify(r.json)).not.toMatch(/@|example\.test/);
    }
    expect((await call('GET', '/team', A())).json.data).toMatchObject({ canEdit: true, canInvite: true, me: A() });
    expect((await call('GET', '/team', M())).json.data).toMatchObject({ canEdit: false, canInvite: false });
  });
  it('keeps it from counsellors and from people who are not signed in', async () => {
    expect((await call('GET', '/team', C(1))).status).toBe(403);
    expect((await call('GET', '/team', null)).status).toBe(401);
  });
  it('never shows another business\'s people, and never lets an admin touch them', async () => {
    const ids = (await call('GET', '/team', A())).json.data.people.map((p: any) => p.id);
    expect(ids).not.toContain(other.people.admin!.id);
    const o = other.people.c1!.id; const before = await profile(o);
    for (const [m, p, b] of [['PUT', `/team/${o}`, { name: 'Hijacked' }], ['POST', `/team/${o}/role`, { role: 'admin' }], ['POST', `/team/${o}/active`, { active: false }]] as const)
      expect((await call(m, p, A(), b)).status, p).toBe(422);
    expect((await call('GET', `/team/${o}/open-leads`, A())).status).toBe(422);
    expect((await call('POST', `/team/${o}/password-link`, A())).status).toBe(422);
    expect(await profile(o)).toEqual(before);
    expect(await auditFor(w.businessId)).toEqual([]);
  });
  it('treats a malformed id as not found', async () => {
    expect((await call('PUT', '/team/not-an-id', A(), { name: 'Xx' })).status).toBe(404);
  });
});

describe('only an admin changes anything', () => {
  it('refuses a manager and a counsellor on every action, and changes nothing', async () => {
    const before = await q(`select id, full_name, role, status from public.profiles where business_id = $1 order by id`, [w.businessId]);
    for (const who of [M(), C(1)]) for (const [m, p, b] of [
      ['POST', '/team', { name: 'New Person', email: 'new@example.test', role: 'admin' }], ['PUT', `/team/${C(2)}`, { name: 'Renamed' }],
      ['POST', `/team/${C(2)}/role`, { role: 'admin' }], ['POST', `/team/${C(2)}/active`, { active: false }], ['GET', `/team/${C(2)}/open-leads`, undefined], ['POST', `/team/${C(2)}/password-link`, undefined],
    ] as const) expect((await call(m, p, who, b)).status, `${who === M() ? 'manager' : 'counsellor'} ${m} ${p}`).toBe(403);
    expect(await q(`select id, full_name, role, status from public.profiles where business_id = $1 order by id`, [w.businessId])).toEqual(before);
    expect(fake.outbox).toHaveLength(0); expect(await auditFor(w.businessId)).toEqual([]);
  });
  it('cannot be got around by writing the table directly', async () => {
    await expect(asCaller({ sub: A(), role: 'authenticated', aud: 'authenticated' }, (tx) => tx.query(`update public.profiles set role = 'admin' where id = $1`, [C(1)]))).rejects.toMatchObject({ code: '42501' });
    await expect(asCaller({ sub: A(), role: 'authenticated', aud: 'authenticated' }, (tx) => tx.query(`insert into public.profiles (id, business_id, full_name, role) values ($1, $2, 'X Y', 'admin')`, [randomUUID(), w.businessId]))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('adding a person', () => {
  it('invites by email, saves the profile and role, and writes an audit line without the address', async () => {
    const r = await call('POST', '/team', A(), { name: '  Ravi Kumar ', email: ' Ravi.K@Example.test ', role: 'counsellor' });
    expect(r.status).toBe(201);
    expect(JSON.parse(sent.find((x) => x.path === '/auth/v1/invite')!.body)).toEqual({ email: 'ravi.k@example.test' });   // trimmed and lower-cased before it leaves
    expect(fake.outbox).toHaveLength(1);
    expect(fake.outbox[0]).toMatchObject({ to: 'ravi.k@example.test', kind: 'invite' });
    expect(fake.outbox[0]!.link.startsWith('http://crm.test/reset-password#access_token=')).toBe(true);
    const id = [...fake.users.values()].find((u) => u.email === 'ravi.k@example.test')!.id;
    expect(await profile(id)).toEqual({ full_name: 'Ravi Kumar', role: 'counsellor', status: 'active', is_sample: true });   // this test business is sample, so the person is too
    expect((await auditFor(w.businessId)).filter((a) => a.action === 'Added a person')).toEqual([{ action: 'Added a person', target: 'Ravi Kumar (counsellor)' }]);
    expect((await call('GET', '/me', id)).json.data).toMatchObject({ name: 'Ravi Kumar', role: 'counsellor' });   // can sign in as soon as they choose a password
    expect((await call('GET', '/team', A())).json.data.people.map((p: any) => p.name)).toContain('Ravi Kumar');
    expect(JSON.stringify(await auditFor(w.businessId))).not.toContain('@');
  });
  it('also checks the name and role in the database itself, so no other route can slip a bad one in', async () => {
    const claims = { sub: A(), role: 'authenticated', aud: 'authenticated' };
    for (const [name, role] of [['R', 'manager'], ['x'.repeat(81), 'manager'], ['Rita Rao', 'owner'], ['Rita Rao', null]] as const)
      await expect(asCaller(claims, (tx) => tx.query(`select public.team_add_profile($1, $2, $3)`, [randomUUID(), name, role])), `${name.slice(0, 5)} ${role}`).rejects.toMatchObject({ code: '22023' });
  });
  it('refuses bad input in words before anything is sent', async () => {
    const mails = fake.outbox.length; const users = fake.users.size;
    for (const [b, field] of [[{ name: 'R', email: 'a@b.co', role: 'admin' }, 'name'], [{ name: 'Rita Rao', email: 'nope', role: 'admin' }, 'email'], [{ name: 'Rita Rao', email: 'a@b.co', role: 'owner' }, 'role'], [{ email: 'a@b.co', role: 'admin' }, 'name'], [{}, 'name']] as const) {
      const r = await call('POST', '/team', A(), b); expect(r.status, JSON.stringify(b)).toBe(422); expect(r.json.error.field).toBe(field);
    }
    expect(fake.outbox).toHaveLength(mails); expect(fake.users.size).toBe(users);
  });
  it('says so when the email already has an account, and changes nothing', async () => {
    const people = (await q(`select count(*)::int as n from public.profiles where business_id = $1`, [w.businessId]))[0].n;
    const r = await call('POST', '/team', A(), { name: 'Ravi Again', email: 'RAVI.K@example.test', role: 'manager' });
    expect(r.status).toBe(409); expect(r.json.error.message).toContain('already has an account');
    expect((await q(`select count(*)::int as n from public.profiles where business_id = $1`, [w.businessId]))[0].n).toBe(people);
  });
  it('says so when Supabase is down or refuses, without the key, and saves nothing', async () => {
    const people = (await q(`select count(*)::int as n from public.profiles where business_id = $1`, [w.businessId]))[0].n;
    mode = 'down'; let r = await call('POST', '/team', A(), { name: 'Down Case', email: 'down@example.test', role: 'manager' });
    expect(r.status).toBe(502); expect(r.json.error.message).toContain('Could not reach Supabase'); expect(JSON.stringify(r.json)).not.toContain(KEY);
    mode = 'refuse'; r = await call('POST', '/team', A(), { name: 'Refused Case', email: 'refused@example.test', role: 'manager' });
    expect(r.status).toBe(502); expect(r.json.error.message).toContain('status 403'); expect(JSON.stringify(r.json)).not.toContain(KEY);
    expect((await q(`select count(*)::int as n from public.profiles where business_id = $1`, [w.businessId]))[0].n).toBe(people);
  });
  it('withdraws the invite when the profile cannot be saved, so no account is left without a profile', async () => {
    const users = fake.users.size; sabotage = true;
    const r = await call('POST', '/team', A(), { name: 'Late Person', email: 'late@example.test', role: 'manager' });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(fake.users.size).toBe(users);
    expect((await auditFor(w.businessId)).some((a) => a.target.startsWith('Late Person'))).toBe(false);
    await admin.query(`delete from public.profiles where full_name = 'Squatter'`);
  });
  it('limits invitation emails to 30 an hour for the business', async () => {
    await admin.query(`insert into public.audit_events (business_id, action, target) select $1, 'Added a person', 'Filler ' || g from generate_series(1, 30) g`, [w.businessId]);
    const mails = fake.outbox.length;
    const r = await call('POST', '/team', A(), { name: 'One Too Many', email: 'toomany@example.test', role: 'manager' });
    expect(r.status).toBe(429); expect(fake.outbox).toHaveLength(mails);
    await admin.query(`delete from public.audit_events where business_id = $1 and target like 'Filler %'`, [w.businessId]);
  });
  it('without the service key it says to use the command line, while the rest of the screen still works', async () => {
    setEnv({ SUPABASE_SERVICE_ROLE_KEY: undefined });
    try {
      expect((await call('GET', '/team', A())).json.data).toMatchObject({ canEdit: true, canInvite: false });
      const r = await call('POST', '/team', A(), { name: 'No Key', email: 'nokey@example.test', role: 'manager' });
      expect(r.status).toBe(503); expect(r.json.error.message).toContain('add-person');
      expect((await call('POST', `/team/${C(3)}/password-link`, A())).status).toBe(503);
      expect((await call('PUT', `/team/${C(3)}`, A(), { name: 'Still Works' })).status).toBe(200);
    } finally { setEnv({ SUPABASE_SERVICE_ROLE_KEY: KEY }); }
    await admin.query(`update public.profiles set full_name = 'Sample c3' where id = $1`, [C(3)]);
    await admin.query(`delete from public.audit_events where business_id = $1 and target = 'Sample c3 to Still Works'`, [w.businessId]);
  });
});

describe('renaming, roles and switching off', () => {
  it('renames a person (the same name changes nothing), and refuses bad names', async () => {
    expect((await call('PUT', `/team/${C(1)}`, A(), { name: ' Priya Nair ' })).json.data.changed).toBe(true);
    expect((await profile(C(1)))!.full_name).toBe('Priya Nair');
    expect((await call('PUT', `/team/${C(1)}`, A(), { name: 'Priya Nair' })).json.data.changed).toBe(false);
    expect((await call('PUT', `/team/${A()}`, A(), { name: 'Admin Renamed' })).status).toBe(200);   // renaming yourself is fine
    for (const n of ['P', '   ', 'x'.repeat(81)]) expect((await call('PUT', `/team/${C(1)}`, A(), { name: n })).status, n).toBe(422);
    const lines = (await auditFor(w.businessId)).filter((a) => a.action === 'Renamed a person');
    expect(lines.map((l) => l.target).sort()).toEqual(['Priya Nair to Admin Renamed'.replace('Priya Nair', 'Sample admin'), 'Sample c1 to Priya Nair'].sort());
  });
  it('changes a role at once, audits it, and refuses your own role, a missing role and a wrong one', async () => {
    expect((await call('GET', '/team', C(2))).status).toBe(403);
    expect((await call('POST', `/team/${C(2)}/role`, A(), { role: 'manager' })).json.data.changed).toBe(true);
    expect((await call('GET', '/team', C(2))).status).toBe(200);   // takes effect on the next request
    expect((await call('POST', `/team/${C(2)}/role`, A(), { role: 'manager' })).json.data.changed).toBe(false);
    expect((await call('POST', `/team/${C(2)}/role`, A(), { role: 'owner' })).status).toBe(422);
    expect((await call('POST', `/team/${C(2)}/role`, A(), {})).status).toBe(422);
    const self = await call('POST', `/team/${A()}/role`, A(), { role: 'counsellor' });
    expect(self.status).toBe(422); expect(self.json.error.message).toContain('your own role'); expect((await profile(A()))!.role).toBe('admin');
    expect((await auditFor(w.businessId)).filter((a) => a.action === 'Changed a role')).toEqual([{ action: 'Changed a role', target: 'Sample c2: counsellor to manager' }]);
  });
  it('switches a person off at once (they get the same answer as someone not set up), leaves their leads with them, and back on', async () => {
    const n = (await q(`select count(*)::int as n from public.leads where owner_id = $1`, [C(3)]))[0].n;
    for (let i = 0; i < 3; i++) await post(w.source, { name: `Lead ${i}`, phone: `98200 3${String(i).padStart(4, '0')}`, course: 'CA' });
    await admin.query(`update public.leads set owner_id = $1 where business_id = $2 and customer_name in ('Lead 0', 'Lead 1', 'Lead 2')`, [C(3), w.businessId]);
    await admin.query(`update public.leads set stage = 'admitted' where business_id = $1 and customer_name = 'Lead 2'`, [w.businessId]);
    expect((await call('GET', `/team/${C(3)}/open-leads`, A())).json.data.openLeads).toBe(n + 2);   // an admitted lead is not open

    expect((await call('POST', `/team/${C(3)}/active`, A(), { active: false })).json.data.changed).toBe(true);
    expect((await call('POST', `/team/${C(3)}/active`, A(), { active: false })).json.data.changed).toBe(false);
    const off = await call('GET', '/me', C(3)); expect(off.status).toBe(403); expect(off.json.error.code).toBe('NOT_SET_UP');
    expect((await q(`select count(*)::int as n from public.leads where owner_id = $1`, [C(3)]))[0].n).toBe(n + 3);   // nothing was taken from them
    expect((await call('GET', '/team', A())).json.data.people.find((p: any) => p.id === C(3)).active).toBe(false);
    for (let i = 0; i < 6; i++) await post(w.source, { name: `After ${i}`, phone: `98200 4${String(i).padStart(4, '0')}`, course: 'CA' });
    expect((await q(`select count(*)::int as n from public.leads where owner_id = $1 and customer_name like 'After %'`, [C(3)]))[0].n).toBe(0);   // taking turns skips them

    expect((await call('POST', `/team/${C(3)}/active`, A(), { active: true })).json.data.changed).toBe(true);
    expect((await call('GET', '/me', C(3))).status).toBe(200);
    expect((await auditFor(w.businessId)).filter((a) => /^Switched/.test(a.action))).toEqual([
      { action: 'Switched a person off', target: 'Sample c3 (counsellor)' }, { action: 'Switched a person back on', target: 'Sample c3 (counsellor)' }]);
  });
  it('will not let you switch yourself off, and rejects a missing on/off', async () => {
    const r = await call('POST', `/team/${A()}/active`, A(), { active: false });
    expect(r.status).toBe(422); expect(r.json.error.message).toContain('yourself'); expect((await profile(A()))!.status).toBe('active');
    expect((await call('POST', `/team/${C(1)}/active`, A(), {})).status).toBe(422);
  });
  it('never writes an email address into the audit log', async () => {
    expect(JSON.stringify(await auditFor(w.businessId))).not.toContain('@');
  });
});

describe('the business always keeps an active admin', () => {
  const claims = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });
  async function twoAdmins() {
    const t = await makeWorld({ counsellors: 1 });
    const id = randomUUID(); await admin.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `b-${id.slice(0, 6)}@example.test`]);
    await admin.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, 'Second admin', 'admin', true)`, [id, t.businessId]);
    return { biz: t.businessId, a: t.people.admin!.id, b: id };
  }
  it('lets only one of two admins who demote each other at the same moment succeed', async () => {
    const { biz, a, b } = await twoAdmins();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const first = asCaller(claims(a), async (tx) => { await tx.query(`select public.team_change_role($1, 'manager')`, [b]); await gate; });
    await sleep(200);
    const second = asCaller(claims(b), (tx) => tx.query(`select public.team_change_role($1, 'manager')`, [a])).then(() => 'changed', (e: Error) => e.message);
    await sleep(400); release(); await first;
    expect(await second).toContain('Only an admin');
    expect((await q(`select role from public.profiles where business_id = $1 and role = 'admin'`, [biz])).length).toBe(1);
  });
  it('does the same for switching each other off', async () => {
    const { biz, a, b } = await twoAdmins();
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    const first = asCaller(claims(a), async (tx) => { await tx.query(`select public.team_set_active($1, false)`, [b]); await gate; });
    await sleep(200);
    const second = asCaller(claims(b), (tx) => tx.query(`select public.team_set_active($1, false)`, [a])).then(() => 'changed', (e: Error) => e.message);
    await sleep(400); release(); await first;
    expect(await second).toMatch(/Not allowed|Only an admin/);
    expect((await q(`select id from public.profiles where business_id = $1 and role = 'admin' and status = 'active'`, [biz])).length).toBe(1);
  });
});

describe('sending a new password link', () => {
  it('emails the link from the server, audits it, and never sends the address to the browser', async () => {
    const id = [...fake.users.values()].find((u) => u.email === 'ravi.k@example.test')!.id;
    const before = fake.outbox.length;
    const r = await call('POST', `/team/${id}/password-link`, A());
    expect(r.status).toBe(200); expect(JSON.stringify(r.json)).not.toContain('@');
    expect(fake.outbox).toHaveLength(before + 1); expect(fake.outbox.at(-1)).toMatchObject({ to: 'ravi.k@example.test', kind: 'recovery' });
    expect((await auditFor(w.businessId)).filter((a) => a.action === 'Sent a password link')).toEqual([{ action: 'Sent a password link', target: 'Ravi Kumar (counsellor)' }]);
  });
  it('says so for a sample person with no sign-in account, and when Supabase is down, with no audit line', async () => {
    const lines = (await auditFor(w.businessId)).filter((a) => a.action === 'Sent a password link').length;
    const none = await call('POST', `/team/${C(1)}/password-link`, A());
    expect(none.status).toBe(502); expect(none.json.error.message).toContain('no sign-in account');
    const id = [...fake.users.values()].find((u) => u.email === 'ravi.k@example.test')!.id;
    mode = 'down'; expect((await call('POST', `/team/${id}/password-link`, A())).status).toBe(502);
    expect((await auditFor(w.businessId)).filter((a) => a.action === 'Sent a password link')).toHaveLength(lines);
  });
});
