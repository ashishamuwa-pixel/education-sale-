'use client';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { cx } from './ui';

/** A small menu or panel that opens under its button. Closes on Escape, on a click outside and when focus leaves; gives focus back to the button. On a phone it spans the width under the top bar. */
export function Popover({ label, button, children, width = 'w-80', align = 'right', buttonClassName, onOpenChange }: {
  label: string; button: ReactNode; children: (close: () => void) => ReactNode; width?: string; align?: 'left' | 'right'; buttonClassName?: string; onOpenChange?: (open: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const set = useCallback((v: boolean) => { setOpen(v); onOpenChange?.(v); }, [onOpenChange]);
  const close = useCallback(() => { set(false); trigger.current?.focus(); }, [set]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent | TouchEvent) => { if (root.current && !root.current.contains(e.target as Node)) set(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    document.addEventListener('mousedown', down); document.addEventListener('touchstart', down); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('touchstart', down); document.removeEventListener('keydown', key); };
  }, [open, close, set]);
  return <div ref={root} className="relative">
    <button ref={trigger} type="button" aria-label={label} title={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => set(!open)}
      className={cx('relative inline-flex items-center justify-center rounded-lg text-muted transition hover:bg-sunken hover:text-ink aria-expanded:bg-sunken aria-expanded:text-ink', buttonClassName ?? 'size-9 max-md:size-11')}>{button}</button>
    {open && <div id={id} role="dialog" aria-label={label}
      className={cx('z-40 overflow-hidden rounded-xl border border-line bg-card shadow-pop enter',
        'max-md:fixed max-md:inset-x-3 max-md:top-16 max-md:w-auto', 'md:absolute md:mt-2', align === 'right' ? 'md:right-0' : 'md:left-0', width)}>
      {children(close)}
    </div>}
  </div>;
}
