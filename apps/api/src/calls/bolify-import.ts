import { createHash } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import { engineEvent, toE164, type CallOutcome, type EngineEvent } from '@crm/shared';
import { asCaller, asService } from '../db';
import { ApiError, fromDb, ok } from '../http';
import { ingestEvent } from '../engine/results';
import type { IngestResult } from '../engine/types';

/**
 * POST /calls/import: the rows of Bolify's call-log export (Call Logs, then Export CSV), read in the browser and sent in small batches.
 *
 * Each row is matched to a call request the CRM sent (same phone number, call began within an hour after the request) and recorded through
 * the same path as every other call result, so the lead page, AI Calls screen and Home all read it the same way. What the file does not
 * hold stays empty: there is no recording link and no AI score in the export.
 *
 * Safety rules, on purpose:
 *   - A row never says "not answered". The CRM retries unanswered calls, so an old row could place a real call. Completed means answered,
 *     Failed means failed, and neither schedules anything.
 *   - A row that matches no CRM call request is skipped, never guessed.
 *   - The same row imported twice changes nothing (the event id is made from the number and the time).
 *   - Only managers and admins. Names are not sent or read; nothing from a row is logged.
 */
export const MAX_ROWS_PER_REQUEST = 40;

const text = (max: number) => z.string().max(max).optional();
export const rowSchema = z.object({
  phone_number: text(40), created_at: text(40), call_duration_in_sec: text(20), call_sentiment: text(20), status: text(20),
  call_transcribe: text(60_000), meeting_notes: text(20_000), outcome: text(20_000),
});
const bodySchema = z.object({ rows: z.array(z.unknown()).min(1).max(MAX_ROWS_PER_REQUEST) });
export type ImportRow = z.infer<typeof rowSchema>;

export type SkipReason = 'no_phone' | 'bad_time' | 'unknown_status' | 'no_request' | 'invalid';
export const SKIP_TEXT: Record<SkipReason, string> = {
  no_phone: 'No phone number (a web call, for example)',
  bad_time: 'The date and time could not be read',
  unknown_status: 'The call status is not Completed or Failed',
  no_request: 'No call request from the CRM matches this number and time',
  invalid: 'The row could not be read',
};

/** "01:50", "1:02:03" or "110" to seconds. Anything else is 0. */
export function parseDuration(v: string | undefined): number {
  const s = (v ?? '').trim();
  if (/^\d+$/.test(s)) return Math.min(Number(s), 7200);
  const m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return 0;
  return Math.min((Number(m[1] ?? 0) * 3600) + Number(m[2]) * 60 + Number(m[3]), 7200);
}

/** Bolify's own read of the call, turned into the CRM's outcomes. COLD and blank are "unclear" on purpose: nothing was promised. */
export function sentimentOutcome(v: string | undefined): CallOutcome {
  switch ((v ?? '').trim().toLowerCase()) {
    case 'hot': return 'interested_now';
    case 'warm': return 'interested_later';
    case 'negative': return 'not_interested';
    default: return 'unclear';
  }
}

/** Bolify keeps the conversation as JSON turns ({type: "gpt" | "user", text}). The CRM shows plain lines, "AI: ..." and "Student: ...". */
export function readTranscript(raw: string | undefined): string | undefined {
  const s = (raw ?? '').trim();
  if (!s) return undefined;
  let turns: unknown;
  try { turns = JSON.parse(s); } catch { return s.slice(0, 50_000); }
  if (!Array.isArray(turns)) return s.slice(0, 50_000);
  const lines: string[] = [];
  for (const t of turns) {
    const o = t as { type?: unknown; text?: unknown };
    if (typeof o?.text !== 'string' || !o.text.trim()) continue;
    const who = o.type === 'gpt' ? 'AI' : o.type === 'user' ? 'Student' : 'Other';
    lines.push(`${who}: ${o.text.replace(/\s+/g, ' ').trim()}`);
  }
  return lines.length ? lines.join('\n').slice(0, 50_000) : undefined;
}

/** Bolify's own sentiment word, or nothing when the file holds something else. */
export function readSentiment(v: string | undefined): 'hot' | 'warm' | 'cold' | 'negative' | undefined {
  const s = (v ?? '').trim().toLowerCase();
  return s === 'hot' || s === 'warm' || s === 'cold' || s === 'negative' ? s : undefined;
}

/** One block of Bolify's text with its own heading taken off ("Meeting Notes: ..."), line breaks tidied, cut to what a call may hold. */
export function readBlock(t: string | undefined, heading: RegExp): string | undefined {
  const s = (t ?? '').replace(heading, '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  return s ? s.slice(0, 20_000) : undefined;
}

/** Bolify's outcome analysis first, then its meeting notes, with their headings tidied and the whole cut to what a call may hold. */
export function readSummary(outcome: string | undefined, notes: string | undefined): string | undefined {
  const tidy = (t: string | undefined, heading: RegExp) => (t ?? '').replace(heading, '').replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trim();
  const a = tidy(outcome, /^\s*Call Outcome Analysis:?/i);
  const b = tidy(notes, /^\s*Meeting Notes:?/i);
  const out = [a && `Bolify outcome:\n${a}`, b && `Bolify meeting notes:\n${b}`].filter(Boolean).join('\n\n');
  if (!out) return undefined;
  return out.length > 2000 ? out.slice(0, 1997) + '...' : out;
}

export type Converted =
  | { skip: SkipReason }
  | { phone: string; at: Date; eventId: string; status: 'answered' | 'failed'; duration: number; outcome: CallOutcome | undefined; transcript?: string; summary?: string; meetingNotes?: string; outcomeAnalysis?: string; sentiment?: 'hot' | 'warm' | 'cold' | 'negative' };

export function convertRow(raw: unknown): Converted {
  const p = rowSchema.safeParse(raw);
  if (!p.success) return { skip: 'invalid' };
  const r = p.data;
  const phone = toE164(r.phone_number);
  if (!phone) return { skip: 'no_phone' };
  const at = new Date((r.created_at ?? '').trim());
  if (Number.isNaN(at.getTime())) return { skip: 'bad_time' };
  const st = (r.status ?? '').trim().toLowerCase();
  if (st !== 'completed' && st !== 'failed') return { skip: 'unknown_status' };
  const eventId = 'bolify-import-' + createHash('sha1').update(`${phone}|${at.toISOString()}`).digest('hex').slice(0, 32);
  if (st === 'failed') return { phone, at, eventId, status: 'failed', duration: parseDuration(r.call_duration_in_sec), outcome: undefined };
  return {
    phone, at, eventId, status: 'answered', duration: parseDuration(r.call_duration_in_sec), outcome: sentimentOutcome(r.call_sentiment),
    transcript: readTranscript(r.call_transcribe), summary: readSummary(r.outcome, r.meeting_notes),
    meetingNotes: readBlock(r.meeting_notes, /^\s*Meeting Notes:?/i), outcomeAnalysis: readBlock(r.outcome, /^\s*Call Outcome Analysis:?/i), sentiment: readSentiment(r.call_sentiment),
  };
}

type Found = { a_id: string; a_lead_id: string; a_attempt: number; a_status: string; a_outcome: string | null; a_summary: string | null };
export type FindForImport = (phone: string, at: Date) => Promise<Found | undefined>;
const findForImport: FindForImport = (phone, at) => asService((tx) => tx.query<Found>('select * from public.find_call_attempt_for_import($1, $2)', [phone, at.toISOString()])).then((r) => r.rows[0]);

export interface ImportOutcome { imported: number; alreadyImported: number; skipped: { index: number; reason: SkipReason; text: string }[] }

/** The whole batch. Rows go one at a time and in order; a row that cannot be recorded stops the batch with an error so it can be sent again (the rows before it stay recorded and will report "already imported"). */
export async function importRows(rows: unknown[], ingest: (e: EngineEvent) => Promise<IngestResult> = ingestEvent, find: FindForImport = findForImport): Promise<ImportOutcome> {
  const out: ImportOutcome = { imported: 0, alreadyImported: 0, skipped: [] };
  const skip = (index: number, reason: SkipReason) => out.skipped.push({ index, reason, text: SKIP_TEXT[reason] });
  for (const [index, raw] of rows.entries()) {
    const c = convertRow(raw);
    if ('skip' in c) { skip(index, c.skip); continue; }
    const a = await find(c.phone, c.at);
    if (!a) { skip(index, 'no_request'); continue; }
    // A call the AI already reported by itself keeps that outcome: it is better than a guess from the sentiment word.
    const outcome = c.status === 'answered' && a.a_outcome && a.a_summary?.startsWith('Reported by the AI') ? (a.a_outcome as CallOutcome) : c.outcome;
    const ended = new Date(c.at.getTime() + c.duration * 1000);
    const ev = engineEvent.safeParse({
      type: 'call.completed', event_id: c.eventId, lead_id: a.a_lead_id, occurred_at: ended.toISOString(), simulated: false, attempt: a.a_attempt,
      status: c.status, duration_sec: c.duration, ...(outcome ? { outcome } : {}), ...(c.transcript ? { transcript: c.transcript } : {}), ...(c.summary ? { summary: c.summary } : {}),
      ...(c.meetingNotes ? { meeting_notes: c.meetingNotes } : {}), ...(c.outcomeAnalysis ? { outcome_analysis: c.outcomeAnalysis } : {}), ...(c.sentiment ? { sentiment: c.sentiment } : {}),
    });
    if (!ev.success) { skip(index, 'invalid'); continue; }
    const res = await ingest(ev.data);
    if (res === 'duplicate') out.alreadyImported++;
    else if (res === 'applied') out.imported++;
    else skip(index, 'no_request');   // unmatched or ignored (a deleted or merged lead)
  }
  return out;
}

export const callsImport = {
  run: async (c: Context) => {
    const p = bodySchema.safeParse(await c.req.json().catch(() => ({})));
    if (!p.success) throw new ApiError(422, 'INVALID', `Send between 1 and ${MAX_ROWS_PER_REQUEST} rows`, 'rows');
    const who = await asCaller(c.get('caller').claims, async (tx) => (await tx.query<{ role: string | null; biz: string | null; me: string | null }>('select private.my_role() as role, private.my_business_id() as biz, auth.uid() as me')).rows[0]!)
      .catch((e) => { throw fromDb(e, 'check role'); });
    if (who.role !== 'admin' && who.role !== 'manager') throw new ApiError(403, 'FORBIDDEN', 'Only managers and admins can import calls');
    let out: ImportOutcome;
    try { out = await importRows(p.data.rows); } catch { throw new ApiError(500, 'INTERNAL', 'Could not record these calls. Try the same file again: calls already recorded are not repeated.'); }
    if (out.imported > 0 && who.biz) {
      await asService((tx) => tx.query('select public.log_call_import($1, $2, $3)', [who.biz, who.me, out.imported])).catch(() => undefined);
    }
    return ok(c, out);
  },
};
