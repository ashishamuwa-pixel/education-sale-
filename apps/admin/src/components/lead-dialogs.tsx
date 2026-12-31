'use client';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import { LANGUAGES, NOTE_MAX } from '@crm/shared/domain';
import { stageLabel } from '@crm/shared/stages';
import { emailProblem, personNameProblem } from '@crm/shared/team';
import { api } from '@/lib/api';
import type { Assignee, AssignResult, Filters, Lead, MergeCandidate } from '@/lib/types';
import { useMe } from './shell';
import { TestModeBanner } from './test-mode-banner';
import { SampleBadge, Button, Modal } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-sunken disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-ink';
const errText = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong. Please try again.');
const POOL = '__pool__';

export interface LeadRef { id: string; name: string; ownerId: string | null; takenOver?: boolean }

/**
 * Picks who a lead (or several leads) should go to. Managers and admins only: the server refuses everyone else.
 * Shows a warning, never a count, when a person is already at the business's open-lead limit; choosing them is still allowed.
 */
export function AssignModal({ leads, onClose, onDone }: { leads: LeadRef[]; onClose: () => void; onDone: (r: AssignResult & { to: string }) => void }) {
  const [people, setPeople] = useState<Assignee[] | null>(null);
  const [choice, setChoice] = useState<string>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const one = leads.length === 1 ? leads[0]! : null;
  const lockedPool = !!one?.takenOver;   // a chat a person has taken over cannot go back to the pool
  useEffect(() => { api<{ people: Assignee[] }>('/leads/assignees').then((r) => setPeople(r.people)).catch((e) => setError(errText(e))); }, []);

  const picked = people?.find((p) => p.id === choice) ?? null;
  const submit = async () => {
    if (!choice) { setError('Pick a person first.'); return; }
    setBusy(true); setError(null);
    const ownerId = choice === POOL ? null : choice;
    try {
      const to = picked?.name ?? 'the unassigned pool';
      if (one) { const r = await api<{ changed: boolean }>(`/leads/${one.id}/owner`, { method: 'POST', body: { ownerId } }); onDone({ changed: r.changed ? 1 : 0, unchanged: r.changed ? 0 : 1, blocked: 0, to }); }
      else onDone({ ...(await api<AssignResult>('/leads/assign', { method: 'POST', body: { leadIds: leads.map((l) => l.id), ownerId } })), to });
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  const title = one ? `Assign ${one.name}` : `Assign ${leads.length} leads`;
  return <Modal title={title} onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy || !people}>{busy ? 'Assigning…' : 'Assign'}</Button></>}>
    <fieldset className="space-y-1" disabled={busy}>
      <legend className="mb-2 text-xs font-medium text-ink">Who should own {one ? 'this lead' : 'these leads'}?</legend>
      {!people && !error && <p>Loading people…</p>}
      <div className="max-h-[55vh] space-y-1 overflow-y-auto pr-1">
        {people?.map((p) => <label key={p.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line px-3 py-2 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/40">
          <input type="radio" name="owner" className="mt-1" value={p.id} checked={choice === p.id} onChange={() => setChoice(p.id)} />
          <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 text-sm text-ink">{p.name}{p.isSample && <SampleBadge label="Sample" />}<span className="text-xs capitalize text-muted">{p.role}</span></span>
            {p.atLimit && <span className="mt-0.5 flex items-center gap-1 text-xs text-warm"><TriangleAlert size={12} aria-hidden /> Already at the open-lead limit. You can still assign.</span>}
            {one?.ownerId === p.id && <span className="text-xs text-muted">Owns this lead now</span>}</span></label>)}
        {people && <label className={`flex items-start gap-3 rounded-xl border border-line px-3 py-2 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/40 ${lockedPool ? 'opacity-60' : 'cursor-pointer'}`}>
          <input type="radio" name="owner" className="mt-1" value={POOL} checked={choice === POOL} disabled={lockedPool} onChange={() => setChoice(POOL)} />
          <span className="text-sm text-ink">Nobody (unassigned pool)<span className="block text-xs text-muted">{lockedPool ? 'A person took over this chat, so it has to stay with a person.' : 'Any counsellor can then take the lead.'}</span></span></label>}
      </div>
    </fieldset>
    {error && <p role="alert" className="mt-3 text-sm text-hot">{error}</p>}
    {!one && <p className="mt-3 text-xs text-muted">Chats a person has taken over cannot go to the pool. Booked counselling sessions stay with the counsellor they were booked with.</p>}
  </Modal>;
}

/** Edits a lead's name, email, language and course. The phone number is deliberately not here. */
export function EditLeadModal({ lead, onClose, onDone }: {
  lead: { id: string; name: string; email: string | null; language: string | null; courseId: string | null; courseName: string | null };
  onClose: () => void; onDone: () => void;
}) {
  const [name, setName] = useState(lead.name);
  const [email, setEmail] = useState(lead.email ?? '');
  const [language, setLanguage] = useState(lead.language ?? '');
  const [courseId, setCourseId] = useState(lead.courseId ?? '');
  const [courses, setCourses] = useState<Filters['courses']>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [field, setField] = useState<string | null>(null);
  useEffect(() => { api<Filters>('/leads/filters').then((f) => setCourses(f.courses)).catch(() => undefined); }, []);

  const submit = async () => {
    const bad = personNameProblem(name) ? ['name', personNameProblem(name)!] as const : email.trim() && emailProblem(email) ? ['email', emailProblem(email)!] as const : null;
    if (bad) { setField(bad[0]); setError(bad[1]); return; }
    setBusy(true); setError(null); setField(null);
    try { await api(`/leads/${lead.id}`, { method: 'PUT', body: { name, email, language: language || null, courseId: courseId || null } }); onDone(); }
    catch (e) { setError(errText(e)); setField((e as { field?: string }).field ?? null); setBusy(false); }
  };
  // A course that has since been switched off stays choosable for this lead, so saving other details never forces a change.
  const hasCurrent = !lead.courseId || courses.some((c) => c.id === lead.courseId);
  return <Modal title={`Edit ${lead.name}`} onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button></>}>
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
      <div><label className={LABEL} htmlFor="ed-name">Name</label>
        <input id="ed-name" className={FIELD} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} aria-invalid={field === 'name'} /></div>
      <div><label className={LABEL} htmlFor="ed-email">Email (optional)</label>
        <input id="ed-email" type="email" className={FIELD} value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} aria-invalid={field === 'email'} /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className={LABEL} htmlFor="ed-lang">Language</label>
          <select id="ed-lang" className={FIELD} value={language} onChange={(e) => setLanguage(e.target.value)}>
            <option value="">Not known</option>{LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></div>
        <div><label className={LABEL} htmlFor="ed-course">Course</label>
          <select id="ed-course" className={FIELD} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
            <option value="">No course</option>{!hasCurrent && <option value={lead.courseId!}>{lead.courseName ?? 'Current course'} (switched off)</option>}
            {courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <p className="text-xs text-muted">The phone number can't be changed here. If this lead was already handed to the automation engine, it keeps the language and course it was given; the changes apply to this app only.</p>
      {error && <p role="alert" className="text-sm text-hot">{error}</p>}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  </Modal>;
}

type CreateResult = { created: true; id: string } | { created: false; duplicate: { visible: boolean; leadId: string | null } };

/** Adds a lead by hand (a walk-in, a phone enquiry, a referral). The new lead starts the same automatic call and WhatsApp follow-up as any lead. */
export function AddLeadModal({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const me = useMe();
  const [name, setName] = useState(''); const [phone, setPhone] = useState(''); const [email, setEmail] = useState('');
  const [language, setLanguage] = useState(''); const [courseId, setCourseId] = useState('');
  const [message, setMessage] = useState(''); const [confirmed, setConfirmed] = useState(false);
  const [courses, setCourses] = useState<Filters['courses']>([]);
  const [busy, setBusy] = useState(false); const [error, setError] = useState<string | null>(null);
  const [dup, setDup] = useState<{ visible: boolean; leadId: string | null } | null>(null);
  useEffect(() => { api<Filters>('/leads/filters').then((f) => setCourses(f.courses)).catch(() => undefined); }, []);

  const ready = name.trim().length >= 2 && phone.trim().length > 0 && confirmed;
  const submit = async () => {
    const bad = personNameProblem(name) ?? (email.trim() ? emailProblem(email) && 'Give a proper email address, or leave it empty' : null);
    if (bad) { setError(bad); return; }
    setBusy(true); setError(null); setDup(null);
    try {
      const r = await api<CreateResult>('/leads', { method: 'POST', body: { name, phone, email, language: language || null, courseId: courseId || null, message, confirmed } });
      if (r.created) onCreated(r.id); else { setDup(r.duplicate); setBusy(false); }
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return <Modal title="Add a lead" onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy || !ready}>{busy ? 'Adding…' : 'Add lead'}</Button></>}>
    <form onSubmit={(e) => { e.preventDefault(); if (ready && !busy) void submit(); }}>
      <div className="max-h-[calc(100dvh-17rem)] space-y-3 overflow-y-auto pr-1">
      <TestModeBanner />
      <div><label className={LABEL} htmlFor="al-name">Name</label><input id="al-name" className={FIELD} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} autoComplete="off" /></div>
      <div><label className={LABEL} htmlFor="al-phone">Phone number</label>
        <input id="al-phone" className={FIELD} inputMode="tel" value={phone} maxLength={40} onChange={(e) => setPhone(e.target.value)} placeholder="98765 43210" autoComplete="off" /></div>
      <div><label className={LABEL} htmlFor="al-email">Email (optional)</label><input id="al-email" type="email" className={FIELD} value={email} maxLength={200} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><label className={LABEL} htmlFor="al-lang">Language</label><select id="al-lang" className={FIELD} value={language} onChange={(e) => setLanguage(e.target.value)}>
          <option value="">Not known</option>{LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}</select></div>
        <div><label className={LABEL} htmlFor="al-course">Course</label><select id="al-course" className={FIELD} value={courseId} onChange={(e) => setCourseId(e.target.value)}>
          <option value="">No course yet</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
      </div>
      <div><label className={LABEL} htmlFor="al-msg">What they asked (optional)</label>
        <textarea id="al-msg" className="w-full rounded-xl border border-line bg-card px-3 py-2 text-sm text-ink outline-none focus:border-brand" rows={2} maxLength={NOTE_MAX} value={message} onChange={(e) => setMessage(e.target.value)} /></div>
      <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line px-3 py-2 text-sm text-ink">
        <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /><span>This person asked us to contact them.</span></label>
      <p className="text-xs text-muted">{me.role === 'counsellor' ? 'The lead will be yours. ' : 'The usual rotation between counsellors picks the owner. '}An automatic call and WhatsApp follow-up will start, like any new lead. Use Take over on the lead to stop it. The phone number is shown masked unless you own the lead.</p>
      </div>
      {/* Outside the scrolling part, so a refusal is always in view next to the buttons. */}
      {dup && <div role="alert" className="mt-3 rounded-xl border border-warm/40 bg-warm-soft px-3 py-2 text-sm text-ink">
        {dup.visible && dup.leadId
          ? <>A lead with this number{courseId ? ' and course' : ''} already exists. <Link href={`/leads/${dup.leadId}`} className="font-medium text-brand hover:underline">Open that lead</Link> instead.</>
          : <>This number{courseId ? ' and course' : ''} is already with another counsellor. Ask a manager.</>}</div>}
      {error && <p role="alert" className="mt-3 text-sm text-hot">{error}</p>}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  </Modal>;
}

/**
 * Merges this lead with another one that is the same person. Managers and admins only (the server checks too).
 * Nothing is deleted: the lead that does not stay is hidden, its automatic calls and messages stop, and the merge can be undone.
 */
export function MergeModal({ lead, onClose, onDone }: { lead: Pick<Lead, 'id' | 'name' | 'createdAt' | 'isSample'>; onClose: () => void; onDone: (keepId: string, keepName: string) => void }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState<MergeCandidate[] | null>(null);
  const [other, setOther] = useState<MergeCandidate | null>(null);
  const [keepOther, setKeepOther] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const qRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const t = setTimeout(() => qRef.current?.focus(), 0); return () => clearTimeout(t); }, []);   // after the dialog's own first-focus, so typing starts right away
  // Search as the person types (a short pause first). The same-number leads come back without typing anything.
  useEffect(() => {
    const n = ++seq.current;
    const t = setTimeout(() => {
      api<{ candidates: MergeCandidate[] }>(`/leads/${lead.id}/merge-candidates?q=${encodeURIComponent(q.trim())}`)
        .then((r) => { if (n === seq.current) { setFound(r.candidates); setError(null); } })
        .catch((e) => { if (n === seq.current) setError(errText(e)); });
    }, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [q, lead.id]);

  const pick = (c: MergeCandidate) => { setOther(c); setConfirmed(false); setError(null); setKeepOther(new Date(c.createdAt).getTime() < new Date(lead.createdAt).getTime()); };
  const keep = other ? (keepOther ? { id: other.id, name: other.name } : { id: lead.id, name: lead.name }) : null;
  const drop = other ? (keepOther ? { id: lead.id, name: lead.name } : { id: other.id, name: other.name }) : null;
  const submit = async () => {
    if (!keep || !drop) return;
    setBusy(true); setError(null);
    try { await api('/leads/merge', { method: 'POST', body: { keepId: keep.id, mergeId: drop.id } }); onDone(keep.id, keep.name); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return <Modal title={`Merge ${lead.name} with another lead`} onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="primary" onClick={submit} disabled={busy || !other || !confirmed}>{busy ? 'Merging…' : 'Merge leads'}</Button></>}>
    <form onSubmit={(e) => { e.preventDefault(); if (other && confirmed && !busy) void submit(); }}>
      <div className="max-h-[calc(100dvh-17rem)] space-y-3 overflow-y-auto pr-1">
        <div><label className={LABEL} htmlFor="mg-q">Find the other lead by name</label>
          <input id="mg-q" ref={qRef} className={FIELD} value={q} maxLength={80} onChange={(e) => setQ(e.target.value)} autoComplete="off" placeholder="Type at least 2 letters" disabled={busy} /></div>
        <fieldset disabled={busy} className="space-y-1">
          <legend className="sr-only">Leads that may be the same person</legend>
          {!found && !error && <p>Looking…</p>}
          {found && !found.length && <p>{q.trim().length < 2 ? 'No other lead has the same phone number. Type a name to search.' : 'No other lead matches.'}</p>}
          {found?.map((c) => <label key={c.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line px-3 py-2 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/40">
            <input type="radio" name="merge-other" className="mt-1" checked={other?.id === c.id} onChange={() => pick(c)} />
            <span className="min-w-0 flex-1"><span className="flex flex-wrap items-center gap-2 text-sm text-ink">{c.name}{c.isSample && <SampleBadge label="Sample" />}
              {c.samePhone && <span className="rounded-full bg-warm-soft px-2 py-0.5 text-xs font-medium text-warm">Same phone number</span>}</span>
              <span className="block text-xs text-muted">{c.courseName ?? 'No course'} · {stageLabel(c.stage)} · {c.ownerName ?? 'Unassigned'} · {c.phone}</span></span></label>)}
        </fieldset>
        {other && keep && drop && <div className="space-y-3 border-t border-line pt-3">
          <fieldset className="space-y-1" disabled={busy}>
            <legend className="mb-1 text-xs font-medium text-ink">Which lead stays?</legend>
            {[{ id: lead.id, name: lead.name, other: false, older: new Date(lead.createdAt) <= new Date(other.createdAt) },
              { id: other.id, name: other.name, other: true, older: new Date(other.createdAt) < new Date(lead.createdAt) }].map((o) =>
              <label key={o.id} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line px-3 py-2 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/40">
                <input type="radio" name="merge-keep" className="mt-1" checked={keepOther === o.other} onChange={() => { setKeepOther(o.other); setConfirmed(false); }} />
                <span className="text-sm text-ink">{o.name}{o.older && <span className="ml-2 text-xs text-muted">older lead</span>}</span></label>)}
          </fieldset>
          <label className="flex cursor-pointer items-start gap-2 rounded-xl border border-line px-3 py-2 text-sm text-ink">
            <input type="checkbox" className="mt-0.5" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} disabled={busy} />
            <span>I know these two are the same person. Hide <strong>{drop.name}</strong> and keep <strong>{keep.name}</strong>.</span></label>
          <p className="text-xs text-muted">Nothing is deleted or moved. The hidden lead keeps its calls, chats and notes, which managers and admins can still open from {keep.name}. Its automatic calls and WhatsApp messages stop. If you undo the merge later, they stay stopped.</p>
        </div>}
      </div>
      {/* Outside the scrolling part, so a refusal is always in view next to the buttons. */}
      {error && <p role="alert" className="mt-3 text-sm text-hot">{error}</p>}
      <button type="submit" className="hidden" aria-hidden tabIndex={-1} />
    </form>
  </Modal>;
}

/**
 * Delete a lead: managers and admins. The lead is hidden and kept (an admin can restore it); this says plainly what stops before the person confirms.
 */
export function DeleteLeadModal({ lead, onClose, onDone }: { lead: Pick<Lead, 'id' | 'name' | 'isSample'>; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setError(null);
    try { await api(`/leads/${lead.id}/delete`, { method: 'POST' }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return <Modal title={`Delete ${lead.name}?`} onClose={() => !busy && onClose()}
    footer={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button variant="danger" onClick={submit} disabled={busy}>{busy ? 'Deleting…' : 'Delete lead'}</Button></>}>
    <p>The lead disappears from Leads, Pipeline, Home, Reports and every count.</p>
    <ul className="mt-2 list-disc space-y-1 pl-5">
      <li>Automatic calls and messages to this person stop. A call still waiting to go out is cancelled.</li>
      <li>Booked counselling or demo sessions and open to-dos on this lead are cancelled.</li>
      <li>The owner is told. The calls, chats, notes and history are kept, and an admin can restore the lead.</li>
    </ul>
    <p className="mt-2 text-sm text-muted">If the same number enquires again, it becomes a new lead.</p>
    {error && <p role="alert" className="mt-3 text-hot">{error}</p>}
  </Modal>;
}

interface DeletedItem { id: string; name: string; courseName: string | null; stage: string; isSample: boolean; deletedAt: string; deletedByName: string | null }

/** Admins only: the deleted leads (names only, no numbers), each with a Restore button. */
export function DeletedLeadsModal({ onClose, onRestored }: { onClose: () => void; onRestored: (name: string) => void }) {
  const [items, setItems] = useState<DeletedItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const load = () => api<{ items: DeletedItem[] }>('/leads/deleted').then((r) => { setItems(r.items); setError(null); }).catch((e) => setError(errText(e)));
  useEffect(() => { void load(); }, []);
  const restore = async (it: DeletedItem) => {
    setBusyId(it.id); setError(null);
    try { await api(`/leads/${it.id}/restore`, { method: 'POST' }); setItems((cur) => cur?.filter((x) => x.id !== it.id) ?? null); onRestored(it.name); }
    catch (e) { setError(errText(e)); }
    finally { setBusyId(null); }
  };
  return <Modal title="Deleted leads" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
    <p className="text-sm text-muted">Deleted leads are hidden, not erased. A restored lead comes back to the lists, but its automatic calls and messages stay stopped, and cancelled sessions and to-dos are not brought back.</p>
    <div className="mt-3 max-h-[calc(100dvh-20rem)] overflow-y-auto">
      {error && <p role="alert" className="mb-2 text-sm text-hot">{error}</p>}
      {!items && !error && <p className="text-sm text-muted" aria-busy="true">Loading…</p>}
      {items && items.length === 0 && <p className="rounded-xl border border-line px-3 py-6 text-center text-sm text-muted">No deleted leads.</p>}
      {items && items.length > 0 && <ul className="divide-y divide-line rounded-xl border border-line">
        {items.map((it) => <li key={it.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-ink">{it.name} {it.isSample && <SampleBadge />}</p>
            <p className="truncate text-xs text-muted">{it.courseName ?? 'No course'} · deleted {new Date(it.deletedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}{it.deletedByName ? ` by ${it.deletedByName}` : ''}</p>
          </div>
          <Button size="sm" onClick={() => restore(it)} disabled={busyId !== null} aria-label={`Restore ${it.name}`}><RotateCcw size={14} /> {busyId === it.id ? 'Restoring…' : 'Restore'}</Button>
        </li>)}
      </ul>}
    </div>
  </Modal>;
}
