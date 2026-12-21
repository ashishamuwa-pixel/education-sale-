'use client';
import { useState } from 'react';
import { CircleCheck, ListTodo, MessageCircle, Phone } from 'lucide-react';
import { TODO_KINDS, TODO_MAX } from '@crm/shared/domain';
import { api } from '@/lib/api';
import { dayHeading, fmtDateTime, fmtTime, isoToIst, istDay, istToIso } from '@/lib/format';
import type { LeadTodo } from '@/lib/types';
import { Button, Modal, SampleBadge, cx } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-slate-50 disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-ink';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
const DAY = 86_400_000;

export const KIND_LABEL: Record<string, string> = Object.fromEntries(TODO_KINDS.map((k) => [k.id, k.label]));
export function KindIcon({ kind, size = 15 }: { kind: string; size?: number }) {
  return kind === 'call' ? <Phone size={size} aria-hidden /> : kind === 'whatsapp' ? <MessageCircle size={size} aria-hidden /> : <ListTodo size={size} aria-hidden />;
}

/** "Today, 6:00 pm" / "Tomorrow, 10:00 am" / "Fri 25 Dec, 6:00 pm", in India time. */
export const dueText = (iso: string) => `${dayHeading(iso)}, ${fmtTime(iso)}`;
export const isOverdue = (t: { status: string; dueAt: string }) => t.status === 'open' && new Date(t.dueAt).getTime() < Date.now();

/** Quick choices (only those still ahead) plus a date and a time box, both India time. */
function DuePicker({ date, time, setDate, setTime }: { date: string; time: string; setDate: (v: string) => void; setTime: (v: string) => void }) {
  const now = Date.now();
  const at = (day: number, hhmm: string) => { const d = isoToIst(new Date(now + day * DAY).toISOString()).date; return { date: d, time: hhmm }; };
  const hour = isoToIst(new Date(now + 3_600_000).toISOString());
  const quick = [
    { label: 'In 1 hour', ...hour },
    { label: 'Today 6 pm', ...at(0, '18:00') },
    { label: 'Tomorrow 10 am', ...at(1, '10:00') },
    { label: 'In 3 days', ...at(3, '10:00') },
  ].filter((o) => { const iso = istToIso(o.date, o.time); return iso && new Date(iso).getTime() > now; });
  const iso = istToIso(date, time);
  return <div>
    <p className={LABEL}>When</p>
    <div className="mb-2 flex flex-wrap gap-1.5" role="group" aria-label="Quick choices">
      {quick.map((o) => { const on = o.date === date && o.time === time;
        return <button key={o.label} type="button" onClick={() => { setDate(o.date); setTime(o.time); }} aria-pressed={on}
          className={cx('rounded-full border px-3 py-1.5 text-xs font-medium transition', on ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-white text-ink hover:bg-brand-soft/60')}>{o.label}</button>; })}
    </div>
    <div className="grid grid-cols-2 gap-2">
      <label><span className="sr-only">Date</span><input type="date" className={FIELD} value={date} min={istDay(now)} onChange={(e) => setDate(e.target.value)} required /></label>
      <label><span className="sr-only">Time</span><input type="time" className={FIELD} value={time} onChange={(e) => setTime(e.target.value)} required /></label>
    </div>
    <p className="mt-1.5 text-xs text-muted" aria-live="polite">{iso ? `Due ${dueText(iso)} (India time)` : 'Pick a date and a time (India time).'}</p>
  </div>;
}
const duePart = (date: string, time: string): { iso: string } | { error: string } => {
  const iso = istToIso(date, time);
  if (!iso) return { error: 'Pick a date and a time' };
  if (new Date(iso).getTime() < Date.now() - 60_000) return { error: 'Pick a time that has not passed' };
  return { iso };
};
const tomorrow10 = () => ({ date: isoToIst(new Date(Date.now() + DAY).toISOString()).date, time: '10:00' });

export function AddTodoModal({ lead, onClose, onDone }: { lead: { id: string; name: string }; onClose: () => void; onDone: () => void }) {
  const t0 = tomorrow10();
  const [kind, setKind] = useState<string>('call'); const [body, setBody] = useState(''); const [date, setDate] = useState(t0.date); const [time, setTime] = useState(t0.time);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const ready = body.trim().length > 0;
  const submit = async () => {
    const d = duePart(date, time); if ('error' in d) { setError(d.error); return; }
    setBusy(true); setError(null);
    try { await api(`/leads/${lead.id}/todos`, { method: 'POST', body: { kind, body, dueAt: d.iso } }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return <Modal title="Add a to-do" onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy || !ready}>{busy ? 'Adding…' : 'Add to-do'}</Button></>}>
    <form onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void submit(); }}>
      <p className="mb-3">For <span className="font-medium text-ink">{lead.name}</span>. It shows for the lead&apos;s owner and goes with the lead if it is reassigned.</p>
      <div className="max-h-[calc(100dvh-17rem)] space-y-3 overflow-y-auto pr-1">
        <fieldset><legend className={LABEL}>Type</legend>
          <div className="flex gap-1.5">{TODO_KINDS.map((k) => <label key={k.id} className={cx('flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2 py-2 text-sm', kind === k.id ? 'border-brand bg-brand-soft text-brand' : 'border-line text-ink')}>
            <input type="radio" name="todo-kind" className="sr-only" checked={kind === k.id} onChange={() => setKind(k.id)} /><KindIcon kind={k.id} />{k.label}</label>)}</div></fieldset>
        <div><label className={LABEL} htmlFor="td-body">What needs doing</label>
          <textarea id="td-body" rows={2} maxLength={TODO_MAX} value={body} onChange={(e) => setBody(e.target.value)} placeholder="For example: Call after the parent's work hours"
            className="w-full rounded-xl border border-line bg-white px-3 py-2 text-sm text-ink outline-none focus:border-brand" />
          <p className="mt-1 text-xs text-faint"><span className="tabular-nums">{body.length}/{TODO_MAX}</span> · Shown only inside the app. No reminder is sent outside it.</p></div>
        <DuePicker date={date} time={time} setDate={setDate} setTime={setTime} />
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-hot">{error}</p>}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  </Modal>;
}

export function SnoozeModal({ todo, onClose, onDone }: { todo: { id: string; body: string; dueAt: string }; onClose: () => void; onDone: () => void }) {
  const t0 = tomorrow10();
  const [date, setDate] = useState(t0.date); const [time, setTime] = useState(t0.time);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const d = duePart(date, time); if ('error' in d) { setError(d.error); return; }
    setBusy(true); setError(null);
    try { await api(`/todos/${todo.id}/due`, { method: 'PUT', body: { dueAt: d.iso } }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return <Modal title="Snooze to-do" onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Move it'}</Button></>}>
    <form onSubmit={(e) => { e.preventDefault(); if (!busy) void submit(); }}>
      <p className="mb-3 [overflow-wrap:anywhere]">Now due {fmtDateTime(todo.dueAt)}. Pick the new time.</p>
      <DuePicker date={date} time={time} setDate={setDate} setTime={setTime} />
      {error && <p role="alert" className="mt-3 text-sm text-hot">{error}</p>}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  </Modal>;
}

/** Done, Snooze and Cancel for an open to-do. Cancel asks first because a cancelled to-do cannot be reopened. */
export function TodoActions({ todo, onChanged, onError }: { todo: { id: string; body: string; dueAt: string }; onChanged: () => void; onError?: (m: string | null) => void }) {
  const [busy, setBusy] = useState(false); const [snooze, setSnooze] = useState(false); const [cancel, setCancel] = useState(false); const [cancelErr, setCancelErr] = useState<string | null>(null);
  const act = async (path: string, after?: () => void) => {
    setBusy(true); onError?.(null);
    try { await api(path, { method: 'POST' }); after?.(); onChanged(); }
    catch (e) { const m = errText(e); if (after) setCancelErr(m); else onError?.(m); onChanged(); }
    finally { setBusy(false); }
  };
  return <div className="flex flex-wrap gap-1.5">
    <Button size="sm" onClick={() => act(`/todos/${todo.id}/done`)} disabled={busy}><CircleCheck size={14} aria-hidden /> Done</Button>
    <Button size="sm" onClick={() => setSnooze(true)} disabled={busy}>Snooze</Button>
    <Button size="sm" variant="ghost" onClick={() => { setCancelErr(null); setCancel(true); }} disabled={busy}>Cancel</Button>
    {snooze && <SnoozeModal todo={todo} onClose={() => setSnooze(false)} onDone={() => { setSnooze(false); onChanged(); }} />}
    {cancel && <Modal title="Cancel this to-do?" onClose={() => !busy && setCancel(false)}
      footer={<><Button onClick={() => setCancel(false)} disabled={busy}>Keep it</Button><Button variant="danger" onClick={() => act(`/todos/${todo.id}/cancel`, () => setCancel(false))} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel to-do'}</Button></>}>
      <p className="[overflow-wrap:anywhere]">&ldquo;{todo.body}&rdquo; will stay in the record as cancelled. It cannot be reopened; add a new to-do if you need it again.</p>
      {cancelErr && <p role="alert" className="mt-3 text-hot">{cancelErr}</p>}
    </Modal>}
  </div>;
}

export function StatusLine({ t }: { t: Pick<LeadTodo, 'status' | 'closedByName' | 'closedAt' | 'dueAt'> }) {
  if (t.status === 'open') { const late = isOverdue(t); return <span className={cx('text-xs', late ? 'font-medium text-hot' : 'text-muted')}>{late ? 'Overdue · ' : 'Due '}{dueText(t.dueAt)}</span>; }
  return <span className="text-xs text-muted">{t.status === 'done' ? 'Done' : 'Cancelled'}{t.closedByName ? ` by ${t.closedByName}` : ''}{t.closedAt ? ` · ${fmtDateTime(t.closedAt)}` : ''}</span>;
}

/** The lead page's card: open to-dos first, finished and cancelled ones behind a button. */
export function TodosCard({ todos, lead, canWrite, onChanged }: { todos: LeadTodo[]; lead: { id: string; name: string }; canWrite: boolean; onChanged: () => void }) {
  const [adding, setAdding] = useState(false); const [showClosed, setShowClosed] = useState(false); const [error, setError] = useState<string | null>(null);
  const open = todos.filter((t) => t.status === 'open'); const closed = todos.filter((t) => t.status !== 'open');
  const row = (t: LeadTodo) => <li key={t.id} className="rounded-xl border border-line p-3">
    <div className="flex items-start gap-2"><span className={cx('mt-0.5 shrink-0', t.status === 'open' ? 'text-brand' : 'text-faint')}><KindIcon kind={t.kind} /></span>
      <div className="min-w-0 flex-1">
        <p className={cx('text-sm [overflow-wrap:anywhere]', t.status !== 'open' && 'text-muted line-through')}><span className="sr-only">{KIND_LABEL[t.kind]}: </span>{t.body}</p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2"><StatusLine t={t} />{t.isSample && <SampleBadge label="Sample" />}</p>
        <p className="text-xs text-faint">Added by {t.createdByName}</p>
        {t.status === 'open' && canWrite && <div className="mt-2"><TodoActions todo={t} onChanged={onChanged} onError={setError} /></div>}
      </div></div></li>;
  return <div className="rounded-2xl border border-line bg-card p-5 shadow-card">
    <div className="mb-3 flex items-center justify-between gap-2"><h2 className="font-semibold">To-dos{open.length > 0 && <span className="ml-2 rounded-full bg-brand-soft px-2 py-0.5 text-xs font-medium text-brand">{open.length} open</span>}</h2>
      {canWrite && <Button size="sm" onClick={() => setAdding(true)}>Add to-do</Button>}</div>
    {error && <p role="alert" className="mb-2 text-sm text-hot">{error}</p>}
    {open.length === 0 ? <p className="text-sm text-muted">{canWrite ? 'Nothing to do on this lead. Add a call or WhatsApp reminder for yourself.' : 'No open to-dos.'}</p> : <ul className="space-y-2" aria-label="Open to-dos">{open.map(row)}</ul>}
    {closed.length > 0 && <div className="mt-3">
      <button type="button" onClick={() => setShowClosed(!showClosed)} aria-expanded={showClosed} className="text-xs font-medium text-brand hover:underline">{showClosed ? 'Hide' : 'Show'} done and cancelled ({closed.length})</button>
      {showClosed && <ul className="mt-2 space-y-2" aria-label="Done and cancelled to-dos">{closed.map(row)}</ul>}</div>}
    {adding && <AddTodoModal lead={lead} onClose={() => setAdding(false)} onDone={() => { setAdding(false); onChanged(); }} />}
  </div>;
}
