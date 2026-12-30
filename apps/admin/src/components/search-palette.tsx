'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Search, Users } from 'lucide-react';
import { NAV } from './nav';
import { useMe } from './shell';
import { cx } from './ui';

/** Ctrl+K (Cmd+K on a Mac): jump to a screen, or search the leads for what was typed. */
export function SearchPalette({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const me = useMe();
  const [q, setQ] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    input.current?.focus();
    return () => prev?.focus?.();
  }, []);

  const t = q.trim();
  const pages = NAV.filter((n) => !n.roles || n.roles.includes(me.role)).filter((n) => n.label.toLowerCase().includes(t.toLowerCase())).slice(0, t ? 5 : 12);
  const results: { key: string; label: string; hint?: string; icon: typeof Search; go: string }[] = [
    ...(t ? [{ key: 'leads', label: `Search leads for “${t}”`, hint: 'Leads', icon: Users, go: `/leads?q=${encodeURIComponent(t.slice(0, 80))}` }] : []),
    ...pages.map((n) => ({ key: n.href, label: n.label, hint: n.group, icon: n.icon, go: n.href })),
  ];
  const pick = (i: number) => { const r = results[i]; if (!r) return; closeRef.current(); router.push(r.go); };

  return <div className="fixed inset-0 z-50 flex items-start justify-center p-3 pt-[12vh]" role="presentation">
    <div className="absolute inset-0 bg-black/50" onClick={onClose} />
    <div role="dialog" aria-modal="true" aria-label="Search" className="relative w-full max-w-lg rounded-2xl border border-line bg-card shadow-xl"
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
        if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(a + 1, results.length - 1)); }
        if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(a - 1, 0)); }
        if (e.key === 'Enter') { e.preventDefault(); pick(at); }
      }}>
      <div className="flex items-center gap-3 border-b border-line px-4">
        <Search size={18} className="text-muted" aria-hidden />
        <input ref={input} value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} maxLength={80} placeholder="Search a screen, or type a lead’s name or number"
          aria-label="Search screens and leads" className="h-12 flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-faint" />
        <kbd className="rounded-md bg-sunken px-1.5 py-0.5 text-[11px] text-muted">Esc</kbd>
      </div>
      <ul className="max-h-80 overflow-y-auto p-2" role="listbox" aria-label="Results">
        {results.map((r, i) => <li key={r.key} role="option" aria-selected={i === at}>
          <button type="button" onMouseEnter={() => setAt(i)} onClick={() => pick(i)}
            className={cx('flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm', i === at ? 'bg-sunken text-ink' : 'text-ink-2')}>
            <r.icon size={16} className="text-muted" aria-hidden /><span className="flex-1 truncate">{r.label}</span>{r.hint && <span className="text-xs text-faint">{r.hint}</span>}
          </button></li>)}
        {!results.length && <li className="px-3 py-6 text-center text-sm text-muted">Nothing found</li>}
      </ul>
    </div>
  </div>;
}
