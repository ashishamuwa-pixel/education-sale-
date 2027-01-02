'use client';
import { MessageCircle, Mail, PhoneCall, Smartphone, Workflow } from 'lucide-react';
import { FLOW_CHANNEL_LABEL, FLOW_STAGE_LABEL, type FlowChannel, type FlowStage, type FlowStepStatus } from '@crm/shared/flow';
import { fmtDateTime } from '@/lib/format';
import { stepStatusLabel } from '@/lib/flow';
import { leadEmailStatus } from '@/lib/sending';
import type { FlowLeadStep, LeadEmail } from '@/lib/types';
import { cx, EmptyState } from './ui';

export const CHANNEL_ICON: Record<FlowChannel, typeof MessageCircle> = { whatsapp: MessageCircle, ai_call: PhoneCall, email: Mail, rcs: Smartphone };
const CHANNEL_STYLE: Record<FlowChannel, string> = { whatsapp: 'bg-good-soft text-good', ai_call: 'bg-brand-soft text-brand', email: 'bg-violet-soft text-violet', rcs: 'bg-warm-soft text-warm' };

/** One step as a small chip: the channel's icon, its name, and what it is. */
export function StepChip({ channel, label, day, muted, onRemove }: { channel: FlowChannel; label: string; day?: number; muted?: boolean; onRemove?: () => void }) {
  const Icon = CHANNEL_ICON[channel];
  return <span className={cx('inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', muted ? 'bg-sunken text-muted' : CHANNEL_STYLE[channel])}
    title={`${FLOW_CHANNEL_LABEL[channel]}: ${label}`}>
    <Icon size={12} aria-hidden className="shrink-0" /><span className="truncate">{label}</span>
    {onRemove && <button type="button" onClick={onRemove} aria-label={`Remove ${FLOW_CHANNEL_LABEL[channel]} ${label}${day != null ? `, day ${day}` : ''}`} className="-mr-1 rounded-full px-1 text-sm leading-none hover:bg-black/10">×</button>}
  </span>;
}

export const stageLabel = (s: FlowStage) => FLOW_STAGE_LABEL[s];

const EMAIL_TONE = { muted: 'bg-sunken text-muted', good: 'bg-good-soft text-good', warn: 'bg-warm-soft text-warm', bad: 'bg-hot-soft text-hot' } as const;
const STATUS_STYLE: Record<FlowStepStatus, string> = {
  waiting: 'bg-brand-soft text-brand', held: 'bg-warm-soft text-warm', done: 'bg-good-soft text-good', skipped: 'bg-sunken text-muted', cancelled: 'bg-sunken text-muted',
};

/** The "Flow" tab on a lead: the steps planned for this lead, newest plan first, with what happened to each. Read only. */
export function LeadFlow({ flow, emails = [] }: { flow: { on: boolean; steps: FlowLeadStep[] }; emails?: LeadEmail[] }) {
  if (flow.steps.length === 0) return <EmptyState icon={<Workflow size={22} />} title="No steps planned">
    {flow.on ? 'This lead has no steps. It may have arrived before the timeline was switched on, or it is closed, in Nurture or taken over by a person.' : 'The timeline is off. An admin can switch it on from the Timeline screen.'}</EmptyState>;
  const plans = [...new Set(flow.steps.map((s) => s.planNo))].sort((a, b) => b - a);
  return <div className="space-y-5">
    {flow.steps.some((s) => s.status === 'done' && !s.simulated)
      ? <p className="text-sm text-muted">Steps marked <strong className="text-ink">Queued to send to a test number or address</strong> went to one of your own test contacts. Every other step is <strong className="text-ink">simulated</strong>: nothing was sent to this lead and no call was made.</p>
      : <p className="text-sm text-muted">These steps are <strong className="text-ink">simulated</strong>. Nothing was sent to this lead and no call was made.</p>}
    {plans.map((p, i) => {
      const list = flow.steps.filter((s) => s.planNo === p);
      return <section key={p} aria-label={i === 0 ? 'Current plan' : 'Earlier plan'}>
        <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{i === 0 ? 'Current plan' : 'Earlier plan'} · {FLOW_STAGE_LABEL[list[0]!.stage]}</h3>
        <ol className="space-y-2">
          {list.map((s) => <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-line px-4 py-3">
            <span className="w-14 shrink-0 text-xs font-semibold tabular-nums text-muted">Day {s.day}</span>
            <StepChip channel={s.channel} label={s.label} />
            <span className={cx('rounded-full px-2.5 py-0.5 text-xs font-medium', STATUS_STYLE[s.status])}>{stepStatusLabel(s.status, s.simulated)}</span>
            <span className="ml-auto text-xs text-muted">{s.status === 'done' || s.status === 'skipped' ? (s.doneAt ? fmtDateTime(s.doneAt) : '') : s.status === 'cancelled' ? '' : `Due ${fmtDateTime(s.dueAt)}`}</span>
            {s.note && <p className="basis-full pl-[4.25rem] text-xs text-muted">{s.note}</p>}
          </li>)}
        </ol>
      </section>;
    })}
    {emails.length > 0 && <section aria-label="Emails written for this lead">
      <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">Emails written for this lead</h3>
      <ul className="space-y-2">
        {emails.map((m) => <li key={m.id} className="rounded-xl border border-line px-4 py-3">
          <details><summary className="cursor-pointer text-sm font-medium">{m.subject}
            <span className={cx('ml-2 rounded-full px-2 py-0.5 text-xs font-medium', EMAIL_TONE[leadEmailStatus(m).tone])}>{leadEmailStatus(m).label}</span>
            <span className="ml-2 text-xs font-normal text-muted">{fmtDateTime(m.at)}</span></summary>
            <p className="mt-2 whitespace-pre-wrap text-sm text-ink-2">{m.body}</p>
            <p className="mt-2 border-t border-line pt-2 text-xs text-faint">{m.simulated || m.status === undefined ? 'Nothing was sent. A real email would end with your business footer and an unsubscribe link.' : 'This went to one of your own test addresses, with your business footer and an unsubscribe link added.'}</p></details>
        </li>)}
      </ul>
    </section>}
  </div>;
}
