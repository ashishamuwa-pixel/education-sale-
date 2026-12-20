'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { GraduationCap, ShieldAlert } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { getToken, setToken } from '@/lib/session';
import { Avatar, Card, ErrorNote, SampleBadge, Skeleton } from '@/components/ui';

interface Person { id: string; name: string; role: string; business: string }
const ROLE = { admin: 'Admin', manager: 'Manager', counsellor: 'Counsellor' } as Record<string, string>;

export default function LoginPage() {
  const router = useRouter();
  const [people, setPeople] = useState<Person[] | null>(null);
  const [closed, setClosed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (getToken()) { router.replace('/leads'); return; }
    api<Person[]>('/dev/people').then(setPeople).catch((e: ApiFailure) => (e.status === 404 ? setClosed(true) : setError(e.message)));
  }, [router]);

  const pick = async (p: Person) => {
    setBusy(p.id); setError(null);
    try { const { token } = await api<{ token: string }>('/dev/token', { method: 'POST', body: { userId: p.id } }); setToken(token); router.replace('/leads'); }
    catch (e) { setError((e as Error).message); setBusy(null); }
  };

  return <div className="flex min-h-screen items-center justify-center p-4">
    <div className="w-full max-w-md">
      <div className="mb-6 flex flex-col items-center text-center">
        <span className="mb-3 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-brand to-violet text-white shadow-md"><GraduationCap size={30} /></span>
        <h1 className="text-2xl font-semibold">JK Shah Classes</h1><p className="text-sm text-muted">Admissions CRM</p>
      </div>
      <Card className="p-6">
        {closed ? <div className="text-center">
          <span className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-warm-soft text-warm"><ShieldAlert size={22} /></span>
          <p className="font-semibold">Sign-in is not set up yet</p>
          <p className="mt-1 text-sm text-muted">Real sign-in arrives when the CRM is connected to its Supabase project. For development, set <code className="rounded bg-slate-100 px-1">DEV_LOGIN=1</code> on the API to pick a sample person.</p>
        </div> : <>
          <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">Sign in as a sample person</h2><SampleBadge label="Development only" title="This picker only exists while developing, and only lists made-up people" /></div>
          {error && <div className="mb-3"><ErrorNote message={error} /></div>}
          {!people && !error ? <div className="space-y-2"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>
            : people?.length === 0 ? <p className="py-6 text-center text-sm text-muted">No sample people yet. Run <code className="rounded bg-slate-100 px-1">npm run db:seed</code>.</p>
            : <ul className="space-y-2">{people?.map((p) => <li key={p.id}>
                <button onClick={() => pick(p)} disabled={busy !== null} className="flex w-full items-center gap-3 rounded-xl border border-line p-3 text-left transition hover:border-brand/40 hover:bg-brand-soft/50 disabled:opacity-60">
                  <Avatar name={p.name} /><span className="flex-1 leading-tight"><span className="block text-sm font-medium">{p.name}</span><span className="text-xs text-muted">{ROLE[p.role]} · {p.business}</span></span>
                  {busy === p.id && <span className="text-xs text-muted">Signing in…</span>}
                </button></li>)}</ul>}
        </>}
      </Card>
    </div>
  </div>;
}
