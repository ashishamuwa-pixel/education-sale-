import { STAGES, TEMPERATURES, stageLabel, type StageId } from '@crm/shared';
import type { Tx } from '../db';

/**
 * What Tara may see. Everything here is read AS THE PERSON WHO ASKS (so a counsellor sees only what they could open themselves) and is cut down to totals and first names.
 * Never included: phone numbers, email addresses, last names, messages, replies, notes, transcripts, and who owns a lead (so nothing can be turned into a ranking of people).
 */
export interface LeadLine {
  id: string; firstName: string; stage: StageId; temperature: string | null; course: string | null; mine: boolean; unassigned: boolean;
  lastActivity: string | null; callAttempts: number; lastCall: string | null; doNotContact: boolean; sample: boolean;
}
export interface LiveData {
  today: string; asker: { role: string };
  totals: { leads: number; byStage: Record<string, number>; byTemperature: Record<string, number>; unassigned: number; doNotContact: number; emailUnsubscribed: number };
  todos: { open: number; overdue: number };
  leads: LeadLine[]; leadsShown: number;
}

export const LEADS_SHOWN = 60;

/** A first name that is safe to show: letters, marks, spaces, dots, hyphens and apostrophes, at most 24 characters. Other people write these, so nothing else is passed on. */
export function firstName(full: string | null | undefined): string {
  const first = String(full ?? '').trim().split(/\s+/)[0] ?? '';
  const clean = first.replace(/[^\p{L}\p{M}.'-]/gu, '').slice(0, 24);
  return clean || 'Lead';
}

/** Takes e-mail addresses and phone-like numbers (ten digits or more) out of a text. */
export function hide(s: unknown): string {
  return String(s ?? '').replace(/[^\s@<>"']+@[^\s@<>"']+\.[a-z]{2,}/gi, '(email hidden)').replace(/\+?\d(?:[\s().-]{0,2}\d){9,14}/g, '(phone hidden)');
}
const LEAD_LINK = /#lead-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** The same for Tara's own answer, leaving the lead links alone (a lead's id can contain a long run of digits). */
export function hideKeepingLinks(text: string): string {
  const kept: string[] = [];
  const masked = text.replace(LEAD_LINK, (m) => { kept.push(m); return `\u0000${kept.length - 1}\u0000`; });
  return hide(masked).replace(/\u0000(\d+)\u0000/g, (_, i: string) => kept[Number(i)] ?? '');
}

const SHOWN = `ll.id, ll.customer_name, ll.stage, ll.temperature, ll.owner_id, ll.last_activity_at, ll.call_attempts, ll.last_call_outcome, ll.opted_out_at, ll.is_sample, ll.email_opted_out_at, c.name as course_name`;
const FROM = `from public.lead_list ll left join public.courses c on c.id = ll.course_id`;
export const shapeLine = (r: any, userId: string): LeadLine => ({
  id: r.id, firstName: firstName(r.customer_name), stage: r.stage, temperature: r.temperature ?? null, course: r.course_name ?? null,
  mine: r.owner_id === userId, unassigned: r.owner_id === null, lastActivity: r.last_activity_at ? new Date(r.last_activity_at).toISOString().slice(0, 10) : null,
  callAttempts: r.call_attempts ?? 0, lastCall: r.last_call_outcome ?? null, doNotContact: r.opted_out_at !== null && r.opted_out_at !== undefined, sample: !!r.is_sample,
});

export async function liveData(tx: Tx, userId: string): Promise<LiveData> {
  const [stages, temps, misc, todos, rows, role] = await Promise.all([
    tx.query<{ stage: string; n: number }>(`select stage, count(*)::int as n from public.lead_list group by stage`),
    tx.query<{ t: string; n: number }>(`select coalesce(temperature, 'not scored') as t, count(*)::int as n from public.lead_list group by 1`),
    tx.query<{ total: number; un: number; dnc: number; unsub: number }>(`select count(*)::int as total, (count(*) filter (where owner_id is null))::int as un,
      (count(*) filter (where opted_out_at is not null))::int as dnc, (count(*) filter (where email_opted_out_at is not null))::int as unsub from public.lead_list`),
    tx.query<{ open: number; overdue: number }>(`select (count(*) filter (where status = 'open'))::int as open, (count(*) filter (where status = 'open' and due_at < now()))::int as overdue from public.lead_todos`),
    tx.query(`select ${SHOWN} ${FROM} order by ll.last_activity_at desc nulls last, ll.id limit ${LEADS_SHOWN}`),
    tx.query<{ r: string | null }>(`select private.my_role() as r`),
  ]);
  const byStage = Object.fromEntries(STAGES.map((s) => [s.label, stages.rows.find((x) => x.stage === s.id)?.n ?? 0]));
  const byTemperature = Object.fromEntries([...TEMPERATURES, 'not scored'].map((t) => [t, temps.rows.find((x) => x.t === t)?.n ?? 0]));
  const m = misc.rows[0] ?? { total: 0, un: 0, dnc: 0, unsub: 0 };
  return {
    today: new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10), asker: { role: role.rows[0]?.r ?? 'unknown' },
    totals: { leads: m.total, byStage, byTemperature, unassigned: m.un, doNotContact: m.dnc, emailUnsubscribed: m.unsub },
    todos: { open: todos.rows[0]?.open ?? 0, overdue: todos.rows[0]?.overdue ?? 0 },
    leads: rows.rows.map((r) => shapeLine(r, userId)), leadsShown: rows.rows.length,
  };
}

/** The lead a suggestion is about, as the asker may see it (null when it is not theirs to see, or does not exist). */
export async function oneLead(tx: Tx, id: string, userId: string): Promise<LeadLine | null> {
  const r = await tx.query(`select ${SHOWN} ${FROM} where ll.id = $1`, [id]);
  return r.rows[0] ? shapeLine(r.rows[0], userId) : null;
}

/** Ready-made lists (no AI): up to 10 leads that fit, and how many there are in all. */
export async function listWhere(tx: Tx, userId: string, where: string): Promise<{ total: number; leads: LeadLine[] }> {
  const [n, rows] = await Promise.all([
    tx.query<{ n: number }>(`select count(*)::int as n from public.lead_list ll where ${where}`),
    tx.query(`select ${SHOWN} ${FROM} where ${where} order by ll.last_activity_at desc nulls last, ll.id limit 10`),
  ]);
  return { total: n.rows[0]?.n ?? 0, leads: rows.rows.map((r) => shapeLine(r, userId)) };
}

export const stageName = (s: string) => (STAGES.some((x) => x.id === s) ? stageLabel(s as StageId) : s);
