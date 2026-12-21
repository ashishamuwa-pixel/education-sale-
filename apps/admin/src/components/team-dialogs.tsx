'use client';
import { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { ROLE_INFO, personNameProblem, emailProblem } from '@crm/shared';
import { api } from '@/lib/api';
import type { TeamPerson } from '@/lib/types';
import { Button, Modal, cx } from './ui';

type Role = TeamPerson['role'];
const ROLES: Role[] = ['admin', 'manager', 'counsellor'];
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
const INPUT = 'h-10 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-slate-50';

/** The three roles as a pick-one list, each with what it means in words. */
function RolePicker({ value, onChange, disabled, current }: { value: Role | null; onChange: (r: Role) => void; disabled?: boolean; current?: Role }) {
  return <fieldset className="space-y-2" disabled={disabled}>
    <legend className="mb-1 text-xs font-medium text-ink">Role</legend>
    {ROLES.map((r) => <label key={r} className={cx('flex cursor-pointer items-start gap-3 rounded-xl border p-3 transition', value === r ? 'border-brand bg-brand-soft/50' : 'border-line hover:bg-brand-soft/30')}>
      <input type="radio" name="role" value={r} checked={value === r} onChange={() => onChange(r)} className="mt-0.5 size-4 accent-brand" />
      <span><span className="block text-sm font-medium text-ink">{ROLE_INFO[r].label}{current === r && <span className="ml-2 text-xs font-normal text-muted">(now)</span>}</span>
        <span className="block text-xs text-muted">{ROLE_INFO[r].blurb}</span></span>
    </label>)}
  </fieldset>;
}

export function AddPersonDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(''); const [email, setEmail] = useState(''); const [role, setRole] = useState<Role | null>(null);
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null); const [sent, setSent] = useState<string | null>(null);
  const problem = personNameProblem(name) ?? emailProblem(email) ?? (role ? null : 'Choose a role');
  const go = async () => {
    if (problem || !role) { setError(problem); return; }
    setSaving(true); setError(null);
    try { await api('/team', { method: 'POST', body: { name, email, role } }); setSent(email.trim()); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  if (sent) return <Modal title="Invitation sent" onClose={onDone} footer={<Button variant="primary" onClick={onDone}>Done</Button>}>
    <p className="flex items-start gap-2 text-ink"><CheckCircle2 size={18} className="mt-0.5 shrink-0 text-good" aria-hidden /><span>We emailed <strong>{sent}</strong> a link to choose a password. They can sign in as soon as they have.</span></p>
    <p className="mt-2">Nothing arrived? Check spam, or use <strong>Send password link</strong> on their row.</p>
  </Modal>;
  return <Modal title="Add a person" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={go} disabled={saving || !!problem}>{saving ? 'Sending…' : 'Send invitation'}</Button></>}>
    <div className="space-y-4">
      <p>They get an email with a link to choose their own password. We do not keep their email address.</p>
      {error && <p role="alert" className="text-hot">{error}</p>}
      <label className="block"><span className="mb-1 block text-xs font-medium text-ink">Full name</span>
        <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={saving} autoComplete="off" /></label>
      <label className="block"><span className="mb-1 block text-xs font-medium text-ink">Email address</span>
        <input className={INPUT} type="email" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} maxLength={200} disabled={saving} autoComplete="off" /></label>
      <RolePicker value={role} onChange={setRole} disabled={saving} />
    </div>
  </Modal>;
}

export function RenameDialog({ person, onClose, onDone }: { person: TeamPerson; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(person.name); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const problem = personNameProblem(name);
  const go = async () => {
    if (problem) { setError(problem); return; }
    setSaving(true); setError(null);
    try { await api(`/team/${person.id}`, { method: 'PUT', body: { name } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title="Rename" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={go} disabled={saving || !!problem}>{saving ? 'Saving…' : 'Save'}</Button></>}>
    {error && <p role="alert" className="mb-3 text-hot">{error}</p>}
    <label className="block"><span className="mb-1 block text-xs font-medium text-ink">Full name</span>
      <input className={INPUT} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} disabled={saving} onKeyDown={(e) => { if (e.key === 'Enter') void go(); }} /></label>
  </Modal>;
}

export function RoleDialog({ person, onClose, onDone }: { person: TeamPerson; onClose: () => void; onDone: () => void }) {
  const [role, setRole] = useState<Role>(person.role); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setSaving(true); setError(null);
    try { await api(`/team/${person.id}/role`, { method: 'POST', body: { role } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title={`Change role for ${person.name}`} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={go} disabled={saving || role === person.role}>{saving ? 'Saving…' : 'Change role'}</Button></>}>
    {error && <p role="alert" className="mb-3 text-hot">{error}</p>}
    <RolePicker value={role} onChange={setRole} disabled={saving} current={person.role} />
    <p className="mt-3">It takes effect straight away. They keep their leads and history.</p>
  </Modal>;
}

export function SwitchOffDialog({ person, onClose, onDone }: { person: TeamPerson; onClose: () => void; onDone: () => void }) {
  const [open, setOpen] = useState<number | null>(null); const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null);
  useEffect(() => { api<{ openLeads: number }>(`/team/${person.id}/open-leads`).then((r) => setOpen(r.openLeads)).catch(() => setOpen(null)); }, [person.id]);
  const go = async () => {
    setSaving(true); setError(null);
    try { await api(`/team/${person.id}/active`, { method: 'POST', body: { active: false } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title="Switch this person off?" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Keep them on</Button><Button variant="danger" onClick={go} disabled={saving}>{saving ? 'Saving…' : 'Switch off'}</Button></>}>
    <p className="font-medium text-ink">{person.name}</p>
    <p className="mt-2">They lose access straight away and cannot use the CRM. Nothing is deleted, and nobody new is given leads for them. You can switch them back on at any time.</p>
    {open !== null && open > 0 && <p className="mt-2 rounded-xl bg-warm-soft px-3 py-2 text-ink">They hold <strong>{open}</strong> open {open === 1 ? 'lead' : 'leads'}. They stay with {person.name} for now; managers and admins can still see them.</p>}
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}

export function PasswordLinkDialog({ person, onClose }: { person: TeamPerson; onClose: () => void }) {
  const [saving, setSaving] = useState(false); const [error, setError] = useState<string | null>(null); const [sent, setSent] = useState(false);
  const go = async () => {
    setSaving(true); setError(null);
    try { await api(`/team/${person.id}/password-link`, { method: 'POST' }); setSent(true); } catch (e) { setError(errText(e)); }
    setSaving(false);
  };
  return <Modal title="Send a password link?" onClose={() => !saving && onClose()}
    footer={sent ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={go} disabled={saving}>{saving ? 'Sending…' : 'Send the link'}</Button></>}>
    {sent ? <p role="status" className="flex items-start gap-2 text-ink"><CheckCircle2 size={18} className="mt-0.5 shrink-0 text-good" aria-hidden /><span>Sent. {person.name} can use the link in the email to choose a password. It works once.</span></p>
      : <><p className="font-medium text-ink">{person.name}</p>
          <p className="mt-2">We email them a link to choose a new password (the same as "Forgot your password"). Use it when an invitation got lost or they are locked out.</p>
          {error && <p role="alert" className="mt-3 text-hot">{error}</p>}</>}
  </Modal>;
}
