'use client';
import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, X } from 'lucide-react';
import { STAGES, type StageId, type Temperature } from '@crm/shared/stages';
import { initials } from '@/lib/format';
import { avatarTone } from '@/lib/ui-helpers';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Card({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLDivElement>) {
  return <div {...rest} className={cx('rounded-2xl border border-line bg-card shadow-card', className)}>{children}</div>;
}

const STAGE_STYLE: Record<StageId, string> = {
  new_lead: 'bg-sunken text-ink-2', ai_calling: 'bg-violet-soft text-violet', qualified: 'bg-brand-soft text-brand',
  counselling_booked: 'bg-cool-soft text-cool', admitted: 'bg-good-soft text-good', lost: 'bg-hot-soft text-hot', nurture: 'bg-warm-soft text-warm',
};
export function StageChip({ stage }: { stage: StageId }) {
  return <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium', STAGE_STYLE[stage])}>
    <span className="size-1.5 rounded-full bg-current opacity-70" aria-hidden />{STAGES.find((s) => s.id === stage)?.label ?? stage}</span>;
}
const TEMP_STYLE: Record<Temperature, string> = { hot: 'bg-hot-soft text-hot', warm: 'bg-warm-soft text-warm', cool: 'bg-cool-soft text-cool' };
export function TempChip({ temperature }: { temperature: Temperature | null }) {
  if (!temperature) return <span className="whitespace-nowrap text-xs text-faint">Not scored</span>;
  return <span className={cx('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-xs font-medium capitalize', TEMP_STYLE[temperature])}>
    <span className="size-1.5 rounded-full bg-current" aria-hidden />{temperature}</span>;
}

/** Made-up data is always labelled: "Sample" for seeded rows, "Simulated" for what the mock engine produced. */
export function SampleBadge({ label = 'Sample data', title }: { label?: string; title?: string }) {
  return <span title={title ?? 'This is made-up data, not a real person or event'} className="inline-flex items-center whitespace-nowrap rounded-md border border-dashed border-faint/70 bg-card px-1.5 py-0.5 text-[11px] font-medium uppercase tracking-wide text-muted">{label}</span>;
}
export const SimulatedBadge = () => <SampleBadge label="Simulated" title="Produced by the simulated engine. Nothing was really sent or called." />;

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  return <span aria-hidden style={{ width: size, height: size, fontSize: Math.max(10, size * 0.38) }}
    className={cx('inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold ring-1 ring-inset ring-line', avatarTone(name))}>{initials(name)}</span>;
}

type BtnProps = { variant?: 'primary' | 'secondary' | 'danger' | 'ghost'; size?: 'sm' | 'md' } & React.ButtonHTMLAttributes<HTMLButtonElement>;
export function Button({ variant = 'secondary', size = 'md', className, ...p }: BtnProps) {
  const v = {
    primary: 'bg-grad-a text-white shadow-sm hover:brightness-110',
    secondary: 'border border-line-2/70 bg-card text-ink shadow-sm hover:bg-sunken',
    danger: 'bg-hot text-on-brand shadow-sm hover:brightness-110',
    ghost: 'text-muted hover:bg-sunken hover:text-ink',
  }[variant];
  return <button {...p} className={cx('inline-flex items-center justify-center gap-2 rounded-lg font-medium transition active:translate-y-px disabled:cursor-not-allowed disabled:opacity-50', size === 'sm' ? 'h-8 px-3 text-[13px]' : 'h-9 px-4 text-sm', v, className)} />;
}

export const Skeleton = ({ className }: { className?: string }) => <div className={cx('skeleton', className)} aria-hidden />;

export function EmptyState({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="flex flex-col items-center px-6 py-14 text-center">
    {icon && <div className="mb-3 flex size-11 items-center justify-center rounded-xl border border-line bg-sunken text-muted">{icon}</div>}
    <p className="text-[15px] font-semibold tracking-tight">{title}</p>
    {children && <p className="mt-1 max-w-sm text-sm text-muted">{children}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>;
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-hot/30 bg-hot-soft px-4 py-3 text-sm text-hot">
    <span>{message}</span>{onRetry && <Button size="sm" onClick={onRetry}>Try again</Button>}</div>;
}

/** A whole panel or page that could not load: what happened, and a way to try again. (ErrorNote is the small banner for a failed action.) */
export function ErrorState({ message, onRetry, title = 'This could not load', children }: { message?: string; onRetry?: () => void; title?: string; children?: ReactNode }) {
  return <div role="alert" className="flex flex-col items-center px-6 py-14 text-center">
    <div className="mb-3 flex size-11 items-center justify-center rounded-xl bg-hot-soft text-hot"><AlertTriangle size={20} aria-hidden /></div>
    <p className="text-[15px] font-semibold tracking-tight">{title}</p>
    <p className="mt-1 max-w-sm text-sm text-muted">{message ?? 'Check your connection and try again.'}</p>
    {(onRetry || children) && <div className="mt-4 flex flex-wrap items-center justify-center gap-2">{onRetry && <Button onClick={onRetry}>Try again</Button>}{children}</div>}
  </div>;
}

/** A plain dialog: closes on Escape and on the backdrop, keeps focus inside while open, and gives focus back. */
export function Modal({ title, subtitle, children, onClose, footer, wide, size, actions }: { title: string; /** A line under the title. */ subtitle?: ReactNode; children: ReactNode; onClose: () => void; footer: ReactNode; wide?: boolean; /** 'xl': a large two-column window. */ size?: 'xl'; /** Shown beside the close button (for example previous and next). */ actions?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass a fresh onClose on every render; keep the latest in a ref so the
  // effect below runs once. Otherwise focus jumped back to the first box on every keystroke.
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button, [href], input, select')?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeRef.current();
      if (e.key === 'Tab' && ref.current) {
        const f = [...ref.current.querySelectorAll<HTMLElement>('button, [href], input, select, textarea')].filter((x) => !x.hasAttribute('disabled'));
        if (!f.length) return;
        const first = f[0]!, last = f[f.length - 1]!;
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('keydown', key); prev?.focus(); };
  }, []);
  // Drawn at the top of the page, not inside the screen: some screens sit in a box that is taller than the window (or moves), and a dialog inside it was centred on
  // the whole page and could fall below the visible part, out of reach of its buttons.
  const dialog = <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)] p-4 backdrop-blur-[2px]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className={cx('flex max-h-[calc(100dvh-2rem)] w-full flex-col rounded-2xl border border-line bg-card p-6 shadow-pop', size === 'xl' ? 'h-[calc(100dvh-2rem)] max-w-6xl' : wide ? 'max-w-2xl' : 'max-w-md')}>
      <div className="mb-3 flex shrink-0 items-start justify-between gap-4"><div className="min-w-0"><h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>{subtitle && <div className="mt-1 text-sm font-normal text-muted">{subtitle}</div>}</div>
        <div className="flex shrink-0 items-center gap-1">{actions}<button onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-muted hover:bg-sunken hover:text-ink"><X size={18} /></button></div></div>
      <div className="min-h-0 flex-1 overflow-y-auto text-sm text-muted">{children}</div>
      <div className="mt-6 flex shrink-0 justify-end gap-2">{footer}</div>
    </div>
  </div>;
  return typeof document === 'undefined' ? dialog : createPortal(dialog, document.body);
}

/** A keyboard key cap, for hints such as Ctrl K. */
export const Kbd = ({ children }: { children: ReactNode }) => <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded border border-line-2/70 bg-sunken px-1 font-sans text-[11px] font-medium text-muted">{children}</kbd>;
