import { jwtEmail, isExpired, needsRefresh, store as defaultStore, type Session, type SessionStore } from './session';

/**
 * Sign-in with Supabase Auth's own web address, using its documented endpoints (no extra library).
 * Every message a person can see is written here in plain words; nothing from the server is shown as it came.
 */
export class AuthError extends Error { constructor(message: string, public code: string) { super(message); } }

export interface AuthConfig { url: string; anonKey: string }
/** The two public settings (safe in the browser). Written out in full so the build can fill them in. */
export const authConfig = (): AuthConfig | null => {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL; const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url: url.replace(/\/+$/, ''), anonKey } : null;
};

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 72;
/** What is wrong with a new password, in words, or null. */
export function passwordProblem(password: string, confirm?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Use at least ${PASSWORD_MIN} characters`;
  if (password.length > PASSWORD_MAX) return `Use at most ${PASSWORD_MAX} characters`;
  if (confirm !== undefined && password !== confirm) return 'The two passwords are different';
  return null;
}

const OFFLINE = 'Could not reach the sign-in service. Check your connection and try again.';
const GENERIC = 'Something went wrong. Try again in a moment.';
export const EXPIRED_LINK = 'This link has expired or was already used. Ask for a new one.';
/** Turns what Supabase answered into a sentence a person can act on. */
export function friendly(status: number, body: { error_code?: string; code?: string | number; error?: string; msg?: string } | null): string {
  const c = body?.error_code ?? (typeof body?.code === 'string' ? body.code : '') ?? '';
  if (status === 429 || /rate_limit/.test(c)) return 'Too many tries. Wait a few minutes and try again.';
  switch (c) {
    case 'invalid_credentials': return 'That email and password do not match. Check them and try again.';
    case 'user_banned': return 'This account has been switched off. Ask an admin.';
    case 'weak_password': return 'That password is too easy to guess. Choose a different one.';
    case 'same_password': return 'Choose a different password from your current one.';
    case 'otp_expired': case 'bad_jwt': case 'session_not_found': case 'refresh_token_not_found': case 'refresh_token_already_used': return EXPIRED_LINK;
    case 'validation_failed': return 'Check what you typed and try again.';
  }
  if (status === 401 || status === 403) return EXPIRED_LINK;
  return GENERIC;
}

export type RefreshOutcome = 'ok' | 'signed_out' | 'unavailable';
export interface AuthDeps {
  store: SessionStore; config: AuthConfig | null; fetchFn: typeof fetch; now: () => number;
  /** Runs fn while holding a lock shared by every tab, so two tabs never renew at once (a refresh token works only once). */
  lock: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
  /** How long to wait for the server when signing out. */
  logoutWaitMs?: number;
}

export function createAuth(d: AuthDeps) {
  const need = (): AuthConfig => { if (!d.config) throw new AuthError('Sign-in by password is not set up on this server.', 'not_configured'); return d.config; };
  const headers = (c: AuthConfig, bearer?: string) => ({ apikey: c.anonKey, 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) });
  /** Calls Supabase Auth. Returns the status and the JSON body; a network failure becomes an AuthError. */
  async function call(path: string, init: RequestInit): Promise<{ status: number; body: any }> {
    const c = need();
    let res: Response;
    try { res = await d.fetchFn(`${c.url}/auth/v1${path}`, init); } catch { throw new AuthError(OFFLINE, 'offline'); }
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  const toSession = (b: { access_token: string; refresh_token?: string; expires_in?: number }): Session => ({
    accessToken: b.access_token, refreshToken: b.refresh_token ?? null, expiresAt: d.now() + (typeof b.expires_in === 'number' ? b.expires_in : 3600) * 1000,
  });
  const endSession = async (accessToken: string) => {
    const c = d.config; if (!c) return;
    const wait = new Promise<void>((r) => setTimeout(r, d.logoutWaitMs ?? 2500));
    await Promise.race([d.fetchFn(`${c.url}/auth/v1/logout?scope=local`, { method: 'POST', headers: headers(c, accessToken) }).then(() => undefined, () => undefined), wait]);
  };

  const api = {
    configured: () => d.config !== null,

    async signIn(email: string, password: string, remember: boolean): Promise<void> {
      if (!email.trim() || !password) throw new AuthError('Enter your email and password.', 'missing');
      const c = need();
      const r = await call('/token?grant_type=password', { method: 'POST', headers: headers(c), body: JSON.stringify({ email: email.trim(), password }) });
      if (r.status !== 200 || !r.body?.access_token) throw new AuthError(friendly(r.status, r.body), r.body?.error_code ?? 'failed');
      d.store.write(toSession(r.body), remember);
    },

    /** Renews the access token. Safe to call from every tab at once: only one renews, the rest use its result. */
    refresh(): Promise<RefreshOutcome> {
      const started = d.store.read()?.session.refreshToken;
      if (!started) return Promise.resolve('signed_out');
      return d.lock('crm-refresh', async () => {
        const now = d.store.read();
        if (!now) return 'signed_out';                         // signed out while waiting
        if (now.session.refreshToken !== started) return 'ok'; // another tab already renewed it
        let r: { status: number; body: any };
        try { r = await call('/token?grant_type=refresh_token', { method: 'POST', headers: headers(need()), body: JSON.stringify({ refresh_token: started }) }); }
        catch { return 'unavailable'; }                        // no connection: keep the session and try again later
        if (r.status === 200 && r.body?.access_token) { d.store.write(toSession(r.body), now.remember); return 'ok'; }
        if (r.status >= 500 || r.status === 429) return 'unavailable';
        d.store.clear(); return 'signed_out';                  // the server says this session is over
      });
    },

    /** The token to send now, renewed first if it is about to end. Null means signed out. */
    async freshToken(): Promise<string | null> {
      const cur = d.store.read(); if (!cur) return null;
      if (cur.session.refreshToken) {
        if (needsRefresh(cur.session, d.now())) { if ((await api.refresh()) === 'signed_out') return null; }
      } else if (isExpired(cur.session, d.now())) { d.store.clear(); return null; }   // a development token cannot be renewed
      return d.store.read()?.session.accessToken ?? null;
    },

    /** Signs out here at once, then tells the server (waiting a moment at most). */
    async signOut(): Promise<void> {
      const cur = d.store.read(); d.store.clear();
      if (cur) await endSession(cur.session.accessToken);
    },

    async requestReset(email: string, redirectTo: string): Promise<void> {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) throw new AuthError('That does not look like an email address.', 'bad_email');
      const c = need();
      const r = await call(`/recover?redirect_to=${encodeURIComponent(redirectTo)}`, { method: 'POST', headers: headers(c), body: JSON.stringify({ email: email.trim() }) });
      // Supabase answers the same for an address with no account, so this says nothing about who has one.
      if (r.status === 429 || /rate_limit/.test(r.body?.error_code ?? '')) throw new AuthError(friendly(429, r.body), 'rate_limited');
      if (r.status >= 500) throw new AuthError(GENERIC, 'server');
    },

    /** From an email link (reset or invite): sets the password using the link's own short-lived token, then ends that link's session. The person then signs in normally. */
    async setPasswordFromLink(linkAccessToken: string, password: string): Promise<void> {
      const problem = passwordProblem(password); if (problem) throw new AuthError(problem, 'weak');
      const r = await call('/user', { method: 'PUT', headers: headers(need(), linkAccessToken), body: JSON.stringify({ password }) });
      if (r.status !== 200) throw new AuthError(friendly(r.status, r.body), r.body?.error_code ?? 'failed');
      await endSession(linkAccessToken);
    },

    /** Someone signed in changes their own password: the current one must be right first. */
    async changePassword(current: string, next: string): Promise<void> {
      const problem = passwordProblem(next); if (problem) throw new AuthError(problem, 'weak');
      const token = await api.freshToken(); const email = token ? jwtEmail(token) : null;
      if (!token || !email) throw new AuthError('Sign out and sign in again, then change your password.', 'no_email');
      const c = need();
      const check = await call('/token?grant_type=password', { method: 'POST', headers: headers(c), body: JSON.stringify({ email, password: current }) });
      if (check.status !== 200) throw new AuthError(check.body?.error_code === 'invalid_credentials' ? 'That is not your current password.' : friendly(check.status, check.body), 'wrong_current');
      await endSession(check.body.access_token);               // the check made a session of its own: end it
      const r = await call('/user', { method: 'PUT', headers: headers(c, token), body: JSON.stringify({ password: next }) });
      if (r.status !== 200) throw new AuthError(friendly(r.status, r.body), r.body?.error_code ?? 'failed');
    },
  };
  return api;
}

/** What the page address after "#" says when someone follows an email link. */
export type LinkResult = { kind: 'session'; accessToken: string; type: 'recovery' | 'invite' | 'other' } | { kind: 'error'; message: string } | null;
export function parseLinkFragment(hash: string): LinkResult {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  if (p.get('error') || p.get('error_code')) return { kind: 'error', message: EXPIRED_LINK };
  const accessToken = p.get('access_token'); if (!accessToken) return null;
  const t = p.get('type');
  return { kind: 'session', accessToken, type: t === 'recovery' || t === 'invite' ? t : 'other' };
}

export const browserLock = <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
  const locks = typeof navigator !== 'undefined' ? (navigator as unknown as { locks?: { request(n: string, cb: () => Promise<unknown>): Promise<unknown> } }).locks : undefined;
  return locks ? (locks.request(name, fn) as Promise<T>) : fn();
};
export const auth = createAuth({ store: defaultStore, config: authConfig(), fetchFn: (...a) => fetch(...a), now: () => Date.now(), lock: browserLock });
