'use client';
import { useState } from 'react';
import { BellOff, MailX } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/format';
import { Button, Modal } from './ui';

/** The banner on a lead who asked not to be contacted (by replying Stop, or because a person marked it). Managers and admins can allow contact again. */
export function OptedOutBanner({ leadId, name, since, canClear, onChanged, onError }: { leadId: string; name: string; since: string; canClear: boolean; onChanged: (message: string) => void; onError: (m: string) => void }) {
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false);
  const clear = async () => {
    setBusy(true);
    try { await api(`/leads/${leadId}/opt-out`, { method: 'POST', body: { out: false } }); setAsk(false); onChanged('Contact is allowed again. Nothing restarts by itself: a person reaches out.'); }
    catch (e) { setAsk(false); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot" role="status">
    <BellOff size={16} aria-hidden className="shrink-0" />
    <span className="min-w-0 flex-1 basis-60"><strong>Do not contact.</strong> {name} asked to stop {ago(since)}. No messages or calls go to this lead, and nobody can send one from here.</span>
    {canClear && <Button size="sm" onClick={() => setAsk(true)}>Allow contact again</Button>}
    {ask && <Modal title={`Allow contact with ${name} again?`} onClose={() => !busy && setAsk(false)}
      footer={<><Button onClick={() => setAsk(false)} disabled={busy}>Cancel</Button><Button variant="primary" onClick={clear} disabled={busy}>{busy ? 'Working…' : 'Allow contact'}</Button></>}>
      Only do this if {name} has asked to hear from you again. Automatic messages and calls do not restart: a person has to reach out. This is recorded in the audit log.
    </Modal>}
  </div>;
}

/** "Do not contact": for a lead who asked by phone, in person or any other way. The stage stays the person's decision. */
export function DoNotContactButton({ leadId, name, onChanged, onError }: { leadId: string; name: string; onChanged: (message: string) => void; onError: (m: string) => void }) {
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false);
  const mark = async () => {
    setBusy(true);
    try { await api(`/leads/${leadId}/opt-out`, { method: 'POST', body: { out: true } }); setAsk(false); onChanged('Marked do not contact. Automatic messages and calls to this lead have stopped.'); }
    catch (e) { setAsk(false); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <Button onClick={() => setAsk(true)}><BellOff size={16} aria-hidden /> Do not contact</Button>
    {ask && <Modal title={`Mark ${name} as do not contact?`} onClose={() => !busy && setAsk(false)}
      footer={<><Button onClick={() => setAsk(false)} disabled={busy}>Cancel</Button><Button variant="danger" onClick={mark} disabled={busy}>{busy ? 'Working…' : 'Do not contact'}</Button></>}>
      Automatic calls, WhatsApp messages and emails to this lead stop, and nobody can send them a WhatsApp message from the app. The stage does not change. Only a manager or an admin can allow contact again.
    </Modal>}
  </>;
}

/** The banner on a lead who unsubscribed from email (used the link in an email, or a person marked it). WhatsApp and calls are not affected. Managers and admins can allow email again. */
export function EmailOptOutBanner({ leadId, name, since, canClear, onChanged, onError }: { leadId: string; name: string; since: string; canClear: boolean; onChanged: (message: string) => void; onError: (m: string) => void }) {
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false);
  const clear = async () => {
    setBusy(true);
    try { await api(`/leads/${leadId}/email-opt-out`, { method: 'POST', body: { out: false } }); setAsk(false); onChanged('Email is allowed again. Emails already skipped do not come back; later steps will use email.'); }
    catch (e) { setAsk(false); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm" role="status">
    <MailX size={16} aria-hidden className="shrink-0" />
    <span className="min-w-0 flex-1 basis-60"><strong>Unsubscribed from email.</strong> {name} opted out of email {ago(since)}. No emails go to this lead. WhatsApp messages and calls are not affected.</span>
    {canClear && <Button size="sm" onClick={() => setAsk(true)}>Allow email again</Button>}
    {ask && <Modal title={`Allow email to ${name} again?`} onClose={() => !busy && setAsk(false)}
      footer={<><Button onClick={() => setAsk(false)} disabled={busy}>Cancel</Button><Button variant="primary" onClick={clear} disabled={busy}>{busy ? 'Working…' : 'Allow email'}</Button></>}>
      Only do this if {name} has asked to receive email again. Emails already skipped do not come back. This is recorded in the audit log.
    </Modal>}
  </div>;
}

/** "Unsubscribe from email": for a lead who asked by phone or in person. Only email stops. */
export function EmailOptOutButton({ leadId, name, onChanged, onError }: { leadId: string; name: string; onChanged: (message: string) => void; onError: (m: string) => void }) {
  const [ask, setAsk] = useState(false); const [busy, setBusy] = useState(false);
  const mark = async () => {
    setBusy(true);
    try { await api(`/leads/${leadId}/email-opt-out`, { method: 'POST', body: { out: true } }); setAsk(false); onChanged('Marked unsubscribed from email. No more emails will go to this lead.'); }
    catch (e) { setAsk(false); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <Button onClick={() => setAsk(true)}><MailX size={16} aria-hidden /> Unsubscribe from email</Button>
    {ask && <Modal title={`Stop emailing ${name}?`} onClose={() => !busy && setAsk(false)}
      footer={<><Button onClick={() => setAsk(false)} disabled={busy}>Cancel</Button><Button variant="danger" onClick={mark} disabled={busy}>{busy ? 'Working…' : 'Unsubscribe'}</Button></>}>
      Emails waiting for this lead are cancelled and no more are planned. WhatsApp messages and calls carry on. Only a manager or an admin can allow email again.
    </Modal>}
  </>;
}
