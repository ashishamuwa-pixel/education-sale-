import { FLOW_STAGES, type FlowStage } from './flow';

/**
 * The message library: the words that the timeline's WhatsApp and email steps will use (from step 3 on; in step 2 nothing is sent).
 * The database (public.save_message_template and public.set_message_status) is the real check; this is the same check written once for the API and
 * the screen, so a mistake is explained before anything is saved. A test keeps the two in step.
 */
export const MESSAGE_CHANNELS = ['whatsapp', 'email', 'rcs'] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];
export const MESSAGE_LANGUAGES = ['en', 'hi', 'mr'] as const;
export type MessageLanguage = (typeof MESSAGE_LANGUAGES)[number];
export const MESSAGE_LANGUAGE_LABEL: Record<MessageLanguage, string> = { en: 'English', hi: 'Hindi', mr: 'Marathi' };
export const MESSAGE_STATUSES = ['draft', 'in_review', 'approved', 'retired'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];
export const MESSAGE_STATUS_LABEL: Record<MessageStatus, string> = { draft: 'Draft', in_review: 'In review', approved: 'Approved', retired: 'Retired' };
export const MESSAGE_STATUS_HELP: Record<MessageStatus, string> = {
  draft: 'Still being written. It will not be used.',
  in_review: 'Waiting for someone to approve it. It will not be used yet.',
  approved: 'Checked and ready. Only approved messages are ever used.',
  retired: 'Kept for the record, never used again unless you bring it back as a draft.',
};
/** The only words that change from lead to lead. There is deliberately no fee, date or offer placeholder: those are written by a person. */
export const PLACEHOLDERS = ['first_name', 'course'] as const;
export const MESSAGE_LIMITS = { nameMax: 40, whatsappParts: 3, partMax: 500, subjectMax: 120, bodyMax: 4000, rcsBodyMax: 1000, rcsButtons: 3, rcsButtonMax: 25 } as const;
export const CHANNEL_LABEL: Record<MessageChannel, string> = { whatsapp: 'WhatsApp', email: 'Email', rcs: 'RCS' };

export interface MessageDraft { channel: MessageChannel; stage: FlowStage; name: string; language: MessageLanguage; courseId: string | null; subject: string | null; parts: string[] }

const BRACES = /\{[^{}]*\}/g;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

/** The first thing wrong with a message, in plain words, with the field it belongs to; null when it is fine. */
export function checkMessage(m: Partial<MessageDraft> | null | undefined): { field: string; message: string } | null {
  if (!m || typeof m !== 'object') return { field: 'message', message: 'Send the message as an object' };
  if (!MESSAGE_CHANNELS.includes(m.channel as MessageChannel)) return { field: 'channel', message: 'Choose WhatsApp, email or RCS' };
  if (!FLOW_STAGES.includes(m.stage as FlowStage)) return { field: 'stage', message: 'Choose one of the four stages' };
  const name = typeof m.name === 'string' ? m.name.trim() : '';
  if (name.length < 1 || name.length > MESSAGE_LIMITS.nameMax || CONTROL.test(name) || /[\r\n\t]/.test(name)) return { field: 'name', message: `Give it a name of 1 to ${MESSAGE_LIMITS.nameMax} characters, like Follow-up` };
  if (!MESSAGE_LANGUAGES.includes(m.language as MessageLanguage)) return { field: 'language', message: 'Choose English, Hindi or Marathi' };
  if (m.courseId != null && (typeof m.courseId !== 'string' || m.courseId === '')) return { field: 'courseId', message: 'Choose a course from the list, or all courses' };
  if (!Array.isArray(m.parts) || m.parts.some((p) => typeof p !== 'string')) return { field: 'parts', message: 'Send the words as a list of texts' };
  const email = m.channel === 'email'; const rcs = m.channel === 'rcs';
  if (email) {
    const subject = typeof m.subject === 'string' ? m.subject.trim() : '';
    if (subject.length < 1 || subject.length > MESSAGE_LIMITS.subjectMax || /[\r\n\t]/.test(subject) || CONTROL.test(subject)) return { field: 'subject', message: `An email needs a subject of 1 to ${MESSAGE_LIMITS.subjectMax} characters on one line` };
    const bad = words(subject, 'subject'); if (bad) return bad;
    if (m.parts.length !== 1) return { field: 'parts', message: 'An email has one body' };
  } else if (rcs) {
    if (m.subject != null && m.subject !== '') return { field: 'subject', message: 'An RCS message has no subject' };
    if (m.parts.length !== 1) return { field: 'parts', message: 'An RCS message has one body' };
  } else {
    if (m.subject != null && m.subject !== '') return { field: 'subject', message: 'A WhatsApp message has no subject' };
    if (m.parts.length < 1 || m.parts.length > MESSAGE_LIMITS.whatsappParts) return { field: 'parts', message: `A WhatsApp message has 1 to ${MESSAGE_LIMITS.whatsappParts} parts` };
  }
  const limit = email ? MESSAGE_LIMITS.bodyMax : rcs ? MESSAGE_LIMITS.rcsBodyMax : MESSAGE_LIMITS.partMax;
  for (let i = 0; i < m.parts.length; i++) {
    const p = m.parts[i]!.trim(); const f = `parts.${i}`;
    if (p.length < 1) return { field: f, message: email ? 'The email body is empty' : rcs ? 'The RCS message is empty' : `Part ${i + 1} is empty` };
    if (p.length > limit) return { field: f, message: email || rcs ? `The body can be at most ${limit} characters` : `Part ${i + 1} can be at most ${limit} characters` };
    if (CONTROL.test(p)) return { field: f, message: 'Remove the hidden characters' };
    if (!email && !rcs && /[\r\n\t]/.test(p)) return { field: f, message: `Part ${i + 1} must be one line: WhatsApp does not allow line breaks inside a part` };
    const bad = words(p, f); if (bad) return bad;
  }
  return null;
}

/** The tap-reply buttons of an RCS message: up to three short labels, each different, plain words only. Null when fine. */
export function checkButtons(buttons: unknown): { field: string; message: string } | null {
  if (!Array.isArray(buttons) || buttons.some((b) => typeof b !== 'string')) return { field: 'buttons', message: 'Send the buttons as a list of texts' };
  if (buttons.length > MESSAGE_LIMITS.rcsButtons) return { field: 'buttons', message: `An RCS message has at most ${MESSAGE_LIMITS.rcsButtons} buttons` };
  const seen = new Set<string>();
  for (let i = 0; i < buttons.length; i++) {
    const b = (buttons[i] as string).trim(); const f = `buttons.${i}`;
    if (b.length < 1) return { field: f, message: `Button ${i + 1} is empty` };
    if (b.length > MESSAGE_LIMITS.rcsButtonMax) return { field: f, message: `Button ${i + 1} can be at most ${MESSAGE_LIMITS.rcsButtonMax} characters` };
    if (CONTROL.test(b) || /[\r\n\t]/.test(b)) return { field: f, message: `Button ${i + 1} must be one line of plain words` };
    if (/[{}]/.test(b)) return { field: f, message: 'A button is plain words: it cannot hold {curly brackets}' };
    if (/https?:\/\//i.test(b)) return { field: f, message: 'A tap-reply button is words only, not a link' };
    const key = b.toLowerCase();
    if (seen.has(key)) return { field: f, message: `Two buttons say the same thing: ${b}` };
    seen.add(key);
  }
  return null;
}

function words(text: string, field: string): { field: string; message: string } | null {
  const stripped = text.replace(BRACES, (b) => ((PLACEHOLDERS as readonly string[]).includes(b.slice(1, -1)) ? '' : b));
  const stray = stripped.match(BRACES)?.[0];
  if (stray) return { field, message: `${stray} is not one of the words that can change. Use ${PLACEHOLDERS.map((p) => `{${p}}`).join(' or ')}` };
  if (/[{}]/.test(stripped)) return { field, message: 'A curly bracket is left open. Each { needs a } after it' };
  if (/http:\/\//i.test(text)) return { field, message: 'Use https links only' };
  return null;
}

/** Things to double-check, never a reason to refuse: a figure, a rupee sign, a promise. The institute confirms these; the CRM never makes them up. */
export function messageWarnings(m: Pick<MessageDraft, 'subject' | 'parts'>): string[] {
  const text = [m.subject ?? '', ...m.parts].join(' ').replace(BRACES, '');
  const out: string[] = [];
  if (/[₹]|\brs\.?\s*\d|\binr\b|\bfees?\b|\bdiscount\b|\boffer\b|\bscholarship\b|\bfree\b/i.test(text)) out.push('It mentions money, a fee or an offer. Only write what the institute has confirmed.');
  if (/\b(19|20)\d{2}\b|\b\d{1,2}\s?(st|nd|rd|th)?\s?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\bbatch\b.*\b(starts?|begins?)\b/i.test(text)) out.push('It mentions a date. Only write dates the institute has confirmed.');
  if (/\bguarantee[sd]?\b|\b100\s?%|\bassured\b|\bsure (selection|success)\b/i.test(text)) out.push('It sounds like a guarantee. Do not promise results.');
  if (/\d{10}/.test(text.replace(/\s/g, ''))) out.push('It contains a long number that may be a phone number.');
  return out;
}

/** The message as one lead would read it. Used for the preview; the real send (later steps) fills the same two words. */
export function renderMessage(text: string, v: { firstName: string; course: string }): string {
  return text.replace(/\{(first_name|course)\}/g, (_, k: string) => (k === 'first_name' ? v.firstName : v.course));
}

export type MessageRole = 'admin' | 'manager' | 'counsellor';
const MOVES: Record<MessageStatus, MessageStatus[]> = { draft: ['in_review', 'retired'], in_review: ['approved', 'draft'], approved: ['retired'], retired: ['draft'] };
/** Whether this person may move a message from one status to another, and why not if they may not. `wroteLast` is true when they made the latest edit. */
export function checkMove(from: MessageStatus, to: MessageStatus, role: MessageRole, wroteLast: boolean): string | null {
  if (role === 'counsellor') return 'Only a manager or an admin can change a message';
  if (!MOVES[from]?.includes(to)) return `A ${MESSAGE_STATUS_LABEL[from].toLowerCase()} message cannot become ${MESSAGE_STATUS_LABEL[to].toLowerCase()}`;
  if (to === 'approved' && wroteLast && role !== 'admin') return 'Someone else must approve a message you wrote';
  return null;
}
/** The moves offered on screen for a status (the same table the database uses). */
export const movesFrom = (s: MessageStatus): MessageStatus[] => MOVES[s] ?? [];
