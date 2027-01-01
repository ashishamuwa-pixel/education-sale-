import type { FlowStage } from '@crm/shared/flow';
import type { MessageChannel, MessageLanguage, MessageStatus } from '@crm/shared/messages';
import type { MessageItem } from './types';

export interface MessageFilter { channel: MessageChannel; stage: FlowStage | 'all'; language: MessageLanguage | 'all'; courseId: string | 'all' | 'none'; status: MessageStatus | 'all' }

/** The cards to show: this channel, and whichever stage, language, course and status were chosen. "none" in the course filter means messages for every course. */
export function filterMessages(items: MessageItem[], f: MessageFilter): MessageItem[] {
  return items.filter((m) => m.channel === f.channel && (f.stage === 'all' || m.stage === f.stage) && (f.language === 'all' || m.language === f.language)
    && (f.courseId === 'all' || (f.courseId === 'none' ? m.courseId === null : m.courseId === f.courseId)) && (f.status === 'all' || m.status === f.status));
}

export const countByStatus = (items: MessageItem[]): Record<MessageStatus, number> => {
  const c: Record<MessageStatus, number> = { draft: 0, in_review: 0, approved: 0, retired: 0 };
  for (const m of items) c[m.status]++;
  return c;
};

/** What the editor holds, as the list of parts to send: blank trailing parts are dropped, the others are trimmed. */
export const cleanParts = (parts: string[]) => {
  const t = parts.map((p) => p.trim()); while (t.length > 1 && t[t.length - 1] === '') t.pop(); return t;
};

export const snippet = (m: Pick<MessageItem, 'parts'>, max = 110) => { const s = m.parts.join(' ').replace(/\s+/g, ' ').trim(); return s.length > max ? s.slice(0, max - 1) + '…' : s; };
