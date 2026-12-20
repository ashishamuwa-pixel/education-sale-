/** Reading a CSV file in the browser for the Lead sources import. Nothing is sent until the person confirms. */
export const MAX_ROWS = 2000;
export const MAX_BYTES = 1_000_000;

export const FIELDS = ['name', 'phone', 'email', 'course', 'language', 'message'] as const;
export type ImportField = (typeof FIELDS)[number];

/** What a column heading may be called, after lower-casing and dropping spaces, dashes and underscores. */
const HEADINGS: Record<string, ImportField> = {
  name: 'name', fullname: 'name', studentname: 'name', customername: 'name', leadname: 'name',
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', mobilenumber: 'phone', whatsapp: 'phone', whatsappnumber: 'phone', contact: 'phone', contactnumber: 'phone',
  email: 'email', emailid: 'email', emailaddress: 'email',
  course: 'course', courseinterested: 'course', courseinterest: 'course', interestedcourse: 'course',
  language: 'language', preferredlanguage: 'language',
  message: 'message', notes: 'message', note: 'message', remarks: 'message', comment: 'message', comments: 'message',
};
const norm = (h: string) => h.toLowerCase().replace(/[\s_-]+/g, '');

/** Splits CSV text into records of cells: quoted cells may hold commas, quotes ("") and line breaks. Handles a leading BOM and comma, semicolon or tab separators. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r\n|\n|\r/, 1)[0] ?? '';
  const count = (ch: string) => { let n = 0, q = false; for (const c of firstLine) { if (c === '"') q = !q; else if (c === ch && !q) n++; } return n; };
  const sep = [',', ';', '\t'].map((s) => [s, count(s)] as const).sort((a, b) => b[1] - a[1])[0]![0];
  const out: string[][] = []; let row: string[] = []; let cell = ''; let quoted = false; let any = false;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => { endCell(); out.push(row); row = []; any = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
    } else if (c === '"' && cell === '') { quoted = true; any = true; }
    else if (c === sep) { endCell(); any = true; }
    else if (c === '\r' || c === '\n') { if (c === '\r' && text[i + 1] === '\n') i++; endRow(); }
    else { cell += c; any = true; }
  }
  if (any || cell !== '' || row.length) endRow();
  return out;
}

export interface ParsedImport {
  /** The rows to send, with only the known fields and no empty values. */
  rows: Record<string, string>[];
  /** For each row above, its number among the file's data rows (the first row under the heading is 1), so a report can point at the right row. */
  fileRow: number[];
  /** Column headings that were not recognised and will be left out. */
  ignored: string[];
  /** Which known fields were found. */
  found: ImportField[];
  error?: string;
}

export function readImport(text: string): ParsedImport {
  const fail = (error: string): ParsedImport => ({ rows: [], fileRow: [], ignored: [], found: [], error });
  const records = parseCsv(text);
  if (!records.length || records.every((r) => r.every((c) => c.trim() === ''))) return fail('The file is empty.');
  const head = records[0]!;
  const col: (ImportField | null)[] = []; const seen = new Set<ImportField>(); const ignored: string[] = [];
  head.forEach((h) => {
    const f = HEADINGS[norm(h)];
    if (f && !seen.has(f)) { seen.add(f); col.push(f); } else { col.push(null); if (h.trim()) ignored.push(h.trim()); }
  });
  if (!seen.has('phone')) return fail('The first row must be headings, and one of them must be Phone (or Mobile).');
  const rows: Record<string, string>[] = []; const fileRow: number[] = [];
  records.slice(1).forEach((r, i) => {
    if (r.every((c) => c.trim() === '')) return;
    const o: Record<string, string> = {};
    col.forEach((f, k) => { const v = (r[k] ?? '').trim(); if (f && v) o[f] = v; });
    rows.push(o); fileRow.push(i + 1);
  });
  if (!rows.length) return fail('The file has headings but no rows.');
  if (rows.length > MAX_ROWS) return fail(`The file has ${rows.length} rows. Import at most ${MAX_ROWS} at a time.`);
  return { rows, fileRow, ignored, found: FIELDS.filter((f) => seen.has(f)) };
}

/** The header-only file people can fill in. */
export const TEMPLATE_CSV = 'name,phone,email,course,language,message\r\n';
