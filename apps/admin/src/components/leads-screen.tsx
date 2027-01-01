'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Phone, Plus, Search, SearchX, Trash2, UserPlus, Users } from 'lucide-react';
import { STAGES } from '@crm/shared/stages';
import { SOURCES } from '@crm/shared/domain';
import { api } from '@/lib/api';
import { OUTCOME_LABEL, ago, fmtDuration, sourceLabel } from '@/lib/format';
import type { Filters, Lead, LeadList } from '@/lib/types';
import { activeChips } from '@/lib/views';
import { FILTER_SEARCH, FILTER_SELECT, FilterChips, SavedViews } from './filter-ui';
import { AddLeadModal, AssignModal, DeletedLeadsModal } from './lead-dialogs';
import { useMe } from './shell';
import { TestModeBanner } from './test-mode-banner';
import { Avatar, Button, Card, cx, EmptyState, ErrorState, SampleBadge, Skeleton, StageChip, TempChip } from './ui';

const PARAMS = ['q', 'stage', 'temperature', 'source', 'courseId', 'owner', 'page'] as const;
const SELECT = FILTER_SELECT;
const VIEW_KEYS = ['stage', 'temperature', 'source', 'courseId', 'owner'] as const;   // what a saved view keeps (never the search text)

export function LeadsScreen() {
  const me = useMe();
  const router = useRouter();
  const sp = useSearchParams();
  // The filters live in this screen's own state and are mirrored to the address, so two quick changes (a tab, then typing) never overwrite each other.
  // The address wins only when the person moved through history (Back / Forward), which is a value this screen did not write.
  const fromUrl = useCallback((u: URLSearchParams) => Object.fromEntries(PARAMS.map((k) => [k, u.get(k) ?? ''])) as Record<(typeof PARAMS)[number], string>, []);
  const [params, setParams] = useState(() => fromUrl(sp));
  const latest = useRef(params);
  const written = useRef(new Set<string>());
  const [data, setData] = useState<LeadList | null>(null);
  const [filters, setFilters] = useState<Filters | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState(params.q ?? '');
  const [picked, setPicked] = useState<Map<string, Lead>>(new Map());   // the leads ticked on this page (managers and admins only)
  const [assigning, setAssigning] = useState(false);
  const [adding, setAdding] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const canBulk = me.role !== 'counsellor';

  const toQuery = (p: Record<string, string>) => { const u = new URLSearchParams(); for (const k of PARAMS) if (p[k]) u.set(k, p[k]!); return u.toString(); };
  useEffect(() => {
    const now = sp.toString();
    if (written.current.has(now)) { if (now === toQuery(latest.current)) written.current.clear(); return; }   // our own change arriving
    const adopted = fromUrl(sp); latest.current = adopted; setParams(adopted); setSearch(adopted.q);
  }, [sp, fromUrl]);

  const setParam = useCallback((patch: Record<string, string>) => {
    const next = { ...latest.current, ...patch };
    if (!('page' in patch)) next.page = '';   // a new filter starts again at page 1
    latest.current = next; setParams(next);
    const qs = toQuery(next); written.current.add(qs);
    router.replace('/leads' + (qs ? '?' + qs : ''), { scroll: false });
  }, [router]);

  // The search box waits a moment after typing, then puts its text in the filters.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => { if (search !== latest.current.q) setParam({ q: search }); }, 300);
    return () => clearTimeout(t);
  }, [search, setParam]);

  const clearAll = () => { setSearch(''); latest.current = fromUrl(new URLSearchParams()); setParams(latest.current); written.current.add(''); router.replace('/leads'); };

  useEffect(() => { setPicked(new Map()); }, [params]);   // a new filter or page starts a fresh selection
  const toggle = useCallback((l: Lead) => setPicked((m) => { const n = new Map(m); if (n.has(l.id)) n.delete(l.id); else n.set(l.id, l); return n; }), []);
  const query = useMemo(() => toQuery(params), [params]);
  const load = useCallback(() => {
    setError(null);
    api<LeadList>('/leads' + (query ? '?' + query : '')).then(setData).catch((e) => setError(e.message));
  }, [query]);
  useEffect(load, [load]);
  // A message left by the page that sent us here (after deleting a lead). Shown once.
  useEffect(() => {
    try { const m = sessionStorage.getItem('crm-flash'); if (m) { sessionStorage.removeItem('crm-flash'); setNotice(m); } } catch { /* no notice */ }
  }, []);
  useEffect(() => { api<Filters>('/leads/filters').then(setFilters).catch(() => undefined); }, []);

  const chips = activeChips(params, { courses: filters?.courses, people: filters?.people, meId: me.id });
  const removeChip = (key: string) => { if (key === 'q') setSearch(''); setParam({ [key]: '' }); };
  const applyView = (f: Record<string, string>) => setParam({ stage: '', temperature: '', source: '', courseId: '', owner: '', ...f });
  const allOnPage = !!data && data.items.length > 0 && data.items.every((l) => picked.has(l.id));
  const hasFilter = PARAMS.some((k) => k !== 'page' && params[k]);
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const page = Number(params.page) || 1;
  const allCount = data ? Object.values(data.stageCounts).reduce((a, b) => a + b, 0) : 0;

  return <div className="mx-auto max-w-[1400px]">
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div><h1 className="page-title">Leads</h1>
        <p className="text-sm text-muted">{me.role === 'counsellor' ? 'Your leads and the ones nobody owns yet' : 'Every lead in the business'}{data ? ` · ${data.total} shown` : ''}</p></div>
      <div className="flex flex-wrap gap-2">
        {me.role === 'admin' && <Button onClick={() => setShowDeleted(true)}><Trash2 size={16} /> Deleted leads</Button>}
        <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} /> Add lead</Button>
      </div>
    </div>

    <TestModeBanner className="mb-4" />

    <Card className="overflow-hidden">
      <div role="tablist" aria-label="Stage" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
        {[{ id: '', label: 'All', n: allCount }, ...STAGES.map((s) => ({ id: s.id as string, label: s.label, n: data?.stageCounts[s.id] ?? 0 }))].map((t) => {
          const on = (params.stage ?? '') === t.id;
          return <button key={t.id} role="tab" aria-selected={on} onClick={() => setParam({ stage: t.id })}
            className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
            {t.label}{data && <span className={cx('rounded-full px-2 py-0.5 text-xs', on ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted')}>{t.n}</span>}</button>;
        })}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
        <label className="relative min-w-52 flex-1"><span className="sr-only">Search leads</span>
          <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, email or number" maxLength={80}
            className={FILTER_SEARCH} /></label>
        <select aria-label="Temperature" className={SELECT} value={params.temperature} onChange={(e) => setParam({ temperature: e.target.value })}>
          <option value="">Any temperature</option><option value="hot">Hot</option><option value="warm">Warm</option><option value="cool">Cool</option></select>
        <select aria-label="Course" className={SELECT} value={params.courseId} onChange={(e) => setParam({ courseId: e.target.value })}>
          <option value="">All courses</option>{filters?.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        <select aria-label="Source" className={SELECT} value={params.source} onChange={(e) => setParam({ source: e.target.value })}>
          <option value="">All sources</option>{SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
        <select aria-label="Owner" className={SELECT} value={params.owner} onChange={(e) => setParam({ owner: e.target.value })}>
          <option value="">Any owner</option><option value="me">Mine</option><option value="unassigned">Unassigned</option>
          {filters?.people.filter((p) => p.id !== me.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <SavedViews screen="leads" keys={VIEW_KEYS} current={params} onApply={applyView} />
      </div>
      <FilterChips chips={chips} onRemove={removeChip} onClear={clearAll} />

      {notice && <p role="status" className="border-b border-line bg-good-soft px-4 py-2.5 text-sm text-good">{notice}</p>}
      {canBulk && picked.size > 0 && <div className="flex flex-wrap items-center gap-2 border-b border-line bg-brand-soft/50 px-4 py-2.5 text-sm">
        <span className="font-medium">{picked.size} selected</span>
        <Button size="sm" variant="primary" onClick={() => setAssigning(true)}><UserPlus size={14} /> Assign to…</Button>
        <Button size="sm" variant="ghost" onClick={() => setPicked(new Map())}>Clear selection</Button>
        {picked.size >= 100 && <span className="text-xs text-muted">That is the most you can assign at once.</span>}</div>}
      {error ? <div className="p-4"><ErrorState message={error} onRetry={load} /></div>
        : !data ? <div className="space-y-3 p-4">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14" />)}</div>
        : data.items.length === 0 ? (hasFilter
          ? <EmptyState icon={<SearchX size={22} />} title="No leads match these filters" action={<Button onClick={clearAll}>Clear filters</Button>}>Try a different search or remove a filter.</EmptyState>
          : <EmptyState icon={<Users size={22} />} title="No leads yet">Leads appear here the moment one is captured from a form, an ad, WhatsApp, Google or a CSV file.</EmptyState>)
        : <>
          <div className="hidden overflow-x-auto md:block">
            <table className="w-full text-left text-sm">
              <thead className="bg-sunken/50 text-xs text-muted"><tr className="border-b border-line">
                {canBulk && <th scope="col" className="w-10 px-3 py-3"><input type="checkbox" aria-label="Select all leads on this page" checked={allOnPage} onChange={() => setPicked(allOnPage ? new Map() : new Map(data.items.slice(0, 100).map((l) => [l.id, l])))} /></th>}
                {['Lead', 'Stage', 'Temperature', 'Source', 'Owner', 'Last call', 'Next step', 'Activity'].map((h) => <th key={h} scope="col" className={cx('px-3 py-2.5 font-medium whitespace-nowrap', h === 'Next step' && 'hidden 2xl:table-cell')}>{h}</th>)}</tr></thead>
              <tbody>{data.items.map((l) => <Row key={l.id} lead={l} pick={canBulk ? { on: picked.has(l.id), toggle } : undefined} />)}</tbody>
            </table>
          </div>
          <ul className="divide-y divide-line md:hidden">{data.items.map((l) => <CardRow key={l.id} lead={l} pick={canBulk ? { on: picked.has(l.id), toggle } : undefined} />)}</ul>
          <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-muted">
            <span>Page {page} of {pages}</span>
            <div className="flex gap-2">
              <Button size="sm" disabled={page <= 1} onClick={() => setParam({ page: String(page - 1) })} aria-label="Previous page"><ChevronLeft size={16} /> Previous</Button>
              <Button size="sm" disabled={page >= pages} onClick={() => setParam({ page: String(page + 1) })} aria-label="Next page">Next <ChevronRight size={16} /></Button>
            </div>
          </div>
        </>}
    </Card>
    {showDeleted && <DeletedLeadsModal onClose={() => setShowDeleted(false)} onRestored={(name) => { setNotice(`${name} is back in the lists. Its automatic calls and messages stay stopped.`); load(); }} />}
    {adding && <AddLeadModal onClose={() => setAdding(false)} onCreated={(id) => router.push(`/leads/${id}`)} />}
    {assigning && <AssignModal leads={[...picked.values()].map((l) => ({ id: l.id, name: l.name, ownerId: l.ownerId, takenOver: !!l.takenOverBy }))} onClose={() => setAssigning(false)}
      onDone={(r) => {
        setAssigning(false); setPicked(new Map());
        const parts = [r.changed ? `Assigned ${r.changed} ${r.changed === 1 ? 'lead' : 'leads'} to ${r.to}.` : `Nothing was changed.`];
        if (r.unchanged) parts.push(`${r.unchanged} already ${r.unchanged === 1 ? 'was' : 'were'} there.`);
        if (r.blocked) parts.push(`${r.blocked} could not be moved (a person has taken over the chat, or the lead is no longer available).`);
        setNotice(parts.join(' ')); load();
      }} />}
  </div>;
}

function LeadName({ lead }: { lead: Lead }) {
  return <div className="flex items-center gap-3">
    <Avatar name={lead.name} />
    <div className="min-w-0 leading-tight">
      <p className="flex items-center gap-2 font-medium"><span className="truncate">{lead.name}</span>{lead.isSample && <SampleBadge label="Sample" />}</p>
      <p className="flex items-center gap-1 whitespace-nowrap text-xs text-muted"><Phone size={11} aria-hidden /><span className="tabular-nums">{lead.phone}</span></p>
      {lead.courseName && <p className="max-w-44 truncate text-xs text-muted">{lead.courseName}</p>}
    </div>
  </div>;
}
const lastCall = (l: Lead) => l.lastCallAt
  ? <><span className="block">{OUTCOME_LABEL[l.lastCallOutcome ?? ''] ?? (l.lastCallOutcome === 'not_answered' ? 'Not answered' : 'Call made')}</span>
      <span className="whitespace-nowrap text-xs text-muted">{ago(l.lastCallAt)}{l.lastCallDurationSec ? ` · ${fmtDuration(l.lastCallDurationSec)}` : ''}{l.callAttempts > 1 ? ` · try ${l.callAttempts}` : ''}</span></>
  : <span className="text-faint">{l.callAttempts ? `${l.callAttempts} tries, no answer` : 'No call yet'}</span>;

type Pick = { on: boolean; toggle: (l: Lead) => void };
const Tick = ({ lead, pick }: { lead: Lead; pick: Pick }) => <input type="checkbox" aria-label={`Select ${lead.name}`} checked={pick.on} onChange={() => pick.toggle(lead)} onClick={(e) => e.stopPropagation()} />;

function Row({ lead: l, pick }: { lead: Lead; pick?: Pick }) {
  const router = useRouter();
  const owner = l.takenOverByName ? <span title="A person has taken over">{l.takenOverByName} <span className="text-xs text-violet">(took over)</span></span> : l.ownerName ?? <span className="text-faint">Unassigned</span>;
  // The whole row opens the lead; the name is still a real link, so the keyboard and "open in new tab" work.
  return <tr onClick={() => router.push(`/leads/${l.id}`)} className="cursor-pointer border-b border-line/70 last:border-0 hover:bg-sunken/60">
    {pick && <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}><Tick lead={l} pick={pick} /></td>}
    <td className="px-3 py-2.5"><Link href={`/leads/${l.id}`} className="block"><LeadName lead={l} /></Link></td>
    <td className="px-3 py-2.5"><StageChip stage={l.stage} /></td>
    <td className="px-3 py-2.5"><TempChip temperature={l.temperature} /></td>
    <td className="px-3 py-2.5 text-muted">{sourceLabel(l.source)}</td>
    <td className="max-w-36 px-3 py-2.5">{owner}</td>
    <td className="px-3 py-2.5">{lastCall(l)}</td>
    <td className="hidden max-w-48 truncate px-3 py-2.5 text-muted 2xl:table-cell" title={l.nextStep ?? ''}>{l.nextStep ?? '—'}</td>
    <td className="whitespace-nowrap px-3 py-2.5 text-muted">{ago(l.lastActivityAt)}</td>
  </tr>;
}
function CardRow({ lead: l, pick }: { lead: Lead; pick?: Pick }) {
  return <li className="flex items-start">{pick && <span className="pl-4 pt-5"><Tick lead={l} pick={pick} /></span>}<Link href={`/leads/${l.id}`} className="block min-w-0 flex-1 space-y-2 p-4 hover:bg-sunken/60">
    <LeadName lead={l} />
    <div className="flex flex-wrap items-center gap-2"><StageChip stage={l.stage} /><TempChip temperature={l.temperature} /><span className="text-xs text-muted">{ago(l.lastActivityAt)}</span></div>
  </Link></li>;
}
