'use client';
import { useState } from 'react';
import { Button, cx } from './ui';
import { useMe } from './shell';
import { NoteModal, RescheduleModal, StatusModal, type SessionRef } from './session-dialogs';
import type { SessionState } from '@/lib/types';

export const STATE_STYLE: Record<SessionState, { label: string; cls: string }> = {
  upcoming: { label: 'Upcoming', cls: 'bg-brand-soft text-brand' },
  needs_outcome: { label: 'Needs an outcome', cls: 'bg-warm-soft text-warm' },
  completed: { label: 'Completed', cls: 'bg-good-soft text-good' },
  no_show: { label: 'No show', cls: 'bg-hot-soft text-hot' },
  cancelled: { label: 'Cancelled', cls: 'bg-slate-100 text-muted' },
};
export const BOOKED_VIA: Record<string, string> = { whatsapp_reply: 'by WhatsApp reply', ai_call: 'on the AI call', counsellor: 'by a person' };

/** What a person sees for a session: an open one whose time has passed "needs an outcome". */
export function stateOf(status: string, startsAt: string, durationMin: number, now = Date.now()): SessionState {
  if (status === 'scheduled' || status === 'confirmed') return Date.parse(startsAt) + durationMin * 60_000 < now ? 'needs_outcome' : 'upcoming';
  return status === 'completed' || status === 'no_show' || status === 'cancelled' ? status : 'upcoming';
}

export const StateChip = ({ state }: { state: SessionState }) =>
  <span className={cx('inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium', STATE_STYLE[state].cls)}>{STATE_STYLE[state].label}</span>;

/** Mirrors the database's rule so the screen only offers what will work: managers and admins act on any session, a counsellor on their own sessions and their own leads'. */
export function useCanAct() {
  const me = useMe();
  return (s: { counsellorId: string | null }, leadOwnerId: string | null) => me.role !== 'counsellor' || s.counsellorId === me.id || leadOwnerId === me.id;
}

type Open = null | 'reschedule' | 'completed' | 'no_show' | 'cancelled' | 'note';

/** The buttons for one session, and the dialogs they open. `onChanged` runs after a change is saved. */
export function SessionActions({ session, state, canAct, onChanged }: { session: SessionRef; state: SessionState; canAct: boolean; onChanged: () => void }) {
  const [open, setOpen] = useState<Open>(null);
  if (!canAct) return <p className="text-xs text-faint">View only</p>;
  const isOpen = state === 'upcoming' || state === 'needs_outcome';
  const started = Date.parse(session.startsAt) <= Date.now();
  const done = () => { setOpen(null); onChanged(); };
  const btn = (key: Exclude<Open, null>, label: string) => <Button key={key} size="sm" onClick={() => setOpen(key)}>{label}</Button>;
  return <>
    <div className="flex flex-wrap gap-1.5">
      {isOpen && btn('reschedule', 'Reschedule')}
      {isOpen && started && btn('completed', 'Completed')}
      {isOpen && started && btn('no_show', 'No-show')}
      {isOpen && btn('cancelled', 'Cancel')}
      {btn('note', session.note ? 'Edit note' : 'Add note')}
    </div>
    {open === 'reschedule' && <RescheduleModal session={session} onClose={() => setOpen(null)} onDone={done} />}
    {(open === 'completed' || open === 'no_show' || open === 'cancelled') && <StatusModal session={session} status={open} onClose={() => setOpen(null)} onDone={done} />}
    {open === 'note' && <NoteModal session={session} onClose={() => setOpen(null)} onDone={done} />}
  </>;
}
