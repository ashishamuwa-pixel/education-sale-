'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Lock, PhoneCall, RotateCw } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { describeChanges, fromForm, hmLabel, preview, problem, sameRules, sentence, timeOptions, toForm, type RulesForm } from '@/lib/automations';
import type { AutomationsData } from '@/lib/types';
import { useReloadMe } from './shell';
import { Button, Card, cx, ErrorState, Modal, Skeleton } from './ui';
import { untilLabel } from './test-mode-banner';

const SELECT = 'h-10 w-full rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-sunken disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-muted';
const ENGINE_POLL_MS = 30_000;

function Section({ icon, title, hint, children }: { icon: React.ReactNode; title: string; hint: string; children: React.ReactNode }) {
  return <Card className="p-5">
    <div className="mb-4 flex items-start gap-3">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">{icon}</span>
      <div><h2 className="text-base font-semibold">{title}</h2><p className="text-sm text-muted">{hint}</p></div>
    </div>
    {children}
  </Card>;
}

export function AutomationsScreen() {
  const reloadMe = useReloadMe();
  const [data, setData] = useState<AutomationsData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState<RulesForm | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [speedConfirm, setSpeedConfirm] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);
  const formReady = useRef(false);

  const load = useCallback(() => {
    api<AutomationsData>('/automations').then((d) => {
      setData(d); setError(null);
      if (!formReady.current) { formReady.current = true; setForm(toForm(d.settings)); }
    }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the automation rules'));
  }, []);
  useEffect(load, [load]);
  // Only the engine counts move by themselves; the rules and the form are left alone so nothing changes under someone who is typing.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      api<AutomationsData>('/automations').then((d) => setData((old) => (old ? { ...old, engine: d.engine } : d))).catch(() => {});
    }, ENGINE_POLL_MS);
    return () => clearInterval(t);
  }, []);

  const stored = data?.settings;
  const rules = useMemo(() => (form ? fromForm(form) : null), [form]);
  const wrong = form ? problem(form) : null;
  const dirty = !!(stored && rules && !sameRules(stored, rules));
  const changes = stored && rules && !wrong ? describeChanges(stored, rules) : [];
  const canEdit = !!data?.canEdit;
  const set = (k: keyof RulesForm) => (v: string) => { setSaved(null); setForm((f) => (f ? { ...f, [k]: v } : f)); };

  const save = async () => {
    if (!rules || wrong) return;
    setSaving(true); setSaveError(null);
    try {
      const r = await api<AutomationsData & { changed: boolean }>('/automations', { method: 'PUT', body: rules });
      setData(r); setForm(toForm(r.settings)); setConfirm(false); setSaved(r.changed ? 'Saved. New leads will follow these rules.' : 'Nothing was different, so nothing changed.');
    } catch (e) { setSaveError(e instanceof Error ? e.message : 'Could not save the rules'); if (e instanceof ApiFailure && e.status === 403) load(); }
    finally { setSaving(false); }
  };
  const [testConfirm, setTestConfirm] = useState(false);
  const [testError, setTestError] = useState<string | null>(null);
  const flipTest = async () => {
    if (!data) return;
    setSwitching(true); setTestError(null);
    try {
      await api('/settings/duplicate-test-mode', { method: 'PUT', body: { on: !testOn } });
      setTestConfirm(false); reloadMe();
      setData(await api<AutomationsData>('/automations'));
    } catch (e) { setTestError(e instanceof Error ? e.message : 'Could not change test mode'); }
    finally { setSwitching(false); }
  };
  const flip = async () => {
    if (!data) return;
    setSwitching(true); setSwitchError(null);
    try {
      await api('/settings/demo-speed', { method: 'PUT', body: { on: !data.settings.demoSpeed } });
      setSpeedConfirm(false); reloadMe();
      setData(await api<AutomationsData>('/automations'));
    } catch (e) { setSwitchError(e instanceof Error ? e.message : 'Could not change demo speed'); }
    finally { setSwitching(false); }
  };

  if (error && !data) return <div className="mx-auto max-w-5xl"><Card><ErrorState message={error} onRetry={load} /></Card></div>;
  if (!data || !form || !rules) return <div className="mx-auto max-w-5xl space-y-4" aria-busy="true"><Skeleton className="h-8 w-56" /><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;

  const demoSpeed = data.settings.demoSpeed;
  const testUntil = data.duplicateTest.until;
  const testOn = !!testUntil && new Date(testUntil).getTime() > Date.now();
  const err = (prefix: string) => (wrong && wrong.field.startsWith(prefix) ? wrong.message : null);
  const example = wrong ? null : preview(rules);

  return <div className="mx-auto max-w-5xl">
    <div className="mb-5"><h1 className="text-2xl font-semibold">Automations</h1>
      <p className="text-sm text-muted">The rules the automation follows: when it calls, how it retries, and how fast the demo runs.</p></div>

    {!canEdit && <div role="note" className="mb-4 flex items-center gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm text-muted"><Lock className="size-4 shrink-0" aria-hidden />
      Only an admin can change these rules. You can see them here.</div>}

    <div className="grid gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="space-y-4">
        <Section icon={<Clock className="size-4" aria-hidden />} title="Calling hours" hint="Calls only go out between these times, India time. Between 9:00 am and 9:00 pm is the legal outer limit.">
          <div className="grid grid-cols-2 gap-3">
            <label><span className={LABEL}>Start</span>
              <select className={SELECT} value={form.start} disabled={!canEdit} onChange={(e) => set('start')(e.target.value)}>{timeOptions(form.start).map((t) => <option key={t} value={t}>{hmLabel(t)}</option>)}</select></label>
            <label><span className={LABEL}>End</span>
              <select className={SELECT} value={form.end} disabled={!canEdit} onChange={(e) => set('end')(e.target.value)}>{timeOptions(form.end).map((t) => <option key={t} value={t}>{hmLabel(t)}</option>)}</select></label>
          </div>
          {err('callWindow') && <p role="alert" className="mt-2 text-sm text-hot">{err('callWindow')}</p>}
        </Section>

        <Section icon={<PhoneCall className="size-4" aria-hidden />} title="First call" hint="How long after a lead arrives the AI call is queued. Outside the calling hours it waits for the next opening.">
          <label className="block max-w-[14rem]"><span className={LABEL}>Minutes after the lead arrives (0 to 30)</span>
            <input className={SELECT} type="number" inputMode="numeric" min={0} max={30} step={1} value={form.delay} disabled={!canEdit} onChange={(e) => set('delay')(e.target.value)} /></label>
          {err('firstCall') && <p role="alert" className="mt-2 text-sm text-hot">{err('firstCall')}</p>}
        </Section>

        <Section icon={<RotateCw className="size-4" aria-hidden />} title="If nobody picks up" hint="Retries come after the first call. After the last try, a WhatsApp message goes out anyway.">
          <div className="grid grid-cols-2 gap-3">
            <label><span className={LABEL}>Retries after the first call (1 to 5)</span>
              <input className={SELECT} type="number" inputMode="numeric" min={1} max={5} step={1} value={form.max} disabled={!canEdit} onChange={(e) => set('max')(e.target.value)} /></label>
            <label><span className={LABEL}>Spread over this many hours (1 to 168)</span>
              <input className={SELECT} type="number" inputMode="numeric" min={1} max={168} step={1} value={form.span} disabled={!canEdit} onChange={(e) => set('span')(e.target.value)} /></label>
          </div>
          {err('retries') && <p role="alert" className="mt-2 text-sm text-hot">{err('retries')}</p>}
        </Section>

        <Card className="p-5" aria-label="What this means">
          <h2 className="text-base font-semibold">What this means</h2>
          {example
            ? <><p className="mt-1 text-sm text-muted">{sentence(rules)}</p>
                <p className="mb-2 mt-4 text-xs font-medium text-muted">Example: a lead arrives at 10:00 am</p>
                <ol className="divide-y divide-line rounded-xl border border-line text-sm" aria-label="Example of the calls">
                  {example.map((l) => <li key={l.label} className="flex items-center justify-between gap-3 px-3 py-2"><span>{l.label}</span><span className="text-muted">{l.when}</span></li>)}
                </ol>
                <p className="mt-2 text-xs text-faint">Worked out with the same timing the engine uses. A retry that falls outside the calling hours waits for the next opening.</p></>
            : <p className="mt-1 text-sm text-muted">Fix the rules above to see what they mean.</p>}
        </Card>

        {canEdit && <div className="flex flex-wrap items-center justify-end gap-3">
          {saved && !dirty && <p role="status" className="mr-auto text-sm text-good">{saved}</p>}
          {dirty && !wrong && <p className="mr-auto text-sm text-muted">You have unsaved changes.</p>}
          <Button onClick={() => { setForm(toForm(data.settings)); setSaved(null); }} disabled={!dirty}>Discard changes</Button>
          <Button variant="primary" onClick={() => { setSaveError(null); setConfirm(true); }} disabled={!dirty || !!wrong}>Save changes</Button>
        </div>}
      </div>

      <div className="space-y-4">
        <Card className="p-5" aria-label="Fixed rules">
          <h2 className="text-base font-semibold">Fixed rules</h2>
          <p className="mb-3 text-sm text-muted">These come from the sales process and the engine runs them. They are shown here, not changed here.</p>
          <dl className="space-y-3 text-sm">
            <div><dt className="text-xs text-muted">WhatsApp follow-ups</dt><dd>{data.fixed.followUpDays.map((d) => `Day ${d}`).join(', ')}</dd></div>
            <div><dt className="text-xs text-muted">A lead who stays silent</dt><dd>Closed {data.fixed.silenceCloseDays} days after Day {data.fixed.followUpDays.at(-1)}</dd></div>
            <div><dt className="text-xs text-muted">Languages</dt><dd>{data.fixed.languages.join(', ')}</dd></div>
            <div><dt className="text-xs text-muted">After the slot offer</dt><dd>Reply 1 confirms, 2 changes the slot</dd></div>
          </dl>
        </Card>

        <Card className="p-5" aria-label="Demo speed">
          <div className="flex items-start justify-between gap-3">
            <div><h2 className="text-base font-semibold">Demo speed</h2>
              <p className="text-sm text-muted">{demoSpeed ? 'On: a whole follow-up cycle takes about a minute.' : 'Off: the real 21-day schedule.'}</p></div>
            {data.canChangeSpeed
              ? <button role="switch" aria-checked={demoSpeed} aria-label="Demo speed" onClick={() => { setSwitchError(null); setSpeedConfirm(true); }}
                  className={cx('relative mt-1 h-6 w-11 shrink-0 rounded-full transition', demoSpeed ? 'bg-brand' : 'bg-line-2')}>
                  <span className={cx('absolute top-0.5 size-5 rounded-full bg-card shadow transition-all', demoSpeed ? 'left-[22px]' : 'left-0.5')} /></button>
              : <span className="mt-1 text-xs text-faint" title="Only a manager or admin can change this">Managers only</span>}
          </div>
        </Card>

        <Card className="p-5" aria-label="Duplicate test mode">
          <div className="flex items-start justify-between gap-3">
            <div><h2 className="text-base font-semibold">Duplicate test mode</h2>
              <p className="text-sm text-muted">{testOn ? `On until ${untilLabel(testUntil!)} India time. A number that is already a lead becomes a new lead and gets another call.` : 'Off: a repeat enquiry from the same number is a duplicate and does not start another call.'}</p></div>
            {data.canSetTestMode
              ? <button role="switch" aria-checked={testOn} aria-label="Duplicate test mode" onClick={() => { setTestError(null); setTestConfirm(true); }}
                  className={cx('relative mt-1 h-6 w-11 shrink-0 rounded-full transition', testOn ? 'bg-brand' : 'bg-line-2')}>
                  <span className={cx('absolute top-0.5 size-5 rounded-full bg-card shadow transition-all', testOn ? 'left-[22px]' : 'left-0.5')} /></button>
              : <span className="mt-1 text-xs text-faint" title="Only an admin can change this">Admins only</span>}
          </div>
        </Card>

        {data.engine && <Card className="p-5" aria-label="Engine">
          <h2 className="text-base font-semibold">Engine</h2>
          <dl className="mt-3 space-y-3 text-sm">
            <div className="flex justify-between gap-3"><dt className="text-muted">Automation engine</dt><dd>{data.engine.engine === 'simulated' ? 'Simulated: nothing real is called' : 'Live'}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">WhatsApp</dt><dd>{data.engine.whatsapp === 'simulated' ? 'Simulated: nothing real is sent' : 'Live'}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Hand-overs waiting</dt><dd>{data.engine.handoffs.waiting}</dd></div>
            <div className="flex justify-between gap-3"><dt className="text-muted">Hand-overs that failed</dt><dd className={cx(data.engine.handoffs.failed > 0 && 'font-medium text-hot')}>{data.engine.handoffs.failed}</dd></div>
          </dl>
        </Card>}
      </div>
    </div>

    {confirm && stored && <Modal title="Save these rules?" onClose={() => !saving && setConfirm(false)}
      footer={<><Button onClick={() => setConfirm(false)} disabled={saving}>Cancel</Button><Button variant="primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</Button></>}>
      <ul className="list-disc space-y-1 pl-5">{changes.map((c) => <li key={c}>{c}</li>)}</ul>
      <p className="mt-3">It applies to leads handed to the engine from now on. Leads already with the engine keep the rules they started with. The change is logged.</p>
      {saveError && <p role="alert" className="mt-3 text-hot">{saveError}</p>}
    </Modal>}

    {testConfirm && <Modal title={testOn ? 'Turn duplicate test mode off?' : 'Turn duplicate test mode on?'} onClose={() => !switching && setTestConfirm(false)}
      footer={<><Button onClick={() => setTestConfirm(false)} disabled={switching}>Cancel</Button>
        <Button variant="primary" onClick={flipTest} disabled={switching}>{switching ? 'Saving…' : testOn ? 'Turn off' : 'Turn on for 8 hours'}</Button></>}>
      <p>{testOn ? 'A repeat enquiry from the same number will be a duplicate again, as normal. Leads already created stay.' : 'For the next 8 hours, a number that is already a lead becomes a new lead each time it comes in, and each new lead gets its own AI call.'}</p>
      {!testOn && <p className="mt-2 font-medium">This applies to every number, not just yours. A real customer who enquires twice in this time would be called twice. It switches itself off after 8 hours.</p>}
      <p className="mt-2">The change is logged.</p>
      {testError && <p role="alert" className="mt-3 text-hot">{testError}</p>}
    </Modal>}

    {speedConfirm && <Modal title={demoSpeed ? 'Turn demo speed off?' : 'Turn demo speed on?'} onClose={() => !switching && setSpeedConfirm(false)}
      footer={<><Button onClick={() => setSpeedConfirm(false)} disabled={switching}>Cancel</Button>
        <Button variant="primary" onClick={flip} disabled={switching}>{switching ? 'Saving…' : demoSpeed ? 'Turn off' : 'Turn on'}</Button></>}>
      <p>{demoSpeed ? 'Leads handed to the engine from now on follow the real schedule: Day 1, 3, 7, 15 and 21.' : 'A whole follow-up cycle will take about a minute instead of 21 days. Use it for demos only.'}</p>
      <p className="mt-2">It applies to leads handed to the engine from now on. Cycles already running keep the speed they started with. The change is logged.</p>
      {switchError && <p role="alert" className="mt-3 text-hot">{switchError}</p>}
    </Modal>}
  </div>;
}
