/**
 * Where the signed-in session lives in this browser.
 *  - "Stay signed in on this device" ticked: localStorage (kept after the browser closes, shared by every tab).
 *  - Not ticked: sessionStorage (this tab only, gone when it closes).
 * The session is an access token (about an hour), a refresh token that renews it, and when the access token ends. A development sign-in has no refresh token.
 * Nothing else in the app reads the token directly; screens call api(), which renews it when needed.
 */
export interface Session { accessToken: string; refreshToken: string | null; /** ms since 1970 */ expiresAt: number }
export interface StorageLike { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }

export const SESSION_KEY = 'crm.session';
/** Renew this long before the access token ends, so a request never goes out with a token about to expire. */
export const REFRESH_MARGIN_MS = 60_000;

export const needsRefresh = (s: Session, now: number, margin = REFRESH_MARGIN_MS) => now >= s.expiresAt - margin;
export const isExpired = (s: Session, now: number) => now >= s.expiresAt;

function payloadOf(token: string): Record<string, unknown> | null {
  try {
    const b = token.split('.')[1]; if (!b) return null;
    const json = atob(b.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(b.length / 4) * 4, '='));
    const p = JSON.parse(json); return p && typeof p === 'object' ? p : null;
  } catch { return null; }
}
/** When a token ends, read from the token itself (ms), or null. Only used for a token we did not get an "expires in" for. */
export const jwtExpiry = (token: string): number | null => { const e = payloadOf(token)?.exp; return typeof e === 'number' ? e * 1000 : null; };
export const jwtEmail = (token: string): string | null => { const e = payloadOf(token)?.email; return typeof e === 'string' && e ? e : null; };

export function parseSession(raw: string | null): Session | null {
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (typeof s?.accessToken !== 'string' || !s.accessToken || typeof s.expiresAt !== 'number' || !Number.isFinite(s.expiresAt)) return null;
    if (s.refreshToken != null && typeof s.refreshToken !== 'string') return null;
    return { accessToken: s.accessToken, refreshToken: s.refreshToken ?? null, expiresAt: s.expiresAt };
  } catch { return null; }
}

/** A page address to return to after signing in. Only a path on this site is allowed: anything else (another address, "//x", "/\x") goes to Home. */
export function safeNext(raw: string | null | undefined): string {
  if (!raw || raw.length > 500 || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || /[\u0000-\u001f]/.test(raw)) return '/';
  if (/^\/(login|forgot-password|reset-password)(\/|\?|#|$)/.test(raw)) return '/';
  return raw;
}

export class SessionStore {
  constructor(private local: StorageLike | null, private tab: StorageLike | null) {}
  read(): { session: Session; remember: boolean } | null {
    const t = parseSession(this.tab?.getItem(SESSION_KEY) ?? null); if (t) return { session: t, remember: false };
    const l = parseSession(this.local?.getItem(SESSION_KEY) ?? null); if (l) return { session: l, remember: true };
    return null;
  }
  write(session: Session, remember: boolean) {
    const [keep, drop] = remember ? [this.local, this.tab] : [this.tab, this.local];
    drop?.removeItem(SESSION_KEY); keep?.setItem(SESSION_KEY, JSON.stringify(session));
  }
  clear() { this.tab?.removeItem(SESSION_KEY); this.local?.removeItem(SESSION_KEY); }
}

const safeStorage = (get: () => Storage): StorageLike | null => { try { return typeof window === 'undefined' ? null : get(); } catch { return null; } };
export const store = new SessionStore(safeStorage(() => window.localStorage), safeStorage(() => window.sessionStorage));

/** The access token now stored, if any (it may be about to end: api() renews it). */
export const getToken = () => store.read()?.session.accessToken ?? null;
/** Development sign-in: a token for a made-up person, with no refresh token. Tab only. */
export const setToken = (t: string) => store.write({ accessToken: t, refreshToken: null, expiresAt: jwtExpiry(t) ?? Date.now() + 8 * 3_600_000 }, false);
export const clearToken = () => store.clear();
