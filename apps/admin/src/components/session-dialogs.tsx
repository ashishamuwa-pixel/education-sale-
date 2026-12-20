'use client';
import { useEffect, useState } from 'react';
import { Search, TriangleAlert } from 'lucide-react';
import { api } from '@/lib/api';
import { fmtDateTime, isoToIst, istDay, istToIso } from '@/lib/format';
import type { BookResult, Filters, LeadList, SessionKind } from '@/lib/types';
import { useMe } from './shell';
import { Button, Modal, cx } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-white px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-slate-50 disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-ink';
const DURATIONS = [15, 30, 45, 60, 90, 120];
const NOTE_MAX = 500;

export interface LeadRef { id: string; name: string; ownerId: string | null; ownerName: string | null }
export interface SessionRef { id: string; name: string; kind: SessionKind; startsAt: string; durationMin: number; counsellorId: string | null; counsellorName: string | null; note: string | null }
const KIND_LABEL: Record<SessionKind, string> = { counselling: 'counselling session', demo_lecture: 'demo lecture' };

const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');

/** The people a session can be given to, from the same list the filters use. */
function usePeople() {
  const [people, setPeople] = useState<Filters['people']>([]);
  useEffect(() => { api<Filters>('/leads/filters').then((f) => setPeople(f.people)).catch(() => undefined); }, []);
  return people;
}

/** Asks the server whether that counsellor already has something at that time. A warning only: booking is still allowed. */
function useClash(counsellorId: string | null, startsAt: string | null, durationMin: number, excludeId?: string) {
  const [clash, setClash] = useState(false);
  useEffect(() => {
    setClash(false);
    if (!counsellorId || !startsAt || Date.parse(startsAt) <= Date.now()) return;
    let live = true;
    const t = setTimeout(() => {
      const u = new URLSearchParams({ counsellorId, startsAt, durationMin: String(durationMin) }); if (excludeId) u.set('excludeId', excludeId);
      api<{ clashes: number }>('/counselling/clashes?' + u.toString()).then((r) => { if (live) setClash(r.clashes > 0); }).catch(() => undefined);
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [counsellorId, startsAt, durationMin, excludeId]);
  return clash;
}

const ClashWarning = () => <p role="status" className="flex items-start gap-2 rounded-xl bg-warm-soft px-3 py-2 text-xs text-warm">
  <TriangleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />This counsellor already has another session at that time. You can still book it.</p>;

function DateTimeFields({ date, time, setDate, setTime }: { date: string; time: string; setDate: (v: string) => void; setTime: (v: string) => void }) {
  return <div className="grid grid-cols-2 gap-3">
    <label><span className={LABEL}>Date</span><input type="date" className={FIELD} value={date} min={istDay(Date.now())} onChange={(e) => setDate(e.target.value)} required /></label>
    <label><span className={LABEL}>Time (India time)</span><input type="time" className={FIELD} value={time} onChange={(e) => setTime(e.target.value)} required /></label>
  </div>;
}

/** Book a counselling session or a demo lecture. With `lead` it is for that lead; without, the person searches for one. */
export function BookModal({ lead: given, onClose, onDone }: { lead?: LeadRef; onClose: () => void; onDone: (r: BookResult, kind: SessionKind) => void }) {
  const me = useMe();
  const people = usePeople();
  const [lead, setLead] = useState<LeadRef | null>(given ?? null);
  const [search, setSearch] = useState('');
  const [found, setFound] = useState<LeadRef[] | null>(null);
  const [kind, setKind] = useState<SessionKind>('counselling');
  const [date, setDate] = useState(''); const [time, setTime] = useState('10:00');
  const [duration, setDuration] = useState(30);
  const [counsellor, setCounsellor] = useState('');   // '' = the lead's owner
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (lead || search.trim().length < 2) { setFound(null); return; }
    let live = true;
    const t = setTimeout(() => {
      api<LeadList>('/leads?pageSize=6&q=' + encodeURIComponent(search.trim()))
        .then((d) => { if (live) setFound(d.items.map((l) => ({ id: l.id, name: l.name, ownerId: l.ownerId, ownerName: l.ownerName }))); }).catch(() => { if (live) setFound([]); });
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [search, lead]);

  const effective = me.role === 'counsellor' ? me.id : (counsellor || lead?.ownerId || null);
  const startsAt = istToIso(date, time);
  const clash = useClash(effective, startsAt, duration);
  const mustChoose = me.role !== 'counsellor' && !lead?.ownerId && !counsellor;

  const submit = async () => {
    if (!lead) return setError('Choose a lead first');
    if (!startsAt) return setError('Pick a date and a time');
    if (mustChoose) return setError('Choose a counsellor');
    setSaving(true); setError(null);
    try {
      const r = await api<BookResult>('/counselling', { method: 'POST', body: { leadId: lead.id, kind, startsAt, durationMin: duration, counsellorId: me.role === 'counsellor' ? undefined : (counsellor || undefined), note: note.trim() || undefined } });
      onDone(r, kind);
    } catch (e) { setError(errText(e)); setSaving(false); }
  };

  return <Modal title="Book a session" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Booking…' : 'Book session'}</Button></>}>
    <div className="space-y-4 text-ink">
      {lead
        ? <div className="flex items-center justify-between rounded-xl border border-line px-3 py-2"><span className="text-sm font-medium">{lead.name}</span>
            {!given && <button className="text-xs font-medium text-brand hover:underline" onClick={() => { setLead(null); setSearch(''); }}>Change</button>}</div>
        : <div><label><span className={LABEL}>Lead</span>
            <span className="relative block"><Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
              <input className={cx(FIELD, 'pl-9')} placeholder="Search a lead by name" value={search} onChange={(e) => setSearch(e.target.value)} maxLength={80} /></span></label>
          {found && <ul className="mt-1.5 max-h-44 overflow-y-auto rounded-xl border border-line">{found.length === 0
            ? <li className="px-3 py-2 text-sm text-muted">No lead found. A counsellor can only book for their own leads.</li>
            : found.map((l) => <li key={l.id}><button className="flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-brand-soft/50" onClick={() => setLead(l)}>
                <span className="font-medium">{l.name}</span><span className="text-xs text-muted">{l.ownerName ? `Owner: ${l.ownerName}` : 'Not assigned yet'}</span></button></li>)}</ul>}</div>}

      <fieldset><legend className={LABEL}>What kind of session</legend>
        <div className="grid grid-cols-2 gap-2">{(['counselling', 'demo_lecture'] as const).map((k) => <label key={k} className={cx('flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm', kind === k ? 'border-brand bg-brand-soft/50' : 'border-line')}>
          <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} className="accent-brand" />{k === 'counselling' ? 'Counselling' : 'Demo lecture'}</label>)}</div></fieldset>

      <DateTimeFields date={date} time={time} setDate={setDate} setTime={setTime} />
      <div className="grid grid-cols-2 gap-3">
        <label><span className={LABEL}>Length</span><select className={FIELD} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>{DURATIONS.map((d) => <option key={d} value={d}>{d} minutes</option>)}</select></label>
        <label><span className={LABEL}>Counsellor</span>
          {me.role === 'counsellor' ? <input className={FIELD} value={me.name} disabled />
            : <select className={FIELD} value={counsellor} onChange={(e) => setCounsellor(e.target.value)}>
                <option value="">{lead?.ownerName ? `${lead.ownerName} (the lead's owner)` : 'Choose a person'}</option>
                {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</label>
      </div>
      {clash && <ClashWarning />}
      <label><span className={LABEL}>Note (optional)</span><textarea className={cx(FIELD, 'h-20 resize-none py-2')} value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} />
        <span className="mt-0.5 block text-right text-[11px] text-faint">{note.length}/{NOTE_MAX}</span></label>
      {kind === 'counselling' && <p className="text-xs text-muted">The lead moves to Counselling booked and automatic calls and messages stop for them.</p>}
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

/** Move an open session to another time. Managers and admins may also hand it to someone else. */
export function RescheduleModal({ session, onClose, onDone }: { session: SessionRef; onClose: () => void; onDone: () => void }) {
  const me = useMe();
  const people = usePeople();
  const start = isoToIst(session.startsAt);
  const [date, setDate] = useState(start.date); const [time, setTime] = useState(start.time);
  const [duration, setDuration] = useState(session.durationMin);
  const [counsellor, setCounsellor] = useState(session.counsellorId ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startsAt = istToIso(date, time);
  const clash = useClash(counsellor || null, startsAt, duration, session.id);
  const durations = DURATIONS.includes(duration) ? DURATIONS : [...DURATIONS, duration].sort((a, b) => a - b);

  const submit = async () => {
    if (!startsAt) return setError('Pick a date and a time');
    setSaving(true); setError(null);
    try {
      await api(`/counselling/${session.id}/reschedule`, { method: 'POST', body: { startsAt, durationMin: duration, counsellorId: me.role === 'counsellor' ? undefined : (counsellor || undefined) } });
      onDone();
    } catch (e) { setError(errText(e)); setSaving(false); }
  };

  return <Modal title="Reschedule" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={submit} disabled={saving}>{saving ? 'Saving…' : 'Save new time'}</Button></>}>
    <div className="space-y-4 text-ink">
      <p className="text-sm text-muted">{session.name}, {KIND_LABEL[session.kind]}. Now {fmtDateTime(session.startsAt)}.</p>
      <DateTimeFields date={date} time={time} setDate={setDate} setTime={setTime} />
      <div className="grid grid-cols-2 gap-3">
        <label><span className={LABEL}>Length</span><select className={FIELD} value={duration} onChange={(e) => setDuration(Number(e.target.value))}>{durations.map((d) => <option key={d} value={d}>{d} minutes</option>)}</select></label>
        <label><span className={LABEL}>Counsellor</span>
          {me.role === 'counsellor' ? <input className={FIELD} value={session.counsellorName ?? me.name} disabled />
            : <select className={FIELD} value={counsellor} onChange={(e) => setCounsellor(e.target.value)}>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</label>
      </div>
      {clash && <ClashWarning />}
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
    </div>
  </Modal>;
}

const STATUS_COPY = {
  completed: { title: 'Mark as completed?', body: 'This records that the session took place. The lead stays in their stage; you decide the next step in the Pipeline.', go: 'Mark completed', danger: false },
  no_show: { title: 'Mark as a no-show?', body: 'This records that the lead did not come. The lead stays in their stage; you decide the next step.', go: 'Mark no-show', danger: false },
  cancelled: { title: 'Cancel this session?', body: 'The session is cancelled and cannot be reopened. The lead stays in their stage: move them in the Pipeline if they should go somewhere else, or book a new session.', go: 'Cancel session', danger: true },
} as const;

/** Asks before closing a session as Completed, No show or Cancelled: it cannot be undone. */
export function StatusModal({ session, status, onClose, onDone }: { session: SessionRef; status: keyof typeof STATUS_COPY; onClose: () => void; onDone: () => void }) {
  const c = STATUS_COPY[status];
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const go = async () => {
    setSaving(true); setError(null);
    try { await api(`/counselling/${session.id}/status`, { method: 'POST', body: { status } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title={c.title} onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>{status === 'cancelled' ? 'Keep it' : 'Cancel'}</Button><Button variant={c.danger ? 'danger' : 'primary'} onClick={go} disabled={saving}>{saving ? 'Saving…' : c.go}</Button></>}>
    <p className="font-medium text-ink">{session.name}, {KIND_LABEL[session.kind]}, {fmtDateTime(session.startsAt)}</p>
    <p className="mt-2">{c.body}</p>
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}

export function NoteModal({ session, onClose, onDone }: { session: SessionRef; onClose: () => void; onDone: () => void }) {
  const [note, setNote] = useState(session.note ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setSaving(true); setError(null);
    try { await api(`/counselling/${session.id}/note`, { method: 'PUT', body: { note: note.trim() || null } }); onDone(); } catch (e) { setError(errText(e)); setSaving(false); }
  };
  return <Modal title="Session note" onClose={() => !saving && onClose()}
    footer={<><Button onClick={onClose} disabled={saving}>Cancel</Button><Button variant="primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save note'}</Button></>}>
    <p className="mb-2 text-ink">{session.name}, {KIND_LABEL[session.kind]}</p>
    <textarea aria-label="Note" className={cx(FIELD, 'h-28 resize-none py-2 text-ink')} value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)} />
    <span className="mt-0.5 block text-right text-[11px] text-faint">{note.length}/{NOTE_MAX}</span>
    {error && <p role="alert" className="mt-2 text-hot">{error}</p>}
  </Modal>;
}
