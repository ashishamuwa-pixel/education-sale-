'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Hand, Kanban, Search } from 'lucide-react';
import { STAGES, STAGES_THAT_STOP_AUTOMATION, stageLabel, type StageId } from '@crm/shared/stages';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import type { Filters, Lead, PipelineColumn, PipelineData } from '@/lib/types';
import { activeChips } from '@/lib/views';
import { FILTER_SEARCH, FILTER_SELECT, FilterChips, SavedViews } from './filter-ui';
import { useMe } from './shell';
import { Avatar, Button, Card, cx, EmptyState, ErrorNote, ErrorState, Modal, SampleBadge, Skeleton, TempChip } from './ui';

const SELECT = FILTER_SELECT;
const VIEW_KEYS = ['temperature', 'courseId', 'owner'] as const;   // what a saved view keeps (never the search text)
const COLUMN_TONE: Record<StageId, string> = {
  new_lead: 'bg-faint', ai_calling: 'bg-violet', qualified: 'bg-brand', counselling_booked: 'bg-cool', admitted: 'bg-good', lost: 'bg-hot', nurture: 'bg-warm',
};

/** Moves a card in the local copy of the board: out of its column, to the top of the new one, totals adjusted. */
function moved(data: PipelineData, lead: Lead, to: StageId): PipelineData {
  return { ...data, columns: data.columns.map((c): PipelineColumn => {
    if (c.stage === lead.stage) return { ...c, total: Math.max(0, c.total - 1), cards: c.cards.filter((k) => k.id !== lead.id) };
    if (c.stage === to) return { ...c, total: c.total + 1, cards: [{ ...lead, stage: to, lastActivityAt: new Date().toISOString() }, ...c.cards] };
    return c;
  }) };
}

export function PipelineScreen() {
  const me = useMe();
  const [data, setData] = useState<PipelineData | null>(null);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moveError, setMoveError] = useState<string | null>(null);
  const [f, setF] = useState({ q: '', temperature: '', courseId: '', owner: '' });
  const [q, setQ] = useState('');
  const [dragging, setDragging] = useState<Lead | null>(null);
  const [over, setOver] = useState<StageId | null>(null);
  const [confirm, setConfirm] = useState<{ lead: Lead; to: StageId } | null>(null);
  const [saving, setSaving] = useState(false);
  const requestId = useRef(0);
  // The card being dragged, also kept in a ref: the first dragover can arrive before React has committed the state above.
  const dragRef = useRef<Lead | null>(null);
  const startDrag = (l: Lead | null) => { dragRef.current = l; setDragging(l); };

  useEffect(() => { const t = setTimeout(() => setF((x) => (x.q === q ? x : { ...x, q })), 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { api<Filters>('/leads/filters').then(setFilters).catch(() => undefined); }, []);

  const query = useMemo(() => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(f)) if (v) u.set(k, v); return u.toString(); }, [f]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    setError(null);
    api<PipelineData>('/pipeline' + (query ? '?' + query : '')).then((d) => { if (id === requestId.current) setData(d); }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [query]);
  useEffect(load, [load]);

  const canMove = (l: Lead) => me.role !== 'counsellor' || l.ownerId === me.id;

  const perform = async (lead: Lead, to: StageId) => {
    if (!data) return;
    const before = data;
    setData(moved(data, lead, to)); setMoveError(null); setSaving(true);
    try { await api(`/leads/${lead.id}/stage`, { method: 'POST', body: { stage: to } }); load(); }
    catch (e) { setData(before); setMoveError(`${lead.name} was not moved: ${(e as Error).message}`); }
    finally { setSaving(false); setConfirm(null); }
  };
  // Moves that stop automation ask first; the rest happen at once.
  const request = (lead: Lead, to: StageId) => {
    if (lead.stage === to || !canMove(lead)) return;
    if (STAGES_THAT_STOP_AUTOMATION.includes(to) && !lead.takenOverBy) setConfirm({ lead, to });
    else void perform(lead, to);
  };

  const hasFilter = Object.values(f).some(Boolean);
  const total = data?.columns.reduce((n, c) => n + c.total, 0) ?? 0;

  return <div className="mx-auto max-w-[1700px]">
    <div className="mb-5"><h1 className="page-title">Pipeline</h1>
      <p className="text-sm text-muted">{me.role === 'counsellor' ? 'Your leads and the ones nobody owns yet' : 'Every lead, by stage'}{data ? ` · ${total} leads` : ''}. Drag a card to another stage, or use its Move to menu.</p></div>

    <div className="mb-4 flex flex-wrap items-center gap-2">
      <label className="relative min-w-52 flex-1 sm:max-w-sm"><span className="sr-only">Search leads</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name or email" maxLength={80} className={FILTER_SEARCH} /></label>
      <select aria-label="Temperature" className={SELECT} value={f.temperature} onChange={(e) => setF({ ...f, temperature: e.target.value })}><option value="">Any temperature</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cool">Cool</option></select>
      <select aria-label="Course" className={SELECT} value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })}><option value="">All courses</option>{filters?.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <select aria-label="Owner" className={SELECT} value={f.owner} onChange={(e) => setF({ ...f, owner: e.target.value })}><option value="">Any owner</option><option value="me">Mine</option><option value="unassigned">Unassigned</option>{filters?.people.filter((p) => p.id !== me.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <SavedViews screen="pipeline" keys={VIEW_KEYS} current={f} onApply={(v) => setF((x) => ({ ...x, temperature: '', courseId: '', owner: '', ...v }))} />
    </div>
    <div className="mb-4 overflow-hidden rounded-lg border border-line empty:hidden">
      <FilterChips chips={activeChips(f, { courses: filters?.courses, people: filters?.people, meId: me.id })}
        onRemove={(k) => { if (k === 'q') setQ(''); setF((x) => ({ ...x, [k]: '' })); }} onClear={() => { setQ(''); setF({ q: '', temperature: '', courseId: '', owner: '' }); }} />
    </div>

    {moveError && <div className="mb-3"><ErrorNote message={moveError} /></div>}
    {error ? <Card><ErrorState message={error} onRetry={load} /></Card>
      : !data ? <div className="flex gap-4 overflow-hidden">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-96 w-72 shrink-0" />)}</div>
      : total === 0 && !hasFilter ? <Card><EmptyState icon={<Kanban size={22} />} title="No leads yet">Leads appear here in their stage the moment one is captured.</EmptyState></Card>
      : <div className="relative -mx-4 flex snap-x gap-4 overflow-x-auto px-4 pb-4 sm:-mx-8 sm:px-8" role="list" aria-label="Pipeline stages">
        {data.columns.map((col) => <section key={col.stage} role="listitem" aria-label={`${stageLabel(col.stage)}, ${col.total} leads`}
          onDragOver={(e) => { const d = dragRef.current; if (d && d.stage !== col.stage) { e.preventDefault(); setOver(col.stage); } }}
          onDragLeave={() => setOver((o) => (o === col.stage ? null : o))}
          onDrop={(e) => { e.preventDefault(); setOver(null); const d = dragRef.current; if (d) request(d, col.stage); startDrag(null); }}
          className={cx('flex w-72 shrink-0 snap-start flex-col rounded-xl border transition', over === col.stage ? 'border-brand bg-brand-soft/60' : 'border-line bg-sunken/50')}>
          <header className="flex items-center gap-2 px-3.5 py-2.5"><span className={cx('size-2 rounded-full', COLUMN_TONE[col.stage])} aria-hidden />
            <h2 className="flex-1 text-[13px] font-semibold">{stageLabel(col.stage)}</h2><span className="rounded-md bg-card px-1.5 py-0.5 text-xs font-medium tabular-nums text-muted shadow-sm">{col.total}</span></header>
          <ul className="flex min-h-24 flex-1 flex-col gap-2 px-2.5 pb-2.5">
            {col.cards.map((l) => <CardItem key={l.id} lead={l} movable={canMove(l)} dragging={dragging?.id === l.id} disabled={saving}
              onDragStart={() => startDrag(l)} onDragEnd={() => { startDrag(null); setOver(null); }} onMove={(to) => request(l, to)} />)}
            {col.cards.length === 0 && <li className="flex flex-1 items-center justify-center rounded-xl border border-dashed border-line px-3 py-8 text-center text-xs text-faint">{hasFilter ? 'No leads match' : 'Nothing here'}</li>}
            {col.total > col.cards.length && <li className="px-1 pt-1 text-center text-xs text-muted">Showing the newest {col.cards.length} of {col.total}. <Link href={`/leads?stage=${col.stage}`} className="font-medium text-brand hover:underline">See all</Link></li>}
          </ul>
        </section>)}
      </div>}

    {confirm && <Modal title={`Move ${confirm.lead.name} to ${stageLabel(confirm.to)}?`} onClose={() => !saving && setConfirm(null)}
      footer={<><Button onClick={() => setConfirm(null)} disabled={saving}>Cancel</Button><Button variant="primary" onClick={() => perform(confirm.lead, confirm.to)} disabled={saving}>{saving ? 'Moving…' : 'Move'}</Button></>}>
      Automatic calls and WhatsApp messages to this lead will stop, and any follow-up in progress ends. You can still move the lead again later, but automation does not start again by itself.
    </Modal>}
  </div>;
}

function CardItem({ lead: l, movable, dragging, disabled, onDragStart, onDragEnd, onMove }: {
  lead: Lead; movable: boolean; dragging: boolean; disabled: boolean; onDragStart: () => void; onDragEnd: () => void; onMove: (to: StageId) => void;
}) {
  return <li draggable={movable && !disabled} onDragStart={(e) => { e.dataTransfer.setData('text/plain', l.id); e.dataTransfer.effectAllowed = 'move'; onDragStart(); }} onDragEnd={onDragEnd}
    className={cx('rounded-lg border border-line bg-card p-3 shadow-card transition hover:border-line-2', movable && 'cursor-grab active:cursor-grabbing', dragging && 'opacity-40')}>
    <div className="flex items-start gap-2.5">
      <Avatar name={l.name} size={32} />
      <div className="min-w-0 flex-1 leading-tight">
        <Link href={`/leads/${l.id}`} className="block truncate text-sm font-medium hover:text-brand">{l.name}</Link>
        <p className="mt-0.5 truncate text-xs text-muted">{l.courseName ?? 'No course'}</p>
      </div>
      {l.isSample && <SampleBadge label="Sample" />}
    </div>
    <div className="mt-2.5 flex flex-wrap items-center gap-2"><TempChip temperature={l.temperature} />
      {l.takenOverBy && <span className="inline-flex items-center gap-1 rounded-full bg-violet-soft px-2 py-0.5 text-xs font-medium text-violet" title={`Taken over by ${l.takenOverByName ?? 'a person'}`}><Hand size={11} aria-hidden /> With a person</span>}</div>
    <p className="mt-2 truncate text-xs text-muted">{l.nextStep ?? '—'}</p>
    <div className="mt-2 flex items-center justify-between gap-2 border-t border-line/70 pt-2">
      <span className="truncate text-xs text-faint" title={l.ownerName ?? 'Unassigned'}>{l.ownerName ?? 'Unassigned'} · {ago(l.lastActivityAt)}</span>
      {movable && <label className="shrink-0"><span className="sr-only">Move {l.name} to</span>
        <select value="" disabled={disabled} onChange={(e) => { if (e.target.value) onMove(e.target.value as StageId); }} aria-label={`Move ${l.name} to`}
          className="h-7 max-w-24 rounded-lg border border-line bg-card px-1.5 text-xs text-muted outline-none focus:border-brand">
          <option value="">Move to…</option>
          {STAGES.filter((s) => s.id !== l.stage).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>}
    </div>
  </li>;
}
