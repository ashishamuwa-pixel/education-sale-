'use client';
import Link from 'next/link';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarCheck, ChevronLeft, ChevronRight, MessageCircle, Plus, Search, SearchX, X } from 'lucide-react';
import { api } from '@/lib/api';
import { dayHeading, fmtDate, fmtTime, istDay } from '@/lib/format';
import type { BookResult, CounsellingItem, CounsellingList, CounsellingTab, Filters, SessionKind } from '@/lib/types';
import { BookModal } from './session-dialogs';
import { FILTER_SEARCH, FILTER_SELECT, FilterChips } from './filter-ui';
import { BOOKED_VIA, SessionActions, StateChip, useCanAct } from './session-actions';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, SampleBadge, SimulatedBadge, Skeleton } from './ui';

const SELECT = FILTER_SELECT;
const POLL_MS = 15000;
const TABS: { id: CounsellingTab; label: string }[] = [
  { id: 'upcoming', label: 'Upcoming' }, { id: 'today', label: 'Today' }, { id: 'needs_outcome', label: 'Needs an outcome' },
  { id: 'completed', label: 'Completed' }, { id: 'no_show', label: 'No show' }, { id: 'cancelled', label: 'Cancelled' }, { id: 'all', label: 'All' },
];
const PERIODS = [{ v: 7, label: 'Last 7 days' }, { v: 30, label: 'Last 30 days' }, { v: 90, label: 'Last 90 days' }, { v: 0, label: 'All time' }];
const EMPTY: Record<CounsellingTab, string> = {
  upcoming: 'Nothing is booked ahead. Book a session, or leads confirm one by replying 1 on WhatsApp.', today: 'No sessions today.',
  needs_outcome: 'Nothing is waiting. Every session that has happened has been recorded.', completed: 'No completed sessions in this period.',
  no_show: 'No no-shows in this period.', cancelled: 'No cancelled sessions in this period.', all: 'No sessions in this period.',
};

function usePoll(fn: () => void, ms: number) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) ref.current(); }, ms); return () => clearInterval(t); }, [ms]);
}

export function CounsellingScreen() {
  const me = useMe();
  const canAct = useCanAct();
  const [tab, setTab] = useState<CounsellingTab>('upcoming');
  const [days, setDays] = useState(30);
  const [courseId, setCourseId] = useState(''); const [kind, setKind] = useState(''); const [counsellorId, setCounsellorId] = useState('');
  const [q, setQ] = useState(''); const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<CounsellingList | null>(null);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [booking, setBooking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  useEffect(() => { api<Filters>('/leads/filters').then(setFilters).catch(() => undefined); }, []);

  const qs = useMemo(() => {
    const u = new URLSearchParams({ tab, days: String(days) });
    if (query) u.set('q', query); if (courseId) u.set('courseId', courseId); if (kind) u.set('kind', kind); if (counsellorId) u.set('counsellorId', counsellorId); if (page > 1) u.set('page', String(page));
    return u.toString();
  }, [tab, days, query, courseId, kind, counsellorId, page]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    api<CounsellingList>('/counselling?' + qs).then((d) => { if (id === requestId.current) { setList(d); setError(null); } }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [qs]);
  useEffect(load, [load]);
  usePoll(load, POLL_MS);

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const filtered = query !== '' || courseId !== '' || kind !== '' || counsellorId !== '';
  const clear = () => { setQ(''); setQuery(''); setCourseId(''); setKind(''); setCounsellorId(''); setPage(1); };
  const booked = (r: BookResult, k: SessionKind) => {
    setBooking(false);
    setNotice(`${r.moved ? 'Moved the' : 'Booked a'} ${k === 'counselling' ? 'counselling session' : 'demo lecture'}.${r.clash ? ' This counsellor has another session at that time.' : ''}`);
    load();
  };

  return <div className="mx-auto max-w-[1400px]">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="page-title">Counselling</h1>
        <p className="text-sm text-muted">Counselling sessions and demo lectures{me.role === 'counsellor' ? ' for your leads and the unassigned ones' : ''}. Times are India time.</p></div>
      <Button variant="primary" onClick={() => { setNotice(null); setBooking(true); }}><Plus size={16} aria-hidden /> Book a session</Button>
    </div>

    {notice && <div role="status" className="mb-4 flex items-center justify-between gap-3 rounded-xl bg-good-soft px-4 py-2.5 text-sm text-good">
      <span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss" className="rounded-lg p-1 hover:bg-card/50"><X size={16} /></button></div>}

    {list && <div className="mb-4 grid grid-cols-3 gap-3" aria-label="Sessions at a glance">
      {([['Today', list.counts.today, false], ['Upcoming', list.counts.upcoming, false], ['Needs an outcome', list.counts.needs_outcome, list.counts.needs_outcome > 0]] as const).map(([label, n, warn]) =>
        <Card key={label} className="px-4 py-3"><p className="min-h-9 text-[13px] leading-[1.15rem] text-muted sm:min-h-0">{label}</p><p className={cx('mt-1 text-[1.75rem] font-semibold leading-none tabular-nums', warn && 'text-warm')}>{n}</p></Card>)}
    </div>}

    <Card className="overflow-hidden">
      <div role="tablist" aria-label="Sessions" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
        {TABS.map((t) => {
          const on = tab === t.id;
          return <button key={t.id} role="tab" aria-selected={on} onClick={() => { setTab(t.id); setPage(1); }}
            className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}{list && <span className={cx('rounded-full px-2 py-0.5 text-xs tabular-nums', on ? 'bg-brand-soft text-brand' : (t.id === 'needs_outcome' && list.counts.needs_outcome > 0 ? 'bg-warm-soft text-warm' : 'bg-sunken text-muted'))}>{list.counts[t.id]}</span>}</button>;
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <label className="relative min-w-52 flex-1"><span className="sr-only">Search sessions by lead name</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" maxLength={80}
            className={FILTER_SEARCH} /></label>
        <select aria-label="Kind" className={SELECT} value={kind} onChange={(e) => { setKind(e.target.value); setPage(1); }}>
          <option value="">All kinds</option><option value="counselling">Counselling</option><option value="demo_lecture">Demo lecture</option></select>
        <select aria-label="Course" className={SELECT} value={courseId} onChange={(e) => { setCourseId(e.target.value); setPage(1); }}>
          <option value="">All courses</option>{filters?.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        {me.role !== 'counsellor' && <select aria-label="Counsellor" className={SELECT} value={counsellorId} onChange={(e) => { setCounsellorId(e.target.value); setPage(1); }}>
          <option value="">All counsellors</option>{filters?.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
        <select aria-label="Period" className={SELECT} value={days} onChange={(e) => { setDays(Number(e.target.value)); setPage(1); }}>
          {PERIODS.map((p) => <option key={p.v} value={p.v}>{p.label}</option>)}</select>
      </div>
      <FilterChips chips={[
          ...(query ? [{ key: 'q', label: `Search: “${query.length > 24 ? query.slice(0, 24) + '…' : query}”` }] : []),
          ...(kind ? [{ key: 'kind', label: `Kind: ${kind === 'demo_lecture' ? 'Demo lecture' : 'Counselling'}` }] : []),
          ...(courseId ? [{ key: 'course', label: `Course: ${filters?.courses.find((c) => c.id === courseId)?.name ?? 'selected course'}` }] : []),
          ...(counsellorId ? [{ key: 'counsellor', label: `Counsellor: ${filters?.people.find((p) => p.id === counsellorId)?.name ?? 'selected person'}` }] : []),
          ...(days !== 30 ? [{ key: 'days', label: `Period: ${PERIODS.find((p) => p.v === days)?.label ?? days}` }] : []),
        ]}
        onRemove={(k) => { if (k === 'q') { setQ(''); setQuery(''); } if (k === 'kind') setKind(''); if (k === 'course') setCourseId(''); if (k === 'counsellor') setCounsellorId(''); if (k === 'days') setDays(30); setPage(1); }}
        onClear={() => { clear(); setDays(30); }} />

      {error ? <div className="p-4"><ErrorState message={error} onRetry={load} /></div>
        : !list ? <div className="space-y-2 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
        : list.items.length === 0 ? (filtered
          ? <EmptyState icon={<SearchX size={22} />} title="No sessions match" action={<Button onClick={clear}>Clear filters</Button>}>Try another tab, course or name.</EmptyState>
          : <EmptyState icon={<CalendarCheck size={22} />} title="No sessions here" action={tab === 'upcoming' ? <Button variant="primary" onClick={() => setBooking(true)}>Book a session</Button> : undefined}>{EMPTY[tab]}</EmptyState>)
        : <ul>{list.items.map((s, i) => <Fragment key={s.id}>
            {(i === 0 || istDay(list.items[i - 1]!.startsAt) !== istDay(s.startsAt)) &&
              <li className="eyebrow sticky top-14 z-10 border-b border-line bg-sunken/90 px-4 py-2 backdrop-blur" aria-hidden>
                {dayHeading(s.startsAt)}<span className="ml-2 font-normal normal-case tracking-normal text-faint">{fmtDate(s.startsAt)}</span></li>}
            <Row s={s} canAct={canAct(s, s.leadOwnerId)} onChanged={load} />
          </Fragment>)}</ul>}

      {list && list.total > list.pageSize && <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
        <span>Page {page} of {pages} · {list.total} sessions</span>
        <div className="flex gap-1.5">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></Button>
          <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></Button>
        </div>
      </div>}
    </Card>

    {booking && <BookModal onClose={() => setBooking(false)} onDone={booked} />}
  </div>;
}

function Row({ s, canAct, onChanged }: { s: CounsellingItem; canAct: boolean; onChanged: () => void }) {
  const end = new Date(Date.parse(s.startsAt) + s.durationMin * 60_000).toISOString();
  return <li className="grid gap-3 border-b border-line/60 px-4 py-3 last:border-b-0 hover:bg-sunken/30 md:grid-cols-[9.5rem_minmax(0,1.3fr)_minmax(0,1.5fr)_auto] md:items-start md:gap-5">
    <div className="w-fit rounded-lg bg-sunken px-3 py-1.5 leading-tight md:w-auto"><p className="text-sm font-semibold tabular-nums">{fmtTime(s.startsAt)}</p><p className="text-xs text-muted">to {fmtTime(end)} · {s.durationMin} min</p></div>
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/leads/${s.leadId}`} className="truncate text-sm font-semibold hover:text-brand hover:underline">{s.name}</Link>
        {s.isSample && <SampleBadge label="Sample" />}{s.simulated && <SimulatedBadge />}
      </div>
      <p className="mt-0.5 truncate text-xs text-muted">{s.kind === 'demo_lecture' ? 'Demo lecture' : 'Counselling'}{s.courseName ? ` · ${s.courseName}` : ''}</p>
      <Link href={`/inbox?lead=${s.leadId}`} className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><MessageCircle size={12} aria-hidden /> Chat</Link>
    </div>
    <div className="min-w-0">
      <StateChip state={s.state} />
      <p className="mt-1 text-sm text-muted">{s.counsellorName ? `With ${s.counsellorName}` : 'No counsellor set'} · booked {BOOKED_VIA[s.bookedVia] ?? s.bookedVia}</p>
      {s.note && <p className="mt-1 line-clamp-2 text-xs text-faint">Note: {s.note}</p>}
    </div>
    <div className="md:max-w-[16rem] md:justify-self-end">
      <SessionActions session={{ id: s.id, name: s.name, kind: s.kind, startsAt: s.startsAt, durationMin: s.durationMin, counsellorId: s.counsellorId, counsellorName: s.counsellorName, note: s.note }}
        state={s.state} canAct={canAct} onChanged={onChanged} />
    </div>
  </li>;
}
