'use client';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, ShieldAlert } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { auth, AuthError } from '@/lib/auth';
import { getToken, safeNext, setToken, store } from '@/lib/session';
import { AuthCard, AuthFrame, FIELD, LABEL } from '@/components/auth-frame';
import { Avatar, Button, ErrorNote, SampleBadge, Skeleton } from '@/components/ui';

interface Person { id: string; name: string; role: string; business: string }
const ROLE = { admin: 'Admin', manager: 'Manager', counsellor: 'Counsellor' } as Record<string, string>;

export default function LoginPage() {
  const router = useRouter();
  const configured = auth.configured();
  const [next, setNext] = useState('/');
  const [notice, setNotice] = useState<string | null>(null);
  const [email, setEmail] = useState(''); const [password, setPassword] = useState(''); const [remember, setRemember] = useState(false); const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[] | null>(null); const [devOpen, setDevOpen] = useState<boolean | null>(null);
  const [devBusy, setDevBusy] = useState<string | null>(null); const [devError, setDevError] = useState<string | null>(null);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const to = safeNext(q.get('next')); setNext(to);
    if (q.get('reset')) setNotice('Your password was changed. Sign in with the new one.');
    else if (q.get('ended')) setNotice('Your sign-in ended. Please sign in again.');
    if (getToken()) { router.replace(to); return; }
    // The development picker exists only while the API has DEV_LOGIN on; otherwise it answers "not found" and nothing is shown.
    api<Person[]>('/dev/people').then((p) => { setPeople(p); setDevOpen(true); }).catch((e: ApiFailure) => { setDevOpen(false); if (e.status !== 404) setDevError(e.message); });
  }, [router]);

  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await auth.signIn(email, password, remember); router.replace(next); }
    catch (err) { setError(err instanceof AuthError ? err.message : 'Something went wrong. Try again in a moment.'); setBusy(false); setPassword(''); }
  };
  const pick = async (p: Person) => {
    setDevBusy(p.id); setDevError(null);
    try { const { token } = await api<{ token: string }>('/dev/token', { method: 'POST', body: { userId: p.id } }); setToken(token); router.replace(next); }
    catch (err) { setDevError((err as Error).message); setDevBusy(null); }
  };

  return <AuthFrame>
    {notice && <p role="status" className="rounded-xl border border-good/30 bg-good-soft px-4 py-3 text-sm text-good">{notice}</p>}
    {configured ? <AuthCard>
      <h2 className="mb-4 font-semibold">Sign in</h2>
      <form onSubmit={submit} className="space-y-4" noValidate>
        {error && <ErrorNote message={error} />}
        <label className="block"><span className={LABEL}>Email</span>
          <input className={FIELD} type="email" name="email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} autoFocus /></label>
        <label className="block"><span className={LABEL}>Password</span>
          <span className="relative block">
            <input className={FIELD + ' pr-11'} type={show ? 'text' : 'password'} name="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} disabled={busy} />
            <button type="button" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} className="absolute right-1 top-1 rounded-lg p-2.5 text-muted hover:text-ink">{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          </span></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} disabled={busy} className="size-4 accent-brand" />
          <span>Stay signed in on this device</span></label>
        <Button type="submit" variant="primary" className="w-full" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
      </form>
      <p className="mt-4 text-center text-sm"><Link href="/forgot-password" className="text-brand hover:underline">Forgot your password?</Link></p>
    </AuthCard> : devOpen === false && <AuthCard>
      <div className="text-center">
        <span className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-warm-soft text-warm"><ShieldAlert size={22} /></span>
        <p className="font-semibold">Sign-in is not set up yet</p>
        <p className="mt-1 text-sm text-muted">An admin needs to connect this CRM to its Supabase project (<code className="rounded bg-slate-100 px-1">NEXT_PUBLIC_SUPABASE_URL</code> and <code className="rounded bg-slate-100 px-1">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>).</p>
      </div>
    </AuthCard>}

    {devOpen && <AuthCard>
      <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Sign in as a sample person</h2><SampleBadge label="Development only" title="This picker only exists while developing, and only lists made-up people" /></div>
      {devError && <div className="mb-3"><ErrorNote message={devError} /></div>}
      {!people ? <div className="space-y-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
        : people.length === 0 ? <p className="py-6 text-center text-sm text-muted">No sample people yet. Run <code className="rounded bg-slate-100 px-1">npm run db:seed</code>.</p>
        : <ul className="space-y-2">{people.map((p) => <li key={p.id}>
            <button onClick={() => pick(p)} disabled={devBusy !== null} className="flex w-full items-center gap-3 rounded-xl border border-line p-3 text-left transition hover:border-brand/40 hover:bg-brand-soft/50 disabled:opacity-60">
              <Avatar name={p.name} /><span className="flex-1 leading-tight"><span className="block text-sm font-medium">{p.name}</span><span className="text-xs text-muted">{ROLE[p.role]} · {p.business}</span></span>
              {devBusy === p.id && <span className="text-xs text-muted">Signing in…</span>}
            </button></li>)}</ul>}
    </AuthCard>}
  </AuthFrame>;
}
