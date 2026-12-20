/**
 * Calling-window and follow-up timing. Pure functions, used by the mock engine and by anything that must show "next window".
 * India has no daylight saving: IST is always UTC+5:30.
 */
export const IST_OFFSET_MS = 330 * 60_000;
const DAY = 86_400_000;

export interface CallWindow { start: string; end: string }   // "09:00", "20:00", India time
const mins = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h! * 60 + (m ?? 0); };

/** Minutes since midnight, India time. */
export const istMinutes = (d: Date) => Math.floor((((d.getTime() + IST_OFFSET_MS) % DAY) + DAY) % DAY / 60_000);
/** Midnight at the start of d's India-time day, as a real instant. */
const istMidnight = (d: Date) => new Date(Math.floor((d.getTime() + IST_OFFSET_MS) / DAY) * DAY - IST_OFFSET_MS);

/** Calls and messages go out from `start` up to, but not including, `end`. */
export const isInsideWindow = (d: Date, w: CallWindow) => istMinutes(d) >= mins(w.start) && istMinutes(d) < mins(w.end);

/** The same instant if the window is open, otherwise the moment it next opens. */
export function nextWindowStart(d: Date, w: CallWindow): Date {
  if (isInsideWindow(d, w)) return d;
  const today = new Date(istMidnight(d).getTime() + mins(w.start) * 60_000);
  return today.getTime() > d.getTime() ? today : new Date(today.getTime() + DAY);
}

export type Speed = 'normal' | 'demo';
/** Demo speed: the whole follow-up cycle (Day 1 to the 3-day silence close) takes about one minute. */
export const DEMO_CYCLE_MS = 60_000;
export const FOLLOW_UP_DAYS = [1, 3, 7, 15, 21] as const;
export const SILENCE_CLOSE_DAYS = 3;

export interface FollowUpPlan { days: { day: number; at: Date }[]; closeAt: Date }
/**
 * Day N goes out N days after the cycle starts (moved to the next open window). If nobody replies, the lead closes
 * SILENCE_CLOSE_DAYS after Day 21. At demo speed one "day" is a fraction of a second and the window is not waited for.
 */
export function followUpPlan(start: Date, speed: Speed, w: CallWindow): FollowUpPlan {
  const total = FOLLOW_UP_DAYS[FOLLOW_UP_DAYS.length - 1]! + SILENCE_CLOSE_DAYS;
  const unit = speed === 'demo' ? DEMO_CYCLE_MS / total : DAY;
  const at = (n: number) => { const t = new Date(start.getTime() + n * unit); return speed === 'demo' ? t : nextWindowStart(t, w); };
  return { days: FOLLOW_UP_DAYS.map((day) => ({ day, at: at(day) })), closeAt: new Date(start.getTime() + total * unit) };
}

/** When each retry is tried: spread evenly over the span, each moved into an open window. Index 0 is the first retry. */
export function retryTimes(firstAttempt: Date, retries: number, spanHours: number, speed: Speed, w: CallWindow): Date[] {
  const gap = speed === 'demo' ? 8_000 : (spanHours * 3_600_000) / retries;
  return Array.from({ length: retries }, (_, i) => {
    const t = new Date(firstAttempt.getTime() + (i + 1) * gap);
    return speed === 'demo' ? t : nextWindowStart(t, w);
  });
}
