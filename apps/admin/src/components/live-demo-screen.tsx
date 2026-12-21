'use client';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ExternalLink, Loader2, Minus, Play, Radio, Repeat2 } from 'lucide-react';
import { api } from '@/lib/api';
import { buildTrack, fingerprint, isFinished, isSettled, runningFor, stallHint, type StepState } from '@/lib/demo';
import { fmtDuration, fmtTime, languageLabel, OUTCOME_LABEL, TEMPLATE_LABEL } from '@/lib/format';
import type { DemoStart, DemoStatus, Filters, LeadProfile } from '@/lib/types';
import { useReloadMe } from './shell';
import { Transcript } from './transcript';
import { Button, Card, EmptyState, ErrorNote, Modal, SampleBadge, SimulatedBadge, Skeleton, StageChip, TempChip, cx } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-page disabled:text-faint';
const POLL_MS = 1500;
const KEY = 'crm.demo.lead';
const LANGS = [{ id: '', label: 'Not given' }, { id: 'en', label: 'English' }, { id: 'hi', label: 'Hindi' }, { id: 'mr', label: 'Marathi' }] as const;

interface Running { id: string; speedAtSend: boolean }
const loadRunning = (): Running | null => { try { return JSON.parse(sessionStorage.getItem(KEY) ?? 'null'); } catch { return null; } };

function StepIcon({ state }: { state: StepState }) {
  if (state === 'done') return <span className="flex size-7 items-center justify-center rounded-full bg-good text-white"><Check size={15} aria-hidden /></span>;
  if (state === 'active') return <span className="flex size-7 items-center justify-center rounded-full bg-brand text-white"><Loader2 size={15} className="animate-spin" aria-hidden /></span>;
  if (state === 'skipped') return <span className="flex size-7 items-center justify-center rounded-full bg-slate-200 text-muted"><Minus size={15} aria-hidden /></span>;
  return <span className="size-7 rounded-full border-2 border-dashed border-faint/70" aria-hidden />;
}
const STATE_WORD: Record<StepState, string> = { done: 'Done', active: 'Happening now', waiting: 'Not yet', skipped: 'Skipped' };

export function LiveDemoScreen() {
  const reloadMe = useReloadMe();
  const [status, setStatus] = useState<DemoStatus | null>(null);
  const [courses, setCourses] = useState<Filters['courses']>([]);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState(''); const [courseId, setCourseId] = useState(''); const [language, setLanguage] = useState('');
  const [scenario, setScenario] = useState('hot_confirms');
  const [sending, setSending] = useState(false); const [formError, setFormError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const [running, setRunning] = useState<Running | null>(null);
  const [profile, setProfile] = useState<LeadProfile | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const lastChange = useRef(Date.now()); const lastPrint = useRef(''); const requestId = useRef(0);

  const [confirm, setConfirm] = useState(false); const [switching, setSwitching] = useState(false); const [switchError, setSwitchError] = useState<string | null>(null);

  const loadStatus = useCallback(() => {
    setError(null);
    api<DemoStatus>('/demo').then(setStatus).catch((e) => setError(e.message));
  }, []);
  useEffect(loadStatus, [loadStatus]);
  useEffect(() => { api<Filters>('/leads/filters').then((f) => setCourses(f.courses)).catch(() => undefined); }, []);
  useEffect(() => { setRunning(loadRunning()); }, []);

  // "Finished" means the flow has stopped AND nothing has changed for a few seconds (the last message can still be on its way).
  const quietMs = now - lastChange.current;
  const finished = profile ? isFinished(profile) : false;
  const settled = isSettled(finished, quietMs);
  const track = profile ? buildTrack(profile, settled) : null;
  const settledRef = useRef(false); settledRef.current = settled;

  const refresh = useCallback((id: string) => {
    const rid = ++requestId.current;
    api<LeadProfile>(`/leads/${id}`).then((p) => {
      if (rid !== requestId.current) return;
      const print = fingerprint(p);
      if (print !== lastPrint.current) { lastPrint.current = print; lastChange.current = Date.now(); }
      setProfile(p);
    }).catch((e) => {
      if (rid !== requestId.current) return;
      if (e?.status === 404) { sessionStorage.removeItem(KEY); setRunning(null); setProfile(null); }
    });
  }, []);

  // Look at the lead straight away, then every second and a half while the tab is showing and the story is not over.
  useEffect(() => {
    if (!running) return;
    refresh(running.id);
    const t = setInterval(() => { if (!document.hidden) { setNow(Date.now()); if (!settledRef.current) refresh(running.id); } }, POLL_MS);
    return () => clearInterval(t);
  }, [running, refresh]);
  // The clock beside "Running for" ticks every second.
  useEffect(() => { if (!running) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [running]);

  const begin = (id: string, fresh: boolean) => {
    const r = { id, speedAtSend: status?.demoSpeed ?? false };
    if (fresh) { sessionStorage.setItem(KEY, JSON.stringify(r)); lastPrint.current = ''; lastChange.current = Date.now(); setProfile(null); setRunning(r); }
    else if (running) refresh(running.id);
  };

  const send = async (repeat: boolean) => {
    setSending(true); setFormError(null); setNote(null);
    try {
      const body = repeat && running ? { repeatOf: running.id } : { scenario, ...(name.trim() ? { name: name.trim() } : {}), ...(courseId ? { courseId } : {}), ...(language ? { language } : {}) };
      const out = await api<DemoStart>('/demo/leads', { method: 'POST', body });
      if (repeat) { setNote('The number is already a lead, so no second lead was made. The duplicate check only added a note to the same lead.'); begin(out.leadId, false); }
      else begin(out.leadId, true);
    } catch (e) { setFormError(e instanceof Error ? e.message : 'Could not start the demo'); }
    finally { setSending(false); }
  };

  const flipSpeed = async () => {
    if (!status) return;
    setSwitching(true); setSwitchError(null);
    try { await api('/settings/demo-speed', { method: 'PUT', body: { on: !status.demoSpeed } }); setConfirm(false); reloadMe(); loadStatus(); }
    catch (e) { setSwitchError(e instanceof Error ? e.message : 'Could not change demo speed'); }
    finally { setSwitching(false); }
  };

  const header = <div className="mb-5 flex flex-wrap items-center gap-3">
    <span className="flex size-10 items-center justify-center rounded-xl bg-brand-soft text-brand"><Radio size={20} aria-hidden /></span>
    <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold">Live demo</h1>
      <p className="text-sm text-muted">Send a made-up lead in and watch the whole flow. Nothing real is called or sent.</p></div>
    <SampleBadge />
  </div>;

  if (error) return <div>{header}<ErrorNote message={error} onRetry={loadStatus} /></div>;
  if (!status) return <div>{header}<Skeleton className="h-72 w-full" /></div>;
  if (!status.available) return <div>{header}<Card className="p-6"><EmptyState icon={<Radio size={22} />} title="The Live demo is off on this server">
    It only runs while both the automation engine and WhatsApp are simulated, so a demo can never call or message a real person. This server is connected to a real one.</EmptyState></Card></div>;

  const scenarioInfo = status.scenarios.find((s) => s.id === scenario);
  const hint = running && track ? stallHint({ finished, quietMs, workerRunning: status.workerRunning, speedAtSend: running.speedAtSend, now }) : null;
  const p = profile;

  return <div>
    {header}
    {!status.canStart && <Card className="mb-5 border-brand/30 bg-brand-soft/40 p-4 text-sm" role="note">
      Only managers and admins can start a demo lead. Ask one of them to run it, or watch over their shoulder.</Card>}
    <div className="grid gap-5 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <Card className="min-w-0 self-start p-4 sm:p-5">
        <h2 className="text-base font-semibold">Send a lead</h2>
        <p className="mt-0.5 text-xs text-muted">The phone number is made up for you, so a real number can never be used.</p>
        <div className="mt-4 space-y-3">
          <div><label htmlFor="demo-scenario" className="mb-1 block text-xs font-medium text-muted">What will the lead do?</label>
            <select id="demo-scenario" className={FIELD} value={scenario} onChange={(e) => setScenario(e.target.value)} disabled={!status.canStart}>
              {status.scenarios.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
            {scenarioInfo && <p className="mt-1.5 text-xs text-muted">{scenarioInfo.detail}</p>}</div>
          <div><label htmlFor="demo-name" className="mb-1 block text-xs font-medium text-muted">Name (optional)</label>
            <input id="demo-name" className={FIELD} value={name} maxLength={80} placeholder="A made-up name is picked" onChange={(e) => setName(e.target.value)} disabled={!status.canStart} /></div>
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0"><label htmlFor="demo-course" className="mb-1 block text-xs font-medium text-muted">Course</label>
              <select id="demo-course" className={FIELD} value={courseId} onChange={(e) => setCourseId(e.target.value)} disabled={!status.canStart}>
                <option value="">Not given</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
            <div className="min-w-0"><label htmlFor="demo-language" className="mb-1 block text-xs font-medium text-muted">Language</label>
              <select id="demo-language" className={FIELD} value={language} onChange={(e) => setLanguage(e.target.value)} disabled={!status.canStart}>
                {LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></div>
          </div>
        </div>
        {formError && <p role="alert" className="mt-3 rounded-xl bg-hot-soft px-3 py-2 text-sm text-hot">{formError}</p>}
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" onClick={() => send(false)} disabled={!status.canStart || sending}><Play size={16} aria-hidden />{sending ? 'Sending…' : 'Send lead'}</Button>
          {running && <Button onClick={() => send(true)} disabled={!status.canStart || sending}><Repeat2 size={16} aria-hidden />Send the same lead again</Button>}
        </div>
        <div className="mt-5 flex items-center gap-3 rounded-xl bg-page p-3">
          <div className="min-w-0 flex-1 leading-tight"><p className="text-sm font-medium">Demo speed</p>
            <p className="text-xs text-muted">{status.demoSpeed ? 'On: a whole cycle takes about a minute' : 'Off: the real 21-day schedule'}</p></div>
          {status.canStart
            ? <button role="switch" aria-checked={status.demoSpeed} aria-label="Demo speed" onClick={() => { setSwitchError(null); setConfirm(true); }}
                className={cx('relative h-6 w-11 shrink-0 rounded-full transition', status.demoSpeed ? 'bg-brand' : 'bg-slate-300')}>
                <span className={cx('absolute top-0.5 size-5 rounded-full bg-white shadow transition-all', status.demoSpeed ? 'left-[22px]' : 'left-0.5')} /></button>
            : <span className="text-xs text-muted">{status.demoSpeed ? 'On' : 'Off'}</span>}
        </div>
        {!status.demoSpeed && status.canStart && <p className="mt-2 text-xs text-muted">Turn demo speed on before you send a lead, or the steps follow the real schedule and calls wait for 9 AM to 8 PM India time.</p>}
        {!status.workerRunning && <p role="note" className="mt-2 rounded-xl bg-warm-soft px-3 py-2 text-xs text-warm">The background worker is switched off on this server, so nothing will move after you send a lead.</p>}
      </Card>

      <div className="min-w-0 space-y-5">
        {!running || !p || !track ? (
          <Card className="p-6">{running && !p ? <Skeleton className="h-64 w-full" /> :
            <EmptyState icon={<Radio size={22} />} title="Nothing sent yet">Pick what the lead will do and press Send lead. Each step of the flow appears here as it happens.</EmptyState>}</Card>
        ) : <>
          <Card className="min-w-0 p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="min-w-0 basis-full text-base font-semibold sm:flex-1 sm:basis-0 sm:truncate">{p.lead.name}</h2>
              <StageChip stage={p.lead.stage} /><TempChip temperature={p.lead.temperature} /><SampleBadge />
              <Link href={`/leads/${p.lead.id}`} className="inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">Open lead <ExternalLink size={14} aria-hidden /></Link>
            </div>
            <p className="mt-1 text-xs text-muted">{p.lead.phone} · {languageLabel(p.lead.language)}{p.lead.courseName ? ` · ${p.lead.courseName}` : ''} · {settled ? 'Finished' : `Running for ${runningFor(p.lead.createdAt, now)}`}</p>
            {note && <p role="status" className="mt-3 rounded-xl bg-brand-soft px-3 py-2 text-sm text-brand">{note}</p>}
            {hint && <p role="status" className="mt-3 rounded-xl bg-warm-soft px-3 py-2 text-sm text-warm">{hint}</p>}
            <ol aria-label="Steps of the flow" className="mt-4 space-y-0">
              {track.steps.map((s, i) => <li key={s.id} data-step={s.id} data-state={s.state} className="flex gap-3">
                <div className="flex flex-col items-center"><StepIcon state={s.state} />{i < track.steps.length - 1 && <span className={cx('my-1 w-px flex-1', s.state === 'done' ? 'bg-good/50' : 'bg-line')} aria-hidden />}</div>
                <div className="min-w-0 flex-1 pb-4">
                  <p className={cx('text-sm font-medium', s.state === 'waiting' || s.state === 'skipped' ? 'text-muted' : 'text-ink')}>{s.label}<span className="sr-only"> — {STATE_WORD[s.state]}</span>
                    {s.at && s.state !== 'waiting' && <span className="ml-2 text-xs font-normal text-faint">{fmtTime(s.at)}</span>}</p>
                  <p className="text-xs text-muted">{s.detail}</p>
                </div>
              </li>)}
            </ol>
          </Card>

          <div className="grid gap-5 xl:grid-cols-2">
            <Card className="min-w-0 p-4 sm:p-5"><h2 className="text-base font-semibold">The call</h2>
              {p.calls.length === 0 ? <p className="mt-2 text-sm text-muted">No call yet.</p> :
                <div className="mt-2 space-y-3">{[...p.calls].sort((a, b) => a.attempt - b.attempt).map((c) => <div key={c.id}>
                  <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-medium">Try {c.attempt}</span>
                    <span className="text-muted">{c.status === 'answered' ? `Answered · ${fmtDuration(c.durationSec) || '—'}${c.outcome ? ' · ' + (OUTCOME_LABEL[c.outcome] ?? c.outcome) : ''}` : c.status === 'not_answered' ? 'Not answered' : c.status === 'failed' ? 'Failed' : 'Ringing…'}</span>
                    {c.simulated && <SimulatedBadge />}</p>
                  {c.summary && <p className="mt-1 text-xs text-muted">{c.summary}</p>}
                  {c.transcript && <div className="mt-2"><Transcript text={c.transcript} /></div>}
                </div>)}</div>}
            </Card>
            <Card className="min-w-0 p-4 sm:p-5"><h2 className="text-base font-semibold">WhatsApp</h2>
              {p.messages.length === 0 ? <p className="mt-2 text-sm text-muted">Nothing sent yet.</p> :
                <ul className="mt-2 space-y-2" aria-label="WhatsApp messages">{p.messages.map((m) => <li key={m.id} className={cx('flex', m.direction === 'out' ? 'justify-end' : 'justify-start')}>
                  <div className={cx('max-w-[85%] rounded-2xl px-3 py-2 text-sm', m.direction === 'out' ? 'rounded-br-md bg-brand-soft text-ink' : 'rounded-bl-md border border-line bg-white text-ink')}>
                    {m.template && <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-brand">{TEMPLATE_LABEL[m.template] ?? m.template}</p>}
                    <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    <p className="mt-1 flex items-center gap-2 text-[11px] text-faint">{fmtTime(m.at)}{m.direction === 'in' && ' · The lead'}{m.simulated && <SimulatedBadge />}</p>
                  </div></li>)}</ul>}
            </Card>
          </div>

          <Card className="min-w-0 p-4 sm:p-5"><h2 className="text-base font-semibold">What the system recorded</h2>
            <ul className="mt-2 space-y-1.5" aria-label="Timeline">{p.timeline.slice(0, 8).map((t) => <li key={t.id} className="flex gap-3 text-sm">
              <span className="w-16 shrink-0 text-xs text-faint">{fmtTime(t.at)}</span><span className="min-w-0 flex-1"><span className="font-medium">{t.title}</span><span className="text-muted"> · {t.actorName}</span></span></li>)}</ul>
          </Card>
        </>}
      </div>
    </div>
    {confirm && <Modal title={status.demoSpeed ? 'Turn demo speed off?' : 'Turn demo speed on?'} onClose={() => !switching && setConfirm(false)}
      footer={<><Button variant="ghost" onClick={() => setConfirm(false)} disabled={switching}>Cancel</Button>
        <Button variant="primary" onClick={flipSpeed} disabled={switching}>{switching ? 'Saving…' : status.demoSpeed ? 'Turn off' : 'Turn on'}</Button></>}>
      <p>{status.demoSpeed ? 'Leads sent from now on follow the real 21-day schedule again. Leads already running keep their speed.'
        : 'A whole follow-up cycle will take about a minute instead of 21 days. It applies to leads sent from now on. Use it for demos only.'}</p>
      {switchError && <p role="alert" className="mt-3 text-sm text-hot">{switchError}</p>}
    </Modal>}
  </div>;
}
