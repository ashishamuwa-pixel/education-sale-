'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Film, MessageCircle, Mail, Plus } from 'lucide-react';
import { FLOW_STAGES, FLOW_STAGE_LABEL, type FlowStage } from '@crm/shared/flow';
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_LABEL, MESSAGE_STATUSES, MESSAGE_STATUS_LABEL, type MessageChannel, type MessageLanguage } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { countByStatus, filterMessages, snippet, type MessageFilter } from '@/lib/messages';
import type { MessagesData } from '@/lib/types';
import { MessageEditor, StatusChip } from './message-editor';
import { FILTER_SELECT } from './filter-ui';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, SampleBadge, Skeleton } from './ui';

const SELECT = FILTER_SELECT;

export function MessagesScreen() {
  const me = useMe();
  const [data, setData] = useState<MessagesData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState<MessageFilter>({ channel: 'whatsapp', stage: 'all', language: 'all', courseId: 'all', status: 'all' });
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => { api<MessagesData>('/templates').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the messages')); }, []);
  useEffect(load, [load]);

  const inChannel = useMemo(() => (data ? data.items.filter((i) => i.channel === f.channel) : []), [data, f.channel]);
  const shown = useMemo(() => (data ? filterMessages(data.items, f) : []), [data, f]);
  const counts = useMemo(() => countByStatus(inChannel), [inChannel]);
  const open = data && openId ? data.items.find((i) => i.id === openId) ?? null : null;
  const editing = creating || !!open;

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-80 w-full" /></div>;

  const setChannel = (channel: MessageChannel) => { setF({ ...f, channel }); setOpenId(null); setCreating(false); };
  const defaults = { channel: f.channel, stage: (f.stage === 'all' ? 'new_lead' : f.stage) as FlowStage, language: (f.language === 'all' ? 'en' : f.language) as MessageLanguage };

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div>
        <div className="flex flex-wrap items-center gap-2"><h1 className="page-title">Messages</h1><span className="rounded-full border border-dashed border-line-2 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted" title="Words only. Nothing is sent from this screen.">Words only · nothing is sent</span></div>
        <p className="mt-1 max-w-2xl text-sm text-muted">The words of each WhatsApp and email step on the Timeline. A message is written, sent for review and then approved. Only approved messages can ever be used.</p>
      </div>
      {data.canEdit && <Button variant="primary" onClick={() => { setOpenId(null); setCreating(true); }}><Plus size={16} /> New message</Button>}
    </div>

    <div className="grid gap-3 md:grid-cols-3">
      {data.coverage.map((c) => <Card key={c.language} className="p-4">
        <div className="flex items-baseline justify-between"><p className="text-sm font-semibold">{MESSAGE_LANGUAGE_LABEL[c.language]}</p><p className="text-sm tabular-nums text-muted">{c.covered} of {c.steps} steps</p></div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-sunken" role="img" aria-label={`${c.covered} of ${c.steps} Timeline steps have an approved ${MESSAGE_LANGUAGE_LABEL[c.language]} message`}><div className="h-full rounded-full bg-good" style={{ width: `${c.steps ? (c.covered / c.steps) * 100 : 0}%` }} /></div>
        {c.missing.length > 0 ? <details className="mt-2 text-xs text-muted"><summary className="cursor-pointer">{c.missing.length} without an approved message</summary>
          <ul className="mt-1 space-y-0.5">{c.missing.map((m) => <li key={`${m.stage}${m.channel}${m.label}`}>{FLOW_STAGE_LABEL[m.stage]}: {m.channel === 'email' ? 'Email' : 'WhatsApp'} "{m.label}"</li>)}</ul></details>
          : <p className="mt-2 text-xs text-good">Every step has an approved message.</p>}
      </Card>)}
    </div>

    <div className="flex flex-wrap items-center gap-2">
      <div role="tablist" aria-label="Channel" className="flex gap-1 rounded-xl bg-sunken p-1">
        {([['whatsapp', 'WhatsApp', MessageCircle], ['email', 'Email', Mail]] as const).map(([id, label, Icon]) =>
          <button key={id} role="tab" aria-selected={f.channel === id} onClick={() => setChannel(id)} className={cx('flex items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium transition', f.channel === id ? 'bg-card text-ink shadow-sm' : 'text-muted hover:text-ink')}><Icon size={14} aria-hidden />{label}</button>)}
      </div>
      <select aria-label="Stage" className={SELECT} value={f.stage} onChange={(e) => setF({ ...f, stage: e.target.value as MessageFilter['stage'] })}><option value="all">All stages</option>{FLOW_STAGES.map((s) => <option key={s} value={s}>{FLOW_STAGE_LABEL[s]}</option>)}</select>
      <select aria-label="Language" className={SELECT} value={f.language} onChange={(e) => setF({ ...f, language: e.target.value as MessageFilter['language'] })}><option value="all">All languages</option>{MESSAGE_LANGUAGES.map((l) => <option key={l} value={l}>{MESSAGE_LANGUAGE_LABEL[l]}</option>)}</select>
      <select aria-label="Course" className={SELECT} value={f.courseId} onChange={(e) => setF({ ...f, courseId: e.target.value })}><option value="all">All courses</option><option value="none">For every course</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
      <div role="group" aria-label="Status" className="flex flex-wrap gap-1.5">
        {(['all', ...MESSAGE_STATUSES] as const).map((s) => <button key={s} aria-pressed={f.status === s} onClick={() => setF({ ...f, status: s })}
          className={cx('rounded-full px-3 py-1.5 text-xs font-medium transition', f.status === s ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted hover:text-ink')}>{s === 'all' ? `All ${inChannel.length}` : `${MESSAGE_STATUS_LABEL[s]} ${counts[s]}`}</button>)}
      </div>
    </div>

    <div className={cx('grid items-start gap-4', editing && 'lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')}>
      <div className={cx('min-w-0 space-y-3', editing && 'hidden lg:block')}>
        {shown.length === 0 ? <Card><EmptyState icon={<MessageCircle size={22} />} title={inChannel.length === 0 ? 'No messages yet' : 'Nothing matches these filters'}>
          {inChannel.length === 0 ? (data.canEdit ? 'Press "New message" to write the first one. Nothing is sent from here.' : 'A manager or an admin writes the messages.') : 'Change a filter above to see more.'}</EmptyState></Card>
          : shown.map((m) => <button key={m.id} onClick={() => { setCreating(false); setOpenId(m.id); }} aria-current={openId === m.id ? 'true' : undefined}
            className={cx('block w-full rounded-2xl border bg-card p-4 text-left shadow-card transition hover:border-brand/40', openId === m.id ? 'border-brand' : 'border-line')}>
            <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-semibold">{m.name}</span><StatusChip status={m.status} />{m.isSample && <SampleBadge label="Sample wording" />}
              {m.warnings.length > 0 && <span className="inline-flex items-center gap-1 text-xs text-warm" title={m.warnings.join(' ')}><AlertTriangle size={12} aria-hidden /> Check</span>}</div>
            <p className="mt-1 text-xs text-muted">{FLOW_STAGE_LABEL[m.stage]} · {MESSAGE_LANGUAGE_LABEL[m.language]} · {m.courseName ?? 'All courses'}</p>
            {m.video && <p className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-ink-2"><Film size={12} aria-hidden /> Video: {m.video.name}{m.video.status !== 'approved' ? ` (${MESSAGE_STATUS_LABEL[m.video.status].toLowerCase()})` : ''}</p>}
            {m.subject && <p className="mt-2 text-sm font-medium">{m.subject}</p>}
            <p className="mt-1 text-sm text-ink-2">{snippet(m)}</p>
            <p className="mt-2 text-xs text-faint">Edited {ago(m.updatedAt)}{m.updatedByName ? ` by ${m.updatedByName}` : ''}</p>
          </button>)}
      </div>
      {editing && <div className="min-w-0"><MessageEditor key={creating ? 'new' : open!.id + ':' + open!.version} item={creating ? null : open} defaults={defaults} data={data} meId={me.id} role={me.role}
        onData={(d, id) => { setData(d); setCreating(false); if (id) setOpenId(id); }} onClose={() => { setCreating(false); setOpenId(null); }} /></div>}
    </div>
  </div>;
}
