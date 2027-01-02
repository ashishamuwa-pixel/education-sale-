'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ChevronDown, GraduationCap, KeyRound, LogOut, Menu, MoreHorizontal, Moon, PanelLeft, Search, ShieldAlert, Sun, X } from 'lucide-react';
import { crumbsFor } from '@/lib/ui-helpers';
import { api, ApiFailure, toSignIn } from '@/lib/api';
import { auth } from '@/lib/auth';
import { SESSION_KEY, getToken, store } from '@/lib/session';
import type { Me } from '@/lib/types';
import { Avatar, Button, Card, ErrorState, Kbd, SampleBadge, Skeleton, cx } from './ui';
import { AddLeadModal } from './lead-dialogs';
import { BookModal } from './session-dialogs';
import { NotificationCentre } from './notification-centre';
import { Popover } from './popover';
import { QuickActionMenu, type QuickAction } from './quick-actions';
import { ChangePasswordDialog } from './change-password-dialog';
import { NAV } from './nav';
import { SearchPalette } from './search-palette';
import { applyTheme, readTheme, type Theme } from '@/lib/theme';

const MeContext = createContext<Me | null>(null);
export const useMe = () => { const m = useContext(MeContext); if (!m) throw new Error('useMe outside the shell'); return m; };
const ReloadContext = createContext<() => void>(() => undefined);
/** Asks the shell to fetch "who am I" again, so the top bar shows a change made on a screen (for example demo speed). */
export const useReloadMe = () => useContext(ReloadContext);

const ROLE_LABEL = { admin: 'Admin', manager: 'Manager', counsellor: 'Counsellor' } as const;

/** The five tabs on a phone: the four most used screens, then "More" for the full menu. */
const TABS = ['/', '/leads', '/inbox', '/courses'];
const isActive = (path: string, href: string) => (href === '/' ? path === '/' : path === href || path.startsWith(href + '/'));

function Sidebar({ onNavigate, rail }: { onNavigate?: () => void; rail?: boolean }) {
  const path = usePathname();
  const me = useMe();
  const items = NAV.filter((n) => (!n.roles || n.roles.includes(me.role)));
  return <nav aria-label="Main" className="flex h-full flex-col text-side-ink">
    <div className={cx('flex h-14 shrink-0 items-center gap-2.5 border-b border-side-line', rail ? 'justify-center px-0' : 'px-4')}>
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-grad-a text-white shadow-sm"><GraduationCap size={18} /></span>
      {!rail && <div className="min-w-0 leading-tight"><p className="truncate text-sm font-semibold tracking-tight">JK Shah Classes</p><p className="text-[11px] text-side-muted">Admissions CRM</p></div>}
    </div>
    <div className={cx('flex-1 overflow-y-auto pb-4 pt-2', rail ? 'px-2' : 'px-2.5')}>
      {items.map(({ group, href, label, icon: Icon, built, children }, i) => {
        const first = items[i - 1]?.group !== group;
        const active = isActive(path, href);
        const open = !rail && !!children && active;
        return <div key={href} role="group" aria-label={group}>
          {first && (rail ? (i > 0 && <div className="mx-2 my-2 border-t border-side-line" />) : <p className={cx('eyebrow px-2.5 pb-1 !text-side-muted', i === 0 ? 'pt-2' : 'pt-4')}>{group}</p>)}
          <Link href={children ? children[0]!.href : href} onClick={onNavigate} aria-current={active && !children ? 'page' : undefined} aria-expanded={children && !rail ? open : undefined} aria-label={rail ? label : undefined} title={rail ? label : undefined}
            className={cx('group relative mb-px flex items-center gap-2.5 rounded-lg text-[13px] font-medium transition', rail ? 'h-9 justify-center px-0' : 'h-8 px-2.5',
              active ? 'bg-side-active text-side-ink' : 'text-side-muted hover:bg-side-hover hover:text-side-ink')}>
            {active && !rail && <span aria-hidden className="absolute -left-2.5 top-1.5 h-5 w-0.5 rounded-r bg-side-accent" />}
            <Icon size={16} aria-hidden className={cx('shrink-0', active ? 'text-side-accent' : 'text-side-muted group-hover:text-side-ink')} />
            {!rail && <><span className="flex-1 truncate">{label}</span>
            {!built && <span className="rounded-md bg-side-hover px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-side-muted">Soon</span>}
            {children && <ChevronDown size={14} aria-hidden className={cx('shrink-0 text-side-muted transition', open && 'rotate-180')} />}</>}
          </Link>
          {open && <ul className="mb-1 ml-[1.15rem] mt-px space-y-px border-l border-side-line pl-2.5" aria-label={label}>
            {children!.map((c) => { const on = path === c.href || path.startsWith(c.href + '/');
              return <li key={c.href}><Link href={c.href} onClick={onNavigate} aria-current={on ? 'page' : undefined}
                className={cx('flex h-7 items-center rounded-md px-2.5 text-[13px] transition', on ? 'bg-side-active font-semibold text-side-ink' : 'text-side-muted hover:bg-side-hover hover:text-side-ink')}>{c.label}</Link></li>; })}
          </ul>}
        </div>; })}
    </div>
  </nav>;
}

/** Wraps every signed-in page: checks the sign-in, loads who you are, and draws the sidebar, top bar and footer. */
export function Shell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notSetUp, setNotSetUp] = useState(false);
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const [searching, setSearching] = useState(false);
  const [quick, setQuick] = useState<QuickAction | null>(null);
  const [version, setVersion] = useState(0);   // bumped after a quick action so the screen underneath loads again
  const [rail, setRail] = useState(false);
  const [theme, setTheme] = useState<Theme>('dark');
  useEffect(() => setTheme(readTheme()), []);
  const toggleTheme = () => { const next: Theme = theme === 'dark' ? 'light' : 'dark'; applyTheme(next); setTheme(next); };
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearching(true); } };
    window.addEventListener('keydown', on); return () => window.removeEventListener('keydown', on);
  }, []);
  const [canChangePassword, setCanChangePassword] = useState(false);
  const path = usePathname();
  useEffect(() => setOpen(false), [path]);

  const load = useCallback(() => {
    if (!getToken()) { toSignIn(); return; }
    setError(null); setNotSetUp(false);
    setCanChangePassword(!!store.read()?.session.refreshToken);   // a development sign-in has no password to change
    api<Me>('/me').then(setMe).catch((e) => { if (e instanceof ApiFailure && e.code === 'NOT_SET_UP') setNotSetUp(true); else if (!(e instanceof ApiFailure && e.status === 401)) setError(e.message); });
  }, []);
  useEffect(load, [load]);
  // Signed out in another tab (a device-wide sign-in lives in localStorage, which every tab sees): follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => { if (e.key === SESSION_KEY && e.newValue === null && !store.read()) router.replace('/login'); };
    window.addEventListener('storage', onStorage); return () => window.removeEventListener('storage', onStorage);
  }, [router]);

  const reloadMe = useCallback(() => { api<Me>('/me').then(setMe).catch(() => undefined); }, []);
  const signOut = async () => { await auth.signOut(); router.replace('/login'); };

  if (notSetUp) return <div className="mx-auto mt-24 max-w-md p-4 text-center">
    <span className="mx-auto mb-3 flex size-11 items-center justify-center rounded-xl bg-warm-soft text-warm"><ShieldAlert size={22} /></span>
    <h1 className="text-lg font-semibold">This account is not set up for the CRM</h1>
    <p className="mt-1 text-sm text-muted">You signed in correctly, but there is no access here for this account, or it has been switched off. Ask an admin to add you or switch you back on.</p>
    <div className="mt-4"><Button variant="primary" onClick={signOut}>Sign out</Button></div></div>;
  if (error) return <div className="mx-auto mt-24 max-w-md p-4"><Card><ErrorState title="The app could not load" message={error} onRetry={load}><Button variant="ghost" onClick={signOut}>Sign out</Button></ErrorState></Card></div>;
  // While "who am I" loads: the frame of the real page (sidebar, top bar, a few blocks), so nothing jumps when it arrives.
  if (!me) return <div className="flex min-h-screen" role="status" aria-label="Loading">
    <div className="hidden w-16 shrink-0 border-r border-side-line bg-side md:block xl:w-60"><div className="space-y-3 p-4">{Array.from({ length: 9 }, (_, i) => <div key={i} className="h-8 w-full animate-pulse rounded-lg bg-side-hover" />)}</div></div>
    <div className="flex-1"><div className="h-14 border-b border-line bg-card" /><div className="space-y-4 p-4 sm:p-6"><Skeleton className="h-8 w-48" /><div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div><Skeleton className="h-64 w-full" /></div></div>
  </div>;

  const crumbs = crumbsFor(path, NAV);
  const iconBtn = 'inline-flex size-9 items-center justify-center rounded-lg text-muted transition hover:bg-sunken hover:text-ink max-md:size-11';
  const menuItem = 'flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-sm text-ink-2 hover:bg-sunken hover:text-ink';

  return <MeContext.Provider value={me}><ReloadContext.Provider value={reloadMe}>
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2">Skip to content</a>
      {/* Tablet: icon rail. Wide screens: the full sidebar, which can be collapsed to the rail. */}
      <aside className={cx('sticky top-0 hidden h-screen shrink-0 border-r border-side-line bg-side md:block', rail ? 'w-16' : 'w-16 xl:w-60')}>
        <div className={cx('h-full', !rail && 'xl:hidden')}><Sidebar rail /></div>
        {!rail && <div className="hidden h-full xl:block"><Sidebar /></div>}
      </aside>
      {open && <div className="fixed inset-0 z-40 md:hidden" role="presentation">
        <div className="absolute inset-0 bg-[var(--overlay)]" onClick={() => setOpen(false)} />
        <aside className="absolute inset-y-0 left-0 w-72 bg-side shadow-pop"><button onClick={() => setOpen(false)} aria-label="Close menu" className="absolute right-3 top-3 rounded-lg p-2 text-side-muted hover:bg-side-hover"><X size={20} /></button><Sidebar onNavigate={() => setOpen(false)} /></aside>
      </div>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-1.5 border-b border-line bg-card/85 px-3 backdrop-blur-md sm:gap-2 sm:px-6">
          <button onClick={() => setOpen(true)} aria-label="Open menu" className={cx(iconBtn, 'md:hidden')}><Menu size={20} /></button>
          <button onClick={() => setRail(!rail)} aria-label={rail ? 'Expand sidebar' : 'Collapse sidebar'} aria-pressed={rail} className={cx(iconBtn, 'max-xl:hidden')}><PanelLeft size={18} /></button>
          <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
            <ol className="flex items-center gap-1.5 truncate text-sm">
              {crumbs.map((c, i) => <li key={c} className="flex min-w-0 items-center gap-1.5">
                {i > 0 && <span aria-hidden className="text-line-2 max-sm:hidden">/</span>}
                <span className={cx('truncate', i === crumbs.length - 1 ? 'font-semibold text-ink' : 'text-muted max-sm:hidden')} aria-current={i === crumbs.length - 1 ? 'page' : undefined}>{c}</span></li>)}
            </ol>
          </nav>
          {(me.business.isSample || me.isSample) && <span className="hidden lg:inline"><SampleBadge label="Sample business" title="This business and its people are made-up sample data" /></span>}
          {me.business.demoSpeed && <span className="hidden rounded-full bg-violet-soft px-2.5 py-1 text-xs font-medium text-violet lg:inline" title="A whole follow-up cycle takes about a minute">Demo speed</span>}
          <button onClick={() => setSearching(true)} aria-label="Search" className="flex h-9 items-center gap-2 rounded-lg border border-line-2/70 bg-card px-3 text-[13px] text-muted shadow-sm transition hover:text-ink max-md:size-11 max-md:justify-center max-md:px-0 md:w-56 lg:w-64">
            <Search size={16} aria-hidden /><span className="flex-1 text-left max-md:hidden">Search or jump to…</span><span className="max-lg:hidden"><Kbd>Ctrl K</Kbd></span></button>
          <QuickActionMenu onPick={setQuick} />
          <NotificationCentre />
          <button onClick={toggleTheme} aria-label={theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'} title={theme === 'dark' ? 'Light theme' : 'Dark theme'} className={cx(iconBtn, 'max-md:hidden')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button>
          <Popover label="Account menu" width="w-64" buttonClassName="ml-1 rounded-full max-md:size-11" button={<Avatar name={me.name} size={32} />}>
            {(close) => <div>
              <div className="flex items-center gap-3 border-b border-line px-4 py-3"><Avatar name={me.name} size={36} />
                <div className="min-w-0 leading-tight"><p className="truncate text-sm font-semibold">{me.name}</p><p className="text-xs text-muted">{ROLE_LABEL[me.role]} · {me.business.name}</p></div></div>
              <div className="p-1.5">
                <button type="button" className={cx(menuItem, 'md:hidden')} onClick={() => { close(); toggleTheme(); }}>{theme === 'dark' ? <Sun size={16} aria-hidden /> : <Moon size={16} aria-hidden />}{theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme'}</button>
                {canChangePassword && <button type="button" className={menuItem} onClick={() => { close(); setChanging(true); }}><KeyRound size={16} aria-hidden />Change password</button>}
                <button type="button" className={menuItem} onClick={signOut}><LogOut size={16} aria-hidden />Sign out</button>
              </div>
            </div>}
          </Popover>
        </header>
        <main id="main" tabIndex={-1} className="flex-1 overflow-x-clip px-4 py-6 pb-24 outline-none sm:px-6 md:pb-8"><div key={path + ':' + version} className="enter mx-auto w-full max-w-[1600px]">{children}</div></main>
        <footer className="px-4 pb-24 pt-2 text-center text-xs text-faint sm:px-8 md:pb-6">{me.business.footerText}</footer>
      </div>
      {/* On a phone: the four most used screens, and More for everything else. */}
      <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden">
        {TABS.map((href) => NAV.find((n) => n.href === href)!).map(({ href, label, icon: Icon }) =>
          <Link key={href} href={href} aria-current={isActive(path, href) ? 'page' : undefined} className={cx('flex h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium', isActive(path, href) ? 'text-brand' : 'text-muted')}><Icon size={20} aria-hidden />{label}</Link>)}
        <button onClick={() => setOpen(true)} className="flex h-14 flex-col items-center justify-center gap-1 text-[11px] font-medium text-muted"><MoreHorizontal size={20} aria-hidden />More</button>
      </nav>
      {searching && <SearchPalette onClose={() => setSearching(false)} onAction={setQuick} theme={theme} onToggleTheme={toggleTheme} onSignOut={signOut} />}
      {changing && <ChangePasswordDialog onClose={() => setChanging(false)} />}
      {quick === 'add-lead' && <AddLeadModal onClose={() => setQuick(null)} onCreated={(id) => { setQuick(null); setVersion((v) => v + 1); router.push(`/leads/${id}`); }} />}
      {quick === 'book-session' && <BookModal onClose={() => setQuick(null)} onDone={() => { setQuick(null); setVersion((v) => v + 1); router.push('/counselling'); }} />}
    </div>
  </ReloadContext.Provider></MeContext.Provider>;
}
