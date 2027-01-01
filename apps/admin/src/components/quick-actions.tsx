'use client';
import { CalendarCheck, Plus, UserPlus, type LucideIcon } from 'lucide-react';
import { Popover } from './popover';

export type QuickAction = 'add-lead' | 'book-session';

/** The things a person does all day, in one place. Each opens the same dialog the screen itself uses. */
export const QUICK_ACTIONS: { id: QuickAction; label: string; hint: string; icon: LucideIcon }[] = [
  { id: 'add-lead', label: 'Add lead', hint: 'A walk-in, a phone enquiry or a referral', icon: UserPlus },
  { id: 'book-session', label: 'Book a session', hint: 'A counselling session or a demo lecture', icon: CalendarCheck },
];

export function QuickActionMenu({ onPick }: { onPick: (a: QuickAction) => void }) {
  return <Popover label="Quick actions" width="w-72" button={<Plus size={18} aria-hidden />} buttonClassName="size-9 max-md:size-11 border border-line bg-card text-ink shadow-sm hover:bg-sunken">
    {(close) => <ul role="menu" aria-label="Quick actions" className="p-1.5">
      {QUICK_ACTIONS.map((a) => <li key={a.id} role="none">
        <button type="button" role="menuitem" onClick={() => { close(); onPick(a.id); }} className="flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-sunken">
          <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand"><a.icon size={16} aria-hidden /></span>
          <span className="min-w-0"><span className="block text-sm font-medium">{a.label}</span><span className="block text-xs text-muted">{a.hint}</span></span>
        </button></li>)}
    </ul>}
  </Popover>;
}
