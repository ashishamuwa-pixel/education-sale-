'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { SOURCES } from '@crm/shared/domain';
import { api } from '@/lib/api';
import { MAX_BYTES, TEMPLATE_CSV, readImport, type ParsedImport } from '@/lib/csv';
import type { CourseList, ImportResult, SourceItem, SourceKind, SourceSecret } from '@/lib/types';
import { useMe } from './shell';
import { Button, Modal, cx } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand';
const LABEL = 'mb-1 block text-xs font-medium text-ink';
const HINT = 'mt-1 block text-[11px] text-muted';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/** The courses a source can use as its default: the active ones, plus the one it already has even if that is now off. */
function useCourseChoices(current: string | null) {
  const [items, setItems] = useState<{ id: string; name: string; off: boolean }[] | null>(null);
  useEffect(() => {
    let live = true;
    api<CourseList>('/courses?status=all').then((d) => { if (live) setItems(d.items.filter((c) => c.active || c.id === current).map((c) => ({ id: c.id, name: c.name, off: !c.active }))); }).catch(() => { if (live) setItems([]); });
    return () => { live = false; };
  }, [current]);
  return items;
}

function CourseSelect({ value, onChange, current }: { value: string; onChange: (v: string) => void; current: string | null }) {
  const items = useCourseChoices(current);
  return <label className="block"><span className={LABEL}>Default course (optional)</span>
    <select className={FIELD} value={value} onChange={(e) => onChange(e.target.value)} disabled={!items}>
      <option value="">No default course</option>
      {items?.map((c) => <option key={c.id} value={c.id}>{c.name}{c.off ? ' (switched off)' : ''}</option>)}
    </select>
    <span className={HINT}>Used when a lead does not say which course it wants.</span></label>;
}

/** Add a source. The secret is made on the server and shown once by SecretModal. */
export function AddSourceModal({ onClose, onDone }: { onClose: () => void; onDone: (made: SourceSecret & { kind: SourceKind; label: string }) => void }) {
  const [kind, setKind] = useState<SourceKind | ''>('');
  const [label, setLabel] = useState(''); const [course, setCourse] = useState('');
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    if (!kind) { setError('Pick a kind of source'); return; }
    setSaving(true); setError(null);
    try {
      const made = await api<SourceSecret>('/sources', { method: 'POST', body: { kind, label, ...(course ? { courseId: course } : {}) } });
      onDone({ ...made, kind, label: label.trim() });
    } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title="Add a lead source" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Adding…' : 'Add source'}</Button></>}>
    <div className="space-y-4 text-ink">
      <label className="block"><span className={LABEL}>Kind</span>
        <select className={FIELD} value={kind} onChange={(e) => { setKind(e.target.value as SourceKind); if (!label) setLabel(SOURCES.find((s) => s.id === e.target.value)?.label ?? ''); }}>
          <option value="">Choose…</option>{SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label className="block"><span className={LABEL}>Name</span><input className={FIELD} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} autoComplete="off" />
        <span className={HINT}>For your own use, for example "Website enquiry form" or "Instagram ads, Pune".</span></label>
      <CourseSelect value={course} onChange={setCourse} current={null} />
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

export function EditSourceModal({ source, onClose, onDone }: { source: SourceItem; onClose: () => void; onDone: () => void }) {
  const [label, setLabel] = useState(source.label); const [course, setCourse] = useState(source.courseId ?? '');
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setSaving(true); setError(null);
    try { await api(`/sources/${source.id}`, { method: 'PUT', body: { label, courseId: course || null } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title="Edit source" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</Button></>}>
    <div className="space-y-4 text-ink">
      <label className="block"><span className={LABEL}>Name</span><input className={FIELD} value={label} maxLength={80} onChange={(e) => setLabel(e.target.value)} autoComplete="off" /></label>
      <CourseSelect value={course} onChange={setCourse} current={source.courseId} />
      <p className="text-xs text-muted">The kind and the address cannot be changed. Leads already captured keep their course.</p>
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

/** Asks first for the two things that stop leads or break a connection: rotating the secret and turning a source off. */
export function SourceConfirmModal({ action, source, onClose, onDone }: { action: 'rotate' | 'off'; source: SourceItem; onClose: () => void; onDone: (secret?: SourceSecret) => void }) {
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setSaving(true); setError(null);
    try {
      if (action === 'rotate') onDone(await api<SourceSecret>(`/sources/${source.id}/rotate`, { method: 'POST' }));
      else { await api(`/sources/${source.id}/active`, { method: 'POST', body: { active: false } }); onDone(); }
    } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title={action === 'rotate' ? 'Make a new secret?' : 'Turn this source off?'} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>{action === 'rotate' ? 'Keep the current one' : 'Keep it on'}</Button>
      <Button variant="danger" onClick={go} disabled={saving}>{saving ? 'Saving…' : action === 'rotate' ? 'Make a new secret' : 'Turn off'}</Button></>}>
    <p className="font-medium text-ink">{source.label}</p>
    <p className="mt-2">{action === 'rotate'
      ? 'The current secret stops working immediately. Anything still using it (an ad form, your website) will be refused until you paste in the new one, which is shown once.'
      : 'New leads from this source are refused until you turn it back on. Leads already captured are not changed. Nothing is deleted.'}</p>
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}

/** Shows a secret exactly once. The secret lives only in this dialog's state: it is never stored, put in a link or written to a log. */
export function SecretModal({ title, label, address, secret, onClose }: { title: string; label: string; address: string | null; secret: string; onClose: () => void }) {
  const [copied, setCopied] = useState<'secret' | 'address' | null>(null);
  const [everCopied, setEverCopied] = useState(false);
  const [warn, setWarn] = useState(false);
  const secretRef = useRef<HTMLInputElement>(null);
  const copy = async (what: 'secret' | 'address') => {
    const text = what === 'secret' ? secret : address ?? '';
    try { await navigator.clipboard.writeText(text); setCopied(what); setEverCopied(true); setTimeout(() => setCopied(null), 2000); }
    catch { if (what === 'secret') { secretRef.current?.select(); } setWarn(true); }
  };
  const shown = address;
  return <Modal title={title} onClose={() => (everCopied ? onClose() : setWarn(true))}
    footer={<Button variant="primary" onClick={onClose}>I have saved it</Button>}>
    <div className="space-y-4 text-ink">
      <p className="text-sm text-muted">{label}</p>
      <p role="alert" className="rounded-xl bg-warm-soft px-3 py-2 text-xs text-warm">This secret is shown only now. It is not kept anywhere that can be read back. If you lose it, make a new one.</p>
      {shown && <div><span className={LABEL}>Address to post leads to</span>
        <div className="flex gap-2"><input readOnly aria-label="Address" className={cx(FIELD, 'font-mono text-xs')} value={shown} onFocus={(e) => e.currentTarget.select()} />
          <Button onClick={() => copy('address')} aria-label="Copy the address">{copied === 'address' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}</Button></div>
        {shown.startsWith('/') && <span className={HINT}>This is the path. Put your API&apos;s public address in front of it.</span>}</div>}
      <div><span className={LABEL}>Secret</span>
        <div className="flex gap-2"><input ref={secretRef} readOnly aria-label="Secret" className={cx(FIELD, 'font-mono text-xs')} value={secret} onFocus={(e) => e.currentTarget.select()} />
          <Button onClick={() => copy('secret')} aria-label="Copy the secret">{copied === 'secret' ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}</Button></div>
        <span className={HINT}>Send it as <code>Authorization: Bearer &lt;secret&gt;</code> from your server. Never put it in code that runs in a visitor&apos;s browser.</span></div>
      {warn && <p role="status" className="text-xs text-hot">{everCopied ? 'Copy failed. Select the text and copy it yourself.' : 'Have you copied the secret? It cannot be shown again. Press "Copy", or "I have saved it" to close.'}</p>}
    </div>
  </Modal>;
}

/** A phone number from the person's own file, shown without its middle digits. */
const maskRaw = (v: string | undefined) => { if (!v) return ''; const d = v.replace(/\s/g, ''); return d.length <= 6 ? d : d.slice(0, 2) + '•'.repeat(d.length - 6) + d.slice(-4); };

/** CSV import: choose a file, see what was understood, confirm, then see what happened. The file is read in the browser and nothing is sent before the confirm. */
export function ImportModal({ sources, onClose, onDone, onAdd }: { sources: SourceItem[]; onClose: () => void; onDone: () => void; onAdd?: () => void }) {
  const me = useMe();
  const csv = useMemo(() => sources.filter((s) => s.kind === 'csv_import' && s.active), [sources]);
  const [target, setTarget] = useState(csv[0]?.id ?? '');
  const [fileName, setFileName] = useState(''); const [parsed, setParsed] = useState<ParsedImport | null>(null);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);

  const choose = async (f: File | undefined) => {
    setError(null); setParsed(null); setFileName('');
    if (!f) return;
    setFileName(f.name);
    if (f.size > MAX_BYTES) { setParsed({ rows: [], fileRow: [], ignored: [], found: [], error: 'The file is bigger than 1 MB. Split it into smaller files.' }); return; }
    setParsed(readImport(await f.text()));
  };
  const run = async () => {
    if (!parsed || parsed.error || !target) return;
    setBusy(true); setError(null);
    try { setResult(await api<ImportResult>(`/sources/${target}/import`, { method: 'POST', body: { rows: parsed.rows } })); onDone(); } catch (e) { setError(errText(e)); }
    setBusy(false);
  };
  const download = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([TEMPLATE_CSV], { type: 'text/csv' })); a.download = 'lead-import-template.csv'; a.click(); URL.revokeObjectURL(a.href); };

  if (!csv.length) return <Modal title="Import a CSV file" onClose={onClose} footer={<>{onAdd && <Button variant="primary" onClick={onAdd}>Add a CSV import source</Button>}<Button onClick={onClose}>Close</Button></>}>
    <p>There is no CSV import source switched on. {onAdd ? 'Add one, and the import will use it.' : 'Ask an admin to add one.'}</p></Modal>;

  if (result) {
    const shownRows = result.invalidRows.slice(0, 30).map((n) => parsed?.fileRow[n - 1] ?? n);
    return <Modal title="Import finished" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <dl className="grid grid-cols-3 gap-3 text-center text-ink">
        <div className="rounded-xl bg-good-soft p-3"><dd className="text-2xl font-semibold tabular-nums">{result.created}</dd><dt className="text-xs text-muted">New leads</dt></div>
        <div className="rounded-xl bg-sunken p-3"><dd className="text-2xl font-semibold tabular-nums">{result.duplicate}</dd><dt className="text-xs text-muted">Already known</dt></div>
        <div className="rounded-xl bg-hot-soft p-3"><dd className="text-2xl font-semibold tabular-nums">{result.invalid}</dd><dt className="text-xs text-muted">Not imported</dt></div>
      </dl>
      {result.invalid > 0 && <p className="mt-4">Rows that could not be imported (no usable phone number): row {shownRows.join(', ')}{result.invalidRows.length > 30 ? ` and ${result.invalidRows.length - 30} more` : ''}. Row 1 is the first row under the headings.</p>}
      {result.duplicate > 0 && <p className="mt-2 text-xs">&ldquo;Already known&rdquo; means someone with that phone number and course is already in the CRM, so no second lead was made.</p>}
    </Modal>;
  }

  const ok = !!parsed && !parsed.error && parsed.rows.length > 0;
  return <Modal title="Import a CSV file" onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={run} disabled={!ok || busy}>{busy ? 'Importing…' : ok ? `Import ${parsed!.rows.length} ${parsed!.rows.length === 1 ? 'row' : 'rows'}` : 'Import'}</Button></>}>
    <div className="space-y-4 text-ink">
      <p className="text-sm text-muted">One row per person. The first row holds the headings: Name, Phone (needed), Email, Course, Language, Message. Up to 2,000 rows. <button type="button" onClick={download} className="font-medium text-brand hover:underline">Download an empty template</button></p>
      {csv.length > 1 && <label className="block"><span className={LABEL}>Import into</span><select className={FIELD} value={target} onChange={(e) => setTarget(e.target.value)}>{csv.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>}
      <label className="block"><span className={LABEL}>File</span>
        <input type="file" accept=".csv,text/csv" onChange={(e) => choose(e.target.files?.[0])} className="block w-full text-sm file:mr-3 file:rounded-xl file:border file:border-line file:bg-card file:px-3 file:py-2 file:text-sm file:font-medium" /></label>
      {parsed?.error && <p role="alert" className="text-sm text-hot">{parsed.error}</p>}
      {ok && <div className="space-y-2 text-sm">
        <p><span className="font-medium">{fileName}</span>: {parsed!.rows.length} {parsed!.rows.length === 1 ? 'row' : 'rows'} found. Columns used: {parsed!.found.join(', ')}.{parsed!.ignored.length > 0 && <> Left out: {parsed!.ignored.join(', ')}.</>}</p>
        <div className="max-h-40 overflow-auto rounded-xl border border-line"><table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-sunken/70 text-muted"><tr><th className="px-2 py-1.5">Row</th><th className="px-2 py-1.5">Name</th><th className="px-2 py-1.5">Phone</th><th className="px-2 py-1.5">Course</th></tr></thead>
          <tbody>{parsed!.rows.slice(0, 5).map((r, i) => <tr key={i} className="border-t border-line/70"><td className="px-2 py-1.5">{parsed!.fileRow[i]}</td><td className="px-2 py-1.5">{r.name ?? ''}</td><td className="px-2 py-1.5">{maskRaw(r.phone) || <span className="text-hot">missing</span>}</td><td className="px-2 py-1.5">{r.course ?? ''}</td></tr>)}</tbody></table></div>
        {parsed!.rows.length > 5 && <p className="text-xs text-muted">The first 5 rows are shown, with phone numbers partly hidden.</p>}
        <p className="rounded-xl bg-brand-soft px-3 py-2 text-xs text-brand">{me.engineMode === 'mock'
          ? 'Each new lead is handed to the automation straight away. The automation is in simulated mode, so nothing real is called or sent.'
          : me.engineMode === 'bolify'
            ? 'Each new lead is queued for an AI call, placed only inside the calling hours, so real calls will start for every new lead in this file.'
            : 'Each new lead is handed to the automation straight away, so AI calls and WhatsApp messages will start for every new lead in this file.'}</p>
      </div>}
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}
