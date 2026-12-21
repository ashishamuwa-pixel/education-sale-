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
