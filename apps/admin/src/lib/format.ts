import { LANGUAGES } from '@crm/shared/domain';
import { SOURCES } from '@crm/shared/domain';

const TZ = 'Asia/Kolkata';
const date = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', timeZone: TZ });
const dateYear = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ });
const time = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: TZ });

export const fmtTime = (iso: string) => time.format(new Date(iso)).replace(/\s?([ap])m$/i, (_, x) => ' ' + x.toLowerCase() + 'm');
export const fmtDateTime = (iso: string) => `${date.format(new Date(iso))}, ${fmtTime(iso)}`;
export const fmtDate = (iso: string) => dateYear.format(new Date(iso));

/** "5 min ago", "yesterday", "3 Dec". `now` is a parameter so it can be tested. */
export function ago(iso: string, now = Date.now()): string {
  const s = Math.round((now - Date.parse(iso)) / 1000);
  if (s < 0) return fmtDateTime(iso);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  if (s < 172_800) return 'yesterday';
  if (s < 7 * 86_400) return `${Math.round(s / 86_400)} days ago`;
  return date.format(new Date(iso));
}
export const fmtDuration = (sec: number | null) => (sec == null ? '' : sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`);
export const languageLabel = (id: string | null) => LANGUAGES.find((l) => l.id === id)?.label ?? 'Not known';
export const sourceLabel = (id: string) => (id === 'manual' ? 'Added by hand' : SOURCES.find((s) => s.id === id)?.label ?? id);
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('') || '?';

export const OUTCOME_LABEL: Record<string, string> = {
  interested_now: 'Interested now', interested_later: 'Interested later', callback: 'Wants a call back',
  not_interested: 'Not interested', wrong_number: 'Wrong number', unclear: 'Unclear',
};
export const CALL_STATUS_LABEL: Record<string, string> = { in_progress: 'In progress', answered: 'Answered', not_answered: 'Not answered', failed: 'Failed' };
export const TEMPLATE_LABEL: Record<string, string> = {
  thank_you_brochure: 'Thank-you and brochure', slot_offer: 'Counselling slot offer', slot_confirmed: 'Slot confirmed', slot_options: 'New slot options',
  followup_day_1: 'Follow-up Day 1', followup_day_3: 'Follow-up Day 3', followup_day_7: 'Follow-up Day 7', followup_day_15: 'Follow-up Day 15', followup_day_21: 'Follow-up Day 21',
};

const dayKey = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: TZ });
const hm = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: TZ });
const weekdayDate = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: TZ });
const weekdayDateYear = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: TZ });

/** The India calendar date of a moment, as "2026-12-21": the same for everyone, wherever their computer is. */
export const istDay = (when: string | number | Date): string => dayKey.format(new Date(when));
const dayNumber = (key: string) => Date.parse(key + 'T00:00:00Z') / 86_400_000;

/** "Today", "Tomorrow", "Yesterday", else "Fri 25 Dec" (with the year when it is not this year). In India time. */
export function dayHeading(iso: string, now = Date.now()): string {
  const diff = dayNumber(istDay(iso)) - dayNumber(istDay(now));
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  return (istDay(iso).slice(0, 4) === istDay(now).slice(0, 4) ? weekdayDate : weekdayDateYear).format(new Date(iso)).replace(/,/g, '');
}

/** What a date box and a time box (typed as India time) mean as a moment. Returns null when either is empty or not a real time. */
export function istToIso(dateStr: string, timeStr: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || !/^\d{2}:\d{2}$/.test(timeStr)) return null;
  const d = new Date(`${dateStr}T${timeStr}:00+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
/** The date and time boxes' values for a moment, in India time. */
export const isoToIst = (iso: string): { date: string; time: string } => ({ date: istDay(iso), time: hm.format(new Date(iso)) });

/** A calendar date typed or stored as "2026-06-01", shown as "1 Jun 2026". Noon India time, so no time zone can move it to another day. */
export const fmtDay = (day: string): string => dateYear.format(new Date(`${day}T12:00:00+05:30`));
export const ATTEMPT_STATUS_LABEL: Record<string, string> = { queued: 'Queued', sending: 'Sending', submitted: 'Submitted', in_progress: 'In progress', completed: 'Completed', failed: 'Failed', retry_pending: 'Waiting to retry', cancelled: 'Cancelled' };
