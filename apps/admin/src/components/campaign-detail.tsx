'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Info } from 'lucide-react';
import { api } from '@/lib/api';
import {
  LEAD_STATUS_LABEL, LEAD_STATUS_STYLE, PACE, realLine, realNote, STATUS_HINT, channelLabel, describeAudience, percentHandled, type CampaignDetail, type CampaignLead,
} from '@/lib/campaigns';
import { fmtDateTime, istToIso, languageLabel } from '@/lib/format';
import { CountsBar, StatusPill } from './campaigns-hub';
import { Button, Card, cx, ErrorState, Modal, SampleBadge, SimulatedBadge, Skeleton } from './ui';
import { useMe } from './shell';

const BOX = 'h-10 w-full rounded-lg border border-line-2/70 bg-card px-3 text-sm text-ink shadow-sm';
const LABEL = 'mb-1 block text-xs font-medium text-muted';
const FILTERS: { id: string; label: string }[] = [{ id: '', label: 'All' }, { id: 'waiting', label: 'Waiting' }, { id: 'done', label: 'Done' }, { id: 'left_out', label: 'Left out' }, { id: 'cancelled', label: 'Dropped' }];
type Ask = 'start' | 'resume' | 'cancel' | null;

/** One campaign: what it holds, where it is, the reasons behind the numbers and its leads. Counts and reasons only; a phone number is masked unless the lead is yours. */
export function CampaignDetailScreen({ id }: { id: string }) {
  const me = useMe();
  const [c, setC] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [leads, setLeads] = useState<CampaignLead[]>([]);
  const [more, setMore] = useState(false);
  const [page, setPage] = useState(0);
  const [status, setStatus] = useState('');
  const [leadsError, setLeadsError] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const load = useCallback(() => api<CampaignDetail>(`/campaigns/${id}`).then((d) => { setC(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the campaign')), [id]);
  const loadLeads = useCallback((p: number, s: string) => api<{ items: CampaignLead[]; hasMore: boolean }>(`/campaigns/${id}/leads?page=${p}${s ? `&status=${s}` : ''}`)
    .then((r) => { setLeads((prev) => (p === 0 ? r.items : [...prev, ...r.items])); setMore(r.hasMore); setPage(p); setLeadsError(null); })
    .catch((e) => setLeadsError(e instanceof Error ? e.message : 'Could not load the leads')), [id]);
  useEffect(() => { void load(); }, [load]);
  const live = c ? c.status === 'running' || c.status === 'scheduled' : false;
  useEffect(() => { if (!live) return; const t = setInterval(() => void load(), 10000); return () => clearInterval(t); }, [live, load]);
  // The leads start again from the top when the filter changes, and when more have been written down since.
  const handled = c ? c.counts.done + c.counts.cancelled : -1;
  const lastHandled = useRef(-2);
  useEffect(() => { if (handled < 0) return; void loadLeads(0, status); lastHandled.current = handled; }, [status, loadLeads, handled]);

  const act = async (path: string, body?: unknown) => {
    setBusy(true); setActionError(null);
    try { await api(`/campaigns/${id}/${path}`, { method: 'POST', body: body ?? {} }); setAsk(null); await load(); }
    catch (e) { setActionError(e instanceof Error ? e.message : 'That did not work'); }
    finally { setBusy(false); }
  };

  if (error) return <div className="mx-auto max-w-[1100px] space-y-3"><BackLink /><Card className="mt-2"><ErrorState message={error} onRetry={() => void load()} /></Card></div>;
  if (!c) return <div className="mx-auto max-w-[1100px] space-y-4"><Skeleton className="h-8 w-48" /><Skeleton className="h-28 w-full" /><Skeleton className="h-72 w-full" /></div>;

  const canManage = c.canManage; const open = c.status === 'draft' || c.status === 'running' || c.status === 'scheduled' || c.status === 'paused';
  const tiles = [
    { label: 'Simulated', value: Math.max(0, c.counts.done - (c.counts.real ?? 0)), hint: 'Messages written down as simulated. Nothing was really sent.' },
    ...((c.counts.real ?? 0) > 0 ? [{ label: 'To test contacts', value: c.counts.real ?? 0, hint: realLine(c.realResults) }] : []),
    { label: 'Waiting', value: c.counts.waiting, hint: 'Still to be written down, at the campaign’s pace and inside the calling hours' },
    { label: 'Left out', value: c.counts.leftOut, hint: 'Not in the audience when it was saved, each with a reason' },
    { label: 'Dropped', value: c.counts.cancelled, hint: 'Checked again just before its turn and stopped: opted out, taken over, moved on or the campaign was cancelled' },
  ];
  const courseName = (cid: string) => c.courseNames?.[cid];

  return <div className="mx-auto max-w-[1100px] space-y-4">
    <BackLink />
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h1 className="page-title min-w-0 break-words">{c.name}</h1><StatusPill status={c.status} />
        <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">{channelLabel(c.channel)}</span>{(c.counts.real ?? 0) > 0 ? <span className="inline-flex whitespace-nowrap rounded-md border border-brand/40 bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand">Real to test contacts</span> : <SimulatedBadge />}{c.isSample && <SampleBadge />}</div>
        <p className="mt-1 text-sm text-muted">{STATUS_HINT[c.status]}{c.status === 'scheduled' && c.startAt && ` It starts ${fmtDateTime(c.startAt)}.`}</p></div>
      <div className="flex flex-wrap gap-2">
        {c.status === 'draft' && c.canStart && <Button variant="primary" onClick={() => { setActionError(null); setAsk('start'); }}>Start campaign</Button>}
        {c.status === 'paused' && c.canStart && <Button variant="primary" onClick={() => { setActionError(null); setAsk('resume'); }}>Resume</Button>}
        {(c.status === 'running' || c.status === 'scheduled') && canManage && <Button onClick={() => void act('pause')} disabled={busy}>Pause</Button>}
        {open && canManage && <Button variant="danger" onClick={() => { setActionError(null); setAsk('cancel'); }}>Cancel campaign</Button>}
      </div>
    </div>
    {actionError && !ask && <p role="alert" className="rounded-lg border border-hot/30 bg-hot-soft px-3 py-2 text-sm text-hot">{actionError}</p>}

    {c.status === 'paused' && c.pausedReason && <div role="status" className="flex items-start gap-2 rounded-xl border border-warm/40 bg-warm-soft px-4 py-3 text-sm text-ink"><Info size={16} className="mt-0.5 shrink-0 text-warm" aria-hidden />
      <span><b>Paused:</b> {c.pausedReason}.{c.pausedReason !== 'Paused by a person' && ' Fix the message in the Content plan, approve it again, then an admin can resume.'}</span></div>}
    {c.status === 'draft' && !c.canStart && <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> Saved, not started. Only an admin can start a campaign.</p>}
    {me.role === 'counsellor' && <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden /> These counts and the list cover your own leads only. A manager or an admin sees everyone&apos;s.</p>}

    <Card className="p-4"><dl className="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
      <div><dt className="text-xs text-muted">Message</dt><dd className="text-ink">{c.message.name ?? 'Unknown'} · {languageLabel(c.message.language)}
        {c.message.changed && <span className="text-warm"> · changed since it was saved</span>} · <Link href={`/content/${c.channel}`} className="text-brand underline">Open in the Content plan</Link></dd></div>
      <div><dt className="text-xs text-muted">Audience</dt><dd className="text-ink">{describeAudience(c.audienceKind, c.audience, courseName)}</dd></div>
      <div><dt className="text-xs text-muted">Pace</dt><dd className="text-ink">{c.status === 'draft' ? `Chosen when it starts (${PACE.min} to ${PACE.max.toLocaleString('en-IN')} an hour)` : `${c.pacePerHour.toLocaleString('en-IN')} an hour, inside the calling hours`}</dd></div>
      <div><dt className="text-xs text-muted">Dates</dt><dd className="text-ink">Saved {fmtDateTime(c.createdAt)}{c.startedAt && ` · started ${fmtDateTime(c.startedAt)}`}{c.finishedAt && ` · ${c.status === 'cancelled' ? 'cancelled' : 'finished'} ${fmtDateTime(c.finishedAt)}`}</dd></div>
    </dl></Card>

    <section aria-label="Counts" className={cx('grid grid-cols-2 gap-3', tiles.length > 4 ? 'lg:grid-cols-5' : 'lg:grid-cols-4')}>
      {tiles.map((t) => <Card key={t.label} className="p-4" title={t.hint}><p className="text-xs font-medium text-muted">{t.label}</p><p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{t.value.toLocaleString('en-IN')}</p></Card>)}
    </section>
    <div><CountsBar counts={c.counts} /><p className="mt-1.5 text-xs text-muted">{percentHandled(c.counts)}% handled · {c.counts.total.toLocaleString('en-IN')} leads in this campaign. {(c.counts.real ?? 0) > 0 ? `Only ${(c.counts.real ?? 0).toLocaleString('en-IN')} went to your own test contacts (${realLine(c.realResults)}); every other message is only a note on the lead’s timeline.` : 'Nothing was really sent: each simulated message is only a note on the lead’s timeline.'}</p></div>

    {c.reasons.length > 0 && <Card className="p-4"><h2 className="text-sm font-semibold">Why some leads were not messaged</h2>
      <ul className="mt-2 divide-y divide-line text-sm">{c.reasons.map((r) => <li key={r.status + r.note} className="flex items-start justify-between gap-4 py-2">
        <span className="min-w-0"><span className={cx('mr-2 inline-flex rounded-full px-2 py-0.5 text-xs font-medium', LEAD_STATUS_STYLE[r.status])}>{LEAD_STATUS_LABEL[r.status]}</span>{r.note}</span>
        <span className="shrink-0 tabular-nums font-medium">{r.count.toLocaleString('en-IN')}</span></li>)}</ul></Card>}

    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line p-3">
        <h2 className="text-sm font-semibold">Leads</h2>
        <div role="group" aria-label="Show leads" className="flex flex-wrap gap-1">{FILTERS.map((f) => <button key={f.id} type="button" aria-pressed={status === f.id} onClick={() => setStatus(f.id)}
          className={cx('rounded-full px-3 py-1 text-xs font-medium', status === f.id ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted hover:text-ink')}>{f.label}</button>)}</div>
      </div>
      {leadsError ? <ErrorState message={leadsError} onRetry={() => void loadLeads(0, status)} />
        : leads.length === 0 ? <p className="px-4 py-10 text-center text-sm text-muted">No leads to show here.</p>
        : <ul aria-label="Leads in this campaign" className="divide-y divide-line">{leads.map((l) => <li key={l.leadId} className="grid grid-cols-1 gap-1 px-4 py-3 text-sm sm:grid-cols-[minmax(0,1.2fr)_12rem_minmax(0,2fr)] sm:items-center sm:gap-4">
          <div className="min-w-0"><Link href={`/leads/${l.leadId}`} className="truncate font-medium text-ink hover:underline">{l.name}</Link></div>
          <div className="flex items-center gap-2"><span className={cx('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium', LEAD_STATUS_STYLE[l.status])}>{l.status === 'done' && l.real ? 'To test contact' : LEAD_STATUS_LABEL[l.status]}</span>
            <span className="text-xs tabular-nums text-muted" title={l.phoneMasked ? 'Masked: you are not this lead’s owner' : undefined}>{l.phone}</span></div>
          <p className="min-w-0 text-xs text-muted">{l.note ?? (l.status === 'waiting' ? 'Waiting for its turn' : '')}{l.doneAt && ` · ${fmtDateTime(l.doneAt)}`}</p>
        </li>)}</ul>}
      {more && !leadsError && <div className="border-t border-line p-3 text-center"><Button size="sm" onClick={() => void loadLeads(page + 1, status)}>Show more</Button></div>}
    </Card>

    {ask === 'start' && <StartDialog c={c} busy={busy} error={actionError} onClose={() => setAsk(null)} onStart={(pace, startAt) => void act('start', { pace, startAt })} />}
    {ask === 'resume' && <Modal title="Resume this campaign?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)} disabled={busy}>Not now</Button><Button variant="primary" disabled={busy} onClick={() => void act('resume')}>Resume</Button></>}>
      <p>The message is approved again, so the campaign goes on using its <b>newly approved wording</b> for the {c.counts.waiting.toLocaleString('en-IN')} leads still waiting.</p><RealBox c={c} />
      {actionError && <p role="alert" className="mt-3 text-hot">{actionError}</p>}</Modal>}
    {ask === 'cancel' && <Modal title="Cancel this campaign?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)} disabled={busy}>Keep it</Button><Button variant="danger" disabled={busy} onClick={() => void act('cancel')}>Cancel campaign</Button></>}>
      <p>The {c.counts.waiting.toLocaleString('en-IN')} leads still waiting will not be messaged, and this cannot be undone. What was already written down stays.</p>
      {actionError && <p role="alert" className="mt-3 text-hot">{actionError}</p>}</Modal>}
  </div>;
}

/** What would really go out if this campaign ran now (counts only), and why not when something is missing. */
function RealBox({ c }: { c: CampaignDetail }) {
  const n = realNote(c.realOutlook, c.counts.waiting, c.channel);
  if (!n.headline) return null;
  return <div className="mt-3 rounded-lg border border-line bg-sunken/60 px-3 py-2.5 text-xs text-ink-2"><p><b>Real or simulated:</b> {n.headline}</p>{n.cautions.map((x) => <p key={x} className="mt-1 text-warm">{x}</p>)}
    <p className="mt-1 text-faint">A real message also needs a free spot under the daily limit; a lead that is over it is written down as simulated instead.</p></div>;
}

function BackLink() {
  return <Link href="/campaigns" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted hover:text-ink"><ArrowLeft size={16} aria-hidden /> All campaigns</Link>;
}

/** An admin chooses the pace and when to start. Nothing real is sent: the messages are written down as simulated. */
function StartDialog({ c, busy, error, onClose, onStart }: { c: CampaignDetail; busy: boolean; error: string | null; onClose: () => void; onStart: (pace: number, startAt: string | null) => void }) {
  const [pace, setPace] = useState(String(PACE.default));
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [date, setDate] = useState(''); const [time, setTime] = useState('10:00');
  const n = Number(pace); const paceOk = Number.isInteger(n) && n >= PACE.min && n <= PACE.max;
  const iso = when === 'later' ? istToIso(date, time) : null;
  const laterOk = when === 'now' || (iso !== null && new Date(iso).getTime() > Date.now());
  const hours = paceOk && c.counts.waiting > 0 ? Math.ceil(c.counts.waiting / n) : 0;
  return <Modal title="Start this campaign?" onClose={onClose} footer={<><Button onClick={onClose} disabled={busy}>Not yet</Button>
    <Button variant="primary" disabled={busy || !paceOk || !laterOk} onClick={() => onStart(n, iso)}>Start campaign</Button></>}>
    <p>It will go through up to <b>{c.counts.waiting.toLocaleString('en-IN')}</b> {c.counts.waiting === 1 ? 'lead' : 'leads'} with this {channelLabel(c.channel)} message, only inside the calling hours. Just before each one, the lead is checked again and dropped if they opted out, a person took over or they moved on.</p>
    <RealBox c={c} />
    <div className="mt-4 grid grid-cols-1 gap-3">
      <div><label htmlFor="cs-pace" className={LABEL}>How many an hour ({PACE.min} to {PACE.max.toLocaleString('en-IN')})</label>
        <input id="cs-pace" inputMode="numeric" className={BOX} value={pace} onChange={(e) => setPace(e.target.value)} aria-invalid={!paceOk} />
        {!paceOk ? <p role="alert" className="mt-1 text-xs text-hot">Choose a whole number from {PACE.min} to {PACE.max.toLocaleString('en-IN')}</p> : hours > 0 && <p className="mt-1 text-xs text-muted">About {hours.toLocaleString('en-IN')} {hours === 1 ? 'hour' : 'hours'} of calling time for everyone.</p>}</div>
      <fieldset><legend className={LABEL}>When</legend>
        <div className="flex flex-wrap gap-2">{([['now', 'Start now'], ['later', 'Start at a chosen time']] as const).map(([k, l]) => <label key={k} className={cx('inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm', when === k ? 'border-brand bg-brand-soft text-brand' : 'border-line-2/70 bg-card text-ink hover:bg-sunken')}>
          <input type="radio" name="cs-when" className="size-4 accent-[var(--brand)]" checked={when === k} onChange={() => setWhen(k)} />{l}</label>)}</div>
        {when === 'later' && <div className="mt-2 grid grid-cols-2 gap-3"><div><label htmlFor="cs-date" className={LABEL}>Date (India time)</label><input id="cs-date" type="date" className={BOX} value={date} onChange={(e) => setDate(e.target.value)} /></div>
          <div><label htmlFor="cs-time" className={LABEL}>Time</label><input id="cs-time" type="time" className={BOX} value={time} onChange={(e) => setTime(e.target.value)} /></div>
          {!laterOk && <p role="alert" className="col-span-2 text-xs text-hot">Choose a date and time in the future</p>}</div>}</fieldset>
    </div>
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}
