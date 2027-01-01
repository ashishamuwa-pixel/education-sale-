'use client';
import { useEffect, useState } from 'react';
import { Bookmark, Check, Trash2, X } from 'lucide-react';
import { addView, isView, parseViews, removeView, viewsKey, type Chip, type SavedView, VIEW_NAME_MAX } from '@/lib/views';
import { Popover } from './popover';
import { useMe } from './shell';
import { Button, cx } from './ui';

/** The look of every filter box and dropdown, so the filter bars on all screens match. */
export const FILTER_SELECT = 'h-9 min-w-[calc(50%-0.25rem)] flex-1 rounded-lg border border-line-2/70 bg-card px-2.5 text-sm text-ink shadow-sm sm:min-w-0 sm:flex-none';
export const FILTER_SEARCH = 'h-9 w-full rounded-lg border border-line-2/70 bg-card pl-9 pr-3 text-sm shadow-sm';

/** One chip for every filter that is on, each removable, and a way to clear them all. Shows nothing when no filter is on. */
export function FilterChips({ chips, onRemove, onClear }: { chips: Chip[]; onRemove: (key: string) => void; onClear: () => void }) {
  if (chips.length === 0) return null;
  return <div className="flex flex-wrap items-center gap-2 border-b border-line bg-sunken/40 px-3 py-2">
    <span className="text-xs text-muted">Filters:</span>
    <ul className="contents" aria-label="Active filters">{chips.map((c) => <li key={c.key} className="inline-flex items-center gap-1 rounded-full border border-line-2/70 bg-card py-0.5 pl-2.5 pr-1 text-xs text-ink-2">
      {c.label}
      <button type="button" onClick={() => onRemove(c.key)} aria-label={`Remove filter ${c.label}`} className="flex size-5 items-center justify-center rounded-full text-muted hover:bg-sunken hover:text-ink"><X size={12} aria-hidden /></button>
    </li>)}</ul>
    <button type="button" onClick={onClear} className="ml-1 text-xs font-medium text-brand hover:underline">Clear filters</button>
  </div>;
}

/**
 * Saved views: a named set of filters, kept in this browser only (not shared, not in the database).
 * The search box is never saved. Applying a view sets its filters and clears the rest.
 */
export function SavedViews({ screen, keys, current, onApply }: {
  screen: string; keys: readonly string[]; current: Record<string, string | undefined>; onApply: (filters: Record<string, string>) => void;
}) {
  const me = useMe();
  const storage = viewsKey(screen, me.id);
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { try { setViews(parseViews(localStorage.getItem(storage), keys)); } catch { setViews([]); } }, [storage, keys]);
  const persist = (next: SavedView[]) => {
    try { localStorage.setItem(storage, JSON.stringify(next)); setViews(next); setError(null); return true; }
    catch { setError('This browser would not keep the view.'); return false; }
  };
  const save = () => {
    const r = addView(views, name, current, keys);
    if (r.error) { setError(r.error); return; }
    if (persist(r.views)) setName('');
  };
  const anyOn = keys.some((k) => current[k]);
  return <Popover label="Saved views" width="w-80" align="right" buttonClassName="h-9 gap-1.5 border border-line-2/70 bg-card px-3 text-sm font-medium text-ink! shadow-sm"
    button={<><Bookmark size={14} aria-hidden /><span>Views</span>{views.length > 0 && <span className="rounded-full bg-sunken px-1.5 text-xs tabular-nums text-muted">{views.length}</span>}</>}>
    {(close) => <div className="p-3">
      <p className="text-sm font-semibold">Saved views</p>
      <p className="mt-0.5 text-xs text-muted">Saved in this browser only, not shared with your team. The search box is not saved.</p>
      {views.length === 0 ? <p className="mt-3 rounded-lg bg-sunken px-3 py-2.5 text-sm text-muted">No saved views yet. Choose some filters, name them below and save.</p>
        : <ul className="mt-2 space-y-0.5" aria-label="Your saved views">{views.map((v) => { const on = isView(v, current, keys); return <li key={v.name} className="flex items-center gap-1">
          <button type="button" onClick={() => { onApply(v.filters); close(); }} aria-current={on ? 'true' : undefined}
            className={cx('flex min-w-0 flex-1 items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-sunken', on && 'bg-brand-soft text-brand')}>
            <span className="truncate">{v.name}</span>{on && <Check size={14} className="shrink-0" aria-label="Showing now" />}</button>
          <button type="button" onClick={() => persist(removeView(views, v.name))} aria-label={`Remove view ${v.name}`} className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-sunken hover:text-hot"><Trash2 size={14} aria-hidden /></button>
        </li>; })}</ul>}
      <form className="mt-3 border-t border-line pt-3" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label htmlFor={`view-name-${screen}`} className="text-xs font-medium text-muted">Save the filters now on screen as</label>
        <div className="mt-1.5 flex gap-2">
          <input id={`view-name-${screen}`} value={name} onChange={(e) => { setName(e.target.value); setError(null); }} maxLength={VIEW_NAME_MAX} placeholder="For example, Hot and mine"
            className="h-9 min-w-0 flex-1 rounded-lg border border-line-2/70 bg-card px-2.5 text-sm" autoComplete="off" />
          <Button type="submit" size="sm" className="h-9" disabled={!anyOn || !name.trim()}>Save</Button>
        </div>
        {!anyOn && <p className="mt-1.5 text-xs text-faint">Choose at least one filter first.</p>}
        {error && <p role="alert" className="mt-1.5 text-xs text-hot">{error}</p>}
      </form>
    </div>}
  </Popover>;
}
