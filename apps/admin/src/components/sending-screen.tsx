'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { MessageCircle, Plus, Power, Send, Trash2 } from 'lucide-react';
import { FLOW_STAGE_LABEL } from '@crm/shared/flow';
import { MESSAGE_LANGUAGE_LABEL } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { sendingState, type SendingData, type TemplateLinkRow } from '@/lib/sending';
import { Button, Card, cx, ErrorState, Modal, Skeleton } from './ui';

const INPUT = 'h-10 rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand';
type Ask = { kind: 'on' } | { kind: 'off' } | { kind: 'remove'; id: string; label: string } | null;

function LinkRow({ t, onSave, busy }: { t: TemplateLinkRow; onSave: (id: string, name: string, status: string) => void; busy: boolean }) {
  const [name, setName] = useState(t.linkName ?? ''); const [status, setStatus] = useState<string>(t.linkStatus ?? 'pending');
  useEffect(() => { setName(t.linkName ?? ''); setStatus(t.linkStatus ?? 'pending'); }, [t.linkName, t.linkStatus, t.version]);
  const stale = t.linkName !== null && t.linkValid === false;
  return <li className="grid gap-2 border-t border-line py-3 first:border-t-0 md:grid-cols-[1fr_16rem_9rem_auto] md:items-center">
    <div><p className="text-sm font-medium">{t.name}</p><p className="text-xs text-muted">{FLOW_STAGE_LABEL[t.stage]} · {MESSAGE_LANGUAGE_LABEL[t.language]} · {t.course ?? 'All courses'}</p>
      {stale && <p className="mt-1 text-xs text-hot">This message was changed after it was linked. Check the words at Meta, then save the link again.</p>}
      {t.linkName && !stale && t.linkStatus === 'approved' && <p className="mt-1 text-xs text-good">In use by the Timeline</p>}</div>
    <label className="text-xs text-muted">Template name at Meta<input className={cx(INPUT, 'mt-1 w-full font-mono')} value={name} onChange={(e) => setName(e.target.value)} placeholder="for example thank_you_en" maxLength={100} spellCheck={false} /></label>
    <label className="text-xs text-muted">Meta says<select className={cx(INPUT, 'mt-1 w-full')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></label>
    <Button size="sm" disabled={busy} onClick={() => onSave(t.id, name.trim(), status)}>{name.trim() === '' && t.linkName ? 'Remove link' : 'Save link'}</Button>
  </li>;
}

export function SendingScreen() {
  const [data, setData] = useState<SendingData | null>(null); const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState<string | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null); const [number, setNumber] = useState(''); const [label, setLabel] = useState(''); const [cap, setCap] = useState('');

  const load = useCallback(() => { api<SendingData>('/sending').then((d) => { setData(d); setCap(String(d.dailyCap)); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the sending settings')); }, []);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>, done?: (r: any) => string) => {
    setBusy(true); setProblem(null); setNotice(null);
    try { const r = await fn(); if (r && typeof r === 'object' && 'recipients' in r) { setData(r as SendingData); setCap(String((r as SendingData).dailyCap)); } if (done) setNotice(done(r)); setAsk(null); }
    catch (e) { setAsk(null); setProblem(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setBusy(false); }
  };

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={/only an admin|not allowed/i.test(error) ? 'Only an admin can open this screen.' : error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-4xl space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const state = sendingState(data);
  const submit = (e: FormEvent) => { e.preventDefault(); void act(() => api('/sending/recipients', { method: 'POST', body: { value: number, label } }), () => 'Added.').then(() => { setNumber(''); setLabel(''); }); };

  return <div className="mx-auto max-w-4xl space-y-4">
    <div>
      <div className="flex flex-wrap items-center gap-2"><h1 className="text-2xl font-semibold">Sending</h1><span className="rounded-full border border-dashed border-line-2 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">Test numbers only</span></div>
      <p className="mt-1 max-w-2xl text-sm text-muted">Real WhatsApp messages can reach only the numbers you list here, and only while this switch is on. Everyone else keeps getting simulated messages. Real leads stay simulated until you decide otherwise.</p>
    </div>
    {notice && <p role="status" className="rounded-xl bg-good-soft px-4 py-3 text-sm text-good">{notice}</p>}
    {problem && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{problem}</p>}

    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-4">
        <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', state.tone === 'live' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}><Power size={18} aria-hidden /></span>
        <div className="min-w-[14rem] flex-1"><p className="text-base font-semibold">{state.title}</p><p className="text-sm text-muted">{state.text}</p></div>
        {data.enabled ? <Button onClick={() => setAsk({ kind: 'off' })} disabled={busy}>Switch off</Button>
          : <Button variant="primary" onClick={() => setAsk({ kind: 'on' })} disabled={busy || data.recipients.length === 0} title={data.recipients.length === 0 ? 'Add a test number first' : undefined}>Switch on</Button>}
      </div>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Server mode</dt><dd className="font-medium">{data.server.mode === 'live' ? 'Live' : 'Mock (nothing real is sent)'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Meta token and number id</dt><dd className="font-medium">{data.server.providerConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Webhook (replies and delivery)</dt><dd className="font-medium">{data.server.webhookConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
      </dl>
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void act(() => api('/sending/cap', { method: 'PUT', body: { cap: Number(cap) } }), () => 'Saved.'); }}>
        <label className="text-xs text-muted">Most real messages a day<input className={cx(INPUT, 'mt-1 block w-32')} inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value)} /></label>
        <Button type="submit" size="sm" disabled={busy || Number(cap) === data.dailyCap}>Save</Button>
        <p className="pb-2 text-sm text-muted">Sent for real today: <strong className="tabular-nums text-ink">{data.sentToday}</strong> of {data.dailyCap}</p>
      </form>
    </Card>

    <Card className="p-5">
      <h2 className="text-base font-semibold">Test numbers</h2>
      <p className="mt-1 text-sm text-muted">Use your own numbers. They are shown hidden, and never written to the audit log. A lead receives a real message only if their number is on this list.</p>
      {data.recipients.length === 0 ? <p className="mt-3 rounded-xl bg-sunken px-4 py-3 text-sm text-muted">No test numbers yet.</p>
        : <ul className="mt-3 divide-y divide-line">{data.recipients.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
          <MessageCircle size={16} aria-hidden className="text-muted" /><div className="min-w-[10rem] flex-1"><p className="text-sm font-medium">{r.label}</p><p className="text-xs tabular-nums text-muted">{r.masked}</p></div>
          <Button size="sm" disabled={busy || !data.enabled} title={data.enabled ? undefined : 'Switch sending on first'}
            onClick={() => void act(() => api('/sending/test', { method: 'POST', body: { recipientId: r.id } }).then((x: any) => { load(); return x; }), (x) => x.message)}><Send size={14} /> Send a test message</Button>
          <Button size="sm" disabled={busy} onClick={() => setAsk({ kind: 'remove', id: r.id, label: r.label })} aria-label={`Remove ${r.label}`}><Trash2 size={14} /> Remove</Button>
        </li>)}</ul>}
      <form onSubmit={submit} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted">Phone number<input className={cx(INPUT, 'mt-1 block w-52')} value={number} onChange={(e) => setNumber(e.target.value)} placeholder="98765 43210" inputMode="tel" autoComplete="off" /></label>
        <label className="text-xs text-muted">Name<input className={cx(INPUT, 'mt-1 block w-44')} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="My phone" maxLength={40} /></label>
        <Button type="submit" disabled={busy || !number.trim() || !label.trim()}><Plus size={16} /> Add number</Button>
      </form>
      <p className="mt-3 text-xs text-muted">The test message is Meta&apos;s own &quot;hello_world&quot; template, so it works even if that phone has never written to you.</p>
    </Card>

    <Card className="p-5">
      <h2 className="text-base font-semibold">WhatsApp templates</h2>
      <p className="mt-1 text-sm text-muted">WhatsApp lets a business start a chat only with a template Meta has approved. For each approved message on the Messages screen, create a template at Meta with the same words and link it here. The first variable ({'{{1}}'}) is the lead&apos;s first name and the second ({'{{2}}'}) is the course. Until a message is linked and approved by Meta, its Timeline step stays simulated.</p>
      {data.templates.length === 0 ? <p className="mt-3 rounded-xl bg-sunken px-4 py-3 text-sm text-muted">No approved WhatsApp messages yet. Write and approve them on the Messages screen first.</p>
        : <ul className="mt-3">{data.templates.map((t) => <LinkRow key={t.id} t={t} busy={busy} onSave={(id, name, status) => void act(() => api(`/sending/templates/${id}`, { method: 'PUT', body: { name, status } }), () => 'Saved.')} />)}</ul>}
    </Card>

    {ask?.kind === 'on' && <Modal title="Switch real sending on?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/enabled', { method: 'PUT', body: { on: true } }), () => 'Sending is on, for the test numbers only.')}>Switch on</Button></>}>
      <p className="text-sm">Real WhatsApp messages can then reach the {data.recipients.length} test number{data.recipients.length === 1 ? '' : 's'} on the list: {data.recipients.map((r) => r.label).join(', ')}. No one else will receive anything real. You can switch it off at any time.</p>
    </Modal>}
    {ask?.kind === 'off' && <Modal title="Switch real sending off?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/enabled', { method: 'PUT', body: { on: false } }), () => 'Sending is off. Everything is simulated again.')}>Switch off</Button></>}>
      <p className="text-sm">Everything goes back to simulated. Messages already waiting are shown as simulated instead of being sent.</p>
    </Modal>}
    {ask?.kind === 'remove' && <Modal title={`Remove ${ask.label}?`} onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api(`/sending/recipients/${ask.id}`, { method: 'DELETE' }), () => 'Removed.')}>Remove</Button></>}>
      <p className="text-sm">That number will no longer receive real messages.{data.recipients.length === 1 ? ' It is the last one, so sending will switch off.' : ''}</p>
    </Modal>}
  </div>;
}
