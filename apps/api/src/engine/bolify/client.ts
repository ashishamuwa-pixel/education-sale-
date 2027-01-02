import { env } from '../../env';
import type { CallFailure } from '../calllog';

/**
 * The one place that talks to Bolify over the network.
 *   POST {BOLIFY_BASE_URL}/api/v1/playground/call   headers: x-api-key, content-type: application/json
 *   body: { first_name, last_name, email, phone_number: [phone], assistant_id, dialer_id, description }
 * (the request shape is the one the owner gave; the response shape has not been confirmed, see docs/BOLIFY.md)
 *
 * It never logs or returns the key, a phone number, the request body or the provider's reply text. A failure is reported as one of
 * a few fixed sentences, so nothing personal can reach a stored error, a log line or a screen.
 */
export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

export interface BolifyConfig { apiKey?: string; baseUrl: string; assistantId?: string; dialerId?: string; phoneFormat: 'e164' | 'national'; timeoutMs: number }
export const bolifyConfig = (): BolifyConfig => {
  const e = env();
  return { apiKey: e.BOLIFY_API_KEY, baseUrl: e.BOLIFY_BASE_URL, assistantId: e.BOLIFY_ASSISTANT_ID, dialerId: e.BOLIFY_DIALER_ID, phoneFormat: e.BOLIFY_PHONE_FORMAT, timeoutMs: e.BOLIFY_TIMEOUT_MS };
};
/** The key and the dialer are required. The assistant id is optional: left empty, "" is sent (the dialer's own assistant answers), as in the owner's Google Sheets script. */
export const isConfigured = (c: BolifyConfig) => !!(c.apiKey && c.dialerId);
/** The names of the settings that are missing (names only, never values). */
export const missingSettings = (c: BolifyConfig): string[] => [...(c.apiKey ? [] : ['BOLIFY_API_KEY']), ...(c.dialerId ? [] : ['BOLIFY_DIALER_ID'])];

export interface CallInput { name: string; phone: string; email: string | null }
export type SubmitResult =
  /** responseKeys: the NAMES of the fields in Bolify's reply (never their values), so a reply shape we do not read yet can be seen in the logs. */
  | { state: 'submitted'; providerCallId: string | null; http: number; responseKeys: string[] }
  /** retry: true only when the provider said it did NOT process the request (too many requests, unavailable), so trying again cannot place a second call. */
  | { state: 'failed'; retry: boolean; http: number | null; reason: string; category: CallFailure };

/** First word is the first name, the rest the last name (which may be empty: many people give one name). */
export function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { firstName: parts[0] ?? '', lastName: parts.slice(1).join(' ') };
}

const E164 = /^\+[1-9]\d{7,14}$/;
/** Why this lead cannot be called (null = fine). Checked before anything is queued and again before anything is sent. */
export function leadProblem(i: CallInput): string | null {
  if (!splitName(i.name).firstName) return 'The lead has no name';
  if (!E164.test(i.phone)) return 'The phone number is not valid';
  return null;
}
export const formatPhone = (phone: string, f: BolifyConfig['phoneFormat']) => (f === 'national' && phone.startsWith('+91') ? phone.slice(3) : phone);

/** The id Bolify gives the call, if the reply has one. UNCONFIRMED field names: the first string found is kept, otherwise null (the call is still recorded as submitted). */
/** The names of the top-level fields of a reply (letters, digits, _ . - only), at most 20. Values are never looked at. */
export function replyKeys(json: unknown): string[] {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return [];
  return Object.keys(json).filter((k) => /^[A-Za-z0-9_.-]{1,40}$/.test(k)).slice(0, 20);
}

export function extractProviderCallId(json: unknown): string | null {
  if (!json || typeof json !== 'object') return null;
  const o = json as Record<string, unknown>;
  const pools = [o, typeof o.data === 'object' && o.data ? (o.data as Record<string, unknown>) : {}];
  for (const p of pools) for (const k of ['call_id', 'callId', 'id']) { const v = p[k]; if (typeof v === 'string' && v.length > 0 && v.length <= 200) return v; }
  return null;
}

const fail = (retry: boolean, http: number | null, reason: string, category: CallFailure): SubmitResult => ({ state: 'failed', retry, http, reason, category });

export async function submitCall(cfg: BolifyConfig, input: CallInput, fetchFn: FetchFn = fetch): Promise<SubmitResult> {
  if (!isConfigured(cfg)) return fail(false, null, 'Bolify is not set up (key or dialer is missing)', 'not_configured');
  const problem = leadProblem(input);
  if (problem) return fail(false, null, problem, 'invalid_lead');
  const { firstName, lastName } = splitName(input.name);
  const body = JSON.stringify({
    first_name: firstName, last_name: lastName, email: input.email ?? '', phone_number: [formatPhone(input.phone, cfg.phoneFormat)],
    assistant_id: cfg.assistantId ?? '', dialer_id: cfg.dialerId, description: '',
  });
  let res: Response;
  try {
    res = await fetchFn(cfg.baseUrl.replace(/\/+$/, '') + '/api/v1/playground/call', {
      method: 'POST', headers: { 'x-api-key': cfg.apiKey!, 'content-type': 'application/json' }, body,
      signal: AbortSignal.timeout(cfg.timeoutMs), redirect: 'error',
    });
  } catch {
    // Timed out or the connection broke after we may have sent it: the call may exist. Never send it again on our own.
    return fail(false, null, 'No answer from Bolify in time. The call may have been placed: check Bolify before calling again', 'timeout');
  }
  if (res.ok) {
    let id: string | null = null; let keys: string[] = [];
    try { const json = JSON.parse((await res.text()).slice(0, 20_000)); id = extractProviderCallId(json); keys = replyKeys(json); } catch { /* no usable reply body: still accepted */ }
    return { state: 'submitted', providerCallId: id, http: res.status, responseKeys: keys };
  }
  void res.body?.cancel().catch(() => undefined);   // the reply text is never read, stored or logged
  if (res.status === 401 || res.status === 403) return fail(false, res.status, 'Bolify rejected the API key', 'auth');
  if (res.status === 429 || res.status === 503) return fail(true, res.status, `Bolify was busy (HTTP ${res.status}), the call will be tried again`, res.status === 429 ? 'rate_limited' : 'provider_unavailable');
  if (res.status >= 500) return fail(false, res.status, `Bolify had an error (HTTP ${res.status}). The call may have been placed: check Bolify before calling again`, 'provider_error');
  return fail(false, res.status, `Bolify refused the request (HTTP ${res.status})`, 'rejected');
}
