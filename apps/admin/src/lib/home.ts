import type { NotificationKind, HomeSession } from './types';

const IST = 'Asia/Kolkata';
const hourIst = (now: number) => Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hour12: false, timeZone: IST }).format(new Date(now))) % 24;
const longDate = new Intl.DateTimeFormat('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: IST });

/** "Good morning, Priya": by the India hour, with the first name only. */
export function greeting(now: number, fullName: string): string {
  const h = hourIst(now);
  const part = h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening';
  const first = fullName.trim().split(/\s+/)[0] ?? '';
  return first ? `Good ${part}, ${first}` : `Good ${part}`;
}
/** "Monday, 21 December" (India date). */
export const todayLong = (now: number): string => longDate.format(new Date(now));

export const NOTIFICATION_LABEL: Record<NotificationKind, string> = {
  hot_lead: 'Hot lead', lead_replied: 'Reply', counselling_booked: 'Booked', slot_change_requested: 'Slot change', handoff_failed: 'Hand-off failed', message_failed: 'Not sent', lead_assigned: 'Assigned to you', lead_merged: 'Lead merged',
};

/** The width of a bar as a whole percent of the largest count. A non-zero count always shows at least a sliver; zero shows none. */
export function barPercent(count: number, max: number): number {
  if (count <= 0 || max <= 0) return 0;
  return Math.max(3, Math.round((count / max) * 100));
}

/** What a session's state is called on Home. */
export function sessionState(s: Pick<HomeSession, 'status' | 'needsOutcome'>): { label: string; tone: 'warn' | 'good' | 'plain' } {
  if (s.needsOutcome) return { label: 'Needs an outcome', tone: 'warn' };
  if (s.status === 'completed') return { label: 'Completed', tone: 'good' };
  if (s.status === 'no_show') return { label: 'No-show', tone: 'plain' };
  return { label: 'Upcoming', tone: 'plain' };
}

/** A share as text: "0%", "<1%", "42%". Never rounds a real, non-zero share down to "0%". */
export function percentText(part: number, whole: number): string {
  if (whole <= 0 || part <= 0) return '0%';
  const p = (part / whole) * 100;
  return p < 1 ? '<1%' : `${Math.round(p)}%`;
}

/** Each stage's share of all leads, as a whole percent for a bar (a non-zero stage always shows at least 2, zero shows none). */
export function stageShares(stages: { stage: string; count: number }[]): { stage: string; count: number; width: number }[] {
  const total = stages.reduce((a, s) => a + Math.max(0, s.count), 0);
  return stages.map((s) => ({ ...s, width: s.count <= 0 || total <= 0 ? 0 : Math.max(2, Math.round((s.count / total) * 100)) }));
}

/** Totals worked out from the weekly points only: nothing is estimated. The newest week is the one still in progress. */
export function weeklySummary(weeks: { leads: number; reached: number }[]): {
  total: number; reached: number; reachedText: string; thisWeek: number | null; lastWeek: number | null; change: number | null;
} {
  const total = weeks.reduce((a, w) => a + w.leads, 0);
  const reached = weeks.reduce((a, w) => a + w.reached, 0);
  const cur = weeks.length ? weeks[weeks.length - 1]!.leads : null;
  const prev = weeks.length > 1 ? weeks[weeks.length - 2]!.leads : null;
  return { total, reached, reachedText: percentText(reached, total), thisWeek: cur, lastWeek: prev, change: cur !== null && prev !== null ? cur - prev : null };
}
