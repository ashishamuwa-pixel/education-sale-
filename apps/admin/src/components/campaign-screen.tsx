'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Info, Search, Workflow } from 'lucide-react';
import { FLOW_CHANNELS, FLOW_CHANNEL_LABEL, FLOW_STAGES, FLOW_STAGE_LABEL, type FlowChannel, type FlowStage } from '@crm/shared/flow';
import { api } from '@/lib/api';
import { CAMPAIGN_STATES, CAMPAIGN_STATE_HINT, CAMPAIGN_STATE_LABEL, NO_FILTERS, contentHref, doneNote, filterRows, filtersOn, groupByStage, needsAttention, rowPercent, rowTotal, type CampaignFilters, type CampaignState } from '@/lib/campaign-plan';
import { fmtDateTime } from '@/lib/format';
import type { CampaignData, CampaignRow } from '@/lib/types';
import { FILTER_SEARCH, FILTER_SELECT } from './filter-ui';
import { Button, Card, cx, EmptyState, ErrorState, SimulatedBadge, Skeleton } from './ui';

const BAR: Record<CampaignState, string> = { done: 'bg-good', waiting: 'bg-brand/40', held: 'bg-warm', skipped: 'bg-line-2', cancelled: 'bg-faint/50' };
const DOT: Record<CampaignState, string> = { done: 'bg-good', waiting: 'bg-brand/40', held: 'bg-warm', skipped: 'bg-line-2', cancelled: 'bg-faint/50' };

/** Outreach, Campaign plan: how the Timeline is going, one row for each step. Read only: nothing is launched, changed or sent from here. */
export function CampaignScreen({ embedded = false }: { embedded?: boolean } = {}) {
  const [data, setData] = useState<CampaignData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<CampaignFilters>(NO_FILTERS);
  const load = useCallback(() => { api<CampaignData>('/flow/campaign-plan').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the campaign plan')); }, []);
  useEffect(load, [load]);
  const shown = useMemo(() => (data ? filterRows(data.steps, f) : []), [data, f]);
  const groups = useMemo(() => groupByStage(shown), [shown]);

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-10 w-64" /><Skeleton className="h-24 w-full" /><Skeleton className="h-72 w-full" /></div>;

  const t = data.totals;
  const tiles: { label: string; value: number; hint: string }[] = [
    { label: 'Leads on the plan', value: data.leadsOnPlan, hint: 'Leads that have had steps planned' },
    { label: 'Still following it', value: data.leadsActive, hint: 'Leads with a step waiting or held' },
    ...CAMPAIGN_STATES.filter((s) => s !== 'cancelled').map((s) => ({ label: CAMPAIGN_STATE_LABEL[s], value: t[s], hint: CAMPAIGN_STATE_HINT[s] })),
  ];

  return <div className={cx('space-y-4', !embedded && 'mx-auto max-w-[1400px]')}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>{embedded ? <h2 className="text-base font-semibold tracking-tight">How the Timeline is going</h2> : <h1 className="page-title">Campaign plan</h1>}
        <p className="mt-1 max-w-2xl text-sm text-muted">How the Timeline is going, step by step: how many leads are waiting, done, skipped or held, and why. This screen only reads. Nothing is launched, changed or sent from here.</p></div>
      <Link href="/timeline" className="inline-flex h-9 items-center gap-2 rounded-lg border border-line-2/70 bg-card px-3 text-sm font-medium shadow-sm hover:bg-sunken"><Workflow size={16} aria-hidden /> Open the Timeline</Link>
    </div>

    {!data.enabled && <div role="status" className="flex items-start gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm shadow-card"><Info size={16} className="mt-0.5 shrink-0 text-muted" aria-hidden />
      <span><b>The Timeline is switched off</b>, so no new lead is being planned. Leads planned earlier still show below. An admin switches it on from the <Link href="/timeline" className="underline">Timeline</Link>.</span></div>}
    {data.scope === 'own' && <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> These counts cover your own leads only. A manager or an admin sees everyone&apos;s.</p>}

    <section aria-label="Totals" className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {tiles.map((x) => <Card key={x.label} className="p-4" title={x.hint}><p className="text-xs font-medium text-muted">{x.label}</p><p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{x.value.toLocaleString('en-IN')}</p></Card>)}
    </section>
    <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> {doneNote(t)}{t.cancelled > 0 && ` ${t.cancelled} more were cancelled because the lead moved on, asked to stop, or a person took over.`}</p>

    <Card>
      <div className="flex flex-wrap items-end gap-2 border-b border-line p-3">
        <div className="relative min-w-[12rem] flex-1 sm:max-w-xs"><Search size={15} aria-hidden className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
          <input type="search" aria-label="Search steps by name" placeholder="Search steps" className={FILTER_SEARCH} value={f.q} onChange={(e) => setF({ ...f, q: e.target.value })} /></div>
        <select aria-label="Stage" className={FILTER_SELECT} value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value as FlowStage | 'all' })}><option value="all">All stages</option>{FLOW_STAGES.map((s) => <option key={s} value={s}>{FLOW_STAGE_LABEL[s]}</option>)}</select>
        <select aria-label="Channel" className={FILTER_SELECT} value={f.channel} onChange={(e) => setF({ ...f, channel: e.target.value as FlowChannel | 'all' })}><option value="all">All channels</option>{FLOW_CHANNELS.map((c) => <option key={c} value={c}>{FLOW_CHANNEL_LABEL[c]}</option>)}</select>
        <select aria-label="What is in the step" className={FILTER_SELECT} value={f.state} onChange={(e) => setF({ ...f, state: e.target.value as CampaignFilters['state'] })}>
          <option value="all">Any state</option><option value="attention">Needs a look (held or skipped)</option>{CAMPAIGN_STATES.map((s) => <option key={s} value={s}>Has {CAMPAIGN_STATE_LABEL[s].toLowerCase()}</option>)}<option value="empty">No leads yet</option></select>
        {filtersOn(f) && <Button variant="ghost" size="sm" onClick={() => setF(NO_FILTERS)}>Clear filters</Button>}
        <p className="ml-auto text-xs text-muted" role="status">{shown.length} of {data.steps.length} steps</p>
      </div>
      <ul aria-label="Legend" className="flex flex-wrap gap-x-4 gap-y-1 border-b border-line px-4 py-2 text-xs text-muted">
        {CAMPAIGN_STATES.map((s) => <li key={s} className="flex items-center gap-1.5" title={CAMPAIGN_STATE_HINT[s]}><span aria-hidden className={cx('size-2.5 rounded-sm', DOT[s])} />{CAMPAIGN_STATE_LABEL[s]}</li>)}
      </ul>

      {data.steps.length === 0 ? <EmptyState icon={<Workflow size={22} />} title="The Timeline has no steps yet">An admin adds steps on the <Link href="/timeline" className="underline">Timeline</Link>, and each one appears here with its counts.</EmptyState>
        : groups.length === 0 ? <EmptyState title="No step matches these filters"><Button size="sm" onClick={() => setF(NO_FILTERS)}>Clear filters</Button></EmptyState>
        : <div className="divide-y divide-line">
          {groups.map((g) => <section key={g.stage} aria-label={g.title} className="px-4 py-4">
            <header className="mb-2 flex flex-wrap items-baseline gap-x-3"><h2 className="text-base font-semibold">{g.title}</h2><span className="text-xs text-muted">{g.note}</span></header>
            <ul className="space-y-2">{g.rows.map((r) => <StepRow key={`${r.stage}|${r.day}|${r.channel}|${r.label}`} r={r} />)}</ul>
          </section>)}
        </div>}
    </Card>
  </div>;
}

function StepRow({ r }: { r: CampaignRow }) {
  const total = rowTotal(r);
  const href = contentHref(r);
  return <li className={cx('rounded-xl border bg-card p-3', needsAttention(r) ? 'border-warm/40' : 'border-line')}>
    <div className="grid gap-x-4 gap-y-2 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1.6fr)_11rem] md:items-center">
      <div className="min-w-0"><p className="text-sm"><b>{r.day === 0 ? 'Right away' : `Day ${r.day}`}</b> <span className="text-muted">· {FLOW_CHANNEL_LABEL[r.channel]}</span></p>
        <p className="truncate text-sm font-medium" title={r.label}>{r.label}</p>
        {!r.onTimeline && <p className="text-xs text-warm">No longer on the Timeline, but leads were already planned on it.</p>}</div>
      <div>
        {total === 0 ? <p className="text-sm text-muted">No lead has reached this step yet.</p> : <>
          <div className="flex h-2 overflow-hidden rounded-full bg-sunken" role="img" aria-label={`${rowPercent(r)} percent settled: ${CAMPAIGN_STATES.filter((s) => r[s] > 0).map((s) => `${r[s]} ${CAMPAIGN_STATE_LABEL[s].toLowerCase()}`).join(', ')}`}>
            {CAMPAIGN_STATES.map((s) => r[s] > 0 && <span key={s} className={cx('h-full', BAR[s])} style={{ width: `${(100 * r[s]) / total}%` }} />)}</div>
          <p className="mt-1.5 flex flex-wrap gap-x-3 text-xs text-muted">{CAMPAIGN_STATES.filter((s) => r[s] > 0).map((s) => <span key={s}><b className="text-ink tabular-nums">{r[s]}</b> {CAMPAIGN_STATE_LABEL[s].toLowerCase()}</span>)}</p></>}
      </div>
      <div className="text-xs text-muted md:text-right">
        {r.leads > 0 && <p><b className="text-ink tabular-nums">{r.leads}</b> {r.leads === 1 ? 'lead' : 'leads'}</p>}
        {r.nextDueAt && <p>Next: {fmtDateTime(r.nextDueAt)}</p>}
        {r.done > 0 && (r.doneReal === 0 ? <SimulatedBadge /> : <p>{r.doneReal} to test contacts</p>)}
      </div>
    </div>
    {r.reasons.length > 0 && <ul className="mt-2 space-y-0.5 border-t border-line pt-2 text-xs text-ink-2">
      {r.reasons.map((x) => <li key={x.status + x.note}><b className="tabular-nums">{x.count}</b> {CAMPAIGN_STATE_LABEL[x.status].toLowerCase()}: {x.note}{href && x.status === 'skipped' && /approved/i.test(x.note) && <> · <Link href={href} className="font-medium text-brand hover:underline">Open the Content plan</Link></>}</li>)}
    </ul>}
  </li>;
}
