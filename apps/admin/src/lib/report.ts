import { istDay } from './format';

export type Preset = '7' | '30' | '90' | 'month' | 'custom';
export const PRESETS: { id: Preset; label: string }[] = [
  { id: '7', label: 'Last 7 days' }, { id: '30', label: 'Last 30 days' }, { id: '90', label: 'Last 90 days' }, { id: 'month', label: 'This month' }, { id: 'custom', label: 'Pick dates' },
];
export const MAX_DAYS = 366;

const dayNo = (d: string) => Date.parse(d + 'T00:00:00Z') / 86_400_000;
const shift = (d: string, by: number) => new Date(Date.parse(d + 'T00:00:00Z') + by * 86_400_000).toISOString().slice(0, 10);

/** The dates a preset means, in India time. "Last 7 days" ends today and includes it. `now` is a parameter so it can be tested. */
export function presetRange(p: Exclude<Preset, 'custom'>, now: number = Date.now()): { from: string; to: string } {
  const to = istDay(now);
  if (p === 'month') return { from: to.slice(0, 8) + '01', to };
  return { from: shift(to, -(Number(p) - 1)), to };
}

/** Why a pair of dates cannot be used, in the words the screen shows; null when they are fine. */
export function rangeError(from: string, to: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return 'Choose a start date and an end date';
  if (to < from) return 'The end date is before the start date';
  if (dayNo(to) - dayNo(from) + 1 > MAX_DAYS) return `Choose at most ${MAX_DAYS} days`;
  return null;
}

/** "12 of 40" as a whole-number share of the starting number, "0%" when there is nothing to divide by. */
export const share = (part: number, whole: number) => (whole > 0 ? `${Math.round((100 * part) / whole)}%` : '0%');

/** Minutes as people read them: "45 min", "3 h 20 min", "2 d 5 h". Whole numbers only; the value itself is never changed. */
export function fmtMinutes(min: number): string {
  const m = Math.round(min);
  if (m < 60) return `${m} min`;
  if (m < 2880) { const h = Math.floor(m / 60), r = m % 60; return r ? `${h} h ${r} min` : `${h} h`; }
  const d = Math.floor(m / 1440), h = Math.round((m % 1440) / 60);
  return h ? `${d} d ${h} h` : `${d} d`;
}
