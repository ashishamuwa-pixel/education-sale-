'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { LogOut, Moon, Search, Sun, Users, type LucideIcon } from 'lucide-react';
import { STAGES } from '@crm/shared/stages';
import { api } from '@/lib/api';
import type { LeadList } from '@/lib/types';
import type { Theme } from '@/lib/theme';
import { NAV } from './nav';
import { QUICK_ACTIONS, type QuickAction } from './quick-actions';
import { useMe } from './shell';
import { Avatar, Kbd, cx } from './ui';

type Item = { key: string; label: string; hint?: string; icon?: LucideIcon; lead?: string; run: () => void };
type Group = { title: string; items: Item[] };

/** Ctrl+K (Cmd+K on a Mac): run a quick action, jump to a screen, or find a lead by name or number. Lead results come from the same search the Leads screen uses. */
export function SearchPalette({ onClose, onAction, theme, onToggleTheme, onSignOut }: {
  onClose: () => void; onAction: (a: QuickAction) => void; theme: Theme; onToggleTheme: () => void; onSignOut: () => void;
}) {
  const router = useRouter();
  const me = useMe();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const [leads, setLeads] = useState<{ id: string; name: string; stage: string; course: string | null }[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => prev?.focus?.();
  }, []);

  const t = q.trim();
  // Live lead results, after a short pause in typing.
  useEffect(() => {
    if (t.length < 2) { setLeads(null); return; }
    let live = true;
    const timer = setTimeout(() => {
      api<LeadList>('/leads?pageSize=5&q=' + encodeURIComponent(t.slice(0, 80)))
        .then((d) => { if (live) setLeads(d.items.map((l) => ({ id: l.id, name: l.name, stage: l.stage, course: l.courseName }))); })
        .catch(() => { if (live) setLeads([]); });
    }, 250);
    return () => { live = false; clearTimeout(timer); };
  }, [t]);

  const go = (path: string) => { closeRef.current(); router.push(path); };
  const groups = useMemo<Group[]>(() => {
    const has = (s: string) => s.toLowerCase().includes(t.toLowerCase());
    const actions: Item[] = [
      ...QUICK_ACTIONS.filter((a) => has(a.label)).map((a) => ({ key: a.id, label: a.label, hint: a.hint, icon: a.icon, run: () => { closeRef.current(); onAction(a.id); } })),
      ...(has('theme') || has(theme === 'dark' ? 'light' : 'dark') ? [{ key: 'theme', label: theme === 'dark' ? 'Switch to the light theme' : 'Switch to the dark theme', icon: theme === 'dark' ? Sun : Moon, run: () => { closeRef.current(); onToggleTheme(); } }] : []),
      ...(has('sign out') ? [{ key: 'signout', label: 'Sign out', icon: LogOut, run: () => { closeRef.current(); onSignOut(); } }] : []),
    ];
    const pages: Item[] = NAV.filter((n) => !n.roles || n.roles.includes(me.role))
      .flatMap((n) => [{ key: n.href, label: n.label, hint: n.group, icon: n.icon, href: n.children?.[0]?.href ?? n.href }, ...(n.children ?? []).map((c) => ({ key: c.href, label: `${n.label}, ${c.label}`, hint: n.group, icon: n.icon, href: c.href }))])
      .filter((p) => has(p.label)).slice(0, t ? 6 : 20).map((p) => ({ key: p.key, label: p.label, hint: p.hint, icon: p.icon, run: () => go(p.href) }));
    const found: Item[] = t ? [
      ...(leads ?? []).map((l) => ({ key: 'lead-' + l.id, label: l.name, hint: [STAGES.find((s) => s.id === l.stage)?.label, l.course].filter(Boolean).join(' · '), lead: l.name, run: () => go(`/leads/${l.id}`) })),
      { key: 'leads', label: `Search all leads for “${t}”`, hint: 'Leads', icon: Users, run: () => go(`/leads?q=${encodeURIComponent(t.slice(0, 80))}`) },
    ] : [];
    // Commands whose name matches come first, so Enter does what the words say ("book" runs Book a session). Lead results follow.
    return [
      ...(actions.length ? [{ title: 'Quick actions', items: actions }] : []),
      ...(pages.length ? [{ title: 'Go to', items: pages }] : []),
      ...(found.length ? [{ title: 'Leads', items: found }] : []),
    ];
  // go and onAction are stable enough: they only close and navigate.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [t, leads, theme, me.role]);
  const flat = groups.flatMap((g) => g.items);
  const active = Math.min(at, Math.max(0, flat.length - 1));
  const pick = (i: number) => flat[i]?.run();

  let n = -1;
  return <div className="fixed inset-0 z-50 flex items-start justify-center p-3 pt-[12vh]" role="presentation">
    <div className="absolute inset-0 bg-[var(--overlay)] backdrop-blur-[2px]" onClick={onClose} />
    <div role="dialog" aria-modal="true" aria-label="Search" className="relative w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-card shadow-pop"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(active + 1, flat.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(active - 1, 0)); }
        if (e.key === 'Enter') { e.preventDefault(); pick(active); }
      }}>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={18} className="text-muted" aria-hidden />
        <input ref={input} data-bare value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} maxLength={80} placeholder="Search a screen, run an action, or type a lead’s name or number"
          aria-label="Search screens and leads" className="h-12 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-faint" />
        <Kbd>Esc</Kbd>
      </div>
      <div className="max-h-[min(24rem,60vh)] overflow-y-auto p-2" role="listbox" aria-label="Results">
        {groups.map((g) => <div key={g.title} role="group" aria-label={g.title} className="mb-1">
          <p className="eyebrow px-3 pb-1 pt-2">{g.title}</p>
          {g.items.map((r) => { const i = ++n; return <button key={r.key} type="button" role="option" aria-selected={i === active} onMouseMove={() => setAt(i)} onClick={() => pick(i)}
            className={cx('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm', i === active ? 'bg-sunken text-ink' : 'text-ink-2')}>
            {r.lead ? <Avatar name={r.lead} size={24} /> : r.icon && <r.icon size={16} className="shrink-0 text-muted" aria-hidden />}
            <span className="flex-1 truncate">{r.label}</span>{r.hint && <span className="max-w-[45%] truncate text-xs text-faint">{r.hint}</span>}
          </button>; })}
        </div>)}
        {!groups.length && <p className="px-3 py-8 text-center text-sm text-muted">Nothing found</p>}
      </div>
      <div className="flex items-center gap-4 border-t border-line bg-sunken/60 px-4 py-2 text-xs text-muted max-sm:hidden">
        <span className="flex items-center gap-1.5"><Kbd>↑</Kbd><Kbd>↓</Kbd> to move</span><span className="flex items-center gap-1.5"><Kbd>Enter</Kbd> to open</span>
      </div>
    </div>
  </div>;
}
