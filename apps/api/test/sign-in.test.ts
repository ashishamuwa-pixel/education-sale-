import { randomUUID } from 'node:crypto';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type KeyLike } from 'jose';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { setKeysForTests } from '../src/auth/authenticate';
import { resetEnvForTests } from '../src/env';
import { addPerson, AddPersonError } from '../../../scripts/add-person';
import { createFakeAuth } from '../../../scripts/fake-supabase-auth';
import { admin, app, makeWorld, q, token, type World } from './support/helpers';

const SECRET = process.env.SUPABASE_JWT_SECRET!;
const URL_ = 'https://project.example.test';
let w: World;
const me = (t: string | null) => app.request('/api/v1/me', { headers: t ? { Authorization: `Bearer ${t}` } : {} });
const hs = (o: { sub?: string | null; aud?: string | null; iss?: string; exp?: string | number; secret?: string } = {}) => {
  const j = new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: 'HS256' }).setIssuedAt();
  if (o.sub !== null) j.setSubject(o.sub ?? w.people.admin!.id);
  if (o.aud !== null) j.setAudience(o.aud ?? 'authenticated');
  if (o.iss) j.setIssuer(o.iss);
  j.setExpirationTime(o.exp ?? '1h');
  return j.sign(new TextEncoder().encode(o.secret ?? SECRET));
};
const withEnv = async (vars: Record<string, string | undefined>, fn: () => Promise<void>) => {
  const old: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) { old[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  resetEnvForTests();
  try { await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); }
};
const flip = (s: string) => `${s.slice(0, -2)}${s.endsWith('AA') ? 'BB' : 'AA'}`;

beforeAll(async () => { w = await makeWorld({ counsellors: 1 }); });
beforeEach(() => setKeysForTests(undefined));
afterAll(async () => { setKeysForTests(undefined); await closePool(); await admin.end(); });

describe('a shared-secret token (older Supabase projects)', () => {
  it('lets a person in with a good token', async () => {
    const r = await me(await hs());
    expect(r.status).toBe(200);
    expect((await r.json()).data.role).toBe('admin');
  });
  it('refuses a missing, empty, garbled or expired token, and never repeats the token back', async () => {
    const good = await hs();
    for (const [t, why] of [[null, 'none'], ['', 'empty'], ['abc', 'garbled'], [good + 'x', 'bad signature'], [await hs({ exp: Math.floor(Date.now() / 1000) - 60 }), 'expired']] as const) {
      const r = await me(t);
      expect(r.status, why).toBe(401);
      const text = await r.text();
      if (t) expect(text, why).not.toContain(t);
    }
  });
  it('refuses a token signed with another secret, an edited one, and one with no signature at all', async () => {
    expect((await me(await hs({ secret: 'another-secret-another-secret-another-secret' }))).status).toBe(401);
    const [h, p, s] = (await hs()).split('.');
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p!, 'base64url').toString()), sub: w.people.manager!.id })).toString('base64url');
    expect((await me(`${h}.${edited}.${s}`)).status).toBe(401);
    const none = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    expect((await me(`${none({ alg: 'none', typ: 'JWT' })}.${none({ sub: w.people.admin!.id, aud: 'authenticated', exp: 4102444800 })}.`)).status).toBe(401);
  });
  it('refuses a token that uses another signing size, even one made with the right secret', async () => {
    for (const alg of ['HS384', 'HS512']) {
      const t = await new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg }).setSubject(w.people.admin!.id).setAudience('authenticated').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(SECRET));
      expect((await me(t)).status, alg).toBe(401);
    }
  });
  it('refuses the wrong audience, no audience, and no subject', async () => {
    expect((await me(await hs({ aud: 'anon' }))).status).toBe(401);
    expect((await me(await hs({ aud: null }))).status).toBe(401);
    expect((await me(await hs({ sub: null }))).status).toBe(401);
  });
  it('checks who issued it once the project address is set, and accepts only that project', async () => {
    await withEnv({ SUPABASE_URL: URL_ }, async () => {
      expect((await me(await hs())).status, 'no issuer').toBe(401);
      expect((await me(await hs({ iss: 'https://someone-else.example.test/auth/v1' }))).status, 'another project').toBe(401);
      expect((await me(await hs({ iss: `${URL_}/auth/v1` }))).status, 'this project').toBe(200);
    });
  });
  it('is not accepted at all when the project has no shared secret set', async () => {
    await withEnv({ SUPABASE_URL: URL_, SUPABASE_JWT_SECRET: undefined }, async () => {
      expect((await me(await hs({ iss: `${URL_}/auth/v1` }))).status).toBe(401);
    });
  });
});

describe('a public-key token (newer Supabase projects)', () => {
  const issue = async (privateKey: KeyLike, o: { alg?: 'ES256' | 'RS256'; kid?: string; aud?: string; iss?: string; exp?: string } = {}) =>
    new SignJWT({ role: 'authenticated' }).setProtectedHeader({ alg: o.alg ?? 'ES256', kid: o.kid ?? 'k1' }).setSubject(w.people.manager!.id).setAudience(o.aud ?? 'authenticated')
      .setIssuer(o.iss ?? `${URL_}/auth/v1`).setIssuedAt().setExpirationTime(o.exp ?? '1h').sign(privateKey);
  const publish = async (publicKey: KeyLike, kid = 'k1', alg = 'ES256') => setKeysForTests(createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid, alg, use: 'sig' }] }));

  it('accepts a token signed by the project\'s key, for ES256 and RS256', async () => {
    await withEnv({ SUPABASE_URL: URL_ }, async () => {
      const es = await generateKeyPair('ES256'); await publish(es.publicKey);
      const r = await me(await issue(es.privateKey));
      expect(r.status).toBe(200); expect((await r.json()).data.role).toBe('manager');
      const rs = await generateKeyPair('RS256'); await publish(rs.publicKey, 'k1', 'RS256');
      expect((await me(await issue(rs.privateKey, { alg: 'RS256' }))).status).toBe(200);
    });
  });
  it('refuses a key the project never published, an unknown key id, wrong audience or issuer, and an expired token', async () => {
    await withEnv({ SUPABASE_URL: URL_ }, async () => {
      const real = await generateKeyPair('ES256'); const rogue = await generateKeyPair('ES256'); await publish(real.publicKey);
      expect((await me(await issue(rogue.privateKey))).status, 'rogue key').toBe(401);
      expect((await me(await issue(real.privateKey, { kid: 'other' }))).status, 'unknown kid').toBe(401);
      expect((await me(await issue(real.privateKey, { aud: 'anon' }))).status, 'audience').toBe(401);
      expect((await me(await issue(real.privateKey, { iss: 'https://x.example.test/auth/v1' }))).status, 'issuer').toBe(401);
      expect((await me(await issue(real.privateKey, { exp: '-1m' as never }))).status, 'expired').toBe(401);
      expect((await me(await issue(real.privateKey))).status, 'control').toBe(200);
    });
  });
  it('cannot be fooled by a shared-secret token that uses the public key as its secret', async () => {
    await withEnv({ SUPABASE_URL: URL_, SUPABASE_JWT_SECRET: undefined }, async () => {
      const es = await generateKeyPair('ES256'); await publish(es.publicKey);
      const pub = JSON.stringify(await exportJWK(es.publicKey));
      const forged = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(w.people.admin!.id).setAudience('authenticated').setIssuer(`${URL_}/auth/v1`).setExpirationTime('1h').sign(new TextEncoder().encode(pub.padEnd(32, '.')));
      expect((await me(forged)).status).toBe(401);
    });
  });
  it('is not accepted when the project address was never given', async () => {
    const es = await generateKeyPair('ES256');
    expect((await me(await issue(es.privateKey))).status).toBe(401);
  });
});

describe('a signed-in person who has no access here', () => {
  it('gets a clear "not set up" answer with no profile, and no data', async () => {
    const stranger = randomUUID();
    const r = await me(await token(stranger));
    expect(r.status).toBe(403);
    expect((await r.json()).error.code).toBe('NOT_SET_UP');
    const auth = { headers: { Authorization: `Bearer ${await token(stranger)}` } };
    expect((await (await app.request('/api/v1/leads', auth)).json()).data).toMatchObject({ items: [], total: 0 });   // reads return nothing
    expect((await app.request('/api/v1/home', auth)).status).toBe(403);                                              // and anything that needs a profile is refused
  });
  it('gives the very same answer when a person has been switched off, and reverses at once when they are switched back on', async () => {
    const c1 = w.people.c1!.id;
    const stranger = await (await me(await token(randomUUID()))).json();
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [c1]);
    const off = await me(await token(c1));
    expect(off.status).toBe(403);
    expect(await off.json()).toEqual(stranger);
    const auth = { headers: { Authorization: `Bearer ${await token(c1)}` } };
    expect((await (await app.request('/api/v1/leads', auth)).json()).data).toMatchObject({ items: [], total: 0 });
    expect((await app.request('/api/v1/home', auth)).status).toBe(403);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [c1]);
    expect((await me(await token(c1))).status).toBe(200);
  });
  it('is locked out when the whole business is switched off, even with a good token', async () => {
    await admin.query(`update public.businesses set status = 'suspended' where id = $1`, [w.businessId]);
    try { expect((await me(await token(w.people.admin!.id))).status).toBe(403); }
    finally { await admin.query(`update public.businesses set status = 'active' where id = $1`, [w.businessId]); }
    expect((await me(await token(w.people.admin!.id))).status).toBe(200);
  });
});

describe('the sign-in stand-in behaves like Supabase', () => {
  let auth: Awaited<ReturnType<typeof createFakeAuth>>; let uid: string;
  const call = (method: string, path: string, body?: unknown, h: Record<string, string> = { apikey: 'anon' }) =>
    auth.app.request(path, { method, headers: { 'Content-Type': 'application/json', ...h }, body: body === undefined ? undefined : JSON.stringify(body) });
  const signIn = async (email = 'asha@example.test', password = 'correct horse battery') => call('POST', '/auth/v1/token?grant_type=password', { email, password });
  beforeEach(async () => {
    auth = await createFakeAuth({ baseUrl: 'http://auth.test', siteUrl: 'http://site.test/reset-password', anonKey: 'anon', serviceKey: 'service', jwtSecret: SECRET });
    uid = w.people.admin!.id;
    await call('POST', '/__test/users', { id: uid, email: 'Asha@Example.test', password: 'correct horse battery' }, {});
  });

  it('signs in with the right password, and its token is accepted by the CRM', async () => {
    const r = await signIn(); expect(r.status).toBe(200);
    const t = await r.json();
    expect(t).toMatchObject({ token_type: 'bearer', expires_in: 3600, user: { id: uid, email: 'asha@example.test' } });
    expect((await me(t.access_token)).status).toBe(200);
  });
  it('gives the same answer for a wrong password and an unknown email', async () => {
    const a = await signIn('asha@example.test', 'nope'); const b = await signIn('nobody@example.test', 'nope');
    expect(a.status).toBe(400); expect(b.status).toBe(400);
    expect(await a.json()).toEqual(await b.json());
    expect((await signIn('asha@example.test', '')).status).toBe(400);
    expect((await call('POST', '/auth/v1/token?grant_type=password', { email: 'asha@example.test', password: 'correct horse battery' }, {})).status).toBe(401);   // no API key
  });
  it('replaces a refresh token each time, and ends the session if an old one is used again', async () => {
    const t1 = await (await signIn()).json();
    const r2 = await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: t1.refresh_token }); expect(r2.status).toBe(200);
    const t2 = await r2.json(); expect(t2.refresh_token).not.toBe(t1.refresh_token);
    expect((await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: t1.refresh_token })).status).toBe(400);   // reuse
    expect((await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: t2.refresh_token })).status).toBe(400);   // the session is gone
  });
  it('signs out one session or all of them', async () => {
    const a = await (await signIn()).json(); const b = await (await signIn()).json();
    expect((await call('POST', '/auth/v1/logout?scope=local', undefined, { apikey: 'anon', Authorization: `Bearer ${a.access_token}` })).status).toBe(204);
    expect((await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: a.refresh_token })).status).toBe(400);
    expect((await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: b.refresh_token })).status).toBe(200);
    const c = await (await signIn()).json(); const d = await (await signIn()).json();
    await call('POST', '/auth/v1/logout?scope=global', undefined, { apikey: 'anon', Authorization: `Bearer ${c.access_token}` });
    expect((await call('POST', '/auth/v1/token?grant_type=refresh_token', { refresh_token: d.refresh_token })).status).toBe(400);
  });
  it('"emails" a recovery link for a known address and says the same for an unknown one', async () => {
    expect((await call('POST', '/auth/v1/recover?redirect_to=http://site.test/reset-password', { email: 'asha@example.test' })).status).toBe(200);
    expect((await call('POST', '/auth/v1/recover', { email: 'nobody@example.test' })).status).toBe(200);
    expect(auth.outbox).toHaveLength(1);
    expect(auth.outbox[0]!.link).toMatch(/^http:\/\/site\.test\/reset-password#access_token=.+&refresh_token=.+&type=recovery$/);
  });
  it('changes a password, with the same rules Supabase has', async () => {
    const t = await (await signIn()).json(); const h = { apikey: 'anon', Authorization: `Bearer ${t.access_token}` };
    expect((await call('PUT', '/auth/v1/user', { password: 'short' }, h)).status).toBe(422);
    expect((await call('PUT', '/auth/v1/user', { password: 'correct horse battery' }, h)).status).toBe(422);
    expect((await call('PUT', '/auth/v1/user', { password: 'a brand new password' }, h)).status).toBe(200);
    expect((await signIn('asha@example.test', 'correct horse battery')).status).toBe(400);
    expect((await signIn('asha@example.test', 'a brand new password')).status).toBe(200);
  });
  it('only invites with the service key, and answers cross-site requests', async () => {
    expect((await call('POST', '/auth/v1/invite', { email: 'new@example.test' }, { apikey: 'anon', Authorization: 'Bearer anon' })).status).toBe(403);
    const pre = await auth.app.request('/auth/v1/token', { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:3000' } });
    expect(pre.status).toBe(204); expect(pre.headers.get('access-control-allow-origin')).toBe('http://127.0.0.1:3000');
  });
});

describe('npm run add-person', () => {
  let auth: Awaited<ReturnType<typeof createFakeAuth>>; let db: pg.Pool; let flipped: string[] = [];
  const env = (over: Partial<Parameters<typeof addPerson>[1]> = {}) => ({
    supabaseUrl: 'http://auth.test', serviceKey: 'service', adminUrl: 'http://crm.test/', db,
    fetchFn: ((u: string | URL, init?: RequestInit) => { const x = new URL(String(u)); return auth.app.request(x.pathname + x.search, init); }) as typeof fetch, ...over,
  });
  beforeAll(async () => {
    db = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    // Other test files leave real businesses behind: set them aside so this business is the only real one, and put them back afterwards.
    flipped = (await q<{ id: string }>(`update public.businesses set is_sample = true where not is_sample returning id`)).map((r) => r.id);
    auth = await createFakeAuth({
      baseUrl: 'http://auth.test', siteUrl: 'http://crm.test/reset-password', anonKey: 'anon', serviceKey: 'service', jwtSecret: SECRET,
      onUserCreated: async (u) => { await admin.query(`insert into auth.users (id, email) values ($1, $2) on conflict do nothing`, [u.id, u.email]); },
    });
  });
  afterAll(async () => {
    await admin.query(`delete from public.businesses where not is_sample`);
    if (flipped.length) await admin.query(`update public.businesses set is_sample = false where id = any($1)`, [flipped]);
    await db.end();
  });

  it('refuses bad input in words before anything is sent', async () => {
    for (const [input, msg] of [
      [{ email: 'nope', name: 'Asha Rao', role: 'admin' }, 'proper email'], [{ email: 'a@b.co', name: 'A', role: 'admin' }, 'name'],
      [{ email: 'a@b.co', name: 'Asha Rao', role: 'owner' }, 'admin, manager or counsellor'], [{ email: 'a@b.co', name: 'Asha Rao', role: 'admin', businessName: 'X' }, 'business name'],
    ] as const) await expect(addPerson(input as never, env()), msg).rejects.toThrow(msg);
    expect(auth.outbox).toHaveLength(0);
  });
  it('needs the business name the first time, and invents nothing', async () => {
    await expect(addPerson({ email: 'asha@example.test', name: 'Asha Rao', role: 'admin' }, env())).rejects.toThrow('no real business yet');
    expect(auth.outbox).toHaveLength(0); expect(auth.users.size).toBe(0);
  });
  it('creates the real business and the first admin, who can then choose a password and sign in', async () => {
    const r = await addPerson({ email: 'Asha@Example.test', name: 'Asha Rao', role: 'admin', businessName: 'Test Real Academy' }, env());
    expect(r).toMatchObject({ businessCreated: true, businessName: 'Test Real Academy' });
    expect(await q(`select b.name, b.is_sample as bs, p.full_name, p.role, p.status, p.is_sample as ps from public.profiles p join public.businesses b on b.id = p.business_id where p.id = $1`, [r.userId]))
      .toEqual([{ name: 'Test Real Academy', bs: false, full_name: 'Asha Rao', role: 'admin', status: 'active', ps: false }]);
    // The invite email points at the CRM's own reset page.
    expect(auth.outbox).toHaveLength(1);
    expect(auth.outbox[0]).toMatchObject({ to: 'asha@example.test', kind: 'invite' });
    expect(auth.outbox[0]!.link.startsWith('http://crm.test/reset-password#access_token=')).toBe(true);
    // The person follows it, chooses a password, signs in, and the CRM knows who they are.
    const frag = new URLSearchParams(auth.outbox[0]!.link.split('#')[1]);
    const set = await auth.app.request('/auth/v1/user', { method: 'PUT', headers: { apikey: 'anon', Authorization: `Bearer ${frag.get('access_token')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'my own long password' }) });
    expect(set.status).toBe(200);
    const si = await auth.app.request('/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: 'anon', 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'asha@example.test', password: 'my own long password' }) });
    const who = await me((await si.json()).access_token);
    expect(who.status).toBe(200);
    expect((await who.json()).data).toMatchObject({ name: 'Asha Rao', role: 'admin', isSample: false, business: { name: 'Test Real Academy', isSample: false } });
  });
  it('adds later people to the same business, and keeps email addresses out of the log', async () => {
    const r = await addPerson({ email: 'ravi@example.test', name: 'Ravi Kumar', role: 'counsellor' }, env());
    expect(r.businessCreated).toBe(false);
    const lines = await q(`select action, target from public.audit_events where business_id = (select business_id from public.profiles where id = $1) order by action, target`, [r.userId]);
    expect(lines).toEqual([{ action: 'Added a person', target: 'Asha Rao (admin)' }, { action: 'Added a person', target: 'Ravi Kumar (counsellor)' }, { action: 'Created the business', target: 'Test Real Academy' }]);
    expect(JSON.stringify(lines)).not.toContain('@');
    expect(await q(`select count(*)::int as n from public.businesses where not is_sample`)).toEqual([{ n: 1 }]);
  });
  it('refuses an email that already has an account, a second business name, and says nothing changed', async () => {
    const before = (await q(`select count(*)::int as n from public.profiles where not is_sample`))[0].n;
    await expect(addPerson({ email: 'ravi@example.test', name: 'Ravi Again', role: 'manager' }, env())).rejects.toThrow('already has an account');
    await expect(addPerson({ email: 'new@example.test', name: 'New Person', role: 'manager', businessName: 'A Different Name' }, env())).rejects.toThrow('already exists as "Test Real Academy"');
    expect((await q(`select count(*)::int as n from public.profiles where not is_sample`))[0].n).toBe(before);
  });
  it('says so when Supabase cannot be reached or refuses, without printing the key', async () => {
    const down = env({ fetchFn: (async () => { throw new Error('connect ECONNREFUSED'); }) as never });
    await expect(addPerson({ email: 'x@example.test', name: 'Xavier Roy', role: 'manager' }, down)).rejects.toThrow('Could not reach Supabase');
    const refused = env({ fetchFn: (async () => new Response(JSON.stringify({ error_code: 'not_admin' }), { status: 403 })) as never, serviceKey: 'super-secret-service-key' });
    const err = await addPerson({ email: 'x@example.test', name: 'Xavier Roy', role: 'manager' }, refused).catch((e) => e);
    expect(err).toBeInstanceOf(AddPersonError); expect(err.message).toContain('status 403'); expect(err.message).not.toContain('super-secret');
  });
  it('withdraws the invite when the profile cannot be saved, so no account is left without a profile', async () => {
    const broken = {
      query: db.query.bind(db),
      connect: async () => { const c = await db.connect(); const real = c.query.bind(c) as (...a: unknown[]) => Promise<unknown>; (c as any).query = (sql: unknown, ...a: unknown[]) => (typeof sql === 'string' && /insert into public\.profiles/.test(sql) ? Promise.reject(new Error('boom')) : real(sql, ...a)); return c; },
    } as unknown as pg.Pool;
    const users = auth.users.size;
    await expect(addPerson({ email: 'late@example.test', name: 'Late Person', role: 'manager' }, env({ db: broken }))).rejects.toThrow('invite was withdrawn');
    expect(auth.users.size).toBe(users);
    expect(await q(`select 1 from public.audit_events where target like 'Late Person%'`)).toHaveLength(0);
    // The half-finished save was rolled back, not left open on a pooled connection.
    expect(await q(`select count(*)::int as n from pg_stat_activity where datname = current_database() and state like 'idle in transaction%'`)).toEqual([{ n: 0 }]);
  });
  it('refuses to add anyone when there is more than one real business, and changes nothing', async () => {
    const extra = (await q<{ id: string }>(`insert into public.businesses (name, is_sample) values ('Second Real Business', false) returning id`))[0]!.id;
    try {
      const users = auth.users.size; const mail = auth.outbox.length;
      await expect(addPerson({ email: 'two@example.test', name: 'Two Biz', role: 'manager' }, env())).rejects.toThrow('more than one real business');
      expect(auth.users.size).toBe(users); expect(auth.outbox).toHaveLength(mail);
    } finally { await admin.query(`delete from public.businesses where id = $1`, [extra]); }
  });
});
