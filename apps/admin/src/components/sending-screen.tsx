'use client';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Mail, MessageCircle, Plus, Power, Send, Trash2 } from 'lucide-react';
import { FLOW_STAGE_LABEL } from '@crm/shared/flow';
import { MESSAGE_LANGUAGE_LABEL } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { carouselChecklist, carouselOutOfDate, emailSendingState, pictureChecklist, sendingState, type SendingData, type TemplateLinkRow } from '@/lib/sending';
import { Button, Card, cx, ErrorState, Modal, Skeleton } from './ui';

const INPUT = 'h-9 rounded-lg border border-line-2/70 bg-card px-2.5 text-sm text-ink shadow-sm focus:border-brand';
type Ask = { kind: 'on' } | { kind: 'off' } | { kind: 'email-on' } | { kind: 'email-off' } | { kind: 'remove'; id: string; label: string; channel: 'whatsapp' | 'email' } | null;

function LinkRow({ t, onSave, busy, serverLive, sendingOn, people, onTestCarousel }: { t: TemplateLinkRow; onSave: (id: string, name: string, status: string) => void; busy: boolean;
  serverLive: boolean; sendingOn: boolean; people: { id: string; label: string; masked: string }[]; onTestCarousel: (templateId: string, recipientId: string) => void }) {
  const [who, setWho] = useState(people[0]?.id ?? ''); const [confirm, setConfirm] = useState(false);
  useEffect(() => { if (!people.some((p) => p.id === who)) setWho(people[0]?.id ?? ''); }, [people, who]);
  const [name, setName] = useState(t.linkName ?? ''); const [status, setStatus] = useState<string>(t.linkStatus ?? 'pending');
  useEffect(() => { setName(t.linkName ?? ''); setStatus(t.linkStatus ?? 'pending'); }, [t.linkName, t.linkStatus, t.version]);
  const stale = t.linkName !== null && t.linkValid === false;
  const list = carouselChecklist(t); const outOfDate = carouselOutOfDate(t);
  const picList = pictureChecklist(t); const withMedia = !!t.carousel || !!t.picture;
  const canTest = withMedia && t.linkName !== null && t.linkValid === true && t.linkStatus === 'approved' && sendingOn && serverLive && who !== '';
  const whyNot = !withMedia ? '' : !sendingOn ? 'Switch sending on first' : !serverLive ? 'The server is in mock mode, so nothing real can be sent' : t.linkName === null || t.linkValid !== true || t.linkStatus !== 'approved' ? t.carousel ? 'Link the approved Meta template for this carousel first' : 'Link the approved Meta template for this message first' : who === '' ? 'Add a test number first' : '';
  return <li className="grid gap-2 border-t border-line py-3 first:border-t-0 md:grid-cols-[1fr_16rem_9rem_auto] md:items-center">
    <div><p className="text-sm font-medium">{t.name}</p><p className="text-xs text-muted">{FLOW_STAGE_LABEL[t.stage]} · {MESSAGE_LANGUAGE_LABEL[t.language]} · {t.course ?? 'All courses'}</p>
      {outOfDate ? <p className="mt-1 text-xs text-hot">The carousel changed after it was linked. Create the matching template at Meta, then save the link again.</p>
        : stale && <p className="mt-1 text-xs text-hot">This message was changed after it was linked. Check the words at Meta, then save the link again.</p>}
      {t.linkName && !stale && t.linkStatus === 'approved' && <p className="mt-1 text-xs text-good">In use by the Timeline</p>}</div>
    <label className="text-xs text-muted">Template name at Meta<input className={cx(INPUT, 'mt-1 w-full font-mono')} value={name} onChange={(e) => setName(e.target.value)} placeholder="for example thank_you_en" maxLength={100} spellCheck={false} /></label>
    <label className="text-xs text-muted">Meta says<select className={cx(INPUT, 'mt-1 w-full')} value={status} onChange={(e) => setStatus(e.target.value)}><option value="pending">Pending</option><option value="approved">Approved</option><option value="rejected">Rejected</option></select></label>
    <Button size="sm" disabled={busy} onClick={() => onSave(t.id, name.trim(), status)}>{name.trim() === '' && t.linkName ? 'Remove link' : 'Save link'}</Button>
    {withMedia && <div className="rounded-xl bg-sunken p-4 text-sm md:col-span-4">
      {list && t.carousel ? <>
      <p className="font-medium">Carousel: {t.carousel.name} · {t.carousel.cards.length} cards {t.carousel.status !== 'approved' && <span className="ml-1 rounded-full bg-hot-soft px-2 py-0.5 text-xs text-hot">Not approved: approve it on the Messages screen before linking</span>}</p>
      <details className="mt-2"><summary className="cursor-pointer text-xs font-medium text-brand">What to create at Meta</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">{list.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <p className="mt-3 text-xs text-muted">Words above the cards</p><p className="mt-0.5 whitespace-pre-wrap break-words rounded-lg bg-card px-3 py-2 text-ink">{list.intro}</p>
        <ul className="mt-3 space-y-2">{list.cards.map((c) => <li key={c.n} className="rounded-lg bg-card px-3 py-2"><p className="text-xs text-muted">Card {c.n}</p><p className="break-words text-ink">{c.text}</p>{c.buttons.length > 0 && <p className="mt-1 text-xs text-muted">Buttons: {c.buttons.join(', ')}</p>}</li>)}</ul>
      </details></> : picList && t.picture ? <>
      <p className="font-medium">Picture: {t.picture.name}</p>
      <details className="mt-2"><summary className="cursor-pointer text-xs font-medium text-brand">What to create at Meta</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-muted">{picList.steps.map((s) => <li key={s}>{s}</li>)}</ol>
        <p className="mt-3 text-xs text-muted">Words of the message</p><p className="mt-0.5 whitespace-pre-wrap break-words rounded-lg bg-card px-3 py-2 text-ink">{picList.intro}</p>
      </details></> : null}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted">{t.carousel ? 'Send a test carousel to' : 'Send a test picture to'}
          <select className={cx(INPUT, 'mt-1 block w-48')} value={who} onChange={(e) => setWho(e.target.value)} disabled={people.length === 0}>{people.map((p) => <option key={p.id} value={p.id}>{p.label} ({p.masked})</option>)}</select></label>
        <Button size="sm" disabled={busy || !canTest} title={whyNot || undefined} onClick={() => setConfirm(true)}><Send size={14} /> {t.carousel ? 'Send a test carousel' : 'Send a test picture'}</Button>
        {whyNot && <p className="pb-2 text-xs text-muted">{whyNot}.</p>}
      </div>
      {confirm && <Modal title={t.carousel ? 'Send a test carousel?' : 'Send a test picture?'} onClose={() => setConfirm(false)} footer={<><Button onClick={() => setConfirm(false)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => { setConfirm(false); onTestCarousel(t.id, who); }}>Send</Button></>}>
        <p className="text-sm">{t.carousel ? `This sends one real carousel message, with ${t.carousel.cards.length} cards, to the test number you chose.` : 'This sends one real message with its picture to the test number you chose.'} It counts towards today&apos;s limit.</p>
      </Modal>}
    </div>}
  </li>;
}

export function SendingScreen() {
  const [data, setData] = useState<SendingData | null>(null); const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false); const [notice, setNotice] = useState<string | null>(null); const [problem, setProblem] = useState<string | null>(null);
  const [ask, setAsk] = useState<Ask>(null); const [number, setNumber] = useState(''); const [label, setLabel] = useState(''); const [cap, setCap] = useState('');
  const [address, setAddress] = useState(''); const [mailLabel, setMailLabel] = useState(''); const [mailCap, setMailCap] = useState('');

  const load = useCallback(() => { api<SendingData>('/sending').then((d) => { setData(d); setCap(String(d.dailyCap)); setMailCap(String(d.email.dailyCap)); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the sending settings')); }, []);
  useEffect(load, [load]);

  const act = async (fn: () => Promise<unknown>, done?: (r: any) => string) => {
    setBusy(true); setProblem(null); setNotice(null);
    try { const r = await fn(); if (r && typeof r === 'object' && 'recipients' in r) { setData(r as SendingData); setCap(String((r as SendingData).dailyCap)); setMailCap(String((r as SendingData).email.dailyCap)); } if (done) setNotice(done(r)); setAsk(null); }
    catch (e) { setAsk(null); setProblem(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setBusy(false); }
  };

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={/only an admin|not allowed/i.test(error) ? 'Only an admin can open this screen.' : error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-4xl space-y-4"><Skeleton className="h-24 w-full" /><Skeleton className="h-64 w-full" /></div>;
  const state = sendingState(data), mailState = emailSendingState(data);
  const phones = data.recipients.filter((r) => r.channel === 'whatsapp'), inboxes = data.recipients.filter((r) => r.channel === 'email');
  const submit = (e: FormEvent) => { e.preventDefault(); void act(() => api('/sending/recipients', { method: 'POST', body: { value: number, label } }), () => 'Added.').then(() => { setNumber(''); setLabel(''); }); };
  const submitMail = (e: FormEvent) => { e.preventDefault(); void act(() => api('/sending/email/recipients', { method: 'POST', body: { value: address, label: mailLabel } }), () => 'Added.').then(() => { setAddress(''); setMailLabel(''); }); };

  return <div className="mx-auto max-w-4xl space-y-4">
    <div>
      <div className="flex flex-wrap items-center gap-2"><h1 className="page-title">Sending</h1><span className="rounded-full border border-dashed border-line-2 px-2 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">Test numbers only</span></div>
      <p className="mt-1 max-w-2xl text-sm text-muted">Real WhatsApp messages and emails can reach only the numbers and addresses you list here, and only while the matching switch is on. Everyone else keeps getting simulated messages. Real leads stay simulated until you decide otherwise.</p>
    </div>
    {notice && <p role="status" className="rounded-xl bg-good-soft px-4 py-3 text-sm text-good">{notice}</p>}
    {problem && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{problem}</p>}

    <h2 className="pt-2 text-lg font-semibold">WhatsApp</h2>
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-4">
        <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', state.tone === 'live' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}><Power size={18} aria-hidden /></span>
        <div className="min-w-[14rem] flex-1"><p className="text-base font-semibold">{state.title}</p><p className="text-sm text-muted">{state.text}</p></div>
        {data.enabled ? <Button onClick={() => setAsk({ kind: 'off' })} disabled={busy}>Switch off</Button>
          : <Button variant="primary" onClick={() => setAsk({ kind: 'on' })} disabled={busy || phones.length === 0} title={phones.length === 0 ? 'Add a test number first' : undefined}>Switch on</Button>}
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
      {phones.length === 0 ? <p className="mt-3 rounded-xl bg-sunken px-4 py-3 text-sm text-muted">No test numbers yet.</p>
        : <ul className="mt-3 divide-y divide-line">{phones.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
          <MessageCircle size={16} aria-hidden className="text-muted" /><div className="min-w-[10rem] flex-1"><p className="text-sm font-medium">{r.label}</p><p className="text-xs tabular-nums text-muted">{r.masked}</p></div>
          <Button size="sm" disabled={busy || !data.enabled} title={data.enabled ? undefined : 'Switch sending on first'}
            onClick={() => void act(() => api('/sending/test', { method: 'POST', body: { recipientId: r.id } }).then((x: any) => { load(); return x; }), (x) => x.message)}><Send size={14} /> Send a test message</Button>
          <Button size="sm" disabled={busy} onClick={() => setAsk({ kind: 'remove', id: r.id, label: r.label, channel: 'whatsapp' })} aria-label={`Remove ${r.label}`}><Trash2 size={14} /> Remove</Button>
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
        : <ul className="mt-3">{data.templates.map((t) => <LinkRow key={t.id} t={t} busy={busy} serverLive={data.server.mode === 'live'} sendingOn={data.enabled} people={phones} onTestCarousel={(id, recipientId) => void act(() => api(`/sending/templates/${id}/test`, { method: 'POST', body: { recipientId } }).then((x: any) => { load(); return x; }), (x) => x.message)} onSave={(id, name, status) => void act(() => api(`/sending/templates/${id}`, { method: 'PUT', body: { name, status } }), () => 'Saved.')} />)}</ul>}
    </Card>

    <h2 className="pt-4 text-lg font-semibold">Email</h2>
    <Card className="p-5">
      <div className="flex flex-wrap items-center gap-4">
        <span className={cx('flex size-10 shrink-0 items-center justify-center rounded-xl', mailState.tone === 'live' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}><Power size={18} aria-hidden /></span>
        <div className="min-w-[14rem] flex-1"><p className="text-base font-semibold">{mailState.title}</p><p className="text-sm text-muted">{mailState.text}</p></div>
        {data.email.enabled ? <Button onClick={() => setAsk({ kind: 'email-off' })} disabled={busy}>Switch off</Button>
          : <Button variant="primary" onClick={() => setAsk({ kind: 'email-on' })} disabled={busy || inboxes.length === 0} title={inboxes.length === 0 ? 'Add a test email address first' : undefined}>Switch on</Button>}
      </div>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Server mode</dt><dd className="font-medium">{data.emailServer.mode === 'live' ? 'Live' : 'Mock (nothing real is sent)'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Resend key and sender</dt><dd className="font-medium">{data.emailServer.providerConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Business footer (name and address)</dt><dd className="font-medium">{data.emailServer.footerConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3"><dt className="text-xs text-muted">Unsubscribe link signing</dt><dd className="font-medium">{data.emailServer.unsubscribeConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
        <div className="rounded-xl bg-sunken px-4 py-3 sm:col-span-2 lg:col-span-4"><dt className="text-xs text-muted">Webhook (delivery, bounces and spam complaints)</dt><dd className="font-medium">{data.emailServer.webhookConfigured ? 'Set on the server' : 'Not set yet'}</dd></div>
      </dl>
      <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void act(() => api('/sending/email/cap', { method: 'PUT', body: { cap: Number(mailCap) } }), () => 'Saved.'); }}>
        <label className="text-xs text-muted">Most real emails a day<input className={cx(INPUT, 'mt-1 block w-32')} inputMode="numeric" value={mailCap} onChange={(e) => setMailCap(e.target.value)} /></label>
        <Button type="submit" size="sm" disabled={busy || Number(mailCap) === data.email.dailyCap}>Save</Button>
        <p className="pb-2 text-sm text-muted">Sent for real today: <strong className="tabular-nums text-ink">{data.email.sentToday}</strong> of {data.email.dailyCap}</p>
      </form>
    </Card>

    <Card className="p-5">
      <h2 className="text-base font-semibold">Test email addresses</h2>
      <p className="mt-1 text-sm text-muted">Use your own addresses. They are shown partly hidden, and never written to the audit log. A lead receives a real email only if their address is on this list. The list holds 10 entries in total, numbers and addresses together.</p>
      {inboxes.length === 0 ? <p className="mt-3 rounded-xl bg-sunken px-4 py-3 text-sm text-muted">No test addresses yet.</p>
        : <ul className="mt-3 divide-y divide-line">{inboxes.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
          <Mail size={16} aria-hidden className="text-muted" /><div className="min-w-[10rem] flex-1"><p className="text-sm font-medium">{r.label}</p><p className="text-xs text-muted">{r.masked}</p></div>
          <Button size="sm" disabled={busy || !data.email.enabled} title={data.email.enabled ? undefined : 'Switch email sending on first'}
            onClick={() => void act(() => api('/sending/email/test', { method: 'POST', body: { recipientId: r.id } }).then((x: any) => { load(); return x; }), (x) => x.message)}><Send size={14} /> Send a test email</Button>
          <Button size="sm" disabled={busy} onClick={() => setAsk({ kind: 'remove', id: r.id, label: r.label, channel: 'email' })} aria-label={`Remove ${r.label}`}><Trash2 size={14} /> Remove</Button>
        </li>)}</ul>}
      <form onSubmit={submitMail} className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs text-muted">Email address<input className={cx(INPUT, 'mt-1 block w-64')} type="email" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="name@example.com" autoComplete="off" /></label>
        <label className="text-xs text-muted">Name<input className={cx(INPUT, 'mt-1 block w-44')} value={mailLabel} onChange={(e) => setMailLabel(e.target.value)} placeholder="My email" maxLength={40} /></label>
        <Button type="submit" disabled={busy || !address.trim() || !mailLabel.trim()}><Plus size={16} /> Add address</Button>
      </form>
      <p className="mt-3 text-xs text-muted">Every real email carries your business footer and an unsubscribe link. The test email carries the footer only. An email that carries a picture fetches it from your API address, so real emails with a picture also need MEDIA_LINK_SECRET and PUBLIC_API_URL on the server (the same two settings as WhatsApp pictures); without them such an email is not sent. A bounce or a spam complaint stops all further email to that lead; WhatsApp and calls carry on.</p>
    </Card>

    {ask?.kind === 'on' && <Modal title="Switch real sending on?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/enabled', { method: 'PUT', body: { on: true } }), () => 'Sending is on, for the test numbers only.')}>Switch on</Button></>}>
      <p className="text-sm">Real WhatsApp messages can then reach the {phones.length} test number{phones.length === 1 ? '' : 's'} on the list: {phones.map((r) => r.label).join(', ')}. No one else will receive anything real. You can switch it off at any time.</p>
    </Modal>}
    {ask?.kind === 'off' && <Modal title="Switch real sending off?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/enabled', { method: 'PUT', body: { on: false } }), () => 'Sending is off. Everything is simulated again.')}>Switch off</Button></>}>
      <p className="text-sm">Everything goes back to simulated. Messages already waiting are shown as simulated instead of being sent.</p>
    </Modal>}
    {ask?.kind === 'email-on' && <Modal title="Switch real email sending on?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/email/enabled', { method: 'PUT', body: { on: true } }), () => 'Email sending is on, for the test addresses only.')}>Switch on</Button></>}>
      <p className="text-sm">Real emails can then reach the {inboxes.length} test address{inboxes.length === 1 ? '' : 'es'} on the list: {inboxes.map((r) => r.label).join(', ')}. No one else will receive anything real. You can switch it off at any time.</p>
    </Modal>}
    {ask?.kind === 'email-off' && <Modal title="Switch real email sending off?" onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api('/sending/email/enabled', { method: 'PUT', body: { on: false } }), () => 'Email sending is off. Every email is simulated again.')}>Switch off</Button></>}>
      <p className="text-sm">Every email goes back to simulated. Emails already waiting are shown as simulated instead of being sent.</p>
    </Modal>}
    {ask?.kind === 'remove' && <Modal title={`Remove ${ask.label}?`} onClose={() => setAsk(null)} footer={<><Button onClick={() => setAsk(null)}>Cancel</Button><Button variant="primary" disabled={busy} onClick={() => void act(() => api(`/sending/recipients/${ask.id}`, { method: 'DELETE' }), () => 'Removed.')}>Remove</Button></>}>
      <p className="text-sm">That {ask.channel === 'email' ? 'address will no longer receive real emails' : 'number will no longer receive real messages'}.{(ask.channel === 'email' ? inboxes : phones).length === 1 ? (ask.channel === 'email' ? ' It is the last one, so email sending will switch off.' : ' It is the last one, so sending will switch off.') : ''}</p>
    </Modal>}
  </div>;
}
