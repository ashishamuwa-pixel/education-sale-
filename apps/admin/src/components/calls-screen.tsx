'use client';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronDown, FileUp, PhoneCall, Search, SearchX } from 'lucide-react';
import { api } from '@/lib/api';
import { CALL_STATUS_LABEL, OUTCOME_LABEL, fmtDateTime, fmtDuration, languageLabel } from '@/lib/format';
import { percentText } from '@/lib/home';
import type { CallRow, CallsList } from '@/lib/types';
import { FILTER_SEARCH, FILTER_SELECT, FilterChips } from './filter-ui';
import { ImportCallsModal } from './call-import';
import { CallRequests } from './call-requests';
import { useMe } from './shell';
import { Transcript } from './transcript';
import { Button, Card, cx, EmptyState, ErrorState, SampleBadge, SimulatedBadge, Skeleton, TempChip } from './ui';

const SELECT = FILTER_SELECT;
const PERIOD_LABEL: Record<string, string> = { '1': 'Last 24 hours', '7': 'Last 7 days', '30': 'Last 30 days' };
const EMPTY = { q: '', status: '', outcome: '', temperature: '', days: '30' };

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return <Card className="px-4 py-3.5"><p className="text-[13px] text-muted">{label}</p><p className="mt-1.5 text-[1.75rem] font-semibold leading-none tracking-tight tabular-nums">{value}</p><p className="mt-1.5 min-h-4 text-xs text-muted">{note}</p></Card>;
}
const statusChip = (s: CallRow['status']) => <span className={cx('whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium', s === 'answered' ? 'bg-good-soft text-good' : s === 'failed' ? 'bg-hot-soft text-hot' : 'bg-sunken text-muted')}>{CALL_STATUS_LABEL[s] ?? s}</span>;

export function CallsScreen() {
  const [f, setF] = useState(EMPTY);
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CallsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const me = useMe();
  const [importing, setImporting] = useState(false);
  const [requestsVersion, setRequestsVersion] = useState(0);   // bumped after an import so the request panel above reads the new results

  useEffect(() => { const t = setTimeout(() => { setF((x) => (x.q === q ? x : { ...x, q })); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const query = useMemo(() => { const u = new URLSearchParams(); for (const [k, v] of Object.entries(f)) if (v) u.set(k, v); if (page > 1) u.set('page', String(page)); return u.toString(); }, [f, page]);
  const load = useCallback(() => {
    setError(null);
    let live = true;
    api<CallsList>('/calls' + (query ? '?' + query : '')).then((d) => { if (live) setData(d); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [query]);
  useEffect(load, [load]);

  const change = (patch: Partial<typeof EMPTY>) => { setF((x) => ({ ...x, ...patch })); setPage(1); setOpen(null); };
  const filtered = f.q !== '' || f.status !== '' || f.outcome !== '' || f.temperature !== '' || f.days !== '30';
  const clear = () => { setQ(''); setF(EMPTY); setPage(1); };
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const s = data?.summary;
  const allSimulated = !!s && s.calls > 0 && s.simulated === s.calls;

  return <div className="mx-auto max-w-[1400px]">
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="page-title">AI Calls</h1><p className="text-sm text-muted">Every call the AI made, with what was said and how it ended.</p></div>
      {me.role !== 'counsellor' && <Button onClick={() => setImporting(true)}><FileUp size={16} /> Import from Bolify</Button>}
    </div>
    {importing && <ImportCallsModal onClose={() => setImporting(false)} onDone={() => { load(); setRequestsVersion((v) => v + 1); }} />}

    <CallRequests key={requestsVersion} />

    <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label="Totals for the calls shown">
      {s ? <>
        <Tile label="Calls" value={String(s.calls)} note={`${s.leads} ${s.leads === 1 ? 'lead' : 'leads'}`} />
        <Tile label="Answered" value={String(s.answered)} note={s.calls ? `${percentText(s.answered, s.calls)} of calls` : undefined} />
        <Tile label="Average length" value={s.answered ? fmtDuration(s.avgDurationSec) : '—'} note="Answered calls only" />
        <Tile label="Hot" value={String(s.hot)} note="Calls scored Hot" />
      </> : Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-24" />)}
    </div>
    {data?.engine && me.role !== 'counsellor' && (data.engine.mode === 'mock' || (data.engine.mode === 'bolify' && !data.engine.ready)) && <p role="status" className="mb-4 rounded-xl border border-warm/40 bg-warm-soft px-4 py-2.5 text-sm text-ink">
      {data.engine.mode === 'mock'
        ? <><strong>AI calling is in simulated mode on the server.</strong> A new lead gets a pretend call and no real call goes out. An admin sets <code>ENGINE_MODE</code> to <code>bolify</code> in Render (Environment) to place real calls.</>
        : <><strong>AI calling is on, but Bolify is not fully set up.</strong> Calls wait until these are set in Render: {data.engine.missing.join(', ')}.</>}</p>}
    {allSimulated && <p className="mb-4 rounded-xl border border-dashed border-faint/60 bg-card px-4 py-2.5 text-sm text-muted">Every call here was made by the <strong>simulated engine</strong>. No real call was placed and no real person was reached.</p>}

    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <label className="relative min-w-52 flex-1"><span className="sr-only">Search by lead name</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by lead name" maxLength={80} className={FILTER_SEARCH} /></label>
        <select aria-label="Status" className={SELECT} value={f.status} onChange={(e) => change({ status: e.target.value })}><option value="">Any status</option><option value="answered">Answered</option><option value="not_answered">Not answered</option><option value="failed">Failed</option></select>
        <select aria-label="Outcome" className={SELECT} value={f.outcome} onChange={(e) => change({ outcome: e.target.value })}><option value="">Any outcome</option>{Object.entries(OUTCOME_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <select aria-label="Temperature" className={SELECT} value={f.temperature} onChange={(e) => change({ temperature: e.target.value })}><option value="">Any temperature</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cool">Cool</option></select>
        <select aria-label="Period" className={SELECT} value={f.days} onChange={(e) => change({ days: e.target.value })}><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="0">All time</option></select>
      </div>
      <FilterChips chips={[
          ...(f.q ? [{ key: 'q', label: `Search: “${f.q.length > 24 ? f.q.slice(0, 24) + '…' : f.q}”` }] : []),
          ...(f.status ? [{ key: 'status', label: `Status: ${CALL_STATUS_LABEL[f.status] ?? f.status}` }] : []),
          ...(f.outcome ? [{ key: 'outcome', label: `Outcome: ${OUTCOME_LABEL[f.outcome] ?? f.outcome}` }] : []),
          ...(f.temperature ? [{ key: 'temperature', label: `Temperature: ${f.temperature[0]!.toUpperCase()}${f.temperature.slice(1)}` }] : []),
          ...(f.days !== '30' ? [{ key: 'days', label: `Period: ${PERIOD_LABEL[f.days] ?? 'All time'}` }] : []),
        ]}
        onRemove={(k) => { if (k === 'q') { setQ(''); change({ q: '' }); } else change({ [k]: k === 'days' ? '30' : '' } as Partial<typeof EMPTY>); }} onClear={clear} />

      {error ? <div className="p-4"><ErrorState message={error} onRetry={load} /></div>
        : !data ? <div className="space-y-3 p-4">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div>
        : data.items.length === 0 ? (filtered
          ? <EmptyState icon={<SearchX size={22} />} title="No calls match these filters" action={<Button onClick={clear}>Clear filters</Button>}>Try a different period or remove a filter.</EmptyState>
          : <EmptyState icon={<PhoneCall size={22} />} title="No calls yet">The first call goes out about 2 minutes after a lead arrives, between 9 AM and 8 PM.</EmptyState>)
        : <>
          <div className="hidden grid-cols-[minmax(0,2.2fr)_repeat(4,minmax(0,1fr))_auto] gap-x-4 border-b border-line bg-sunken/50 px-4 py-2 text-xs text-muted md:grid" aria-hidden>
            <span>Lead</span><span>Status</span><span>Outcome</span><span>Temperature</span><span>When</span><span className="w-[18px]" /></div>
          <ul className="divide-y divide-line">
            {data.items.map((c) => {
              const isOpen = open === c.id;
              return <li key={c.id}>
                <button onClick={() => setOpen(isOpen ? null : c.id)} aria-expanded={isOpen}
                  className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-2 px-4 py-3 text-left transition hover:bg-sunken/60 md:grid-cols-[minmax(0,2.2fr)_repeat(4,minmax(0,1fr))_auto]">
                  <span className="min-w-0 leading-tight"><span className="flex items-center gap-2"><span className="truncate text-sm font-medium">{c.leadName}</span>{c.leadIsSample && <SampleBadge label="Sample" />}</span>
                    <span className="mt-0.5 block truncate text-xs text-muted">{c.courseName ?? 'No course'} · Call {c.attempt}{c.language ? ` · ${languageLabel(c.language)}` : ''}</span></span>
                  <span className="hidden md:block">{statusChip(c.status)}</span>
                  <span className="hidden text-sm md:block">{c.outcome ? OUTCOME_LABEL[c.outcome] ?? c.outcome : <span className="text-faint">—</span>}</span>
                  <span className="hidden md:block"><TempChip temperature={c.temperature} /></span>
                  <span className="hidden text-sm leading-tight text-muted md:block">{c.startedAt ? fmtDateTime(c.startedAt) : '—'}<span className="block text-xs">{c.durationSec ? fmtDuration(c.durationSec) : ''}</span></span>
                  <ChevronDown size={18} className={cx('text-faint transition', isOpen && 'rotate-180')} aria-hidden />
                  <span className="col-span-2 flex flex-wrap items-center gap-2 md:hidden">{statusChip(c.status)}<TempChip temperature={c.temperature} /><span className="text-xs text-muted">{c.startedAt ? fmtDateTime(c.startedAt) : ''}{c.durationSec ? ` · ${fmtDuration(c.durationSec)}` : ''}</span></span>
                </button>
                {isOpen && <div className="space-y-3 border-t border-line/70 bg-page/50 px-4 py-4">
                  <div className="flex flex-wrap items-center gap-2">{c.simulated && <SimulatedBadge />}{c.outcome && <span className="text-sm text-muted">Outcome: <span className="font-medium text-ink">{OUTCOME_LABEL[c.outcome] ?? c.outcome}</span></span>}
                    <Link href={`/leads/${c.leadId}`} className="ml-auto text-sm font-medium text-brand hover:underline">Open lead</Link></div>
                  {c.summary && <p className="whitespace-pre-line text-sm">{c.summary}</p>}
                  {c.recordingUrl?.startsWith('https://') && <div className="space-y-1.5">
                    <p className="text-xs font-medium text-muted">Recording</p>
                    <audio controls preload="none" src={c.recordingUrl} className="w-full max-w-xl" aria-label={`Recording of call ${c.attempt} with ${c.leadName}`} />
                    <a href={c.recordingUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-brand hover:underline">Open the recording in a new tab</a>
                  </div>}
                  {c.transcript ? <Transcript text={c.transcript} /> : <p className="text-sm text-muted">{c.status === 'answered' ? 'No transcript was kept for this call.' : 'Nobody answered, so there is no transcript.'}</p>}
                </div>}
              </li>;
            })}
          </ul>
          <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
            <span>Page {page} of {pages} · {data.total} {data.total === 1 ? 'call' : 'calls'}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => { setPage(page - 1); setOpen(null); }} aria-label="Previous page"><ChevronLeft size={16} /> Previous</Button>
              <Button size="sm" disabled={page >= pages} onClick={() => { setPage(page + 1); setOpen(null); }} aria-label="Next page">Next <ChevronRight size={16} /></Button>
            </div>
          </div>
        </>}
    </Card>
  </div>;
}
