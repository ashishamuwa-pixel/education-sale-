'use client';
import { useRef, useState } from 'react';
import { FileUp } from 'lucide-react';
import { api } from '@/lib/api';
import { MAX_FILE_BYTES, batches, readBolifyExport, type BolifyRow } from '@/lib/bolify-import';
import { Button, Modal } from './ui';

interface Skipped { fileRow: number; text: string }
interface Totals { imported: number; already: number; skipped: Skipped[] }
interface Reply { imported: number; alreadyImported: number; skipped: { index: number; reason: string; text: string }[] }
const SHOWN = 8;

/**
 * Managers and admins: upload the file from Bolify's Call Logs (Export CSV). Each call is matched to a call request the CRM sent, by phone number and time,
 * and recorded like any other call result. Rows that match nothing are skipped and listed. Nothing is placed, sent or retried by this.
 */
export function ImportCallsModal({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState<string | null>(null);
  const [rows, setRows] = useState<BolifyRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(0);
  const [totals, setTotals] = useState<Totals | null>(null);
  const finished = totals !== null && !busy && !error;

  const pick = async (file: File | undefined) => {
    setRows(null); setTotals(null); setError(null); setName(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setError('The file is too large. Export a shorter period from Bolify.'); return; }
    const parsed = readBolifyExport(await file.text());
    setName(file.name);
    if (parsed.error) setError(parsed.error); else setRows(parsed.rows);
  };

  const run = async () => {
    if (!rows) return;
    setBusy(true); setError(null); setDone(0);
    const t: Totals = { imported: 0, already: 0, skipped: [] };
    setTotals(t);
    try {
      for (const b of batches(rows)) {
        const r = await api<Reply>('/calls/import', { method: 'POST', body: { rows: b.rows } });
        t.imported += r.imported; t.already += r.alreadyImported;
        for (const s of r.skipped) t.skipped.push({ fileRow: b.start + s.index + 1, text: s.text });
        setDone((d) => d + b.rows.length); setTotals({ ...t, skipped: [...t.skipped] });
      }
      onDone();
    } catch (e) {
      setError((e instanceof Error ? e.message : 'Something went wrong') + ' Calls already recorded are not repeated, so you can choose the same file again.');
      if (t.imported > 0) onDone();
    } finally { setBusy(false); }
  };

  return <Modal title="Import calls from Bolify" onClose={() => !busy && onClose()}
    footer={finished ? <Button variant="primary" onClick={onClose}>Close</Button> : <>
      <Button onClick={onClose} disabled={busy}>Cancel</Button>
      <Button variant="primary" onClick={run} disabled={!rows || busy}>{busy ? `Importing ${done} of ${rows?.length ?? 0}…` : rows ? `Import ${rows.length} ${rows.length === 1 ? 'call' : 'calls'}` : 'Import'}</Button></>}>
    {!finished && <>
      <p>In Bolify open <strong>Call Logs</strong>, press <strong>Export CSV</strong>, then choose that file here. Each call is matched to the call the CRM asked for, by phone number and time, and its conversation, notes and length are added.</p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        <li>Calls that were not made from this CRM are skipped.</li>
        <li>Nothing is called or sent, and no call is retried because of an import.</li>
        <li>Choosing the same file again changes nothing.</li>
        <li>The export has no recording or AI score, so those stay in Bolify.</li>
      </ul>
      <div className="mt-4">
        <input ref={input} type="file" accept=".csv,text/csv" className="sr-only" aria-label="Bolify call log file" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ''; }} />
        <Button onClick={() => input.current?.click()} disabled={busy}><FileUp size={16} /> {name ? 'Choose another file' : 'Choose the file'}</Button>
        {name && rows && <p className="mt-2 text-sm text-ink">{name}: {rows.length} {rows.length === 1 ? 'call' : 'calls'} found. Names are not read.</p>}
      </div>
    </>}
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
    {totals && <div className="mt-3 text-sm" aria-live="polite">
      <p className="text-base font-medium text-ink">{finished ? 'Done.' : 'Working…'} {totals.imported} added{totals.already ? `, ${totals.already} already there` : ''}{totals.skipped.length ? `, ${totals.skipped.length} skipped` : ''}.</p>
      {totals.skipped.length > 0 && <div className="mt-2">
        <p className="text-muted">Skipped rows (the number is the row in the file, not counting the headings):</p>
        <ul className="mt-1 list-disc space-y-0.5 pl-5">{totals.skipped.slice(0, SHOWN).map((s) => <li key={s.fileRow}>Row {s.fileRow}: {s.text}</li>)}</ul>
        {totals.skipped.length > SHOWN && <p className="mt-1 text-muted">and {totals.skipped.length - SHOWN} more with the same kinds of reasons.</p>}
      </div>}
    </div>}
  </Modal>;
}
