import { clearToken, getToken } from './session';

export class ApiFailure extends Error {
  constructor(public status: number, public code: string, message: string, public field?: string) { super(message); }
}

/** Calls the API through this app's own address. A 401 means the sign-in ended: go back to the sign-in page. */
export async function api<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method: init.method ?? 'GET',
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: 'no-store',
    });
  } catch {
    throw new ApiFailure(0, 'OFFLINE', 'Could not reach the server. Check your connection and try again.');
  }
  const json = await res.json().catch(() => null);
  if (res.status === 401 && token) { clearToken(); if (typeof window !== 'undefined') window.location.assign('/login'); }
  if (!res.ok || !json?.success) throw new ApiFailure(res.status, json?.error?.code ?? 'ERROR', json?.error?.message ?? 'Something went wrong', json?.error?.field);
  return json.data as T;
}
