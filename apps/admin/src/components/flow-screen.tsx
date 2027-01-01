'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pencil, Plus, Power } from 'lucide-react';
import { FLOW_CHANNELS, FLOW_CHANNEL_LABEL, FLOW_STAGES, FLOW_STAGE_HINT, FLOW_STAGE_LABEL, FLOW_LIMITS, checkFlowSteps, describeStep, diffSteps, sortSteps, type FlowChannel, type FlowStage, type FlowStep } from '@crm/shared/flow';
import { REPLY_KINDS, REPLY_KIND_LABEL, REPLY_KIND_RESULT } from '@crm/shared/replies';
import { api } from '@/lib/api';
import { cell, countByChannel, daysOf, sameSteps, withoutStep } from '@/lib/flow';
import { fmtDateTime } from '@/lib/format';
import type { FlowData } from '@/lib/types';
import { StepChip } from './flow-parts';
import { useReloadMe } from './shell';
import { Button, Card, cx, ErrorState, Modal, SimulatedBadge, Skeleton } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand';
const LABEL = 'mb-1 block text-xs font-medium text-muted';

const RULES: { title: string; body: string }[] = [
  { title: 'Day 0 goes at once', body: 'The steps on Day 0 of a stage go out as soon as the lead enters that stage. Steps on the same day are a couple of minutes apart, never all at once.' },
  { title: 'Calling hours', body: 'WhatsApp and call steps wait for the calling hours. If a step falls outside them it is held until the hours open. Email is not held, but only an approved email from the Messages screen is used. With none written for a step (same stage, same name, the lead\'s language), the step is skipped and says so.' },
  { title: 'A new stage starts a new plan', body: 'When a lead moves to another stage, the steps still waiting from the old stage are cancelled and the new stage\'s steps start from that moment. Steps already done stay in the lead\'s history.' },
  { title: 'A person stops it', body: 'If someone takes over a lead, or the lead is closed, moved to Nurture, merged or deleted, nothing more goes out for it.' },
  { title: 'Do not contact', body: 'A lead who replied Stop, or who a person marked do not contact, gets nothing more: no message, no call, no email. Only a manager or an admin can allow contact again.' },
  { title: 'Unsubscribe from email', body: 'A lead who uses the unsubscribe link in an email, or who a person marks unsubscribed, gets no more emails. Their WhatsApp messages and calls carry on. Only a manager or an admin can allow email again.' },
];

export function FlowScreen() {
  const reloadMe = useReloadMe();
  const [data, setData] = useState<FlowData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<FlowStep[] | null>(null);       // non-null while an admin is editing
  const [confirmSave, setConfirmSave] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    api<FlowData>('/flow/timeline').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the timeline'));
  }, []);
  useEffect(load, [load]);

  const steps = draft ?? data?.steps ?? [];
  const days = useMemo(() => daysOf(steps), [steps]);
  const counts = useMemo(() => countByChannel(steps), [steps]);
  const wrong = draft ? checkFlowSteps(draft) : null;
  const changed = !!(draft && data && !sameSteps(draft, data.steps));
  const diff = draft && data ? diffSteps(data.steps, draft) : { added: [], removed: [] };

  const save = async () => {
    if (!draft || wrong) return;
    setBusy(true); setActionError(null);
    try {
      const r = await api<FlowData & { changed: boolean }>('/flow/timeline', { method: 'PUT', body: { steps: draft } });
      setData(r); setDraft(null); setConfirmSave(false);
      setNotice(r.changed ? 'Saved. Leads planned from now on follow this timeline.' : 'Nothing was different, so nothing changed.');
    } catch (e) { setConfirmSave(false); setActionError(e instanceof Error ? e.message : 'Could not save the timeline'); }
    finally { setBusy(false); }
  };
  const flip = async () => {
    if (!data) return;
    setBusy(true); setActionError(null);
    try {
      const r = await api<FlowData>('/flow/enabled', { method: 'PUT', body: { on: !data.enabled } });
      setData(r); setConfirmSwitch(false); reloadMe();
      setNotice(r.enabled ? 'Switched on. Only leads that arrive from now on follow the timeline, and every step is simulated.' : 'Switched off. Steps that were waiting stay where they are.');
    } catch (e) { setConfirmSwitch(false); setActionError(e instanceof Error ? e.message : 'Could not change the switch'); }
    finally { setBusy(false); }
  };

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-80 w-full" /></div>;

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold">Timeline</h1><SimulatedBadge /></div>
        <p className="mt-1 max-w-2xl text-sm text-muted">Which message or call goes on which day, for each stage a lead is in. In this step nothing real is sent or called: each step is only written down as "simulated" so you can watch the plan work.</p>
      </div>
      {data.canEdit && !draft && <Button onClick={() => { setNotice(null); setActionError(null); setDraft(data.steps); }}><Pencil size={16} /> Edit timeline</Button>}
    </div>

    {notice && <p role="status" className="rounded-xl bg-good-soft px-4 py-3 text-sm text-good">{notice}</p>}
    {actionError && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{actionError}</p>}

    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-4">
        <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', data.enabled ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}><Power size={18} aria-hidden /></span>
        <div className="min-w-[14rem] flex-1">
          <p className="text-base font-semibold">{data.enabled ? 'On (simulated)' : 'Off'}</p>
          <p className="text-sm text-muted">{data.enabled
            ? `Switched on ${data.enabledAt ? fmtDateTime(data.enabledAt) : ''}. Leads that arrived after that follow the timeline.${data.demoSpeed ? ' Demo speed is on, so days pass in seconds.' : ''}`
            : 'Nothing is planned for any lead. Switch it on to plan steps for new leads.'}</p>
        </div>
        {data.canEdit ? <Button variant={data.enabled ? 'secondary' : 'primary'} onClick={() => { setNotice(null); setActionError(null); setConfirmSwitch(true); }} disabled={!!draft}>{data.enabled ? 'Switch off' : 'Switch on'}</Button>
          : <span className="text-xs text-faint">Only an admin can switch this.</span>}
      </div>
      <p className="mt-4 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2"><strong>The first AI call</strong> is not part of this grid. It follows the rules on the Automations screen:
        it is queued {data.firstCall.delayMinutes === 0 ? 'at once' : `about ${data.firstCall.delayMinutes} minute${data.firstCall.delayMinutes === 1 ? '' : 's'} after the lead arrives`}, between {data.firstCall.callWindow.start} and {data.firstCall.callWindow.end} India time.</p>
    </Card>

    <Card className="p-0">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <span className="font-medium text-ink">{steps.length} steps</span>
          {FLOW_CHANNELS.map((c) => <StepChip key={c} channel={c} label={`${FLOW_CHANNEL_LABEL[c]} ${counts[c]}`} />)}
        </div>
        {draft && <p className="text-xs text-muted">Editing. Nothing is saved until you press Save.</p>}
      </div>
      {steps.length === 0 ? <p className="px-5 py-10 text-center text-sm text-muted">The timeline is empty. {data.canEdit ? 'Press "Edit timeline" to add steps.' : 'An admin can add steps.'}</p> :
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <caption className="sr-only">Steps by stage and day</caption>
            <thead><tr className="border-b border-line text-left text-xs font-medium text-muted">
              <th scope="col" className="w-56 px-5 py-3">Stage</th>
              {days.map((d) => <th key={d} scope="col" className="px-3 py-3">Day {d}</th>)}
            </tr></thead>
            <tbody>
              {FLOW_STAGES.map((st) => <tr key={st} className="border-b border-line last:border-0 align-top">
                <th scope="row" className="px-5 py-4 text-left"><p className="font-semibold text-ink">{FLOW_STAGE_LABEL[st]}</p><p className="mt-0.5 text-xs font-normal text-muted">{FLOW_STAGE_HINT[st]}</p></th>
                {days.map((d) => <td key={d} className="px-3 py-4"><div className="flex flex-col items-start gap-1.5">
                  {cell(steps, st, d).map((s) => <StepChip key={`${s.channel}|${s.label}`} channel={s.channel} label={s.label} day={d} onRemove={draft ? () => setDraft((x) => (x ? withoutStep(x, s) : x)) : undefined} />)}
                </div></td>)}
              </tr>)}
            </tbody>
          </table>
        </div>}
    </Card>

    {draft && <AddStep draft={draft} max={FLOW_LIMITS.maxDay} onAdd={(s) => setDraft((x) => sortSteps([...(x ?? []), s]))} />}
    {draft && <div className="flex flex-wrap items-center justify-end gap-2">
      {wrong && <p role="alert" className="mr-auto text-sm text-hot">{wrong.message}</p>}
      <Button onClick={() => { setDraft(null); setActionError(null); }} disabled={busy}>Cancel</Button>
      <Button variant="primary" onClick={() => setConfirmSave(true)} disabled={!changed || !!wrong || busy}>Save timeline</Button>
    </div>}

    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-6">
      {RULES.map((r) => <Card key={r.title} className="p-4"><p className="text-sm font-semibold">{r.title}</p><p className="mt-1 text-sm text-muted">{r.body}</p></Card>)}
    </div>

    <Card className="p-5">
      <h2 className="font-semibold">What a WhatsApp reply does</h2>
      <p className="mt-1 text-sm text-muted">Every reply is read by fixed word rules, the same way every time, and only the lead&apos;s own words count. Stop always wins. These rules are not editable.</p>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {REPLY_KINDS.map((k) => <div key={k} className="rounded-xl bg-sunken px-4 py-3"><dt className="text-sm font-semibold">{REPLY_KIND_LABEL[k]}</dt><dd className="mt-1 text-sm text-muted">{REPLY_KIND_RESULT[k]}</dd></div>)}
      </dl>
    </Card>

    {confirmSave && <Modal title="Save the new timeline?" onClose={() => setConfirmSave(false)} footer={<>
      <Button onClick={() => setConfirmSave(false)} disabled={busy}>Go back</Button><Button variant="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></>}>
      <p>Leads that are already planned keep their steps. Leads planned from now on follow the new timeline.</p>
      <ul className="mt-3 space-y-1">
        {diff.added.map((s) => <li key={'a' + s.stage + s.day + s.channel + s.label} className="text-good">Added: {describeStep(s)}</li>)}
        {diff.removed.map((s) => <li key={'r' + s.stage + s.day + s.channel + s.label} className="text-hot">Removed: {describeStep(s)}</li>)}
      </ul>
    </Modal>}
    {confirmSwitch && <Modal title={data.enabled ? 'Switch the timeline off?' : 'Switch the timeline on?'} onClose={() => setConfirmSwitch(false)} footer={<>
      <Button onClick={() => setConfirmSwitch(false)} disabled={busy}>Go back</Button><Button variant="primary" onClick={flip} disabled={busy}>{busy ? 'Working…' : data.enabled ? 'Switch off' : 'Switch on'}</Button></>}>
      {data.enabled
        ? <p>No new steps will be planned or run. Steps that are waiting stay as they are and continue if you switch it on again.</p>
        : <p>From now on, each new lead gets its steps planned, and the steps are written down as simulated when they are due. Nothing is sent to anyone and no call is made. Leads that are already in the CRM are left alone.</p>}
    </Modal>}
  </div>;
}

function AddStep({ draft, max, onAdd }: { draft: FlowStep[]; max: number; onAdd: (s: FlowStep) => void }) {
  const [stage, setStage] = useState<FlowStage>('new_lead');
  const [day, setDay] = useState('1');
  const [channel, setChannel] = useState<FlowChannel>('whatsapp');
  const [label, setLabel] = useState('');
  const step: FlowStep = { stage, day: /^\d{1,3}$/.test(day) ? Number(day) : -1, channel, label: label.trim() };
  const problem = checkFlowSteps([...draft, step]);
  const mine = problem && problem.field === `steps.${draft.length}` || problem?.field.startsWith(`steps.${draft.length}.`) ? problem : null;
  return <Card className="p-5">
    <h2 className="mb-3 text-base font-semibold">Add a step</h2>
    <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_7rem_1fr_1.5fr_auto] lg:items-end" onSubmit={(e) => { e.preventDefault(); if (!mine && label.trim()) { onAdd(step); setLabel(''); } }}>
      <div><label className={LABEL} htmlFor="fs-stage">Stage</label><select id="fs-stage" className={FIELD} value={stage} onChange={(e) => setStage(e.target.value as FlowStage)}>{FLOW_STAGES.map((s) => <option key={s} value={s}>{FLOW_STAGE_LABEL[s]}</option>)}</select></div>
      <div><label className={LABEL} htmlFor="fs-day">Day (0 to {max})</label><input id="fs-day" className={FIELD} inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} /></div>
      <div><label className={LABEL} htmlFor="fs-channel">Channel</label><select id="fs-channel" className={FIELD} value={channel} onChange={(e) => setChannel(e.target.value as FlowChannel)}>{FLOW_CHANNELS.map((c) => <option key={c} value={c}>{FLOW_CHANNEL_LABEL[c]}</option>)}</select></div>
      <div><label className={LABEL} htmlFor="fs-label">Name</label><input id="fs-label" className={FIELD} value={label} maxLength={FLOW_LIMITS.labelMax} placeholder="for example Follow-up" onChange={(e) => setLabel(e.target.value)} /></div>
      <Button type="submit" variant="primary" disabled={!label.trim() || !!mine}><Plus size={16} /> Add</Button>
    </form>
    {mine && label.trim() && <p role="alert" className="mt-2 text-sm text-hot">{mine.message}</p>}
  </Card>;
}
