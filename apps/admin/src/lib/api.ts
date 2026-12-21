import { auth } from './auth';
import { getToken, safeNext, store } from './session';

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string) { super(message); }
}

/** Sends the person to the sign-in page, remembering where they were. Not from the sign-in pages themselves. */
export function toSignIn() {
  if (typeof window === 'undefined') return;
  const here = window.location.pathname + window.location.search;
  if (/^\/(login|forgot-password|reset-password)/.test(here)) return;
  window.location.assign('/login?ended=1&next=' + encodeURIComponent(safeNext(here)));
}

/**
 * Calls the API through this app's own address, with a fresh access token (renewed first if it is about to end).
 * A 401 means the token was refused: renew once and try again; if that fails the sign-in is over, so go to the sign-in page.
 */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const send = async (token: string | null) => {
    try {
      return await fetch(`/api/v1${path}`, {
        method: init.method ?? 'GET',
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        cache: 'no-store',
      });
    } catch {
      throw new ApiFailure(0, 'OFFLINE', 'Could not reach the server. Check your connection and try again.');
    }
  };
  const had = getToken() !== null;
  let token = had ? await auth.freshToken() : null;
  if (had && !token) { store.clear(); toSignIn(); throw new ApiFailure(401, 'UNAUTHORIZED', 'Sign in again'); }   // the sign-in ended (it could not be renewed)
  let res = await send(token);
  if (res.status === 401 && token && store.read()?.session.refreshToken) {
    if ((await auth.refresh()) === 'ok') { token = getToken(); res = await send(token); }
  }
  const json = await res.json().catch(() => null);
  if (res.status === 401 && had) { store.clear(); toSignIn(); }
  if (!res.ok || !json?.success) throw new ApiFailure(res.status, json?.error?.code ?? 'ERROR', json?.error?.message ?? 'Something went wrong', json?.error?.field);
  return json.data as T;
}
