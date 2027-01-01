import type { TimelineItem } from './types';

const IST = 'Asia/Kolkata';
const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit' });
const labelFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'short', day: 'numeric', month: 'short' });
const labelYearFmt = new Intl.DateTimeFormat('en-IN', { timeZone: IST, weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

/** The India calendar day of a moment, as "2027-01-01". */
export const dayKey = (iso: string | number): string => dayFmt.format(new Date(iso));

/** "Today", "Yesterday", or "Wed, 30 Dec" (with the year when it is not this year). `now` is a parameter so it can be tested. */
export function dayLabel(key: string, now: number): string {
  const today = dayKey(now);
  if (key === today) return 'Today';
  if (key === dayKey(Date.parse(today + 'T12:00:00+05:30') - 86_400_000)) return 'Yesterday';
  const at = new Date(key + 'T12:00:00+05:30');
  return (key.slice(0, 4) === today.slice(0, 4) ? labelFmt : labelYearFmt).format(at);
}

/** Groups events by India day, newest day first, and keeps the order of the events inside each day as given. */
export function groupByDay(items: TimelineItem[], now: number): { key: string; label: string; items: TimelineItem[] }[] {
  const groups: { key: string; label: string; items: TimelineItem[] }[] = [];
  for (const it of items) {
    const key = dayKey(it.at);
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(it);
    else groups.push({ key, label: dayLabel(key, now), items: [it] });
  }
  return groups;
}

export type TimelineTone = 'violet' | 'good' | 'cool' | 'warm' | 'brand' | 'plain';
/** Which colour an event's dot takes. Colour only helps a glance: the title always says what happened. */
export function timelineTone(kind: string): TimelineTone {
  if (kind === 'ai_call' || kind === 'call') return 'violet';
  if (kind === 'whatsapp' || kind === 'email') return 'good';
  if (kind === 'counselling') return 'cool';
  if (kind === 'takeover' || kind === 'merge') return 'warm';
  if (kind === 'stage' || kind === 'assign') return 'brand';
  return 'plain';
}
