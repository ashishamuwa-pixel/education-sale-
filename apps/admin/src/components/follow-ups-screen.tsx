'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, MessageCircle, Search, SearchX } from 'lucide-react';
import { api } from '@/lib/api';
import { ago, fmtDateTime } from '@/lib/format';
import type { FollowUpItem, FollowUpList, FollowUpState, FollowUpTab, TodoTab } from '@/lib/types';
import { DayDots } from './day-dots';
import { FILTER_SEARCH, FILTER_SELECT, FilterChips } from './filter-ui';
import { TodosView, isTodoTab } from './todos-view';
import { useMe, useReloadMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, Modal, SampleBadge, SimulatedBadge, Skeleton } from './ui';

const SELECT = FILTER_SELECT;
const GRID = 'md:grid-cols-[minmax(0,1.3fr)_auto_minmax(0,1.5fr)_auto]';
const POLL_MS = 8000;
const TABS: { id: FollowUpTab; label: string }[] = [
  { id: 'all', label: 'All' }, { id: 'running', label: 'Running' }, { id: 'replied', label: 'Replied' },
  { id: 'booked', label: 'Counselling booked' }, { id: 'no_reply', label: 'No reply' }, { id: 'stopped', label: 'Stopped by a person' },
];
const PERIODS = [{ v: 7, label: 'Last 7 days' }, { v: 30, label: 'Last 30 days' }, { v: 90, label: 'Last 90 days' }, { v: 0, label: 'All time' }];
const STATE_STYLE: Record<FollowUpState, { label: string; cls: string }> = {
  running: { label: 'Running', cls: 'bg-brand-soft text-brand' },
  replied: { label: 'Replied', cls: 'bg-good-soft text-good' },
  booked: { label: 'Counselling booked', cls: 'bg-good-soft text-good' },
  no_reply: { label: 'No reply', cls: 'bg-sunken text-muted' },
  stopped: { label: 'Stopped by a person', cls: 'bg-violet-soft text-violet' },
};

/** What happens next, or how the cycle ended, in plain words. Times for a running cycle are estimates from the standard schedule. */
function statusLine(i: FollowUpItem): string {
  if (i.state === 'running') {
    if (!i.next) return 'Running';
    return i.next.kind === 'day' ? `Next: Day ${i.next.day}, expected ${fmtDateTime(i.next.at)}` : `All five sent. Closes if silent, expected ${fmtDateTime(i.next.at)}`;
  }
  const when = i.closedAt ? ` ${ago(i.closedAt)}` : '';
  switch (i.state) {
    case 'replied': return `The lead replied${when}`;
    case 'booked': return `Counselling booked${when}`;
    case 'no_reply': return `No reply after Day 21, closed${when}`;
    default: if (i.closeReason === 'opted_out') return `The lead asked not to be contacted${when}`;
      return i.closeReason === 'stage_changed' ? `A person moved the lead${when}` : `${i.takenOverByName ?? 'A person'} took over${when}`;
  }
}

function usePoll(fn: () => void, ms: number) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) ref.current(); }, ms); return () => clearInterval(t); }, [ms]);
}

function CycleView() {
  const me = useMe();
  const reloadMe = useReloadMe();
  const canSwitch = me.role !== 'counsellor';
  const [tab, setTab] = useState<FollowUpTab>('all');
  const [days, setDays] = useState(30);
  const [courseId, setCourseId] = useState('');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<FollowUpList | null>(null);
  const [courses, setCourses] = useState<{ id: string; name: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { api<{ courses: { id: string; name: string }[] }>('/leads/filters').then((f) => setCourses(f.courses)).catch(() => undefined); }, []);

  const qs = useMemo(() => {
    const u = new URLSearchParams({ tab, days: String(days) });
    if (query) u.set('q', query); if (courseId) u.set('courseId', courseId); if (page > 1) u.set('page', String(page));
    return u.toString();
  }, [tab, days, query, courseId, page]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    api<FollowUpList>('/follow-ups?' + qs).then((d) => { if (id === requestId.current) { setList(d); setError(null); } }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [qs]);
  useEffect(load, [load]);
  usePoll(load, POLL_MS);

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const filtered = tab !== 'all' || query !== '' || courseId !== '';
  const demoSpeed = list?.demoSpeed ?? me.business.demoSpeed;

  const flip = async () => {
    setSwitching(true); setSwitchError(null);
    try { await api('/settings/demo-speed', { method: 'PUT', body: { on: !demoSpeed } }); setConfirm(false); reloadMe(); load(); }
    catch (e) { setSwitchError(e instanceof Error ? e.message : 'Could not change demo speed'); }
    finally { setSwitching(false); }
  };

  return <div>
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <p className="text-sm text-muted">The WhatsApp messages on Day 1, 3, 7, 15 and 21. Times for the next message are expected, from the standard schedule.</p>
      <div className="flex items-center gap-3 rounded-2xl border border-line bg-card px-4 py-2.5">
        <div className="leading-tight"><p className="text-sm font-medium">Demo speed</p>
          <p className="text-xs text-muted">{demoSpeed ? 'On: a cycle takes about a minute' : 'Off: the real 21-day schedule'}</p></div>
        {canSwitch
          ? <button role="switch" aria-checked={demoSpeed} aria-label="Demo speed" onClick={() => { setSwitchError(null); setConfirm(true); }}
              className={cx('relative h-6 w-11 shrink-0 rounded-full transition', demoSpeed ? 'bg-brand' : 'bg-line-2')}>
              <span className={cx('absolute top-0.5 size-5 rounded-full bg-card shadow transition-all', demoSpeed ? 'left-[22px]' : 'left-0.5')} /></button>
          : <span className="text-xs text-faint" title="Only a manager or admin can change this">Managers only</span>}
      </div>
    </div>

    <Card className="overflow-hidden">
      <div role="tablist" aria-label="Follow-up state" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
        {TABS.map((t) => {
          const on = tab === t.id;
          return <button key={t.id} role="tab" aria-selected={on} onClick={() => { setTab(t.id); setPage(1); }}
            className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}{list && <span className={cx('rounded-full px-2 py-0.5 text-xs tabular-nums', on ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted')}>{list.counts[t.id]}</span>}</button>;
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <label className="relative min-w-52 flex-1"><span className="sr-only">Search follow-ups by name</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" maxLength={80}
            className={FILTER_SEARCH} /></label>
        <select aria-label="Course" className={SELECT} value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }}>
          <option value="">All courses</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select aria-label="Period" className={SELECT} value={days} onChange={(e) => { setDays(Number(e.target.value)); setPage(1); }}>
          {PERIODS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</select>
      </div>
      <FilterChips chips={[
          ...(query ? [{ key: 'q', label: `Search: “${query.length > 24 ? query.slice(0, 24) + '…' : query}”` }] : []),
          ...(courseId ? [{ key: 'course', label: `Course: ${courses.find((c) => c.id === courseId)?.name ?? 'selected course'}` }] : []),
          ...(days !== 30 ? [{ key: 'days', label: `Period: ${PERIODS.find((p) => p.v === days)?.label ?? days}` }] : []),
        ]}
        onRemove={(k) => { if (k === 'q') { setQ(''); setQuery(''); } if (k === 'course') setCourseId(''); if (k === 'days') setDays(30); setPage(1); }}
        onClear={() => { setQ(''); setQuery(''); setCourseId(''); setDays(30); setPage(1); }} />

      {error ? <div className="p-4"><ErrorState message={error} onRetry={load} /></div>
        : !list ? <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
        : list.items.length === 0 ? (filtered
          ? <EmptyState icon={<SearchX size={22} />} title="No follow-ups match" action={<Button onClick={() => { setQ(''); setQuery(''); setCourseId(''); setTab('all'); }}>Clear filters</Button>}>Try another tab, course or name.</EmptyState>
          : <EmptyState icon={<CalendarClock size={22} />} title="No follow-ups in this period">A cycle starts after a lead&apos;s first WhatsApp messages go out. Cycles still running always show here.</EmptyState>)
        : <><div className={cx('hidden gap-5 border-b border-line bg-sunken/50 px-4 py-2 text-xs text-muted md:grid', GRID)} aria-hidden><span>Lead</span><span>Messages sent (Day 1, 3, 7, 15, 21)</span><span>Where it stands</span><span className="text-right">Open</span></div>
          <ul>{list.items.map((i) => <li key={i.cycleId} className={cx('grid gap-3 border-b border-line/60 px-4 py-3 last:border-b-0 hover:bg-sunken/40 md:items-center md:gap-5', GRID)}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Link href={`/leads/${i.leadId}`} className="truncate text-sm font-semibold hover:text-brand hover:underline">{i.name}</Link>
              {i.isSample && <SampleBadge label="Sample" />}{i.simulated && <SimulatedBadge />}
            </div>
            <p className="mt-0.5 truncate text-xs text-muted">{i.courseName ?? 'No course'}{i.ownerName ? ` · ${i.ownerName}` : ' · Not assigned yet'}</p>
          </div>
          <DayDots lastDaySent={i.lastDaySent} size="sm" />
          <div className="min-w-0">
            <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', STATE_STYLE[i.state].cls)}><i className="size-1.5 rounded-full bg-current" aria-hidden />{STATE_STYLE[i.state].label}</span>
            <p className="mt-1 text-sm text-muted">{statusLine(i)}</p>
            <p className="text-xs text-faint">{i.lastSentAt ? `Day ${i.lastDaySent} sent ${ago(i.lastSentAt)}` : 'Nothing sent yet'}{i.demoSpeed ? ' · Demo speed' : ''}</p>
          </div>
          <div className="flex gap-2 md:justify-end">
            <Link href={`/leads/${i.leadId}`}><Button size="sm">Open lead</Button></Link>
            <Link href={`/inbox?lead=${i.leadId}`}><Button size="sm"><MessageCircle size={14} aria-hidden /> Chat</Button></Link>
          </div>
        </li>)}</ul></>}

      {list && list.total > list.pageSize && <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
        <span>Page {page} of {pages} · {list.total} follow-ups</span>
        <div className="flex gap-1.5">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></Button>
          <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></Button>
        </div>
      </div>}
    </Card>

    {confirm && <Modal title={demoSpeed ? 'Turn demo speed off?' : 'Turn demo speed on?'} onClose={() => !switching && setConfirm(false)}
      footer={<><Button onClick={() => setConfirm(false)} disabled={switching}>Cancel</Button>
        <Button variant="primary" onClick={flip} disabled={switching}>{switching ? 'Saving…' : demoSpeed ? 'Turn off' : 'Turn on'}</Button></>}>
      <p>{demoSpeed
        ? 'Leads handed to the engine from now on follow the real schedule: Day 1, 3, 7, 15 and 21.'
        : 'A whole follow-up cycle will take about a minute instead of 21 days. Use it for demos only.'}</p>
      <p className="mt-2">It applies to leads handed to the engine from now on. Cycles already running keep the speed they started with. The change is logged.</p>
      {switchError && <p role="alert" className="mt-3 text-hot">{switchError}</p>}
    </Modal>}
  </div>;
}

/** Follow-ups: the automatic WhatsApp cycle, and the to-dos people set for themselves. The choice is mirrored to the address (?view=todos&tab=today). */
export function FollowUpsScreen() {
  const sp = useSearchParams();
  const [view, setView] = useState<'cycle' | 'todos'>(sp.get('view') === 'todos' ? 'todos' : 'cycle');
  const [todoTab, setTodoTab] = useState<TodoTab>(isTodoTab(sp.get('tab')) ? (sp.get('tab') as TodoTab) : 'overdue');
  const mirror = (v: 'cycle' | 'todos', t: TodoTab) => {
    const u = new URL(window.location.href); u.search = '';
    if (v === 'todos') { u.searchParams.set('view', 'todos'); u.searchParams.set('tab', t); }
    window.history.replaceState(null, '', u.pathname + u.search);
  };
  const OPTIONS = [{ id: 'cycle' as const, label: 'Automatic cycle' }, { id: 'todos' as const, label: 'To-dos' }];
  return <div className="mx-auto max-w-[1400px]">
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <h1 className="page-title">Follow-ups</h1>
      <div role="tablist" aria-label="Follow-up kind" className="inline-flex rounded-xl border border-line bg-card p-1">
        {OPTIONS.map((o) => <button key={o.id} role="tab" aria-selected={view === o.id} onClick={() => { setView(o.id); mirror(o.id, todoTab); }}
          className={cx('rounded-lg px-3.5 py-1.5 text-sm font-medium transition', view === o.id ? 'bg-brand-soft text-brand' : 'text-muted hover:text-ink')}>{o.label}</button>)}
      </div>
    </div>
    {view === 'cycle' ? <CycleView /> : <>
      <p className="mb-4 text-sm text-muted">Calls and messages people on your team set for themselves. Each to-do belongs to the lead&apos;s owner. Nothing is sent automatically, and reminders stay inside the app.</p>
      <TodosView initialTab={todoTab} onTab={(t) => { setTodoTab(t); mirror('todos', t); }} />
    </>}
  </div>;
}
