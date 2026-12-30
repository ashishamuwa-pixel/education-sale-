'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { ATTEMPT_STATUS_LABEL, OUTCOME_LABEL, fmtDateTime } from '@/lib/format';
import type { AttemptStatus, CallAttemptsList } from '@/lib/types';
import { Card, cx, ErrorState, SampleBadge } from './ui';

const TONE: Record<AttemptStatus, string> = {
  queued: 'bg-sunken text-muted', retry_pending: 'bg-sunken text-muted', sending: 'bg-brand-soft text-brand', submitted: 'bg-brand-soft text-brand', in_progress: 'bg-brand-soft text-brand',
  completed: 'bg-good-soft text-good', failed: 'bg-hot-soft text-hot', cancelled: 'bg-sunken text-faint',
};

/**
 * The calls this CRM asked Bolify to place (ENGINE_MODE=bolify): what was queued, sent, finished or failed, each attempt on its own row.
 * Only real requests are listed. It stays out of the way (renders nothing) while there are none, which is always the case with the simulated engine.
 * Its own request and its own error, so a problem here never hides the call results below it.
 */
export function CallRequests() {
  const [data, setData] = useState<CallAttemptsList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    let live = true;
    api<CallAttemptsList>('/calls/attempts?days=30&pageSize=10').then((d) => { if (live) setData(d); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, []);
  useEffect(load, [load]);

  if (error) return <Card className="mb-4 p-4"><ErrorState title="Call requests could not load" message={error} onRetry={load} /></Card>;
  if (!data || data.summary.total === 0) return null;
  const s = data.summary;
  const tiles: [string, number][] = [['Requests', s.total], ['Queued', s.queued], ['Submitted', s.submitted], ['Completed', s.completed], ['Failed', s.failed]];

  return <Card className="mb-4 overflow-hidden">
    <div className="border-b border-line px-4 py-3"><h2 className="text-sm font-semibold">Call requests to Bolify</h2><p className="text-xs text-muted">Last 30 days. A request is "Submitted" when Bolify accepted it, and "Completed" only when its result arrives.</p></div>
    <div className="grid grid-cols-2 gap-px bg-line sm:grid-cols-5" aria-label="Totals for the call requests">
      {tiles.map(([label, n], i) => <div key={label} className={cx('bg-card px-4 py-3', i === tiles.length - 1 && 'col-span-2 sm:col-span-1')}><p className="text-xs font-medium text-muted">{label}</p><p className="text-xl font-semibold tabular-nums">{n}</p></div>)}
    </div>
    <ul className="divide-y divide-line">
      {data.items.map((r) => <li key={r.id} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1.2fr)_minmax(0,0.6fr)_minmax(0,1fr)_minmax(0,1.4fr)_minmax(0,1.6fr)]">
        <span className="flex min-w-0 items-center gap-2"><Link href={`/leads/${r.leadId}`} className="truncate text-sm font-medium hover:underline">{r.leadName}</Link>{r.leadIsSample && <SampleBadge label="Sample" />}</span>
        <span className="text-sm tabular-nums text-muted">{r.phone}</span>
        <span className="hidden text-sm text-muted md:block">Call {r.attempt}</span>
        <span><span className={cx('whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium', TONE[r.status])}>{ATTEMPT_STATUS_LABEL[r.status] ?? r.status}</span></span>
        <span className="hidden text-sm text-muted md:block">{fmtDateTime(r.requestedAt ?? r.scheduledAt)}{!r.requestedAt && r.status !== 'cancelled' ? <span className="block text-xs">planned</span> : null}</span>
        <span className="col-span-2 text-xs text-muted md:col-span-1 md:text-sm">{r.result ? OUTCOME_LABEL[r.result] ?? r.result.replace('_', ' ') : r.failureReason ?? '—'}</span>
      </li>)}
    </ul>
    {data.total > data.items.length && <p className="border-t border-line px-4 py-2.5 text-xs text-muted">Showing the latest {data.items.length} of {data.total} requests.</p>}
  </Card>;
}
