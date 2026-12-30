import { cx } from './ui';

export const FOLLOW_UP_DAYS = [1, 3, 7, 15, 21];

/** The five follow-up days as circles: filled once that day's message has gone out. Used on the lead profile and the Follow-ups screen. */
export function DayDots({ lastDaySent, size = 'md' }: { lastDaySent: number | null; size?: 'sm' | 'md' }) {
  const sentUpTo = lastDaySent ?? 0;
  const small = size === 'sm';
  return <ol className={cx('flex items-center', small ? 'gap-1.5' : 'justify-between gap-1')} aria-label="Follow-up days">{FOLLOW_UP_DAYS.map((d) => {
    const sent = sentUpTo >= d;
    return <li key={d} className={cx('flex flex-col items-center', small ? '' : 'flex-1 gap-1.5')}>
      <span className={cx('flex items-center justify-center rounded-full font-semibold', small ? 'size-6 text-[10px]' : 'size-9 text-xs', sent ? 'bg-gradient-to-br from-grad-a to-grad-b text-white' : 'border border-dashed border-faint text-faint')}
        aria-label={`Day ${d}: ${sent ? 'sent' : 'not sent'}`}>{d}</span>
      {!small && <span className="text-[11px] text-muted">Day</span>}
    </li>;
  })}</ol>;
}
