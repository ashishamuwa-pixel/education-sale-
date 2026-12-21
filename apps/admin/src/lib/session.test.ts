import { describe, expect, it } from 'vitest';
import { REFRESH_MARGIN_MS, SESSION_KEY, SessionStore, isExpired, jwtEmail, jwtExpiry, needsRefresh, parseSession, safeNext, type Session, type StorageLike } from './session';

class Mem implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) { return this.m.get(k) ?? null; }
  setItem(k: string, v: string) { this.m.set(k, v); }
  removeItem(k: string) { this.m.delete(k); }
}
const S = (o: Partial<Session> = {}): Session => ({ accessToken: 'a.b.c', refreshToken: 'r1', expiresAt: 1_000_000, ...o });
const jwt = (payload: object) => `h.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.s`;

describe('the clock rules', () => {
  it('renews a minute before the token ends, and calls it expired only when it has ended', () => {
    const s = S({ expiresAt: 1_000_000 });
    expect(needsRefresh(s, 1_000_000 - REFRESH_MARGIN_MS - 1)).toBe(false);
    expect(needsRefresh(s, 1_000_000 - REFRESH_MARGIN_MS)).toBe(true);
    expect(isExpired(s, 999_999)).toBe(false); expect(isExpired(s, 1_000_000)).toBe(true);
    expect(REFRESH_MARGIN_MS).toBe(60_000);
  });
});

describe('reading a token', () => {
  it('reads the end time and the email from the token itself', () => {
    expect(jwtExpiry(jwt({ exp: 1_800_000_000 }))).toBe(1_800_000_000_000);
    expect(jwtEmail(jwt({ email: 'asha@example.test' }))).toBe('asha@example.test');
  });
  it('says null for anything that is not a token', () => {
    for (const t of ['', 'abc', 'a.b.c', 'a.!!!.c', jwt({}), jwt({ exp: 'soon' }), jwt({ email: '' }), jwt({ email: 5 })]) { expect(jwtExpiry(t)).toBeNull() ; expect(jwtEmail(t)).toBeNull(); }
  });
});

describe('parseSession', () => {
  it('accepts a whole session, with or without a refresh token', () => {
    expect(parseSession(JSON.stringify(S()))).toEqual(S());
    expect(parseSession(JSON.stringify({ accessToken: 'x', expiresAt: 5 }))).toEqual({ accessToken: 'x', refreshToken: null, expiresAt: 5 });
    expect(parseSession(JSON.stringify(S({ refreshToken: null })))).toEqual(S({ refreshToken: null }));
  });
  it('refuses anything damaged, so a broken value means "signed out", not a crash', () => {
    for (const raw of [null, '', 'nope', '[]', '{}', '{"accessToken":""}', JSON.stringify(S({ accessToken: 5 as never })), JSON.stringify({ ...S(), expiresAt: 'x' }), JSON.stringify({ ...S(), expiresAt: null }),
      JSON.stringify({ ...S(), refreshToken: 7 })]) expect(parseSession(raw), String(raw)).toBeNull();
  });
});

describe('safeNext: only a page on this site', () => {
  it('keeps real paths, with a query', () => {
    for (const p of ['/', '/leads', '/leads?stage=qualified&page=2', '/leads/5f1d?tab=calls', '/counselling#today']) expect(safeNext(p), p).toBe(p);
  });
  it('sends everything else Home', () => {
    for (const p of [null, undefined, '', 'leads', 'https://evil.example.test', '//evil.example.test', '/\\evil.example.test', 'javascript:alert(1)', '/ok\nbad', '/a\u0000b', '/' + 'x'.repeat(600)]) expect(safeNext(p), String(p)).toBe('/');
  });
  it('never sends someone back to a sign-in page', () => {
    for (const p of ['/login', '/login?next=/leads', '/forgot-password', '/reset-password#x', '/login/']) expect(safeNext(p), p).toBe('/');
    expect(safeNext('/loginhelp')).toBe('/loginhelp');
  });
});

describe('SessionStore', () => {
  it('keeps a "stay signed in" session on the device and a plain one in the tab, never both', () => {
    const local = new Mem(), tab = new Mem(); const st = new SessionStore(local, tab);
    expect(st.read()).toBeNull();
    st.write(S(), true);
    expect(local.getItem(SESSION_KEY)).not.toBeNull(); expect(tab.getItem(SESSION_KEY)).toBeNull();
    expect(st.read()).toEqual({ session: S(), remember: true });
    st.write(S({ accessToken: 'z' }), false);
    expect(tab.getItem(SESSION_KEY)).not.toBeNull(); expect(local.getItem(SESSION_KEY)).toBeNull();
    expect(st.read()).toEqual({ session: S({ accessToken: 'z' }), remember: false });
  });
  it('prefers this tab\'s session, and clear removes both', () => {
    const local = new Mem(), tab = new Mem(); const st = new SessionStore(local, tab);
    local.setItem(SESSION_KEY, JSON.stringify(S({ accessToken: 'device' }))); tab.setItem(SESSION_KEY, JSON.stringify(S({ accessToken: 'tab' })));
    expect(st.read()!.session.accessToken).toBe('tab');
    st.clear(); expect(st.read()).toBeNull(); expect(local.getItem(SESSION_KEY)).toBeNull(); expect(tab.getItem(SESSION_KEY)).toBeNull();
  });
  it('works with no storage at all (the server render, a blocked browser)', () => {
    const st = new SessionStore(null, null);
    expect(st.read()).toBeNull(); st.write(S(), true); st.clear(); expect(st.read()).toBeNull();
  });
  it('treats a damaged stored value as signed out', () => {
    const tab = new Mem(); tab.setItem(SESSION_KEY, '{oops'); expect(new SessionStore(null, tab).read()).toBeNull();
  });
});
