/**
 * A STAND-IN for Supabase's sign-in service (GoTrue), for tests and local development only. It is not Supabase and proves nothing about a real project:
 * it only behaves the way Supabase's documented endpoints do, so the CRM's sign-in code can be exercised without one.
 *
 *   POST /auth/v1/token?grant_type=password | refresh_token     sign in, renew (a refresh token works once, then is replaced)
 *   POST /auth/v1/logout?scope=local|global|others              end sessions
 *   POST /auth/v1/recover?redirect_to=...                       "forgot password" (always answers 200; the email goes to the test outbox)
 *   GET|PUT /auth/v1/user                                       read / change the signed-in person (password rules apply)
 *   POST /auth/v1/invite?redirect_to=...        (service key)   create a person and "email" an invite
 *   DELETE /auth/v1/admin/users/:id             (service key)
 *   GET /auth/v1/.well-known/jwks.json                          public keys (empty for shared-secret signing)
 *   /__test/*                                                   test hooks: users, outbox, config, revoke, ban
 * FAKE_AUTH_DB_URL=postgres://... also writes each new person into the local database's stand-in auth.users table.
 *
 * Run it:  SUPABASE_JWT_SECRET=... npx tsx scripts/fake-supabase-auth.ts      (FAKE_AUTH_ALG=ES256 signs with a key pair instead)
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import pg from 'pg';
import { SignJWT, exportJWK, generateKeyPair, type JWK, type KeyLike } from 'jose';

export interface FakeAuthOptions {
  /** Where this stand-in is reached, for example http://127.0.0.1:54321 (goes into each token's issuer). */
  baseUrl: string;
  /** Where the CRM's pages are; recovery and invite links go there unless the request names another. */
  siteUrl: string;
  anonKey: string;
  serviceKey: string;
  alg?: 'HS256' | 'ES256';
  /** Needed for HS256. */
  jwtSecret?: string;
  accessSeconds?: number;
  minPassword?: number;
  /** Called when a person is created, so a local database can get its matching sign-in row (real Supabase keeps those itself). */
  onUserCreated?: (u: { id: string; email: string }) => Promise<void>;
}
interface User { id: string; email: string; passwordHash: string | null; banned: boolean; createdAt: string }
interface Sess { id: string; userId: string; refresh: Set<string>; current: string; revoked: boolean }
export interface OutboxItem { to: string; kind: 'recovery' | 'invite'; link: string }

const hash = (s: string) => createHash('sha256').update(s).digest();
const same = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);
const fail = (status: number, code: string, msg: string) => ({ status, body: { code: status, error_code: code, msg } });

export async function createFakeAuth(o: FakeAuthOptions) {
  const cfg = { accessSeconds: o.accessSeconds ?? 3600, minPassword: o.minPassword ?? 6 };
  const users = new Map<string, User>(); const sessions = new Map<string, Sess>(); const refreshIndex = new Map<string, string>(); const usedRefresh = new Set<string>();
  const outbox: OutboxItem[] = [];
  const alg = o.alg ?? 'HS256';
  let signKey: KeyLike | Uint8Array; let publicJwk: (JWK & { kid: string }) | null = null;
  if (alg === 'ES256') {
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    signKey = privateKey; publicJwk = { ...(await exportJWK(publicKey)), kid: 'fake-key-1', alg: 'ES256', use: 'sig' };
  } else {
    if (!o.jwtSecret) throw new Error('HS256 needs jwtSecret');
    signKey = new TextEncoder().encode(o.jwtSecret);
  }

  const byEmail = (email: string) => [...users.values()].find((u) => u.email === email.trim().toLowerCase());
  const publicUser = (u: User) => ({ id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, created_at: u.createdAt });
  const sign = (u: User, s: Sess) => new SignJWT({ role: 'authenticated', email: u.email, session_id: s.id, aal: 'aal1' })
    .setProtectedHeader(alg === 'ES256' ? { alg, kid: 'fake-key-1' } : { alg, typ: 'JWT' })
    .setSubject(u.id).setJti(randomUUID()).setAudience('authenticated').setIssuer(`${o.baseUrl}/auth/v1`).setIssuedAt().setExpirationTime(`${cfg.accessSeconds}s`).sign(signKey);
  const newRefresh = (s: Sess) => { const r = randomBytes(9).toString('base64url'); s.refresh.add(r); s.current = r; refreshIndex.set(r, s.id); return r; };
  const openSession = async (u: User) => {
    const s: Sess = { id: randomUUID(), userId: u.id, refresh: new Set(), current: '', revoked: false }; sessions.set(s.id, s);
    const refresh_token = newRefresh(s); const access_token = await sign(u, s);
    return { access_token, token_type: 'bearer', expires_in: cfg.accessSeconds, expires_at: Math.floor(Date.now() / 1000) + cfg.accessSeconds, refresh_token, user: publicUser(u) };
  };
  /** Who a bearer token belongs to (this stand-in checks only its own tokens, by remembering the session). */
  const whoIs = async (auth: string | undefined) => {
    const t = auth?.match(/^Bearer (.+)$/)?.[1]; if (!t) return null;
    try {
      const payload = JSON.parse(Buffer.from(t.split('.')[1]!, 'base64url').toString());
      const s = sessions.get(payload.session_id); const u = users.get(payload.sub);
      if (!s || s.revoked || !u || payload.exp * 1000 < Date.now()) return null;
      return { u, s };
    } catch { return null; }
  };
  const linkFor = async (u: User, kind: 'recovery' | 'invite', redirectTo?: string) => {
    const t = await openSession(u);
    return `${redirectTo || o.siteUrl}#access_token=${t.access_token}&expires_in=${t.expires_in}&refresh_token=${t.refresh_token}&token_type=bearer&type=${kind}`;
  };

  const app = new Hono();
  // The browser calls this directly from another address, so it answers cross-site requests the way Supabase does.
  app.use('*', async (c, next) => {
    const origin = c.req.header('origin');
    if (origin) { c.header('Access-Control-Allow-Origin', origin); c.header('Vary', 'Origin'); }
    c.header('Access-Control-Allow-Headers', 'authorization, apikey, content-type, x-client-info, x-supabase-api-version');
    c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    await next();
  });
  const send = (c: any, r: { status: number; body: unknown }) => c.json(r.body, r.status);
  const keyOk = (c: any) => { const k = c.req.header('apikey'); return k === o.anonKey || k === o.serviceKey; };
  const isService = (c: any) => c.req.header('apikey') === o.serviceKey && c.req.header('authorization') === `Bearer ${o.serviceKey}`;
  app.use('/auth/v1/*', async (c, next) => {
    if (c.req.path.endsWith('/jwks.json')) return next();
    if (!keyOk(c)) return c.json({ message: 'No API key found in request', hint: 'No `apikey` request header or url param was found.' }, 401);
    await next();
  });

  app.post('/auth/v1/token', async (c) => {
    const grant = c.req.query('grant_type'); const body = (await c.req.json().catch(() => ({}))) as Record<string, string>;
    if (grant === 'password') {
      const u = typeof body.email === 'string' ? byEmail(body.email) : undefined;
      // The same answer, after the same work, whether the email exists or not.
      const ok = !!u?.passwordHash && typeof body.password === 'string' && same(hash(body.password), Buffer.from(u.passwordHash, 'hex'));
      if (!ok) return send(c, fail(400, 'invalid_credentials', 'Invalid login credentials'));
      if (u!.banned) return send(c, fail(400, 'user_banned', 'User is banned'));
      return c.json(await openSession(u!));
    }
    if (grant === 'refresh_token') {
      const r = body.refresh_token; const sid = r ? refreshIndex.get(r) : undefined; const s = sid ? sessions.get(sid) : undefined;
      if (!s || s.revoked) return send(c, fail(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found'));
      if (s.current !== r) { s.revoked = true; return send(c, fail(400, 'refresh_token_already_used', 'Invalid Refresh Token: Already Used')); }   // reuse of an old token ends the whole session
      const u = users.get(s.userId)!; if (u.banned) return send(c, fail(400, 'user_banned', 'User is banned'));
      usedRefresh.add(r!);
      const refresh_token = newRefresh(s); const access_token = await sign(u, s);
      return c.json({ access_token, token_type: 'bearer', expires_in: cfg.accessSeconds, expires_at: Math.floor(Date.now() / 1000) + cfg.accessSeconds, refresh_token, user: publicUser(u) });
    }
    return send(c, fail(400, 'unsupported_grant_type', 'Unsupported grant_type'));
  });

  app.post('/auth/v1/logout', async (c) => {
    const w = await whoIs(c.req.header('authorization')); if (!w) return send(c, fail(401, 'bad_jwt', 'invalid JWT'));
    const scope = c.req.query('scope') ?? 'global';
    for (const s of sessions.values()) if (s.userId === w.u.id && (scope === 'global' || (scope === 'local' && s.id === w.s.id) || (scope === 'others' && s.id !== w.s.id))) s.revoked = true;
    return c.body(null, 204);
  });

  app.post('/auth/v1/recover', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { email?: string };
    const u = typeof body.email === 'string' ? byEmail(body.email) : undefined;
    if (u) outbox.push({ to: u.email, kind: 'recovery', link: await linkFor(u, 'recovery', c.req.query('redirect_to')) });
    return c.json({});   // the same answer whether or not the email has an account
  });

  app.get('/auth/v1/user', async (c) => { const w = await whoIs(c.req.header('authorization')); return w ? c.json(publicUser(w.u)) : send(c, fail(401, 'bad_jwt', 'invalid JWT')); });
  app.put('/auth/v1/user', async (c) => {
    const w = await whoIs(c.req.header('authorization')); if (!w) return send(c, fail(401, 'bad_jwt', 'invalid JWT'));
    const body = (await c.req.json().catch(() => ({}))) as { password?: string };
    if (typeof body.password !== 'string') return send(c, fail(422, 'validation_failed', 'Password is required'));
    if (body.password.length < cfg.minPassword) return send(c, fail(422, 'weak_password', `Password should be at least ${cfg.minPassword} characters.`));
    if (w.u.passwordHash && same(hash(body.password), Buffer.from(w.u.passwordHash, 'hex'))) return send(c, fail(422, 'same_password', 'New password should be different from the old password.'));
    w.u.passwordHash = hash(body.password).toString('hex');
    return c.json(publicUser(w.u));
  });

  app.post('/auth/v1/invite', async (c) => {
    if (!isService(c)) return send(c, fail(403, 'not_admin', 'User not allowed'));
    const body = (await c.req.json().catch(() => ({}))) as { email?: string };
    if (typeof body.email !== 'string' || !body.email.includes('@')) return send(c, fail(422, 'validation_failed', 'Unable to validate email address: invalid format'));
    if (byEmail(body.email)) return send(c, fail(422, 'email_exists', 'A user with this email address has already been registered'));
    const u: User = { id: randomUUID(), email: body.email.trim().toLowerCase(), passwordHash: null, banned: false, createdAt: new Date().toISOString() }; users.set(u.id, u);
    await o.onUserCreated?.({ id: u.id, email: u.email });
    outbox.push({ to: u.email, kind: 'invite', link: await linkFor(u, 'invite', c.req.query('redirect_to')) });
    return c.json(publicUser(u));
  });
  app.get('/auth/v1/admin/users/:id', (c) => {
    if (!isService(c)) return send(c, fail(403, 'not_admin', 'User not allowed'));
    const u = users.get(c.req.param('id')); return u ? c.json(publicUser(u)) : send(c, fail(404, 'user_not_found', 'User not found'));
  });
  app.delete('/auth/v1/admin/users/:id', (c) => {
    if (!isService(c)) return send(c, fail(403, 'not_admin', 'User not allowed'));
    const u = users.get(c.req.param('id')); if (!u) return send(c, fail(404, 'user_not_found', 'User not found'));
    users.delete(u.id); for (const s of sessions.values()) if (s.userId === u.id) s.revoked = true;
    return c.json({});
  });
  app.get('/auth/v1/.well-known/jwks.json', (c) => c.json({ keys: publicJwk ? [publicJwk] : [] }));

  // ── test hooks (not part of Supabase) ──
  app.post('/__test/users', async (c) => {
    const b = (await c.req.json()) as { id?: string; email: string; password?: string };
    const u: User = { id: b.id ?? randomUUID(), email: b.email.trim().toLowerCase(), passwordHash: b.password ? hash(b.password).toString('hex') : null, banned: false, createdAt: new Date().toISOString() };
    users.set(u.id, u); await o.onUserCreated?.({ id: u.id, email: u.email }); return c.json(publicUser(u));
  });
  app.get('/__test/outbox', (c) => c.json(outbox));
  app.post('/__test/config', async (c) => { Object.assign(cfg, await c.req.json()); return c.json(cfg); });
  app.post('/__test/ban', async (c) => { const b = (await c.req.json()) as { email: string; banned: boolean }; const u = byEmail(b.email); if (u) u.banned = b.banned; return c.json({ ok: !!u }); });
  app.post('/__test/revoke-all', (c) => { for (const s of sessions.values()) s.revoked = true; return c.json({ ok: true }); });
  app.get('/__test/state', (c) => c.json({ users: users.size, sessions: [...sessions.values()].filter((s) => !s.revoked).length, usedRefresh: usedRefresh.size }));
  app.post('/__test/expired-link', async (c) => {
    const b = (await c.req.json()) as { email: string; redirect_to?: string };
    outbox.push({ to: b.email, kind: 'recovery', link: `${b.redirect_to || o.siteUrl}#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired` });
    return c.json({ ok: true });
  });

  return { app, users, sessions, outbox, config: cfg, publicJwk };
}

// Run directly: listens for the browser and the API.
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.FAKE_AUTH_PORT ?? 54321);
  const baseUrl = process.env.FAKE_AUTH_BASE_URL ?? `http://127.0.0.1:${port}`;
  const alg = process.env.FAKE_AUTH_ALG === 'ES256' ? 'ES256' : 'HS256';
  const dbUrl = process.env.FAKE_AUTH_DB_URL;
  const pool = dbUrl ? new pg.Pool({ connectionString: dbUrl, max: 2 }) : null;
  createFakeAuth({
    onUserCreated: pool ? async (u) => { await pool.query(`insert into auth.users (id, email) values ($1, $2) on conflict (id) do nothing`, [u.id, u.email]); } : undefined,
    baseUrl, siteUrl: process.env.FAKE_AUTH_SITE_URL ?? 'http://127.0.0.1:3000/reset-password',
    anonKey: process.env.FAKE_AUTH_ANON_KEY ?? 'fake-anon-key', serviceKey: process.env.FAKE_AUTH_SERVICE_KEY ?? 'fake-service-key',
    alg, jwtSecret: process.env.SUPABASE_JWT_SECRET, accessSeconds: process.env.FAKE_AUTH_ACCESS_SECONDS ? Number(process.env.FAKE_AUTH_ACCESS_SECONDS) : undefined,
  }).then(({ app }) => { serve({ fetch: app.fetch, port, hostname: '127.0.0.1' }); console.log(`fake Supabase sign-in (${alg}) on ${baseUrl}: for tests and local development only`); });
}
