'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Info, Megaphone, Plus } from 'lucide-react';
import { api } from '@/lib/api';
import { STATUS_LABEL, STATUS_STYLE, channelLabel, describeAudience, percentHandled, statusLine, type CampaignItem, type CampaignList } from '@/lib/campaigns';
import { fmtDate, languageLabel } from '@/lib/format';
import { CampaignScreen } from './campaign-screen';
import { NewCampaignDialog } from './campaign-wizard';
import { Button, Card, cx, EmptyState, ErrorState, SampleBadge, SimulatedBadge, Skeleton } from './ui';

export const StatusPill = ({ status }: { status: CampaignItem['status'] }) => <span className={cx('inline-flex whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', STATUS_STYLE[status])}>{STATUS_LABEL[status]}</span>;

/** A thin bar split into what was written down, what is waiting, what was left out and what was dropped. */
export function CountsBar({ counts }: { counts: CampaignItem['counts'] }) {
  const t = Math.max(counts.total, 1); const w = (n: number) => `${(100 * n) / t}%`;
  return <div role="img" aria-label={`${counts.done} simulated, ${counts.waiting} waiting, ${counts.leftOut} left out, ${counts.cancelled} dropped`} className="flex h-2 w-full overflow-hidden rounded-full bg-sunken">
    <span className="bg-good" style={{ width: w(counts.done) }} /><span className="bg-brand/40" style={{ width: w(counts.waiting) }} /><span className="bg-warm/70" style={{ width: w(counts.cancelled) }} /><span className="bg-line-2" style={{ width: w(counts.leftOut) }} />
  </div>;
}

type Tab = 'campaigns' | 'timeline';
const TABS: { id: Tab; label: string }[] = [{ id: 'campaigns', label: 'Campaigns' }, { id: 'timeline', label: 'Timeline steps' }];

/** Outreach, Campaign plan: campaigns (one-off messages to a group of leads, simulated) and, in the second tab, how the Timeline is going. */
export function CampaignsHub() {
  const [tab, setTab] = useState<Tab>('campaigns');
  const [data, setData] = useState<CampaignList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => { api<CampaignList>('/campaigns').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the campaigns')); }, []);
  useEffect(load, [load]);
  const live = data?.items.some((c) => c.status === 'running' || c.status === 'scheduled') ?? false;
  useEffect(() => { if (!live) return; const t = setInterval(load, 15000); return () => clearInterval(t); }, [live, load]);

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="page-title">Campaign plan</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">A campaign is a one-off message to a group of your leads. The Timeline steps tab shows how the automatic sequence for new leads is going. <b>Only your own test contacts can receive anything for real:</b> every other lead is only written down as simulated.</p></div>
      {tab === 'campaigns' && data?.canCreate && <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> New campaign</Button>}
    </div>

    <div role="tablist" aria-label="Campaign plan" className="flex gap-1 overflow-x-auto border-b border-line">
      {TABS.map((t) => { const on = tab === t.id; return <button key={t.id} role="tab" id={`cp-tab-${t.id}`} aria-selected={on} aria-controls={`cp-panel-${t.id}`} onClick={() => setTab(t.id)}
        className={cx('whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', on ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>{t.label}
        {t.id === 'campaigns' && data && data.items.length > 0 && <span className={cx('ml-2 rounded-full px-2 py-0.5 text-xs tabular-nums', on ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted')}>{data.items.length}</span>}</button>; })}
    </div>

    {tab === 'timeline' ? <div role="tabpanel" id="cp-panel-timeline" aria-labelledby="cp-tab-timeline"><CampaignScreen embedded /></div>
      : <div role="tabpanel" id="cp-panel-campaigns" aria-labelledby="cp-tab-campaigns" className="space-y-3">
        {error ? <Card><ErrorState message={error} onRetry={load} /></Card>
          : !data ? <><Skeleton className="h-24 w-full" /><Skeleton className="h-24 w-full" /></>
          : <>
            {data.scope === 'own' && <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> These counts cover your own leads only. A manager or an admin sees everyone&apos;s.</p>}
            {!data.canCreate && data.items.length > 0 && <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> You can read campaigns here. A manager or an admin creates them, and an admin starts them.</p>}
            {data.items.length === 0
              ? <Card><EmptyState icon={<Megaphone size={20} aria-hidden />} title="No campaigns yet"
                action={data.canCreate ? <Button variant="primary" onClick={() => setAdding(true)}><Plus size={16} aria-hidden /> New campaign</Button> : undefined}>
                A campaign sends one approved message to a group of your leads, chosen by filters or from an uploaded list. {data.canCreate ? 'Only your own test contacts can receive it for real; every other lead is written down as simulated.' : 'A manager or an admin creates them.'}</EmptyState></Card>
              : <ul className="space-y-3" aria-label="Campaigns">{data.items.map((c) => <li key={c.id}><CampaignRow c={c} /></li>)}</ul>}
          </>}
      </div>}

    {adding && <NewCampaignDialog onClose={() => setAdding(false)} />}
  </div>;
}

function CampaignRow({ c }: { c: CampaignItem }) {
  return <Link href={`/campaigns/${c.id}`} className="block rounded-2xl border border-line bg-card p-4 shadow-card transition hover:border-line-2 hover:bg-sunken/40 focus-visible:outline-2">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-tight">{c.name}</h2>
      <StatusPill status={c.status} />
      <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">{channelLabel(c.channel)}</span>
      {(c.counts.real ?? 0) > 0 ? <span className="inline-flex whitespace-nowrap rounded-md border border-brand/40 bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand" title="Some messages were really queued, to your own test contacts">Real to test contacts</span> : <SimulatedBadge />}{c.isSample && <SampleBadge />}
    </div>
    <p className="mt-1 text-sm text-muted">Message: <span className="text-ink">{c.message.name ?? 'Unknown'}</span> · {languageLabel(c.message.language)}{c.message.changed && <span className="text-warm"> · changed since it was saved</span>}</p>
    <p className="mt-0.5 line-clamp-2 text-xs text-muted">{describeAudience(c.audienceKind, c.audience)}</p>
    <div className="mt-3"><CountsBar counts={c.counts} /></div>
    <div className="mt-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-xs text-muted">
      <span className="tabular-nums"><b className="text-ink">{(c.counts.done - (c.counts.real ?? 0)).toLocaleString('en-IN')}</b> simulated{(c.counts.real ?? 0) > 0 && <> · <b className="text-ink">{(c.counts.real ?? 0).toLocaleString('en-IN')}</b> to test contacts</>} · {c.counts.waiting.toLocaleString('en-IN')} waiting · {c.counts.leftOut.toLocaleString('en-IN')} left out{c.counts.cancelled > 0 && ` · ${c.counts.cancelled.toLocaleString('en-IN')} dropped`} · {percentHandled(c.counts)}% handled</span>
      <span>{statusLine(c)} · Saved {fmtDate(c.createdAt)}</span>
    </div>
  </Link>;
}
