import { FLOW_CHANNEL_LABEL, type FlowChannel } from '@crm/shared/flow';
import { LANGUAGES, SOURCES } from '@crm/shared/domain';
import { parseCsv } from './csv';
import { fmtDateTime } from './format';

/** Campaigns (simulated): the words and rules the screens share. Nothing here sends anything. */
export type CampaignChannel = 'whatsapp' | 'email' | 'rcs';
export const CAMPAIGN_CHANNELS: { id: CampaignChannel; label: string }[] = [
  { id: 'whatsapp', label: FLOW_CHANNEL_LABEL.whatsapp }, { id: 'email', label: FLOW_CHANNEL_LABEL.email }, { id: 'rcs', label: FLOW_CHANNEL_LABEL.rcs },
];
export const channelLabel = (c: string) => FLOW_CHANNEL_LABEL[c as FlowChannel] ?? c;

export type CampaignStatus = 'draft' | 'scheduled' | 'running' | 'paused' | 'done' | 'cancelled';
export const STATUS_LABEL: Record<CampaignStatus, string> = { draft: 'Draft', scheduled: 'Scheduled', running: 'Running', paused: 'Paused', done: 'Done', cancelled: 'Cancelled' };
export const STATUS_STYLE: Record<CampaignStatus, string> = {
  draft: 'bg-sunken text-muted', scheduled: 'bg-cool-soft text-cool', running: 'bg-brand-soft text-brand', paused: 'bg-warm-soft text-warm', done: 'bg-good-soft text-good', cancelled: 'bg-sunken text-faint',
};
export const STATUS_HINT: Record<CampaignStatus, string> = {
  draft: 'Saved, not started. An admin starts it.', scheduled: 'Started, waiting for its start time.', running: 'Writing down its messages at its pace, inside the calling hours.',
  paused: 'Stopped for now. Nothing goes until it is resumed.', done: 'Every lead has been handled.', cancelled: 'Stopped for good. The leads that were waiting were not messaged.',
};

export const LEAD_STATUS_LABEL: Record<string, string> = { waiting: 'Waiting', done: 'Simulated', left_out: 'Left out', cancelled: 'Dropped' };
export const LEAD_STATUS_STYLE: Record<string, string> = { waiting: 'bg-brand-soft text-brand', done: 'bg-good-soft text-good', left_out: 'bg-sunken text-muted', cancelled: 'bg-warm-soft text-warm' };

/** The stages a campaign may go to: a lead who is booked, admitted or lost is never messaged by one. */
export const AUDIENCE_STAGES: { id: string; label: string }[] = [
  { id: 'new_lead', label: 'New lead' }, { id: 'ai_calling', label: 'AI calling' }, { id: 'qualified', label: 'Qualified' }, { id: 'nurture', label: 'Nurture' },
];
export const AUDIENCE_SOURCES: { id: string; label: string }[] = [...SOURCES.map((s) => ({ id: s.id as string, label: s.label as string })), { id: 'manual', label: 'Added by hand' }];
export const AUDIENCE_LANGUAGES = LANGUAGES.map((l) => ({ id: l.id as string, label: l.label as string }));
export const MAX_AUDIENCE = 5000;
export const PACE = { min: 1, max: 1000, default: 50 };

export interface AudienceForm {
  stages: string[]; courses: string[]; languages: string[]; sources: string[]; from: string; to: string;
}
/** What a new campaign starts with: every allowed stage, the message's own language, every course and source, any date. */
export const startingAudience = (language: string): AudienceForm => ({ stages: AUDIENCE_STAGES.map((s) => s.id), courses: [], languages: [language], sources: [], from: '', to: '' });

/** The filters the server takes. A list left empty means "any" (except stages and languages, which are always sent). */
export function audienceFilters(a: AudienceForm): Record<string, unknown> {
  return {
    stages: a.stages, languages: a.languages,
    ...(a.courses.length ? { courses: a.courses } : {}), ...(a.sources.length ? { sources: a.sources } : {}),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(a.from) ? { createdFrom: a.from } : {}), ...(/^\d{4}-\d{2}-\d{2}$/.test(a.to) ? { createdTo: a.to } : {}),
  };
}
/** Why the audience boxes cannot be used yet (null: fine). */
export function audienceProblem(a: AudienceForm): string | null {
  if (a.stages.length === 0) return 'Choose at least one stage';
  if (a.languages.length === 0) return 'Choose at least one language';
  if (a.from && a.to && a.from > a.to) return 'The first date must not be after the last date';
  return null;
}

export interface ParsedList { values: string[]; ignored: number; tooMany: boolean }
/**
 * Phone numbers and email addresses out of pasted text or a CSV: one per line, or separated by commas, semicolons or tabs. A cell is kept when it holds an
 * "@" or at least seven digits, so a header row and a name column are ignored. Repeats are dropped. Nothing is sent anywhere from here.
 */
export function parseAudienceList(text: string): ParsedList {
  const cells = parseCsv(text.replace(/[;\t]/g, ',')).flat().map((c) => c.trim()).filter(Boolean);
  const seen = new Set<string>(); const values: string[] = []; let ignored = 0;
  for (const c of cells) {
    if (!(c.includes('@') || (c.match(/\d/g)?.length ?? 0) >= 7) || c.length > 120) { ignored += 1; continue; }
    const key = c.toLowerCase(); if (seen.has(key)) continue;
    seen.add(key); values.push(c);
  }
  return { values: values.slice(0, MAX_AUDIENCE), ignored, tooMany: values.length > MAX_AUDIENCE };
}

/** The audience in a sentence, from what the server kept (the filters it stored, or the numbers of an upload). */
export function describeAudience(kind: string, audience: Record<string, unknown>, courseName: (id: string) => string | undefined = () => undefined): string {
  if (kind === 'upload') {
    const n = Number(audience.entries ?? 0), u = Number(audience.unmatched ?? 0);
    return `An uploaded list of ${n.toLocaleString('en-IN')} ${n === 1 ? 'entry' : 'entries'}${u > 0 ? `, ${u.toLocaleString('en-IN')} matched no lead` : ''}`;
  }
  const list = (k: string) => (Array.isArray(audience[k]) ? (audience[k] as string[]) : []);
  const parts: string[] = [];
  const st = list('stages').map((s) => AUDIENCE_STAGES.find((x) => x.id === s)?.label ?? s); if (st.length) parts.push(st.join(', '));
  const lg = list('languages').map((s) => AUDIENCE_LANGUAGES.find((x) => x.id === s)?.label ?? s); if (lg.length) parts.push(lg.join(', '));
  const co = list('courses').map((s) => courseName(s) ?? 'a course'); parts.push(co.length ? co.join(', ') : 'any course');
  const so = list('sources').map((s) => AUDIENCE_SOURCES.find((x) => x.id === s)?.label ?? s); if (so.length) parts.push('from ' + so.join(', '));
  const from = typeof audience.createdFrom === 'string' ? audience.createdFrom : '', to = typeof audience.createdTo === 'string' ? audience.createdTo : '';
  if (from || to) parts.push(from && to ? `came in ${from} to ${to}` : from ? `came in from ${from}` : `came in up to ${to}`);
  return 'Leads: ' + parts.join(' · ');
}

export interface CampaignItem {
  id: string; name: string; channel: CampaignChannel; status: CampaignStatus; pausedReason: string | null; pacePerHour: number;
  startAt: string | null; startedAt: string | null; finishedAt: string | null; createdAt: string; lastSentAt: string | null;
  audienceKind: 'filters' | 'upload'; audience: Record<string, unknown>; isSample: boolean;
  message: { id: string; name: string | null; status: string | null; language: string | null; changed: boolean };
  counts: { waiting: number; done: number; leftOut: number; cancelled: number; total: number };
}
export interface CampaignList { items: CampaignItem[]; canCreate: boolean; canStart: boolean; scope: 'own' | 'all'; limits: { audience: number; pacePerHour: { min: number; max: number; default: number } } }
export interface CampaignDetail extends CampaignItem { courseNames?: Record<string, string>; reasons: { status: 'left_out' | 'cancelled'; note: string; count: number }[]; canStart: boolean; canManage: boolean }
export interface CampaignLead { leadId: string; name: string; phone: string; phoneMasked: boolean; status: 'waiting' | 'done' | 'left_out' | 'cancelled'; note: string | null; doneAt: string | null }
export interface AudiencePreview {
  total: number; willSend: number; leftOut: { reason: string; count: number }[]; upload: { entries: number; unmatched: number } | null;
  message: { id: string; name: string; language: string; version: number; courseId: string | null };
}

/** The share of a campaign that is finished (simulated, left out or dropped), as a whole percent of the leads it holds. */
export const percentHandled = (c: CampaignItem['counts']) => (c.total === 0 ? 0 : Math.round((100 * (c.done + c.cancelled + c.leftOut)) / c.total));

/** One line for the list: where a campaign is in its life. */
export function statusLine(c: CampaignItem): string {
  if (c.status === 'scheduled' && c.startAt) return `Starts ${fmtDateTime(c.startAt)}`;
  if (c.status === 'running') return c.lastSentAt ? `Last message ${fmtDateTime(c.lastSentAt)}` : 'Started, nothing written down yet';
  if (c.status === 'paused') return c.pausedReason ?? 'Paused';
  if (c.status === 'done' && c.finishedAt) return `Finished ${fmtDateTime(c.finishedAt)}`;
  if (c.status === 'cancelled' && c.finishedAt) return `Cancelled ${fmtDateTime(c.finishedAt)}`;
  return STATUS_HINT[c.status];
}
