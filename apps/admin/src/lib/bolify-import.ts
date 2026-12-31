import { parseCsv } from './csv';

/**
 * Reading Bolify's call-log export (Call Logs, then Export CSV) in the browser. Only the columns the CRM uses are kept: names are never read or sent.
 * Nothing is sent until the person confirms.
 */
export const COLUMNS = ['phone_number', 'created_at', 'call_duration_in_sec', 'call_sentiment', 'status', 'call_transcribe', 'meeting_notes', 'outcome'] as const;
export type BolifyColumn = (typeof COLUMNS)[number];
export type BolifyRow = Partial<Record<BolifyColumn, string>>;
export const MAX_FILE_ROWS = 1500;
export const MAX_FILE_BYTES = 8_000_000;
/** What the server takes in one request: at most this many rows, and (to stay under its size limit) about this many characters. */
export const BATCH_ROWS = 40;
export const BATCH_CHARS = 600_000;

export interface ParsedExport { rows: BolifyRow[]; error?: string }

export function readBolifyExport(text: string): ParsedExport {
  const fail = (error: string): ParsedExport => ({ rows: [], error });
  const records = parseCsv(text);
  if (!records.length || records.every((r) => r.every((c) => c.trim() === ''))) return fail('The file is empty.');
  const head = records[0]!.map((h) => h.trim().toLowerCase());
  const at = (c: BolifyColumn) => head.indexOf(c);
  if (at('phone_number') < 0 || at('created_at') < 0 || at('status') < 0) {
    return fail('This does not look like the Bolify Call Logs export. It needs the columns phone_number, created_at and status.');
  }
  const rows: BolifyRow[] = [];
  for (const r of records.slice(1)) {
    if (r.every((c) => c.trim() === '')) continue;
    const o: BolifyRow = {};
    for (const c of COLUMNS) { const i = at(c); const v = i < 0 ? '' : (r[i] ?? '').trim(); if (v) o[c] = v; }
    rows.push(o);
  }
  if (!rows.length) return fail('The file has headings but no calls.');
  if (rows.length > MAX_FILE_ROWS) return fail(`The file has ${rows.length} calls. Export a shorter period (at most ${MAX_FILE_ROWS} at a time).`);
  return { rows };
}

/** Splits the rows into requests. `start` is the position of the batch's first row in the file, so a report can say "row 7". */
export function batches(rows: BolifyRow[]): { start: number; rows: BolifyRow[] }[] {
  const out: { start: number; rows: BolifyRow[] }[] = [];
  let cur: BolifyRow[] = []; let size = 0; let start = 0;
  rows.forEach((r, i) => {
    const n = JSON.stringify(r).length;
    if (cur.length && (cur.length >= BATCH_ROWS || size + n > BATCH_CHARS)) { out.push({ start, rows: cur }); cur = []; size = 0; start = i; }
    cur.push(r); size += n;
  });
  if (cur.length) out.push({ start, rows: cur });
  return out;
}
