'use client';
import { AlertCircle, Check, Clock, RotateCw } from 'lucide-react';
import { REPLY_KIND_LABEL, type ReplyKind } from '@crm/shared/replies';
import { TEMPLATE_LABEL, fmtDateTime } from '@/lib/format';
import type { Message } from '@/lib/types';
import { Button, cx } from './ui';

const SLOT_STATE: Record<string, string> = { offered: 'Waiting for a reply', confirmed: 'Confirmed', change_requested: 'Change requested' };

/** One WhatsApp message. Lead on the left; automation and people on the right, each labelled. Used by the Inbox and the lead profile. */
export function MessageBubble({ m, onRetry, retrying }: { m: Message; onRetry?: (m: Message) => void; retrying?: boolean }) {
  const out = m.direction === 'out';
  const who = m.sender === 'human' ? (m.senderName ?? 'A person') : m.sender === 'automation' ? 'Automation' : null;
  return <li className={cx('flex', out ? 'justify-end' : 'justify-start')}>
    <div className={cx('max-w-[85%] rounded-2xl px-4 py-2.5 text-sm', out ? (m.sender === 'human' ? 'rounded-br-md bg-brand text-on-brand' : 'rounded-br-md bg-brand-soft') : 'rounded-bl-md border border-line bg-card',
      m.status === 'failed' && 'ring-2 ring-hot/40')}>
      {(who || m.template) && <p className={cx('mb-1 text-[11px] font-medium uppercase tracking-wide', m.sender === 'human' ? 'text-on-brand/80' : 'text-brand')}>
        {who}{who && m.template && ' · '}{m.template && (TEMPLATE_LABEL[m.template] ?? m.template)}</p>}
      <p className="whitespace-pre-wrap break-words">{m.body}</p>
      <p className={cx('mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]', m.sender === 'human' ? 'text-on-brand/80' : 'text-faint')}>
        <span>{fmtDateTime(m.at)}</span>
        {m.simulated && <span>· simulated</span>}
        {m.sender === 'human' && m.status === 'queued' && <span className="inline-flex items-center gap-1"><Clock size={11} aria-hidden /> Queued</span>}
        {m.sender === 'human' && m.status === 'sending' && <span className="inline-flex items-center gap-1"><Clock size={11} aria-hidden /> Sending</span>}
        {m.sender === 'human' && m.status === 'sent' && <span className="inline-flex items-center gap-1"><Check size={11} aria-hidden /> Sent</span>}
        {!out && typeof m.meta.kind === 'string' && m.meta.kind in REPLY_KIND_LABEL && m.meta.kind !== 'unclear' && <span className="rounded bg-sunken px-1.5 py-0.5 font-medium text-ink-2">{REPLY_KIND_LABEL[m.meta.kind as ReplyKind]}</span>}
        {m.template === 'slot_offer' && typeof m.meta.state === 'string' && <span className="rounded bg-card px-1.5 py-0.5 text-muted">{SLOT_STATE[m.meta.state] ?? m.meta.state}</span>}
      </p>
      {m.status === 'failed' && <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-card px-2.5 py-2 text-xs text-hot">
        <AlertCircle size={14} aria-hidden /><span>Not sent{m.error ? `: ${m.error}` : ''}</span>
        {m.canRetry && onRetry && <Button size="sm" onClick={() => onRetry(m)} disabled={retrying}><RotateCw size={12} aria-hidden /> Try again</Button>}
      </div>}
    </div></li>;
}
