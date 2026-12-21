/**
 * The rules the automation follows that an admin may change: calling hours, the first-call delay and the retries.
 * The database (public.save_automation_settings) is the real check; this is the same check written once for the API and the screen,
 * so a mistake is explained before anything is sent. A test keeps the two in step.
 */
export interface AutomationRules {
  /** India time, "HH:MM". */
  callWindow: { start: string; end: string };
  firstCallDelayMinutes: number;
  /** Tries after the first call, spread over spanHours. */
  retries: { max: number; spanHours: number };
}

export const AUTOMATION_LIMITS = {
  windowEarliest: '09:00', windowLatest: '21:00', minWindowMinutes: 60,
  delayMinutes: { min: 0, max: 30 }, retries: { min: 1, max: 5 }, spanHours: { min: 1, max: 168 },
} as const;

const HM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const L = AUTOMATION_LIMITS;

/** The first thing wrong with these rules, in plain words, with the field it belongs to; null when they are fine. */
export function checkAutomationRules(r: AutomationRules): { field: string; message: string } | null {
  const { start, end } = r.callWindow;
  if (typeof start !== 'string' || typeof end !== 'string' || !HM.test(start) || !HM.test(end)) return { field: 'callWindow', message: 'Give the start and the end as hours and minutes, like 09:00' };
  if (minutes(start) < minutes(L.windowEarliest)) return { field: 'callWindow.start', message: 'Calls cannot start before 9:00 AM' };
  if (minutes(end) > minutes(L.windowLatest)) return { field: 'callWindow.end', message: 'Calls cannot go on after 9:00 PM' };
  if (minutes(end) < minutes(start) + L.minWindowMinutes) return { field: 'callWindow.end', message: 'The calling hours must be at least one hour long' };
  const whole = (n: unknown, lo: number, hi: number) => typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi;
  if (!whole(r.firstCallDelayMinutes, L.delayMinutes.min, L.delayMinutes.max)) return { field: 'firstCallDelayMinutes', message: 'The first call can wait 0 to 30 minutes' };
  if (!whole(r.retries.max, L.retries.min, L.retries.max)) return { field: 'retries.max', message: 'Retries must be between 1 and 5' };
  if (!whole(r.retries.spanHours, L.spanHours.min, L.spanHours.max)) return { field: 'retries.spanHours', message: 'Spread the retries over 1 to 168 hours' };
  return null;
}
