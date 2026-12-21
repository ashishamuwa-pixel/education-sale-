'use client';
import { useState } from 'react';
import { auth, AuthError, passwordProblem, PASSWORD_MIN } from '@/lib/auth';
import { FIELD, LABEL } from './auth-frame';
import { Button, Modal } from './ui';

/** Someone who is signed in changes their own password. The current one must be right first. */
export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState(''); const [next, setNext] = useState(''); const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [done, setDone] = useState(false);
  const problem = next || again ? passwordProblem(next, again) : null;
  const submit = async () => {
    const p = passwordProblem(next, again); if (p) { setError(p); return; }
    setBusy(true); setError(null);
    try { await auth.changePassword(current, next); setDone(true); }
    catch (e) { setError(e instanceof AuthError ? e.message : 'Something went wrong. Try again in a moment.'); }
    finally { setBusy(false); }
  };
  return <Modal title="Change your password" onClose={() => !busy && onClose()}
    footer={done ? <Button variant="primary" onClick={onClose}>Done</Button>
      : <><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy || !current || !next || !!passwordProblem(next, again)}>{busy ? 'Saving…' : 'Change password'}</Button></>}>
    {done ? <p role="status">Your password was changed. You stay signed in here.</p> : <div className="space-y-3">
      {error && <p role="alert" className="text-hot">{error}</p>}
      <label className="block"><span className={LABEL}>Current password</span><input className={FIELD} type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} disabled={busy} /></label>
      <label className="block"><span className={LABEL}>New password (at least {PASSWORD_MIN} characters)</span><input className={FIELD} type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} disabled={busy} /></label>
      <label className="block"><span className={LABEL}>Type the new one again</span><input className={FIELD} type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} disabled={busy} /></label>
      {problem && !error && <p className="text-sm text-muted" aria-live="polite">{problem}</p>}
    </div>}
  </Modal>;
}
