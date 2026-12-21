import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFakeAuth } from '../../../../scripts/fake-supabase-auth';
import { AuthError, EXPIRED_LINK, browserLock, createAuth, friendly, parseLinkFragment, passwordProblem } from './auth';
import { SESSION_KEY, SessionStore, jwtEmail, type StorageLike } from './session';

class Mem implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; } setItem(k: string, v: string) { this.m.set(k, v); } removeItem(k: string) { this.m.delete(k); }
}
class Mutex { private tail: Promise<unknown> = Promise.resolve(); run<T>(fn: () => Promise<T>): Promise<T> { const r = this.tail.then(fn, fn); this.tail = r.catch(() => undefined); return r; } }

const CFG = { url: 'http://auth.test', anonKey: 'anon' };
const PASSWORD = 'correct horse battery';
async function world(opts: { accessSeconds?: number } = {}) {
  const fake = await createFakeAuth({ baseUrl: CFG.url, siteUrl: 'http://crm.test/reset-password', anonKey: 'anon', serviceKey: 'service', jwtSecret: 'x'.repeat(40), ...opts });
  const requests: string[] = [];
  let down = false; let forced: Response | null = null; let hang = false;
  const fetchFn = (async (u: string | URL, init?: RequestInit) => {
    if (down) throw new TypeError('network down');
    const x = new URL(String(u)); requests.push(`${init?.method ?? 'GET'} ${x.pathname}${x.search ? '?' + x.searchParams.get('grant_type') : ''}`.replace(/\?null$/, ''));
    if (hang) return new Promise<Response>(() => undefined);
    if (forced) return forced.clone();
    return fake.app.request(x.pathname + x.search, init);
  }) as typeof fetch;
  const local = new Mem(), tab = new Mem(); const store = new SessionStore(local, tab); const mutex = new Mutex();
  let now = 1_000_000_000_000;
  const auth = (config: typeof CFG | null = CFG, shared = store) => createAuth({ store: shared, config, fetchFn, now: () => now, lock: (_n, fn) => mutex.run(fn), logoutWaitMs: 30 });
  await fake.app.request('/__test/users', { method: 'POST', body: JSON.stringify({ email: 'asha@example.test', password: PASSWORD }) });
  const state = async () => (await fake.app.request('/__test/state')).json() as Promise<{ sessions: number }>;
  return { fake, auth, store, local, tab, requests, advance: (ms: number) => { now += ms; }, setDown: (v: boolean) => { down = v; }, force: (r: Response | null) => { forced = r; }, setHang: (v: boolean) => { hang = v; }, state };
}

describe('signIn', () => {
  it('keeps the session on the device when "stay signed in" is ticked, and in the tab when it is not', async () => {
    const w = await world(); const a = w.auth();
    await a.signIn(' Asha@Example.test ', PASSWORD, true);
    expect(w.local.getItem(SESSION_KEY)).not.toBeNull(); expect(w.tab.getItem(SESSION_KEY)).toBeNull();
    const s = w.store.read()!.session;
    expect(s.refreshToken).toBeTruthy(); expect(s.expiresAt).toBe(1_000_000_000_000 + 3600 * 1000);
    expect(jwtEmail(s.accessToken)).toBe('asha@example.test');
    await a.signIn('asha@example.test', PASSWORD, false);
    expect(w.tab.getItem(SESSION_KEY)).not.toBeNull(); expect(w.local.getItem(SESSION_KEY)).toBeNull();
  });
  it('says the same plain thing for a wrong password and an unknown email, and stores nothing', async () => {
    const w = await world(); const a = w.auth();
    const msgs: string[] = [];
    for (const [e, p] of [['asha@example.test', 'wrong'], ['nobody@example.test', PASSWORD]] as const) msgs.push(await a.signIn(e, p, true).then(() => 'ok', (x: AuthError) => x.message));
    expect(msgs[0]).toBe('That email and password do not match. Check them and try again.'); expect(msgs[1]).toBe(msgs[0]);
    expect(w.store.read()).toBeNull();
  });
  it('asks for both boxes, and says so when sign-in is not set up or the connection is down', async () => {
    const w = await world(); const a = w.auth();
    await expect(a.signIn('', PASSWORD, true)).rejects.toThrow('Enter your email and password.');
    await expect(a.signIn('asha@example.test', '', true)).rejects.toThrow('Enter your email and password.');
    await expect(w.auth(null).signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('not set up on this server');
    expect(w.auth(null).configured()).toBe(false);
    w.setDown(true);
    await expect(a.signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('Could not reach the sign-in service');
  });
  it('tells a switched-off account and too many tries apart', async () => {
    const w = await world(); const a = w.auth();
    await w.fake.app.request('/__test/ban', { method: 'POST', body: JSON.stringify({ email: 'asha@example.test', banned: true }) });
    await expect(a.signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('switched off');
    w.force(new Response(JSON.stringify({ error_code: 'over_request_rate_limit' }), { status: 429 }));
    await expect(a.signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('Too many tries');
  });
});

describe('friendly', () => {
  it('writes every case in plain words and never shows the server\'s own text', () => {
    expect(friendly(400, { error_code: 'invalid_credentials', msg: 'Invalid login credentials' })).not.toContain('Invalid');
    expect(friendly(400, { error_code: 'weak_password' })).toContain('too easy to guess');
    expect(friendly(422, { error_code: 'same_password' })).toContain('different password');
    for (const c of ['otp_expired', 'bad_jwt', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used']) expect(friendly(400, { error_code: c })).toBe(EXPIRED_LINK);
    expect(friendly(401, null)).toBe(EXPIRED_LINK); expect(friendly(403, {})).toBe(EXPIRED_LINK);
    expect(friendly(429, null)).toContain('Too many tries'); expect(friendly(400, { error_code: 'over_email_send_rate_limit' })).toContain('Too many tries');
    expect(friendly(500, null)).toBe('Something went wrong. Try again in a moment.'); expect(friendly(400, { error_code: 'user_banned' })).toContain('switched off');
  });
});

describe('keeping the token fresh', () => {
  it('leaves a token alone until a minute before it ends, then renews it, in the same storage', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    const first = w.store.read()!.session;
    expect(await a.freshToken()).toBe(first.accessToken);
    expect(w.requests.filter((r) => r.includes('refresh_token'))).toHaveLength(0);
    w.advance(3600 * 1000 - 59_000);
    const next = await a.freshToken();
    expect(next).not.toBe(first.accessToken);
    const s = w.store.read()!;
    expect(s.remember).toBe(true); expect(s.session.refreshToken).not.toBe(first.refreshToken); expect(s.session.expiresAt).toBeGreaterThan(first.expiresAt);
    expect(w.requests.filter((r) => r.includes('refresh_token'))).toHaveLength(1);
  });
  it('renews once even when several things ask at the same moment, in one tab or two', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    const tabB = w.auth(CFG, new SessionStore(w.local, new Mem()));    // a second tab: same device storage, same lock
    w.advance(3600 * 1000 - 10_000);
    const tokens = await Promise.all([a.freshToken(), a.freshToken(), tabB.freshToken(), tabB.freshToken(), a.freshToken()]);
    expect(new Set(tokens).size).toBe(1);
    expect(w.requests.filter((r) => r.includes('refresh_token'))).toHaveLength(1);
    expect((await w.state()).sessions).toBe(1);                         // the session was never thrown away by a clash
  });
  it('signs out when the server says the session is over, and clears what was stored', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, false);
    await w.fake.app.request('/__test/revoke-all', { method: 'POST' });
    w.advance(3600 * 1000 - 5_000);
    expect(await a.freshToken()).toBeNull(); expect(w.store.read()).toBeNull();
    expect(await a.refresh()).toBe('signed_out');
  });
  it('keeps the session when the connection is down or the server is struggling, and tries again later', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    const before = w.store.read()!.session.accessToken;
    w.advance(3600 * 1000 - 5_000);
    w.setDown(true); expect(await a.refresh()).toBe('unavailable'); expect(await a.freshToken()).toBe(before);
    w.setDown(false); w.force(new Response('{}', { status: 503 })); expect(await a.refresh()).toBe('unavailable');
    w.force(new Response('{}', { status: 429 })); expect(await a.refresh()).toBe('unavailable');
    expect(w.store.read()).not.toBeNull();
    w.force(null); expect(await a.refresh()).toBe('ok'); expect(w.store.read()!.session.accessToken).not.toBe(before);
  });
  it('lets a development token (no refresh token) run to its end, then signs out', async () => {
    const w = await world(); const a = w.auth();
    w.store.write({ accessToken: 'dev-token', refreshToken: null, expiresAt: 1_000_000_000_000 + 10 * 60_000 }, false);
    w.advance(9 * 60_000); expect(await a.freshToken()).toBe('dev-token');
    w.advance(2 * 60_000); expect(await a.freshToken()).toBeNull(); expect(w.store.read()).toBeNull();
    expect(w.requests).toHaveLength(0);
  });
  it('returns null when nobody is signed in', async () => { expect(await (await world()).auth().freshToken()).toBeNull(); });
});

describe('signOut', () => {
  it('signs out here at once and ends that session on the server, so its refresh token is dead', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    const old = w.store.read()!.session.refreshToken!;
    await a.signOut();
    expect(w.store.read()).toBeNull(); expect((await w.state()).sessions).toBe(0);
    const r = await w.fake.app.request('/auth/v1/token?grant_type=refresh_token', { method: 'POST', headers: { apikey: 'anon', 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: old }) });
    expect(r.status).toBe(400);
  });
  it('still signs out when the server cannot be reached or does not answer, and does not wait long', async () => {
    const w = await world(); const a = w.auth();
    await a.signIn('asha@example.test', PASSWORD, true); w.setDown(true); await a.signOut(); expect(w.store.read()).toBeNull();
    w.setDown(false); await a.signIn('asha@example.test', PASSWORD, true); w.setHang(true);
    const t = Date.now(); await a.signOut(); expect(Date.now() - t).toBeLessThan(1000); expect(w.store.read()).toBeNull();
  });
  it('ends only this device\'s session, not the person\'s others', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    await w.fake.app.request('/auth/v1/token?grant_type=password', { method: 'POST', headers: { apikey: 'anon' }, body: JSON.stringify({ email: 'asha@example.test', password: PASSWORD }) });
    expect((await w.state()).sessions).toBe(2); await a.signOut(); expect((await w.state()).sessions).toBe(1);
  });
});

describe('forgot password and email links', () => {
  it('"emails" a link for a known address and says nothing different for an unknown one', async () => {
    const w = await world(); const a = w.auth();
    await a.requestReset(' ASHA@example.test ', 'http://crm.test/reset-password'); await a.requestReset('nobody@example.test', 'http://crm.test/reset-password');
    expect(w.fake.outbox).toHaveLength(1);
    expect(w.fake.outbox[0]!.link.startsWith('http://crm.test/reset-password#access_token=')).toBe(true);
    await expect(a.requestReset('not an email', 'x')).rejects.toThrow('does not look like an email');
    w.force(new Response('{"error_code":"over_email_send_rate_limit"}', { status: 429 }));
    await expect(a.requestReset('asha@example.test', 'x')).rejects.toThrow('Too many tries');
  });
  it('sets the new password from the link, ends the link\'s own session, and the person signs in with the new one', async () => {
    const w = await world(); const a = w.auth(); await a.requestReset('asha@example.test', 'http://crm.test/reset-password');
    const link = parseLinkFragment('#' + w.fake.outbox[0]!.link.split('#')[1]!);
    expect(link).toMatchObject({ kind: 'session', type: 'recovery' });
    if (link?.kind !== 'session') throw new Error('no link');
    await expect(a.setPasswordFromLink(link.accessToken, 'short')).rejects.toThrow('at least 10');
    expect(w.requests.filter((r) => r.startsWith('PUT'))).toHaveLength(0);                 // refused before anything was sent
    await a.setPasswordFromLink(link.accessToken, 'a brand new password');
    expect((await w.state()).sessions).toBe(0);                                            // the link's session was ended
    await expect(a.signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('do not match');
    await a.signIn('asha@example.test', 'a brand new password', true);
    await expect(a.setPasswordFromLink(link.accessToken, 'another new password')).rejects.toThrow(EXPIRED_LINK);   // a link works once
  });
});

describe('changePassword', () => {
  it('needs the current password, then changes it, and leaves no stray session behind', async () => {
    const w = await world(); const a = w.auth(); await a.signIn('asha@example.test', PASSWORD, true);
    await expect(a.changePassword('not my password', 'a brand new password')).rejects.toThrow('not your current password');
    await expect(a.changePassword(PASSWORD, 'short')).rejects.toThrow('at least 10');
    await expect(a.changePassword(PASSWORD, PASSWORD)).rejects.toThrow('different password');
    await a.changePassword(PASSWORD, 'a brand new password');
    expect((await w.state()).sessions).toBe(1);                                            // only the one the person is using
    await expect(w.auth().signIn('asha@example.test', PASSWORD, true)).rejects.toThrow('do not match');
    await w.auth().signIn('asha@example.test', 'a brand new password', true);
  });
  it('asks to sign in again when the session has no email (a development sign-in)', async () => {
    const w = await world(); w.store.write({ accessToken: 'dev-token', refreshToken: null, expiresAt: 1_000_000_000_000 + 600_000 }, false);
    await expect(w.auth().changePassword(PASSWORD, 'a brand new password')).rejects.toThrow('sign in again');
  });
});

describe('parseLinkFragment', () => {
  it('reads a reset link, an invite link and a link of another kind', () => {
    expect(parseLinkFragment('#access_token=tok&refresh_token=r&expires_in=3600&token_type=bearer&type=recovery')).toEqual({ kind: 'session', accessToken: 'tok', type: 'recovery' });
    expect(parseLinkFragment('access_token=tok&type=invite')).toEqual({ kind: 'session', accessToken: 'tok', type: 'invite' });
    expect(parseLinkFragment('#access_token=tok&type=magiclink')).toMatchObject({ type: 'other' });
  });
  it('turns an expired or already-used link into one plain message, and ignores a page with no link', () => {
    expect(parseLinkFragment('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')).toEqual({ kind: 'error', message: EXPIRED_LINK });
    expect(parseLinkFragment('#error_code=otp_expired')).toEqual({ kind: 'error', message: EXPIRED_LINK });
    expect(parseLinkFragment('')).toBeNull(); expect(parseLinkFragment('#')).toBeNull(); expect(parseLinkFragment('#type=recovery')).toBeNull();
  });
});

describe('passwordProblem', () => {
  it('wants 10 to 72 characters, and two matching boxes', () => {
    expect(passwordProblem('x'.repeat(9))).toBe('Use at least 10 characters'); expect(passwordProblem('x'.repeat(10))).toBeNull();
    expect(passwordProblem('x'.repeat(72))).toBeNull(); expect(passwordProblem('x'.repeat(73))).toBe('Use at most 72 characters');
    expect(passwordProblem('x'.repeat(10), 'x'.repeat(10))).toBeNull(); expect(passwordProblem('x'.repeat(10), 'y'.repeat(10))).toBe('The two passwords are different');
    expect(passwordProblem('short', 'other')).toBe('Use at least 10 characters');
  });
});

describe('browserLock (the lock that stops two tabs renewing at once)', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('runs the work inside the browser lock, by name, when the browser has one', async () => {
    const request = vi.fn(async (_name: string, cb: () => Promise<unknown>) => cb());
    vi.stubGlobal('navigator', { locks: { request } });
    expect(await browserLock('crm.refresh', async () => 42)).toBe(42);
    expect(request).toHaveBeenCalledTimes(1); expect(request.mock.calls[0]![0]).toBe('crm.refresh');
  });
  it('just runs the work when the browser has no locks', async () => {
    vi.stubGlobal('navigator', {});
    expect(await browserLock('crm.refresh', async () => 'ok')).toBe('ok');
  });
});
