'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff } from 'lucide-react';
import { auth, AuthError, parseLinkFragment, passwordProblem, PASSWORD_MIN } from '@/lib/auth';
import { AuthCard, AuthFrame, FIELD, LABEL } from '@/components/auth-frame';
import { Button, ErrorNote } from '@/components/ui';

type Link_ = { state: 'checking' } | { state: 'none' } | { state: 'error'; message: string } | { state: 'ready'; token: string; type: 'recovery' | 'invite' | 'other' };

/** Where the email link lands (a "forgot password" link or a first-time invite). The link's token is read from the address, which is then cleaned, and kept only in this page's memory. */
export default function ResetPasswordPage() {
  const router = useRouter();
  const [link, setLink] = useState<Link_>({ state: 'checking' });
  const [password, setPassword] = useState(''); const [confirm, setConfirm] = useState(''); const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const read = () => {
      if (!window.location.hash) return false;
      const r = parseLinkFragment(window.location.hash);
      window.history.replaceState(null, '', window.location.pathname);   // keep the token out of the address bar and history
      setLink(!r ? { state: 'none' } : r.kind === 'error' ? { state: 'error', message: r.message } : { state: 'ready', token: r.accessToken, type: r.type });
      return true;
    };
    // (In development React runs this twice; the second time the address is already clean, so keep what the first read found.)
    if (!read()) setLink((prev) => prev.state === 'checking' ? { state: 'none' } : prev);
    // A link opened in the same tab while this page is showing only changes the part after the #.
    window.addEventListener('hashchange', read); return () => window.removeEventListener('hashchange', read);
  }, []);

  const problem = password || confirm ? passwordProblem(password, confirm) : null;
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (link.state !== 'ready') return;
    const p = passwordProblem(password, confirm); if (p) { setError(p); return; }
    setBusy(true); setError(null);
    try { await auth.setPasswordFromLink(link.token, password); router.replace('/login?reset=1'); }
    catch (err) { setError(err instanceof AuthError ? err.message : 'Something went wrong. Try again in a moment.'); setBusy(false); }
  };
  const invite = link.state === 'ready' && link.type === 'invite';

  return <AuthFrame><AuthCard>
    {link.state === 'checking' ? <p className="text-sm text-muted" aria-busy="true">Checking your link…</p>
      : link.state === 'ready' ? <form onSubmit={submit} className="space-y-4" noValidate>
          <h2 className="font-semibold">{invite ? 'Welcome. Choose your password' : 'Choose a new password'}</h2>
          <p className="text-sm text-muted">Use at least {PASSWORD_MIN} characters. A few words in a row is easier to remember than symbols.</p>
          {error && <ErrorNote message={error} />}
          <label className="block"><span className={LABEL}>New password</span>
            <span className="relative block">
              <input className={FIELD + ' pr-11'} type={show ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} autoFocus />
              <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide passwords' : 'Show passwords'} aria-pressed={show} className="absolute right-1 top-1 rounded-lg p-2.5 text-muted hover:text-ink">{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
            </span></label>
          <label className="block"><span className={LABEL}>Type it again</span>
            <input className={FIELD} type={show ? 'text' : 'password'} autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={busy} /></label>
          {problem && !error && <p className="text-sm text-muted" aria-live="polite">{problem}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !password || !!passwordProblem(password, confirm)}>{busy ? 'Saving…' : invite ? 'Set my password' : 'Save the new password'}</Button>
        </form>
      : <div className="space-y-3 text-center">
          <p className="font-semibold">{link.state === 'error' ? 'This link no longer works' : 'Open the link from your email'}</p>
          <p className="text-sm text-muted">{link.state === 'error' ? link.message : 'This page is opened from the email we send. Ask for a new link below.'}</p>
          <Link href="/forgot-password" className="inline-block rounded-xl bg-brand px-4 py-2.5 text-sm font-medium text-on-brand">Send me a new link</Link>
        </div>}
    {link.state !== 'ready' && <p className="mt-4 text-center text-sm"><Link href="/login" className="text-brand hover:underline">Back to sign in</Link></p>}
  </AuthCard></AuthFrame>;
}
