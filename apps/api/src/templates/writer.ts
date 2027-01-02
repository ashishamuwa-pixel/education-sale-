import { MESSAGE_LANGUAGE_LABEL, MESSAGE_LIMITS, checkMessage, type MessageChannel, type MessageLanguage } from '@crm/shared';
import type { FlowStage } from '@crm/shared';
import { FLOW_STAGE_HINT, FLOW_STAGE_LABEL } from '@crm/shared';

/**
 * AI writing help for the message library. It writes a DRAFT from a short brief typed by a manager or admin; nothing is saved or sent by it, and a person still
 * has to review and approve the words. It is switched on only when ANTHROPIC_API_KEY is set on the server, and it is sent nothing about any lead: only the brief,
 * the stage, the language and the course's name. The key is read from the environment and is never logged.
 */
export interface WriteRequest { channel: MessageChannel; stage: FlowStage; name: string; language: MessageLanguage; courseName: string | null; brief: string }
export interface Draft { subject: string | null; parts: string[] }
export interface MessageWriter { write(r: WriteRequest): Promise<Draft> }
export class WriterError extends Error { constructor(message: string, public kind: 'unusable' | 'unavailable') { super(message); } }

const SYSTEM = (r: WriteRequest) => [
  'You write short messages for a commerce coaching institute in India. Reply with JSON only, no other text.',
  `Write in ${MESSAGE_LANGUAGE_LABEL[r.language]}. The message is a ${r.channel === 'email' ? 'email' : r.channel === 'rcs' ? 'RCS message (a rich text message with an optional picture and tap buttons)' : 'WhatsApp message'} for a lead who is at the stage "${FLOW_STAGE_LABEL[r.stage]}" (${FLOW_STAGE_HINT[r.stage]}).`,
  'The only placeholders you may use are {first_name} and {course}. Do not invent any other.',
  'Never write a fee, price, discount, offer, scholarship, date, time, batch timing, seat count, result, ranking or guarantee. The institute writes those itself. Do not promise anything.',
  'Be warm, respectful and short. No pressure, no capital-letter shouting, no emoji overload.',
  r.channel === 'email'
    ? 'Return {"subject": string up to 80 characters, "parts": [one body string up to 1200 characters]}. Do not add an unsubscribe line; it is added automatically.'
    : r.channel === 'rcs'
      ? 'Return {"subject": null, "parts": [one body string up to 600 characters]}. Do not write buttons.'
      : 'Return {"subject": null, "parts": [1 to 3 strings]}. Each part is one line (no line breaks) of at most 300 characters.',
].join('\n');

/** Pulls the JSON object out of the reply and keeps only the fields a message has. */
export function readDraft(text: string): Draft | null {
  const start = text.indexOf('{'); const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const j = JSON.parse(text.slice(start, end + 1)) as { subject?: unknown; parts?: unknown };
    if (!Array.isArray(j.parts) || !j.parts.every((p) => typeof p === 'string')) return null;
    return { subject: typeof j.subject === 'string' ? j.subject : null, parts: (j.parts as string[]).map((p) => p.trim()) };
  } catch { return null; }
}

class AnthropicWriter implements MessageWriter {
  constructor(private key: string, private model: string, private doFetch: typeof fetch = fetch) {}
  async write(r: WriteRequest): Promise<Draft> {
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 25_000);
    let res: Response;
    try {
      res = await this.doFetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctl.signal,
        headers: { 'x-api-key': this.key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: this.model, max_tokens: 900, system: SYSTEM(r),
          messages: [{ role: 'user', content: `Course: ${r.courseName ?? 'any course'}\nWhat this message is for: ${r.name}\nNotes from the team: ${r.brief}` }] }),
      });
    } catch { throw new WriterError('The writing helper could not be reached. Try again in a moment', 'unavailable'); }
    finally { clearTimeout(timer); }
    if (!res.ok) throw new WriterError('The writing helper is not available right now', 'unavailable');   // no body is logged or passed on
    const body = await res.json().catch(() => null) as { content?: { type: string; text?: string }[] } | null;
    const text = body?.content?.filter((c) => c.type === 'text').map((c) => c.text ?? '').join('') ?? '';
    const d = readDraft(text);
    if (!d) throw new WriterError('The writing helper gave something that cannot be used. Try again', 'unusable');
    return d;
  }
}

let override: MessageWriter | null | undefined;
/** Tests hand in their own writer (or null for "not switched on"); pass undefined to go back to the real one. */
export const setWriterForTests = (w: MessageWriter | null | undefined) => { override = w; };
export function getWriter(): MessageWriter | null {
  if (override !== undefined) return override;
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  if (!key) return null;
  return new AnthropicWriter(key, process.env.MESSAGE_WRITER_MODEL?.trim() || 'claude-sonnet-5-6');
}
export const writerAvailable = () => getWriter() !== null;
export { AnthropicWriter };

/** The draft as the library would accept it, or why not. The helper is asked for short text, but its answer is checked like anything typed by a person. */
export function usable(r: WriteRequest, d: Draft) {
  const parts = r.channel === 'email' || r.channel === 'rcs' ? d.parts.slice(0, 1) : d.parts.slice(0, MESSAGE_LIMITS.whatsappParts);
  const draft = { channel: r.channel, stage: r.stage, name: r.name, language: r.language, courseId: null, subject: r.channel === 'email' ? (d.subject ?? '') : null, parts };
  return checkMessage(draft) ? null : { subject: draft.subject, parts };
}
