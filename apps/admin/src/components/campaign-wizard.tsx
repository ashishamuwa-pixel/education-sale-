'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FLOW_STAGE_LABEL } from '@crm/shared/flow';
import { api } from '@/lib/api';
import {
  realNote, AUDIENCE_LANGUAGES, AUDIENCE_SOURCES, AUDIENCE_STAGES, CAMPAIGN_CHANNELS, MAX_AUDIENCE, audienceFilters, audienceProblem, channelLabel, describeAudience, parseAudienceList, startingAudience,
  type AudienceForm, type AudiencePreview, type CampaignChannel,
} from '@/lib/campaigns';
import { languageLabel } from '@/lib/format';
import type { MessageItem, MessagesData } from '@/lib/types';
import { Button, cx, Modal } from './ui';

const BOX = 'h-10 w-full rounded-lg border border-line-2/70 bg-card px-3 text-sm text-ink shadow-sm';
const LABEL = 'mb-1 block text-xs font-medium text-muted';
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

function Checks({ legend, options, value, onChange, hint }: { legend: string; options: { id: string; label: string }[]; value: string[]; onChange: (v: string[]) => void; hint?: string }) {
  return <fieldset className="min-w-0"><legend className={LABEL}>{legend}</legend>
    <div className="flex flex-wrap gap-2">{options.map((o) => { const on = value.includes(o.id); return <label key={o.id} className={cx('inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition', on ? 'border-brand bg-brand-soft text-brand' : 'border-line-2/70 bg-card text-ink hover:bg-sunken')}>
      <input type="checkbox" className="size-4 accent-[var(--brand)]" checked={on} onChange={() => onChange(toggle(value, o.id))} />{o.label}</label>; })}</div>
    {hint && <p className="mt-1 text-xs text-faint">{hint}</p>}
  </fieldset>;
}

/** What a message carries, in words. */
const carries = (m: MessageItem) => [m.picture && `picture "${m.picture.name ?? 'unnamed'}"`, m.video && `video "${m.video.name ?? 'unnamed'}"`, m.carousel && `carousel "${m.carousel.name ?? 'unnamed'}"`].filter(Boolean).join(', ');

/**
 * New campaign: the message, the audience, then a review that shows counts only. Saving does not start anything; an admin starts it from the campaign's page.
 * Nothing is sent from here and nothing is sent by a campaign yet.
 */
export function NewCampaignDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [data, setData] = useState<MessagesData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [channel, setChannel] = useState<CampaignChannel>('whatsapp');
  const [templateId, setTemplateId] = useState('');
  const [kind, setKind] = useState<'filters' | 'upload'>('filters');
  const [aud, setAud] = useState<AudienceForm>(startingAudience('en'));
  const [raw, setRaw] = useState('');
  const [name, setName] = useState('');
  const [pv, setPv] = useState<AudiencePreview | null>(null);
  const [pvError, setPvError] = useState<string | null>(null);
  const [counting, setCounting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const run = useRef(0);

  useEffect(() => { api<MessagesData>('/templates').then(setData).catch((e) => setLoadError(e instanceof Error ? e.message : 'Could not load the messages')); }, []);
  const approved = useMemo(() => (data?.items ?? []).filter((m) => m.channel === channel && m.status === 'approved'), [data, channel]);
  const message = approved.find((m) => m.id === templateId) ?? null;
  const list = useMemo(() => parseAudienceList(raw), [raw]);
  const problem = kind === 'filters' ? audienceProblem(aud) : list.values.length === 0 ? 'Paste or choose a list of phone numbers or email addresses' : null;
  const courseName = (id: string) => data?.courses.find((c) => c.id === id)?.name;

  const pick = (id: string) => {
    setTemplateId(id); setPv(null);
    const m = approved.find((x) => x.id === id);
    if (m) setAud({ ...startingAudience(m.language), courses: m.courseId ? [m.courseId] : [] });
  };

  // Count who this would reach, a moment after the boxes stop changing. Only counts come back: never a name or a number.
  const body = useMemo(() => (kind === 'filters' ? { filters: audienceFilters(aud) } : { values: list.values }), [kind, aud, list.values]);
  useEffect(() => {
    if (step < 2 || !message || problem) { setPv(null); setPvError(null); setCounting(false); return; }
    const mine = ++run.current; setCounting(true);
    const t = setTimeout(() => {
      api<AudiencePreview>('/campaigns/preview', { method: 'POST', body: { channel, templateId: message.id, kind, ...body } })
        .then((r) => { if (run.current === mine) { setPv(r); setPvError(null); } })
        .catch((e) => { if (run.current === mine) { setPv(null); setPvError(e instanceof Error ? e.message : 'Could not count the leads'); } })
        .finally(() => { if (run.current === mine) setCounting(false); });
    }, 400);
    return () => clearTimeout(t);
  }, [step, message, problem, channel, kind, body]);

  const save = async () => {
    if (!message) return;
    setSaving(true); setSaveError(null);
    try {
      const r = await api<{ id: string }>('/campaigns', { method: 'POST', body: { name: name.trim(), channel, templateId: message.id, kind, ...body } });
      onClose(); router.push(`/campaigns/${r.id}`);
    } catch (e) { setSaveError(e instanceof Error ? e.message : 'Could not save the campaign'); setSaving(false); }
  };
  const next = () => {
    if (step === 1) setStep(2);
    else if (step === 2) { if (!name && message) setName(`${message.name} (${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})`.slice(0, 60)); setStep(3); }
  };
  const canNext = step === 1 ? !!message : step === 2 ? !problem && !counting && !!pv && pv.willSend > 0 : name.trim().length > 0 && !saving;

  const counts = pv && <div aria-live="polite" className="rounded-xl border border-line bg-sunken/60 p-3 text-sm">
    <p className="text-ink"><b className="text-base tabular-nums">{pv.willSend.toLocaleString('en-IN')}</b> {pv.willSend === 1 ? 'lead' : 'leads'} would be messaged{pv.total !== pv.willSend && <span className="text-muted"> (of {pv.total.toLocaleString('en-IN')} found)</span>}.</p>
    {pv.real && (() => { const n = realNote(pv.real, pv.willSend, channel); return n.headline ? <div className="mt-2 rounded-lg border border-line bg-card px-3 py-2 text-xs text-ink-2"><p><b>Real or simulated:</b> {n.headline}</p>{n.cautions.map((c) => <p key={c} className="mt-1 text-warm">{c}</p>)}</div> : null; })()}
    {pv.upload && <p className="mt-1 text-xs text-muted">{pv.upload.entries.toLocaleString('en-IN')} entries in your list; {pv.upload.unmatched.toLocaleString('en-IN')} matched no lead you have (a list never adds leads).</p>}
    {pv.leftOut.length > 0 && <div className="mt-2"><p className="text-xs font-medium text-muted">Left out</p>
      <ul className="mt-1 space-y-0.5 text-xs text-muted">{pv.leftOut.map((l) => <li key={l.reason} className="flex justify-between gap-3"><span>{l.reason}</span><span className="tabular-nums text-ink">{l.count.toLocaleString('en-IN')}</span></li>)}</ul></div>}
  </div>;

  return <Modal wide title={`New campaign, step ${step} of 3`} onClose={onClose} footer={<>
    <Button onClick={step === 1 ? onClose : () => setStep((step - 1) as 1 | 2)} disabled={saving}>{step === 1 ? 'Cancel' : 'Back'}</Button>
    {step < 3 ? <Button variant="primary" disabled={!canNext} onClick={next}>Next</Button> : <Button variant="primary" disabled={!canNext} onClick={() => void save()}>{saving ? 'Saving…' : 'Save campaign'}</Button>}
  </>}>
    {loadError ? <p role="alert" className="text-hot">{loadError}</p> : !data ? <p>Loading the approved messages…</p> : <>
      {step === 1 && <div className="space-y-4">
        <p className="text-ink-2">Choose the approved message this campaign sends. A draft or retired message cannot be used, and if the message is edited after the campaign starts, the campaign pauses itself.</p>
        <fieldset><legend className={LABEL}>Channel</legend>
          <div className="flex gap-2">{CAMPAIGN_CHANNELS.map((c) => <label key={c.id} className={cx('inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm', channel === c.id ? 'border-brand bg-brand-soft text-brand' : 'border-line-2/70 bg-card text-ink hover:bg-sunken')}>
            <input type="radio" name="cw-channel" className="size-4 accent-[var(--brand)]" checked={channel === c.id} onChange={() => { setChannel(c.id); setTemplateId(''); setPv(null); }} />{c.label}</label>)}</div></fieldset>
        <div><label htmlFor="cw-message" className={LABEL}>Approved {channelLabel(channel)} message</label>
          {approved.length === 0 ? <p className="rounded-lg bg-sunken px-3 py-2.5">No {channelLabel(channel)} message is approved yet. Write and approve one in the <Link href={`/content/${channel}`} className="font-medium text-brand underline">Content plan</Link>.</p>
            : <select id="cw-message" className={BOX} value={templateId} onChange={(e) => pick(e.target.value)}>
              <option value="">Choose a message</option>
              {approved.map((m) => <option key={m.id} value={m.id}>{m.name} · {FLOW_STAGE_LABEL[m.stage]} · {languageLabel(m.language)} · {m.courseName ?? 'all courses'}</option>)}</select>}</div>
        {message && <div className="rounded-xl bg-card p-3 text-sm shadow-card ring-1 ring-line">
          {message.subject && <p className="font-semibold text-ink">{message.subject}</p>}
          <p className="mt-1 whitespace-pre-wrap text-ink-2">{message.parts[0]}</p>
          {carries(message) && <p className="mt-2 text-xs text-muted">Carries: {carries(message)}</p>}
          <p className="mt-2 text-xs text-faint">This message is for {languageLabel(message.language)}{message.courseName ? ` and the ${message.courseName} course` : ''}: leads who speak another language{message.courseName ? ' or asked about another course' : ''} are left out automatically.</p></div>}
      </div>}

      {step === 2 && message && <div className="space-y-4">
        <fieldset><legend className={LABEL}>Who gets it</legend>
          <div className="flex flex-wrap gap-2">{([['filters', 'Choose leads by filters'], ['upload', 'Upload a list']] as const).map(([k, l]) => <label key={k} className={cx('inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm', kind === k ? 'border-brand bg-brand-soft text-brand' : 'border-line-2/70 bg-card text-ink hover:bg-sunken')}>
            <input type="radio" name="cw-kind" className="size-4 accent-[var(--brand)]" checked={kind === k} onChange={() => { setKind(k); setPv(null); }} />{l}</label>)}</div></fieldset>
        {kind === 'filters' ? <div className="space-y-3">
          <Checks legend="Stage" options={AUDIENCE_STAGES} value={aud.stages} onChange={(v) => setAud({ ...aud, stages: v })} hint="A lead who is booked, admitted or lost is never messaged by a campaign." />
          <Checks legend="Language" options={AUDIENCE_LANGUAGES} value={aud.languages} onChange={(v) => setAud({ ...aud, languages: v })} hint={`This message is written in ${languageLabel(message.language)}; other languages are left out.`} />
          <Checks legend="Course (none chosen means any)" options={(data.courses ?? []).map((c) => ({ id: c.id, label: c.name }))} value={aud.courses} onChange={(v) => setAud({ ...aud, courses: v })} />
          <Checks legend="Where the lead came from (none chosen means anywhere)" options={AUDIENCE_SOURCES} value={aud.sources} onChange={(v) => setAud({ ...aud, sources: v })} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div><label htmlFor="cw-from" className={LABEL}>Came in from (optional)</label><input id="cw-from" type="date" className={BOX} value={aud.from} onChange={(e) => setAud({ ...aud, from: e.target.value })} /></div>
            <div><label htmlFor="cw-to" className={LABEL}>Came in up to (optional)</label><input id="cw-to" type="date" className={BOX} value={aud.to} onChange={(e) => setAud({ ...aud, to: e.target.value })} /></div>
          </div>
        </div> : <div className="space-y-2">
          <label htmlFor="cw-list" className={LABEL}>Phone numbers or email addresses, one on each line</label>
          <textarea id="cw-list" rows={6} className="w-full rounded-lg border border-line-2/70 bg-card px-3 py-2 text-sm text-ink shadow-sm" placeholder={'9876543210\nasha@example.com'} value={raw} onChange={(e) => setRaw(e.target.value)} />
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex h-9 cursor-pointer items-center rounded-lg border border-line-2/70 bg-card px-3 text-sm font-medium text-ink shadow-sm hover:bg-sunken">Choose a CSV or text file
              <input type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f && f.size <= 1_000_000) void f.text().then(setRaw); e.target.value = ''; }} /></label>
            <span className="text-xs text-muted" aria-live="polite">{list.values.length.toLocaleString('en-IN')} found{list.ignored > 0 && `, ${list.ignored} cells skipped (not a phone number or an email address)`}{list.tooMany && `. Only the first ${MAX_AUDIENCE.toLocaleString('en-IN')} are used`}</span>
          </div>
          <p className="text-xs text-faint">The list is only matched against leads you already have. It never adds a lead and is not kept.</p>
        </div>}
        {problem && <p role="status" className="text-xs text-warm">{problem}</p>}
        {counting && <p className="text-xs text-muted" role="status">Counting…</p>}
        {pvError && <p role="alert" className="text-sm text-hot">{pvError}</p>}
        {!counting && counts}
        {!counting && pv && pv.willSend === 0 && <p role="status" className="text-sm text-warm">No lead can be messaged with this audience. Change the boxes above.</p>}
      </div>}

      {step === 3 && message && <div className="space-y-4">
        <div><label htmlFor="cw-name" className={LABEL}>Name this campaign</label><input id="cw-name" className={BOX} maxLength={60} value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" /></div>
        <dl className="space-y-2 rounded-xl border border-line p-3 text-sm">
          <div><dt className="text-xs text-muted">Message</dt><dd className="text-ink">{channelLabel(channel)}: {message.name} ({languageLabel(message.language)}){carries(message) && `, carries ${carries(message)}`}</dd></div>
          <div><dt className="text-xs text-muted">Audience</dt><dd className="text-ink">{kind === 'upload' ? describeAudience('upload', { entries: pv?.upload?.entries ?? 0, unmatched: pv?.upload?.unmatched ?? 0 }) : describeAudience('filters', audienceFilters(aud), courseName)}</dd></div>
        </dl>
        {counts}
        <p className="rounded-lg bg-sunken px-3 py-2.5 text-xs text-ink-2"><b>Saving does not start it.</b> An admin starts the campaign from its page and chooses the pace. A message goes out for real only to a lead on your test list, and only when an admin has switched sending on; every other lead is only written down on their timeline as simulated. Just before each one, the lead is checked again, so someone who opts out or is taken over by a person in the meantime is dropped.</p>
        {saveError && <p role="alert" className="text-sm text-hot">{saveError}</p>}
      </div>}
    </>}
  </Modal>;
}
