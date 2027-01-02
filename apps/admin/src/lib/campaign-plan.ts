import { FLOW_CHANNEL_LABEL, FLOW_STAGES, FLOW_STAGE_HINT, FLOW_STAGE_LABEL, type FlowChannel, type FlowStage } from '@crm/shared/flow';
import type { CampaignRow } from './types';

/** Every state a step can be in for a lead, in the order the bar and the numbers show them. */
export const CAMPAIGN_STATES = ['done', 'waiting', 'held', 'skipped', 'cancelled'] as const;
export type CampaignState = (typeof CAMPAIGN_STATES)[number];
export const CAMPAIGN_STATE_LABEL: Record<CampaignState, string> = { done: 'Done', waiting: 'Waiting', held: 'Held', skipped: 'Skipped', cancelled: 'Cancelled' };
export const CAMPAIGN_STATE_HINT: Record<CampaignState, string> = {
  done: 'Went out (or would have, while sending is simulated)',
  waiting: 'Planned, its day has not come yet',
  held: 'Its day has come but it is waiting, for example for the calling hours',
  skipped: 'Left out, with a reason',
  cancelled: 'Stopped because the lead moved on, asked to stop, or a person took over',
};

export const rowTotal = (r: CampaignRow) => r.waiting + r.held + r.done + r.skipped + r.cancelled;
/** How far along a step is, as a whole percent of the steps planned for it: done plus the ones that will never run. Zero when no lead is on it yet. */
export const rowPercent = (r: CampaignRow) => { const t = rowTotal(r); return t === 0 ? 0 : Math.round((100 * (r.done + r.skipped + r.cancelled)) / t); };
/** A row wants a look when some step was skipped or is held, or when it is no longer on the Timeline but leads still carry it. */
export const needsAttention = (r: CampaignRow) => r.skipped > 0 || r.held > 0 || (!r.onTimeline && rowTotal(r) > 0);

export interface CampaignFilters { stage: FlowStage | 'all'; channel: FlowChannel | 'all'; state: CampaignState | 'attention' | 'empty' | 'all'; q: string }
export const NO_FILTERS: CampaignFilters = { stage: 'all', channel: 'all', state: 'all', q: '' };

export function filterRows(rows: CampaignRow[], f: CampaignFilters): CampaignRow[] {
  const q = f.q.trim().toLowerCase();
  return rows.filter((r) => (f.stage === 'all' || r.stage === f.stage) && (f.channel === 'all' || r.channel === f.channel)
    && (f.state === 'all' ? true : f.state === 'attention' ? needsAttention(r) : f.state === 'empty' ? rowTotal(r) === 0 : r[f.state] > 0)
    && (q === '' || r.label.toLowerCase().includes(q)));
}

export const filtersOn = (f: CampaignFilters) => f.stage !== 'all' || f.channel !== 'all' || f.state !== 'all' || f.q.trim() !== '';

export interface CampaignGroup { stage: FlowStage; title: string; note: string; rows: CampaignRow[] }
/** The rows by stage, in the order of the Timeline, each stage's rows in day order. A stage with no row is left out. */
export function groupByStage(rows: CampaignRow[]): CampaignGroup[] {
  return FLOW_STAGES.map((stage) => ({ stage, title: FLOW_STAGE_LABEL[stage], note: FLOW_STAGE_HINT[stage],
    rows: rows.filter((r) => r.stage === stage).sort((a, b) => a.day - b.day || a.channel.localeCompare(b.channel) || a.label.localeCompare(b.label)) })).filter((g) => g.rows.length);
}

export const stepTitle = (r: CampaignRow) => `${r.day === 0 ? 'Right away' : `Day ${r.day}`} · ${FLOW_CHANNEL_LABEL[r.channel]} · ${r.label}`;

/** Where to fix a step whose message is missing: the Content plan for its channel. A call step has no message to write. */
export const contentHref = (r: CampaignRow): string | null => (r.channel === 'whatsapp' ? '/content/whatsapp' : r.channel === 'email' ? '/content/email' : r.channel === 'rcs' ? '/content/rcs' : null);

/** The one honest sentence about what "done" means right now. */
export function doneNote(totals: { done: number; doneReal: number; doneSimulated: number }): string {
  if (totals.done === 0) return 'Nothing has run yet.';
  if (totals.doneReal === 0) return `Every one of the ${totals.done} steps counted as done was simulated: nothing was really sent or called.`;
  return `${totals.doneReal} of the ${totals.done} steps counted as done went to your own test contacts; the other ${totals.doneSimulated} were simulated.`;
}
