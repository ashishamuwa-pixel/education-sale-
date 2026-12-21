'use client';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import { auth, AuthError } from '@/lib/auth';
import { AuthCard, AuthFrame, FIELD, LABEL } from '@/components/auth-frame';
import { Button, ErrorNote } from '@/components/ui';

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState(''); const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null); const [sent, setSent] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await auth.requestReset(email, `${window.location.origin}/reset-password`); setSent(true); }
    catch (err) { setError(err instanceof AuthError ? err.message : 'Something went wrong. Try again in a moment.'); }
    finally { setBusy(false); }
  };
  return <AuthFrame><AuthCard>
    <h2 className="mb-1 font-semibold">Forgot your password?</h2>
    {!auth.configured() ? <p className="mt-2 text-sm text-muted">Password sign-in is not set up on this server.</p>
      : sent ? <div role="status" className="mt-2 space-y-2 text-sm">
          <p>If that email has an account, a link to choose a new password is on its way. It can take a few minutes, and the link works once.</p>
          <p className="text-muted">Nothing arrived? Check your spam folder, or ask an admin.</p>
        </div>
      : <form onSubmit={submit} className="mt-3 space-y-4" noValidate>
          <p className="text-sm text-muted">Enter your email and we will send you a link to choose a new one.</p>
          {error && <ErrorNote message={error} />}
          <label className="block"><span className={LABEL}>Email</span>
            <input className={FIELD} type="email" autoComplete="username" inputMode="email" autoCapitalize="none" spellCheck={false} value={email} onChange={(e) => setEmail(e.target.value)} disabled={busy} autoFocus /></label>
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !email.trim()}>{busy ? 'Sending…' : 'Send the link'}</Button>
        </form>}
    <p className="mt-4 text-center text-sm"><Link href="/login" className="text-brand hover:underline">Back to sign in</Link></p>
  </AuthCard></AuthFrame>;
}
