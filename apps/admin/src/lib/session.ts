/**
 * Where the signed-in token lives. Today: the development sign-in puts a token for a SAMPLE person here.
 * Real sign-in (Supabase) will replace this one file; nothing else reads the token.
 */
const KEY = 'crm.token';
export const getToken = () => (typeof window === 'undefined' ? null : window.sessionStorage.getItem(KEY));
export const setToken = (t: string) => window.sessionStorage.setItem(KEY, t);
export const clearToken = () => window.sessionStorage.removeItem(KEY);
