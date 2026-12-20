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
export const sourceLabel = (id: string) => SOURCES.find((s) => s.id === id)?.label ?? id;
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
