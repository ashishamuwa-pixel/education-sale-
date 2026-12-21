'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ListTodo, Search, SearchX } from 'lucide-react';
import { api } from '@/lib/api';
import type { Filters, TodoList, TodoTab } from '@/lib/types';
import { KIND_LABEL, KindIcon, StatusLine, TodoActions } from './todo-parts';
import { useMe } from './shell';
import { Button, Card, EmptyState, ErrorNote, SampleBadge, Skeleton, StageChip, cx } from './ui';

const SELECT = 'h-10 min-w-[calc(50%-0.25rem)] flex-1 rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand sm:min-w-0 sm:flex-none';
const TABS: { id: TodoTab; label: string }[] = [{ id: 'overdue', label: 'Overdue' }, { id: 'today', label: 'Today' }, { id: 'upcoming', label: 'Upcoming' }, { id: 'done', label: 'Done' }];
const POLL_MS = 15000;
export const isTodoTab = (v: string | null | undefined): v is TodoTab => TABS.some((t) => t.id === v);

/** The to-do list: what people on the owner's side still have to do by hand. Counts are totals for this screen, never split or ranked by person. */
export function TodosView({ initialTab, onTab }: { initialTab: TodoTab; onTab: (t: TodoTab) => void }) {
  const me = useMe();
  const seesAll = me.role !== 'counsellor';
  const [tab, setTab] = useState<TodoTab>(initialTab);
  const [q, setQ] = useState(''); const [query, setQuery] = useState(''); const [courseId, setCourseId] = useState(''); const [ownerId, setOwnerId] = useState(''); const [page, setPage] = useState(1);
  const [list, setList] = useState<TodoList | null>(null); const [filters, setFilters] = useState<Filters | null>(null);
  const [error, setError] = useState<string | null>(null); const [actionError, setActionError] = useState<string | null>(null);
  const requestId = useRef(0);
  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { api<Filters>('/leads/filters').then(setFilters).catch(() => undefined); }, []);

  const qs = useMemo(() => {
    const u = new URLSearchParams({ tab });
    if (query) u.set('q', query); if (courseId) u.set('courseId', courseId); if (ownerId && seesAll) u.set('ownerId', ownerId); if (page > 1) u.set('page', String(page));
    return u.toString();
  }, [tab, query, courseId, ownerId, page, seesAll]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    api<TodoList>('/todos?' + qs).then((d) => { if (id === requestId.current) { setList(d); setError(null); } }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [qs]);
  useEffect(load, [load]);
  const loadRef = useRef(load); loadRef.current = load;
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) loadRef.current(); }, POLL_MS); return () => clearInterval(t); }, []);

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const filtered = query !== '' || courseId !== '' || ownerId !== '';
  const pick = (t: TodoTab) => { setTab(t); setPage(1); onTab(t); };
  const count = (t: TodoTab) => list?.counts[t];
  const empty: Record<TodoTab, string> = { overdue: 'Nothing is overdue.', today: 'Nothing else due today.', upcoming: 'Nothing coming up.', done: 'Nothing finished or cancelled yet.' };

  return <Card className="overflow-hidden">
    <div role="tablist" aria-label="To-do state" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
      {TABS.map((t) => { const on = tab === t.id; const n = count(t.id);
        return <button key={t.id} role="tab" aria-selected={on} onClick={() => pick(t.id)}
          className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
          {t.label}{n !== undefined && <span className={cx('rounded-full px-2 py-0.5 text-xs tabular-nums', on ? 'bg-brand-soft text-brand' : t.id === 'overdue' && n > 0 ? 'bg-hot-soft text-hot' : 'bg-slate-100 text-muted')}>{n}</span>}</button>; })}
    </div>
    <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
      <label className="relative min-w-52 flex-1"><span className="sr-only">Search to-dos by lead name</span>
        <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by lead name" maxLength={80} className="h-10 w-full rounded-xl border border-line bg-white pl-9 pr-3 text-sm outline-none focus:border-brand" /></label>
      <select aria-label="Course" className={SELECT} value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }}>
        <option value="">All courses</option>{filters?.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      {seesAll && <select aria-label="Lead owner" className={SELECT} value={ownerId} onChange={(e) => { setOwnerId(e.target.value); setPage(1); }}>
        <option value="">All owners</option>{filters?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
    </div>
    {actionError && <p role="alert" className="border-b border-line px-4 py-2 text-sm text-hot">{actionError}</p>}
    {error ? <div className="p-4"><ErrorNote message={error} onRetry={load} /></div>
      : !list ? <div className="space-y-2 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
      : list.items.length === 0 ? (filtered
        ? <EmptyState icon={<SearchX size={22} />} title="No to-dos match" action={<Button onClick={() => { setQ(''); setQuery(''); setCourseId(''); setOwnerId(''); }}>Clear filters</Button>}>Try another tab, course or name.</EmptyState>
        : <EmptyState icon={<ListTodo size={22} />} title={empty[tab]}>{seesAll ? 'To-dos are added on a lead\u2019s page, and they belong to whoever owns the lead.' : 'Add a to-do from one of your leads\u2019 pages to see it here.'}</EmptyState>)
      : <ul aria-label="To-dos">{list.items.map((i) => <li key={i.id} className="grid gap-2 border-b border-line/60 px-4 py-3.5 last:border-b-0 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_auto] md:items-center md:gap-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><Link href={`/leads/${i.leadId}`} className="truncate text-sm font-semibold hover:text-brand hover:underline">{i.leadName}</Link>
            {i.leadIsSample && <SampleBadge label="Sample" />}<StageChip stage={i.leadStage} /></div>
          <p className="mt-0.5 truncate text-xs text-muted">{i.courseName ?? 'No course'}{i.ownerName ? ` · ${i.ownerName}` : ' · Not assigned yet'}</p>
        </div>
        <div className="flex min-w-0 items-start gap-2"><span className="mt-0.5 shrink-0 text-brand"><KindIcon kind={i.kind} /></span>
          <div className="min-w-0"><p className={cx('text-sm [overflow-wrap:anywhere]', i.status !== 'open' && 'text-muted line-through')}><span className="sr-only">{KIND_LABEL[i.kind]}: </span>{i.body}</p>
            <p><StatusLine t={i} /></p></div></div>
        <div className="md:justify-self-end">{i.status === 'open' ? <TodoActions todo={i} onChanged={load} onError={setActionError} /> : <Link href={`/leads/${i.leadId}`}><Button size="sm">Open lead</Button></Link>}</div>
      </li>)}</ul>}
    {list && list.total > list.pageSize && <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
      <span>Page {page} of {pages} · {list.total} to-dos</span>
      <div className="flex gap-1.5">
        <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></Button>
        <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></Button>
      </div>
    </div>}
  </Card>;
}
