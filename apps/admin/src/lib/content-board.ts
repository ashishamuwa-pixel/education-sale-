import { FLOW_STAGES, FLOW_STAGE_HINT, FLOW_STAGE_LABEL, type FlowStage } from '@crm/shared/flow';
import type { MessageChannel, MessageLanguage, MessageStatus } from '@crm/shared/messages';
import type { MessageItem, PlanStep } from './types';

/** A card on the Content plan board is one step of the Timeline on one channel, with the best message written for it (or none: an empty card). */
export type CardState = MessageStatus | 'empty';
export interface BoardCard { key: string; stage: FlowStage; day: number | null; label: string; channel: MessageChannel; message: MessageItem | null; state: CardState }
export interface BoardSection { id: string; title: string; note: string; cards: BoardCard[] }
export type BoardFilter = 'all' | CardState;

export const dayLabel = (day: number) => (day === 0 ? 'Right away' : `Day ${day}`);
const RANK: Record<MessageStatus, number> = { approved: 0, in_review: 1, draft: 2, retired: 3 };

/** The message that belongs to a step: same channel, stage and name, in the language shown. When a course is chosen, a message for that course wins over one for every course;
 *  otherwise the one for every course wins. Of several, the furthest on in review wins, then the most recently edited. Retired messages only show when nothing else exists. */
export function messageFor(items: MessageItem[], step: { stage: FlowStage; channel: MessageChannel; label: string }, language: MessageLanguage, courseId: string | 'all'): MessageItem | null {
  const fits = items.filter((m) => m.channel === step.channel && m.stage === step.stage && m.language === language && m.name.trim().toLowerCase() === step.label.trim().toLowerCase()
    && (courseId === 'all' ? true : m.courseId === null || m.courseId === courseId));
  const pref = (m: MessageItem) => (courseId === 'all' ? (m.courseId === null ? 0 : 1) : (m.courseId === courseId ? 0 : 1));
  return [...fits].sort((a, b) => pref(a) - pref(b) || RANK[a.status] - RANK[b.status] || b.updatedAt.localeCompare(a.updatedAt))[0] ?? null;
}

/** The whole board for one channel: a section for each stage of the Timeline (cards in day order), then the messages that no Timeline step uses. */
export function buildBoard(input: { plan: PlanStep[]; items: MessageItem[]; channel: MessageChannel; language: MessageLanguage; courseId: string | 'all' }): BoardSection[] {
  const { plan, items, channel, language, courseId } = input;
  const used = new Set<string>();
  const sections: BoardSection[] = [];
  for (const stage of FLOW_STAGES) {
    const steps = plan.filter((p) => p.channel === channel && p.stage === stage).sort((a, b) => a.day - b.day || a.label.localeCompare(b.label));
    if (steps.length === 0) continue;
    const cards = steps.map((s): BoardCard => {
      const message = messageFor(items, s, language, courseId);
      if (message) used.add(message.id);
      return { key: `${s.stage}|${s.day}|${s.label.toLowerCase()}`, stage, day: s.day, label: s.label, channel, message, state: message ? message.status : 'empty' };
    });
    sections.push({ id: stage, title: FLOW_STAGE_LABEL[stage], note: FLOW_STAGE_HINT[stage], cards });
  }
  const others = items.filter((m) => m.channel === channel && m.language === language && !used.has(m.id) && (courseId === 'all' || m.courseId === null || m.courseId === courseId)
    && !plan.some((p) => p.channel === channel && p.stage === m.stage && p.label.trim().toLowerCase() === m.name.trim().toLowerCase()));
  if (others.length) sections.push({ id: 'other', title: 'Not on the Timeline', note: 'These messages have no matching step, so they are never sent. Rename one to match a step, or add the step on the Timeline.',
    cards: others.map((m) => ({ key: m.id, stage: m.stage, day: null, label: m.name, channel, message: m, state: m.status })) });
  return sections;
}

export const boardCards = (s: BoardSection[]) => s.flatMap((x) => x.cards);

export function boardCounts(sections: BoardSection[]): { total: number; approved: number; by: Record<BoardFilter, number> } {
  const by: Record<BoardFilter, number> = { all: 0, draft: 0, in_review: 0, approved: 0, retired: 0, empty: 0 };
  for (const c of boardCards(sections)) { by.all++; by[c.state]++; }
  return { total: by.all, approved: by.approved, by };
}

export const BOARD_FILTERS: { key: BoardFilter; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'approved', label: 'Approved' }, { key: 'in_review', label: 'In review' }, { key: 'draft', label: 'Draft' }, { key: 'empty', label: 'Empty' }, { key: 'retired', label: 'Retired' },
];
/** Filters offered: All and Approved always, the others only while some card is in that state (or it is the one chosen). */
export const offeredFilters = (counts: Record<BoardFilter, number>, chosen: BoardFilter) =>
  BOARD_FILTERS.filter((f) => f.key === 'all' || f.key === 'approved' || f.key === chosen || counts[f.key] > 0);

export const inFilter = (c: BoardCard, f: BoardFilter) => f === 'all' || c.state === f;

/** The Timeline steps of a channel that have no message at all yet, one entry for each stage and name (two days with the same name share one message). */
export function emptySteps(sections: BoardSection[]): { stage: FlowStage; label: string }[] {
  const seen = new Set<string>(); const out: { stage: FlowStage; label: string }[] = [];
  for (const c of boardCards(sections)) { const k = `${c.stage}|${c.label.toLowerCase()}`; if (c.state === 'empty' && c.day !== null && !seen.has(k)) { seen.add(k); out.push({ stage: c.stage, label: c.label }); } }
  return out;
}
