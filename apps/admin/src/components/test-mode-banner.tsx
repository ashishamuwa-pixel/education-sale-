'use client';
import { TriangleAlert } from 'lucide-react';
import { useMe } from './shell';

/** India-time clock label for the moment test mode switches itself off, like "6:40 pm". */
export const untilLabel = (iso: string) =>
  new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });

/** Shown on Leads and Add lead while an admin has duplicate test mode on. Nothing while it is off or has run out. */
export function TestModeBanner({ className }: { className?: string }) {
  const until = useMe().business.duplicateTestUntil;
  if (!until || new Date(until).getTime() <= Date.now()) return null;
  return <div role="status" className={`flex items-start gap-2 rounded-xl border border-warm/40 bg-warm/10 px-4 py-3 text-sm text-ink ${className ?? ''}`}>
    <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warm" aria-hidden />
    <span><strong>Duplicate test mode is on until {untilLabel(until)} (India time).</strong> A number that is already a lead becomes a new lead and gets another call. An admin can turn this off on the Automations screen.</span>
  </div>;
}
