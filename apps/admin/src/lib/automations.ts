import { checkAutomationRules, nextWindowStart, retryTimes, type AutomationRules } from '@crm/shared';

const IST = 'Asia/Kolkata';
const dayKey = new Intl.DateTimeFormat('en-CA', { timeZone: IST });
const clock = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: IST });

/** "09:00" -> "9:00 am", "20:30" -> "8:30 pm". */
export function hmLabel(hm: string): string {
  const h = Number(hm.slice(0, 2)); const m = hm.slice(3, 5);
  return `${h % 12 === 0 ? 12 : h % 12}:${m} ${h < 12 ? 'am' : 'pm'}`;
}

/** Start and end choices every half hour from 9 am to 9 pm, plus the stored value if it is not one of them (so it never silently changes). */
export function timeOptions(current: string): string[] {
  const out: string[] = [];
  for (let m = 9 * 60; m <= 21 * 60; m += 30) out.push(`${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`);
  if (/^\d\d:\d\d$/.test(current) && !out.includes(current)) out.push(current);
  return out.sort();
}

export interface RulesForm { start: string; end: string; delay: string; max: string; span: string }
export const toForm = (r: AutomationRules): RulesForm => ({ start: r.callWindow.start, end: r.callWindow.end, delay: String(r.firstCallDelayMinutes), max: String(r.retries.max), span: String(r.retries.spanHours) });
/** What the form holds, as rules. A box left empty or with letters becomes NaN, which the check then refuses in words. */
export const fromForm = (f: RulesForm): AutomationRules => {
  const n = (s: string) => (s.trim() === '' ? NaN : Number(s));
  return { callWindow: { start: f.start, end: f.end }, firstCallDelayMinutes: n(f.delay), retries: { max: n(f.max), spanHours: n(f.span) } };
};
export const sameRules = (a: AutomationRules, b: AutomationRules) =>
  a.callWindow.start === b.callWindow.start && a.callWindow.end === b.callWindow.end && a.firstCallDelayMinutes === b.firstCallDelayMinutes
  && a.retries.max === b.retries.max && a.retries.spanHours === b.retries.spanHours;
export const problem = (f: RulesForm) => checkAutomationRules(fromForm(f));

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** What changes, in words, for the confirmation: only the parts that differ. */
export function describeChanges(from: AutomationRules, to: AutomationRules): string[] {
  const out: string[] = [];
  if (from.callWindow.start !== to.callWindow.start || from.callWindow.end !== to.callWindow.end)
    out.push(`Calling hours: ${hmLabel(from.callWindow.start)} to ${hmLabel(from.callWindow.end)}, now ${hmLabel(to.callWindow.start)} to ${hmLabel(to.callWindow.end)}`);
  if (from.firstCallDelayMinutes !== to.firstCallDelayMinutes) out.push(`First call: after ${plural(from.firstCallDelayMinutes, 'minute', 'minutes')}, now after ${plural(to.firstCallDelayMinutes, 'minute', 'minutes')}`);
  if (from.retries.max !== to.retries.max) out.push(`Retries: ${from.retries.max}, now ${to.retries.max}`);
  if (from.retries.spanHours !== to.retries.spanHours) out.push(`Retries spread over: ${plural(from.retries.spanHours, 'hour', 'hours')}, now ${plural(to.retries.spanHours, 'hour', 'hours')}`);
  return out;
}

/** The rules as one plain sentence. */
export function sentence(r: AutomationRules): string {
  const { start, end } = r.callWindow;
  return `The AI calls a new lead ${plural(r.firstCallDelayMinutes, 'minute', 'minutes')} after it arrives, and only between ${hmLabel(start)} and ${hmLabel(end)} India time (outside those hours it waits for the next opening). `
    + `If nobody picks up, it tries up to ${plural(r.retries.max, 'more time', 'more times')} over ${plural(r.retries.spanHours, 'hour', 'hours')}, so ${r.retries.max + 1} calls in all. After the last try, a WhatsApp message goes out anyway.`;
}

export interface PreviewLine { label: string; when: string }
/**
 * A worked example for a lead that arrives at 10:00 am India time, worked out with the same timing code the engine uses.
 * "Day 1" is the day the lead arrives; a call moved past the end of the day to the next opening shows as Day 2.
 */
export function preview(r: AutomationRules, arrival = new Date('2026-01-05T04:30:00Z')): PreviewLine[] {
  const day0 = dayKey.format(arrival);
  const dayNo = (d: Date) => Math.round((Date.parse(dayKey.format(d) + 'T00:00:00Z') - Date.parse(day0 + 'T00:00:00Z')) / 86_400_000) + 1;
  const at = (d: Date) => `Day ${dayNo(d)}, ${clock.format(d).replace(/\s?([AP])M$/i, (_, x) => ' ' + x.toLowerCase() + 'm')}`;
  const first = nextWindowStart(new Date(arrival.getTime() + r.firstCallDelayMinutes * 60_000), r.callWindow);
  const retries = retryTimes(first, r.retries.max, r.retries.spanHours, 'normal', r.callWindow);
  return [
    { label: 'Lead arrives', when: at(arrival) },
    { label: 'First call', when: at(first) },
    ...retries.map((d, i) => ({ label: `Retry ${i + 1}`, when: at(d) })),
  ];
}
