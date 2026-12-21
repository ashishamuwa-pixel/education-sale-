'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { GraduationCap, LogOut, Menu, X } from 'lucide-react';
import { api } from '@/lib/api';
import { clearToken, getToken } from '@/lib/session';
import type { Me } from '@/lib/types';
import { Avatar, Button, ErrorNote, SampleBadge, Skeleton, cx } from './ui';
import { NAV } from './nav';

const MeContext = createContext<Me | null>(null);
export const useMe = () => { const m = useContext(MeContext); if (!m) throw new Error('useMe outside the shell'); return m; };
const ReloadContext = createContext<() => void>(() => undefined);
/** Asks the shell to fetch "who am I" again, so the top bar shows a change made on a screen (for example demo speed). */
export const useReloadMe = () => useContext(ReloadContext);

const ROLE_LABEL = { admin: 'Admin', manager: 'Manager', counsellor: 'Counsellor' } as const;

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const path = usePathname();
  const me = useMe();
  const active = (href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));
  return <nav aria-label="Main" className="flex h-full flex-col">
    <div className="flex items-center gap-3 px-5 py-5">
      <span className="flex size-10 items-center justify-center rounded-xl bg-gradient-to-br from-brand to-violet text-white shadow-sm"><GraduationCap size={22} /></span>
      <div className="leading-tight"><p className="text-[15px] font-semibold">JK Shah Classes</p><p className="text-xs text-muted">Admissions CRM</p></div>
    </div>
    <ul className="flex-1 space-y-1 overflow-y-auto px-3 pb-4">
      {NAV.filter((n) => !n.demoOnly || me.demoAvailable).map(({ href, label, icon: Icon, built }) => (
        <li key={href}>
          <Link href={href} onClick={onNavigate} aria-current={active(href) ? 'page' : undefined}
            className={cx('flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition',
              active(href) ? 'bg-brand-soft text-brand' : 'text-muted hover:bg-brand-soft/50 hover:text-ink')}>
            <Icon size={18} aria-hidden /><span className="flex-1">{label}</span>
            {!built && <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-faint">Soon</span>}
          </Link>
        </li>))}
    </ul>
  </nav>;
}

/** Wraps every signed-in page: checks the sign-in, loads who you are, and draws the sidebar, top bar and footer. */
export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);

  const load = useCallback(() => {
    if (!getToken()) { router.replace('/login'); return; }
    setError(null);
    api<Me>('/me').then(setMe).catch((e) => setError(e.message));
  }, [router]);
  useEffect(load, [load]);

  const reloadMe = useCallback(() => { api<Me>('/me').then(setMe).catch(() => undefined); }, []);
  const signOut = () => { clearToken(); router.replace('/login'); };

  if (error) return <div className="mx-auto mt-24 max-w-md p-4"><ErrorNote message={error} onRetry={load} /><div className="mt-3 text-center"><Button variant="ghost" onClick={signOut}>Sign out</Button></div></div>;
  if (!me) return <div className="flex min-h-screen"><div className="hidden w-64 border-r border-line bg-white lg:block" /><div className="flex-1 p-8"><Skeleton className="h-8 w-48" /><Skeleton className="mt-6 h-64 w-full" /></div></div>;

  return <MeContext.Provider value={me}><ReloadContext.Provider value={reloadMe}>
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 border-r border-line bg-white lg:block"><Sidebar /></aside>
      {open && <div className="fixed inset-0 z-40 lg:hidden" role="presentation">
        <div className="absolute inset-0 bg-ink/40" onClick={() => setOpen(false)} />
        <aside className="absolute inset-y-0 left-0 w-72 bg-white shadow-xl"><button onClick={() => setOpen(false)} aria-label="Close menu" className="absolute right-3 top-4 rounded-lg p-1 text-muted"><X size={20} /></button><Sidebar onNavigate={() => setOpen(false)} /></aside>
      </div>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-line bg-white/90 px-4 backdrop-blur sm:px-8">
          <button onClick={() => setOpen(true)} aria-label="Open menu" className="rounded-lg p-2 text-muted hover:bg-brand-soft lg:hidden"><Menu size={20} /></button>
          <div className="flex-1" />
          {(me.business.isSample || me.isSample) && <SampleBadge label="Sample business" title="This business and its people are made-up sample data" />}
          {me.business.demoSpeed && <span className="rounded-full bg-violet-soft px-2.5 py-1 text-xs font-medium text-violet" title="A whole follow-up cycle takes about a minute">Demo speed</span>}
          <div className="flex items-center gap-3 border-l border-line pl-4">
            <Avatar name={me.name} size={34} />
            <div className="hidden leading-tight sm:block"><p className="text-sm font-medium">{me.name}</p><p className="text-xs text-muted">{ROLE_LABEL[me.role]}</p></div>
            <button onClick={signOut} aria-label="Sign out" title="Sign out" className="rounded-lg p-2 text-muted hover:bg-brand-soft hover:text-ink"><LogOut size={18} /></button>
          </div>
        </header>
        <main className="flex-1 px-4 py-6 sm:px-8">{children}</main>
        <footer className="px-4 pb-6 pt-2 text-center text-xs text-faint sm:px-8">{me.business.footerText}</footer>
      </div>
    </div>
  </ReloadContext.Provider></MeContext.Provider>;
}
