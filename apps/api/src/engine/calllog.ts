/**
 * Structured log lines for the AI calling workflow (one JSON object per line, component "calls").
 * Every call attempt is followed by its own id (`correlationId` = the call_attempts id), together with the lead's id.
 *
 * Only plain values can be logged: numbers, booleans, short fixed words and lists of field NAMES. There is no way to pass an object,
 * a request, a reply or a free-text reason, so a key, a phone number, a name, an email or a provider's words cannot reach a log line
 * by accident. Strings are cut to 120 characters.
 */
type Field = string | number | boolean | null | undefined | string[];

export function callLog(level: 'info' | 'warn' | 'error', event: string, fields: Record<string, Field> = {}) {
  const clean: Record<string, Field> = {};
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    clean[k] = typeof v === 'string' ? v.slice(0, 120) : Array.isArray(v) ? v.slice(0, 30).map((x) => String(x).slice(0, 60)) : v;
  }
  const line = JSON.stringify({ level, component: 'calls', event, at: new Date().toISOString(), ...clean });
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

/** Why a request to Bolify did not go through, as one fixed word. */
export type CallFailure = 'not_configured' | 'invalid_lead' | 'auth' | 'rate_limited' | 'provider_unavailable' | 'provider_error' | 'timeout' | 'rejected';

let lastNotConfigured = 0;
/** Says, at most every ten minutes, that calls are waiting because a setting is missing, naming the settings (never their values). */
export function warnNotConfigured(missing: string[], now = Date.now()) {
  if (now - lastNotConfigured < 10 * 60_000) return;
  lastNotConfigured = now;
  callLog('warn', 'call.blocked_not_configured', { missing, effect: 'queued calls wait; nothing is sent to Bolify' });
}
export const resetCallLogForTests = () => { lastNotConfigured = 0; };
