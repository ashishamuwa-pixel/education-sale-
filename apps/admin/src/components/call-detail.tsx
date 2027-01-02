'use client';
import Link from 'next/link';
import { useState } from 'react';
import { OUTCOME_LABEL, fmtDuration } from '@/lib/format';
import { callTabs, type CallTabId } from '@/lib/call-tabs';
import type { CallRow } from '@/lib/types';
import { Transcript } from './transcript';
import { cx, SimulatedBadge } from './ui';

const SENTIMENT_LABEL = { hot: 'Hot', warm: 'Warm', cold: 'Cold', negative: 'Negative' } as const;
const SENTIMENT_STYLE = { hot: 'bg-hot-soft text-hot', warm: 'bg-warm-soft text-warm', cold: 'bg-sunken text-muted', negative: 'bg-sunken text-muted' } as const;
const STATUS_LABEL: Record<CallRow['status'], string> = { answered: 'Completed', failed: 'Failed', not_answered: 'Not answered', in_progress: 'In progress' };

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><p className="text-xs font-medium text-muted">{label}</p><div className="mt-1 text-sm font-medium">{children}</div></div>;
}

/** What Bolify shows for one call: status, sentiment, AI score and length, the recording, then the transcript, meeting notes and outcome in tabs. */
export function CallDetail({ c }: { c: CallRow }) {
  const tabs = callTabs(c);
  const [tab, setTab] = useState<CallTabId>('transcript');
  const active = tabs.some((t) => t.id === tab) ? tab : 'transcript';
  const text = (s: string) => <p className="whitespace-pre-line text-sm leading-relaxed">{s}</p>;
  return <div className="space-y-4 border-t border-line/70 bg-page/50 px-4 py-4">
    <div className="flex flex-wrap items-center gap-2">{c.simulated && <SimulatedBadge />}
      {c.outcome && <span className="text-sm text-muted">Outcome: <span className="font-medium text-ink">{OUTCOME_LABEL[c.outcome] ?? c.outcome}</span></span>}
      <Link href={`/leads/${c.leadId}`} className="ml-auto text-sm font-medium text-brand hover:underline">Open lead</Link></div>
    <dl className="grid grid-cols-2 gap-4 rounded-xl border border-line bg-card p-4 sm:grid-cols-4" aria-label="Call details">
      <Fact label="Status"><span className={cx('rounded-full px-2.5 py-1 text-xs', c.status === 'answered' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}>{STATUS_LABEL[c.status]}</span></Fact>
      <Fact label="Sentiment">{c.sentiment ? <span className={cx('rounded-full px-2.5 py-1 text-xs', SENTIMENT_STYLE[c.sentiment])}>{SENTIMENT_LABEL[c.sentiment]}</span> : <span className="text-faint">Not given</span>}</Fact>
      <Fact label="AI score">{c.aiScore != null ? <span className="tabular-nums">{c.aiScore} <span className="text-xs font-normal text-muted">of 100</span></span> : <span className="text-faint">Not given</span>}</Fact>
      <Fact label="Duration">{c.durationSec ? <span className="tabular-nums">{fmtDuration(c.durationSec)}</span> : <span className="text-faint">—</span>}</Fact>
    </dl>
    {c.recordingUrl?.startsWith('https://')
      ? <div className="space-y-1.5">
        <p className="text-xs font-medium text-muted">Recording</p>
        <audio controls preload="none" src={c.recordingUrl} className="w-full max-w-xl" aria-label={`Recording of call ${c.attempt} with ${c.leadName}`} />
        <a href={c.recordingUrl} target="_blank" rel="noopener noreferrer" className="text-xs font-medium text-brand hover:underline">Open the recording in a new tab</a>
      </div>
      : c.status === 'answered' && !c.simulated && <p className="text-xs text-muted">No recording here yet. Bolify keeps the recording; it is not sent to the CRM.</p>}
    <div>
      <div role="tablist" aria-label="Call record" className="flex gap-1 overflow-x-auto border-b border-line">
        {tabs.map((t) => <button key={t.id} role="tab" aria-selected={active === t.id} onClick={() => setTab(t.id)}
          className={cx('whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', active === t.id ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>{t.label}</button>)}
      </div>
      <div role="tabpanel" className="pt-3">
        {active === 'transcript' && (c.transcript ? <Transcript text={c.transcript} /> : <p className="text-sm text-muted">{c.status === 'answered' ? 'No transcript was kept for this call. Import it from Bolify, or open the call in Bolify.' : 'Nobody answered, so there is no transcript.'}</p>)}
        {active === 'notes' && c.meetingNotes && text(c.meetingNotes)}
        {active === 'outcome' && text((c.outcomeAnalysis ?? c.summary)!)}
      </div>
    </div>
  </div>;
}
