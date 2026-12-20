'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, GraduationCap, Plus, Search, SearchX } from 'lucide-react';
import { api } from '@/lib/api';
import { fmtDay } from '@/lib/format';
import type { BatchItem, CourseItem, CourseList } from '@/lib/types';
import { ActiveModal, BatchModal, CourseModal } from './course-dialogs';
import { useMe } from './shell';
import { Button, Card, EmptyState, ErrorNote, SampleBadge, Skeleton, cx } from './ui';

type Status = 'all' | 'active' | 'inactive';
const TABS: { id: Status; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'active', label: 'Active' }, { id: 'inactive', label: 'Inactive' }];
const MODE: Record<string, string> = { online: 'Online', offline: 'Offline', hybrid: 'Hybrid' };
const LANG: Record<string, string> = { en: 'English', hi: 'Hindi', mr: 'Marathi' };

type Dialog = null | { t: 'course'; course?: CourseItem } | { t: 'batch'; course: CourseItem; batch?: BatchItem } | { t: 'off'; kind: 'course' | 'batch'; id: string; name: string };

export function CoursesScreen() {
  const me = useMe();
  const canEdit = me.role !== 'counsellor';
  const [status, setStatus] = useState<Status>('all');
  const [q, setQ] = useState(''); const [query, setQuery] = useState('');
  const [list, setList] = useState<CourseList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [dialog, setDialog] = useState<Dialog>(null);
  const requestId = useRef(0);

  useEffect(() => { const t = setTimeout(() => setQuery(q), 300); return () => clearTimeout(t); }, [q]);
  const qs = useMemo(() => { const u = new URLSearchParams({ status }); if (query) u.set('q', query); return u.toString(); }, [status, query]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    api<CourseList>('/courses?' + qs).then((d) => { if (id === requestId.current) { setList(d); setError(null); } }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [qs]);
  useEffect(load, [load]);

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const done = () => { setDialog(null); load(); };
  const reactivate = async (kind: 'course' | 'batch', id: string) => { await api(kind === 'course' ? `/courses/${id}/active` : `/batches/${id}/active`, { method: 'POST', body: { active: true } }).catch(() => undefined); load(); };
  const filtered = query !== '' || status !== 'all';

  return <div className="mx-auto max-w-[1100px]">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="text-2xl font-semibold">Courses</h1>
        <p className="text-sm text-muted">The courses and their batches.{me.role === 'counsellor' ? ' You can look but not change them. Lead counts cover your leads and the unassigned ones.' : ' Lead counts are totals for each course.'}</p></div>
      {canEdit && <Button variant="primary" onClick={() => setDialog({ t: 'course' })}><Plus size={16} aria-hidden /> Add a course</Button>}
    </div>

    <Card className="mb-4 overflow-hidden">
      <div role="tablist" aria-label="Course status" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
        {TABS.map((t) => { const on = status === t.id;
          return <button key={t.id} role="tab" aria-selected={on} onClick={() => setStatus(t.id)}
            className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}{list && <span className={cx('rounded-full px-2 py-0.5 text-xs tabular-nums', on ? 'bg-brand-soft text-brand' : 'bg-slate-100 text-muted')}>{list.counts[t.id]}</span>}</button>; })}
      </div>
      <div className="p-3"><label className="relative block"><span className="sr-only">Search courses</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name, code or other name" maxLength={80}
          className="h-10 w-full rounded-xl border border-line bg-white pl-9 pr-3 text-sm outline-none focus:border-brand" /></label></div>
    </Card>

    {error ? <ErrorNote message={error} onRetry={load} />
      : !list ? <div className="space-y-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}</div>
      : list.items.length === 0 ? <Card>{filtered
          ? <EmptyState icon={<SearchX size={22} />} title="No courses match" action={<Button onClick={() => { setQ(''); setQuery(''); setStatus('all'); }}>Clear filters</Button>}>Try another tab or a different word.</EmptyState>
          : <EmptyState icon={<GraduationCap size={22} />} title="No courses yet" action={canEdit ? <Button variant="primary" onClick={() => setDialog({ t: 'course' })}>Add a course</Button> : undefined}>Courses are what leads enquire about.</EmptyState>}</Card>
      : <ul className="space-y-3">{list.items.map((c) => <li key={c.id}>
          <CourseCard c={c} canEdit={canEdit} open={open.has(c.id)} onToggle={() => toggle(c.id)}
            onEdit={() => setDialog({ t: 'course', course: c })} onOff={() => setDialog({ t: 'off', kind: 'course', id: c.id, name: c.name })} onOn={() => reactivate('course', c.id)}
            onAddBatch={() => setDialog({ t: 'batch', course: c })} onEditBatch={(b) => setDialog({ t: 'batch', course: c, batch: b })}
            onBatchOff={(b) => setDialog({ t: 'off', kind: 'batch', id: b.id, name: `${c.name}: ${b.name}` })} onBatchOn={(b) => reactivate('batch', b.id)} />
        </li>)}</ul>}

    {dialog?.t === 'course' && <CourseModal course={dialog.course} onClose={() => setDialog(null)} onDone={done} />}
    {dialog?.t === 'batch' && <BatchModal course={dialog.course} batch={dialog.batch} onClose={() => setDialog(null)} onDone={() => { setOpen((s) => new Set(s).add(dialog.course.id)); done(); }} />}
    {dialog?.t === 'off' && <ActiveModal kind={dialog.kind} id={dialog.id} name={dialog.name} onClose={() => setDialog(null)} onDone={done} />}
  </div>;
}

function CourseCard({ c, canEdit, open, onToggle, onEdit, onOff, onOn, onAddBatch, onEditBatch, onBatchOff, onBatchOn }: {
  c: CourseItem; canEdit: boolean; open: boolean; onToggle: () => void; onEdit: () => void; onOff: () => void; onOn: () => void; onAddBatch: () => void;
  onEditBatch: (b: BatchItem) => void; onBatchOff: (b: BatchItem) => void; onBatchOn: (b: BatchItem) => void;
}) {
  const panel = `batches-${c.id}`;
  return <Card className={cx('overflow-hidden', !c.active && 'bg-slate-50/60')}>
    <div className="p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold">{c.name}</h2>
            <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-xs font-medium text-muted">{c.code}</span>
            {c.isSample && <SampleBadge label="Sample" />}
            {!c.active && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-muted">Inactive</span>}
          </div>
          <p className="mt-1.5 text-xs text-muted">{c.aliases.length ? <>Also called: {c.aliases.map((a) => <span key={a} className="mr-1.5 inline-block rounded-full border border-line bg-white px-2 py-0.5">{a}</span>)}</> : 'No other names'}</p>
          <p className="mt-1.5 text-xs text-muted">{c.brochureUrl
            ? <>Brochure link set · <a href={c.brochureUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">Open <ExternalLink size={11} aria-hidden /></a></>
            : 'No brochure link yet'}</p>
        </div>
        {canEdit && <div className="flex flex-wrap gap-1.5">
          <Button size="sm" onClick={onEdit}>Edit</Button>
          {c.active ? <Button size="sm" onClick={onOff}>Switch off</Button> : <Button size="sm" onClick={onOn}>Switch on</Button>}
        </div>}
      </div>
      <dl className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm">
        <div className="flex gap-1.5"><dt className="text-muted">Leads</dt><dd className="font-semibold tabular-nums">{c.leads}</dd></div>
        <div className="flex gap-1.5"><dt className="text-muted">In progress</dt><dd className="font-semibold tabular-nums">{c.inProgress}</dd></div>
        <div className="flex gap-1.5"><dt className="text-muted">Admitted</dt><dd className="font-semibold tabular-nums">{c.admitted}</dd></div>
      </dl>
    </div>
    <button onClick={onToggle} aria-expanded={open} aria-controls={panel}
      className="flex w-full items-center justify-between border-t border-line px-4 py-2.5 text-sm font-medium text-muted hover:bg-brand-soft/40 sm:px-5">
      <span>Batches <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs tabular-nums">{c.batches.length}</span></span>
      <ChevronDown size={16} className={cx('transition', open && 'rotate-180')} aria-hidden />
    </button>
    {open && <div id={panel} className="border-t border-line bg-white px-4 py-3 sm:px-5">
      {c.batches.length === 0 ? <p className="py-2 text-sm text-muted">No batches yet. Start dates and seats are never filled in for you.</p>
        : <ul className="divide-y divide-line/70">{c.batches.map((b) => <li key={b.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2"><span className={cx('text-sm font-medium', !b.active && 'text-muted')}>{b.name}</span>
              {b.isSample && <SampleBadge label="Sample" />}{!b.active && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-muted">Inactive</span>}</div>
            <dl className="mt-1 grid grid-cols-2 gap-x-6 gap-y-0.5 text-xs sm:grid-cols-4">
              <Fact label="Mode" value={b.mode ? MODE[b.mode] ?? null : null} /><Fact label="Language" value={b.language ? LANG[b.language] ?? null : null} />
              <Fact label="Starts" value={b.startsOn ? fmtDay(b.startsOn) : null} /><Fact label="Seats" value={b.seats == null ? null : String(b.seats)} />
            </dl>
          </div>
          {canEdit && <div className="flex gap-1.5">
            <Button size="sm" onClick={() => onEditBatch(b)}>Edit</Button>
            {b.active ? <Button size="sm" onClick={() => onBatchOff(b)}>Switch off</Button> : <Button size="sm" onClick={() => onBatchOn(b)}>Switch on</Button>}
          </div>}
        </li>)}</ul>}
      {canEdit && <div className="pt-2"><Button size="sm" onClick={onAddBatch}><Plus size={14} aria-hidden /> Add a batch</Button></div>}
    </div>}
  </Card>;
}

const Fact = ({ label, value }: { label: string; value: string | null }) =>
  <div><dt className="text-faint">{label}</dt><dd className={value ? 'font-medium text-ink' : 'text-faint'}>{value ?? 'Not set'}</dd></div>;
