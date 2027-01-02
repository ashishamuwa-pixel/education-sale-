'use client';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { NOTE_MAX } from '@crm/shared/domain';
import { ArrowLeft, CalendarCheck, Eye, FileText, GitMerge, Hand, Languages, MessageCircle, Pencil, Phone, PhoneCall, Trash2, UserPlus, UserRound } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { CALL_STATUS_LABEL, OUTCOME_LABEL, TEMPLATE_LABEL, ago, fmtDate, fmtDateTime, fmtDuration, fmtTime, languageLabel, sourceLabel } from '@/lib/format';
import { groupByDay, timelineTone, type TimelineTone } from '@/lib/timeline';
import { stageLabel } from '@crm/shared/stages';
import type { Call, Cycle, Lead, LeadNote, LeadProfile, MergedLead, Message, Session, TimelineItem } from '@/lib/types';
import { useMe } from './shell';
import { MessageBubble } from './message-bubble';
import { DayDots } from './day-dots';
import { BookModal } from './session-dialogs';
import { DoNotContactButton, EmailOptOutBanner, EmailOptOutButton, OptedOutBanner } from './contact-permission';
import { BOOKED_VIA, SessionActions, StateChip, stateOf, useCanAct } from './session-actions';
import { AssignModal, DeleteLeadModal, EditLeadModal, MergeModal } from './lead-dialogs';
import { TodosCard } from './todo-parts';
import { LeadFlow } from './flow-parts';
import { SALES_AUTOMATION_SHOWN } from './nav';
import { Transcript } from './transcript';
import { Avatar, Button, Card, cx, EmptyState, ErrorNote, ErrorState, Modal, SampleBadge, SimulatedBadge, Skeleton, StageChip, TempChip } from './ui';

type Tab = 'timeline' | 'notes' | 'calls' | 'whatsapp' | 'flow';

export function LeadProfileScreen({ id }: { id: string }) {
  const me = useMe();
  const [data, setData] = useState<LeadProfile | null>(null);
  const [error, setError] = useState<{ status: number; message: string } | null>(null);
  const [tab, setTab] = useState<Tab>('timeline');
  const [revealed, setRevealed] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const [confirmTakeover, setConfirmTakeover] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState('');   // kept here so switching tabs does not lose a half-written note

  const load = useCallback(() => {
    setError(null);
    api<LeadProfile>(`/leads/${id}`).then(setData).catch((e: ApiFailure) => setError({ status: e.status, message: e.message }));
  }, [id]);
  useEffect(load, [load]);

  if (error) return <div className="mx-auto max-w-xl pt-10">
    {error.status === 404
      ? <Card><EmptyState icon={<UserRound size={22} />} title="Lead not found" action={<Link href="/leads"><Button>Back to leads</Button></Link>}>It may not exist, or it belongs to someone else.</EmptyState></Card>
      : <Card><ErrorState message={error.message} onRetry={load} /></Card>}</div>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-32 w-full" /><div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-96" /><Skeleton className="h-96 lg:col-span-2" /></div></div>;

  const { lead, calls, messages, timeline, sessions, cycle, notes, todos, merged, mergedLeads } = data;
  const flow = data.flow ?? { on: false, steps: [] };
  const readOnly = !!merged;                                                  // a merged lead is only for looking at: nothing on it can be changed
  const mine = lead.ownerId === me.id && !readOnly;
  const canTakeOver = !readOnly && !lead.takenOverBy && !lead.optedOutAt && (me.role !== 'counsellor' || mine);
  const canReveal = !readOnly && lead.phoneMasked && me.role !== 'counsellor';
  const phone = revealed ?? lead.phone;
  const isManager = me.role !== 'counsellor';
  const isLead = isManager && !readOnly;                                      // managers and admins assign any lead
  const canTake = !readOnly && me.role === 'counsellor' && !lead.ownerId;                  // a counsellor can only take an unowned lead
  const canEdit = isLead || mine;
  const take = async () => {
    setBusy(true); setActionError(null); setNotice(null);
    try { await api(`/leads/${id}/owner`, { method: 'POST', body: { ownerId: me.id } }); setNotice('This lead is now yours.'); load(); }
    catch (e) { setActionError((e as Error).message); }
    finally { setBusy(false); }
  };

  const reveal = async () => {
    setRevealError(null);
    try { setRevealed((await api<{ phone: string }>(`/leads/${id}/reveal-phone`, { method: 'POST' })).phone); }
    catch (e) { setRevealError((e as Error).message); }
  };
  const takeOver = async () => {
    setBusy(true); setActionError(null);
    try { await api(`/leads/${id}/takeover`, { method: 'POST' }); setConfirmTakeover(false); load(); }
    catch (e) { setConfirmTakeover(false); setActionError((e as Error).message); }
    finally { setBusy(false); }
  };

  return <div className="mx-auto max-w-[1400px]">
    <Link href="/leads" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft size={16} /> Leads</Link>

    <Card className="p-5">
      <div className="flex flex-wrap items-start gap-4">
        <Avatar name={lead.name} size={56} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2"><h1 className="page-title">{lead.name}</h1>{lead.isSample && <SampleBadge />}</div>
          <div className="mt-2 flex flex-wrap items-center gap-2"><StageChip stage={lead.stage} /><TempChip temperature={lead.temperature} />
            {lead.courseName && <span className="rounded-full bg-sunken px-2.5 py-1 text-xs font-medium text-ink-2">{lead.courseName}</span>}</div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><Phone size={14} aria-hidden /><span className="tabular-nums text-ink">{phone}</span></span>
            {canReveal && !revealed && <Button size="sm" onClick={reveal} title="Showing a number is recorded in the audit log"><Eye size={14} /> Show number</Button>}
            {revealed && <span className="text-xs text-faint">Shown and logged</span>}
            {lead.phoneMasked && !canReveal && !revealed && <span className="text-xs text-faint">Only the lead's owner sees the number</span>}
          </div>
          {revealError && <p role="alert" className="mt-2 text-sm text-hot">{revealError}</p>}
        </div>
        <div className="max-sm:basis-full sm:text-right"><p className="text-sm text-muted">Owner: <span className="font-medium text-ink">{lead.ownerName ?? 'Unassigned'}</span></p></div>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4 empty:hidden" role="toolbar" aria-label="Actions for this lead">
            {canTake && <Button variant="primary" onClick={take} disabled={busy}><UserPlus size={16} /> Take this lead</Button>}
            {canTakeOver && <Button variant="primary" onClick={() => setConfirmTakeover(true)}><Hand size={16} /> Take over</Button>}
            {isLead && <Button onClick={() => setAssigning(true)}><UserPlus size={16} /> Assign</Button>}
            {canEdit && <Button onClick={() => setEditing(true)}><Pencil size={16} /> Edit details</Button>}
            {isLead && <Button onClick={() => setMerging(true)}><GitMerge size={16} /> Merge with another lead</Button>}
            {!readOnly && !lead.emailOptedOutAt && !lead.optedOutAt && lead.email && (isLead || mine) && <EmailOptOutButton leadId={lead.id} name={lead.name} onChanged={(m) => { setNotice(m); load(); }} onError={setActionError} />}
            {!readOnly && !lead.optedOutAt && (isLead || mine) && <DoNotContactButton leadId={lead.id} name={lead.name} onChanged={(m) => { setNotice(m); load(); }} onError={setActionError} />}
            {isLead && <Button variant="danger" className="md:ml-auto" onClick={() => setDeleting(true)}><Trash2 size={16} /> Delete lead</Button>}
      </div>
      {merged && <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-sunken px-4 py-3 text-sm text-ink">
        <GitMerge size={16} aria-hidden className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1">Merged into <Link href={`/leads/${merged.intoId}`} className="font-medium text-brand hover:underline">{merged.intoName}</Link>{merged.mergedByName ? ` by ${merged.mergedByName}` : ''} on {fmtDate(merged.mergedAt)}. This is a read-only copy of the lead's history: nothing here can be changed, and its automatic calls and messages have stopped.</span>
        <UndoMerge leadId={lead.id} name={lead.name} onUndone={() => { setNotice('Merge undone. The lead is back in the lists. Its automatic calls and messages stay stopped.'); router.replace(`/leads/${lead.id}`); load(); }} onError={setActionError} />
      </div>}
      {lead.optedOutAt && <OptedOutBanner leadId={lead.id} name={lead.name} since={lead.optedOutAt} canClear={isLead} onChanged={(m) => { setNotice(m); load(); }} onError={setActionError} />}
      {lead.emailOptedOutAt && !lead.optedOutAt && <EmailOptOutBanner leadId={lead.id} name={lead.name} since={lead.emailOptedOutAt} canClear={isLead} onChanged={(m) => { setNotice(m); load(); }} onError={setActionError} />}
      {lead.takenOverBy && <div className="mt-4 flex items-center gap-2 rounded-xl bg-violet-soft px-4 py-3 text-sm text-violet">
        <Hand size={16} aria-hidden /><span><strong>{lead.takenOverByName ?? 'A person'}</strong> took over{lead.takenOverAt ? ` ${ago(lead.takenOverAt)}` : ''}. Automatic calls and WhatsApp messages to this lead have stopped.</span></div>}
      {notice && <p role="status" className="mt-4 rounded-xl bg-good-soft px-4 py-3 text-sm text-good">{notice}</p>}
      {actionError && <div className="mt-4"><ErrorNote message={actionError} /></div>}
    </Card>

    <div className="mt-4 grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
      <div className="space-y-4">
        <DetailsCard data={data} />
        <TodosCard todos={todos} lead={{ id: lead.id, name: lead.name }} canWrite={!readOnly && (isLead || mine)} onChanged={load} />
        {mergedLeads.length > 0 && <MergedLeadsCard items={mergedLeads} canManage={isManager} onChanged={load} onError={setActionError} />}
        <SessionsCard sessions={sessions} lead={lead} onChanged={load} readOnly={readOnly} />
        <CycleCard cycle={cycle} />
      </div>
      <Card className="min-w-0 lg:col-span-2">
        <div role="tablist" aria-label="Activity" className="flex gap-1 overflow-x-auto border-b border-line px-3 pt-2">
          {([['timeline', 'Timeline', timeline.length], ['notes', 'Notes', notes.length], ['calls', 'AI calls', calls.length], ['whatsapp', 'WhatsApp', messages.length], ...(SALES_AUTOMATION_SHOWN ? [['flow', 'Flow', flow.steps.length] as const] : [])] as const).map(([k, label, n]) =>
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={cx('flex items-center gap-2 whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium transition', tab === k ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-ink')}>
              {label}<span className={cx('rounded-full px-2 py-0.5 text-xs', tab === k ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted')}>{n}</span></button>)}
        </div>
        <div className="p-4 sm:p-5" role="tabpanel">
          {tab === 'timeline' && <Timeline items={timeline} />}
          {tab === 'notes' && <Notes notes={notes} leadId={lead.id} canWrite={!readOnly && (isLead || mine)} unowned={!lead.ownerId} draft={draft} setDraft={setDraft} onAdded={load} />}
          {tab === 'calls' && <Calls calls={calls} />}
          {tab === 'flow' && <LeadFlow flow={flow} emails={data.emails ?? []} />}
          {tab === 'whatsapp' && <Chat messages={messages} leadId={lead.id} readOnly={readOnly} />}
        </div>
      </Card>
    </div>

    {assigning && <AssignModal leads={[{ id: lead.id, name: lead.name, ownerId: lead.ownerId, takenOver: !!lead.takenOverBy }]} onClose={() => setAssigning(false)}
      onDone={(r) => { setAssigning(false); setNotice(r.changed ? `Assigned to ${r.to}.` : `${r.to === 'the unassigned pool' ? 'Already unassigned' : 'Already with ' + r.to}. Nothing changed.`); load(); }} />}
    {merging && <MergeModal lead={lead} onClose={() => setMerging(false)} onDone={(keepId) => { setMerging(false); if (keepId === lead.id) { setNotice('Merged. The other lead is now hidden and its automatic messages have stopped.'); load(); } else router.push(`/leads/${keepId}`); }} />}
    {deleting && <DeleteLeadModal lead={lead} onClose={() => setDeleting(false)} onDone={() => { try { sessionStorage.setItem('crm-flash', 'Lead deleted. It is hidden everywhere and its automatic calls and messages have stopped. An admin can restore it.'); } catch { /* the notice is a courtesy */ } router.push('/leads'); }} />}
    {editing && <EditLeadModal lead={lead} onClose={() => setEditing(false)} onDone={() => { setEditing(false); setNotice('Details saved.'); load(); }} />}
    {confirmTakeover && <Modal title={`Take over ${lead.name}?`} onClose={() => !busy && setConfirmTakeover(false)}
      footer={<><Button onClick={() => setConfirmTakeover(false)} disabled={busy}>Cancel</Button><Button variant="primary" onClick={takeOver} disabled={busy}>{busy ? 'Taking over…' : 'Take over'}</Button></>}>
      Automatic calls and WhatsApp messages to this lead will stop, and the lead stays with you from here. This can't be undone from the app.
    </Modal>}
  </div>;
}

function Row({ icon, label, children }: { icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return <div className="flex gap-3 py-2.5"><span className="mt-0.5 text-faint" aria-hidden>{icon}</span>
    <div className="min-w-0 flex-1"><dt className="text-xs text-muted">{label}</dt><dd className="mt-0.5 break-words text-sm">{children}</dd></div></div>;
}
function DetailsCard({ data }: { data: LeadProfile }) {
  const l = data.lead;
  return <Card className="p-5"><h2 className="mb-1 font-semibold">Details</h2>
    <dl className="divide-y divide-line/70">
      <Row icon={<FileText size={16} />} label="Enquiry">{l.enquiry?.message ? <>“{l.enquiry.message}”</> : <span className="text-faint">No message</span>}{l.enquiry?.course && !l.courseName && <span className="block text-xs text-muted">Asked about: {l.enquiry.course}</span>}</Row>
      <Row icon={<Languages size={16} />} label="Language">{languageLabel(l.language)}</Row>
      <Row icon={<UserRound size={16} />} label="Source">{sourceLabel(l.source)}</Row>
      <Row icon={<PhoneCall size={16} />} label="Calls">{l.callAttempts ? `${l.callAttempts} ${l.callAttempts === 1 ? 'try' : 'tries'}${l.lastCallOutcome ? ` · last: ${OUTCOME_LABEL[l.lastCallOutcome] ?? 'Not answered'}` : ''}` : 'Not called yet'}</Row>
      <Row icon={<CalendarCheck size={16} />} label="Next step">{l.nextStep ?? '—'}</Row>
      <Row icon={<UserRound size={16} />} label="Email">{l.email ?? <span className="text-faint">Not given</span>}</Row>
      <Row icon={<CalendarCheck size={16} />} label="Created">{fmtDate(l.createdAt)}</Row>
    </dl></Card>;
}

function SessionsCard({ sessions, lead, onChanged, readOnly }: { sessions: Session[]; lead: Lead; onChanged: () => void; readOnly: boolean }) {
  const me = useMe();
  const canAct = useCanAct();
  const [booking, setBooking] = useState(false);
  const mayBook = !readOnly && (me.role !== 'counsellor' || lead.ownerId === me.id);   // a counsellor books for their own leads; managers and admins for any
  return <Card className="p-5"><div className="mb-3 flex items-center justify-between gap-2"><h2 className="font-semibold">Counselling</h2>
    {mayBook && <Button size="sm" onClick={() => setBooking(true)}>Book a session</Button>}</div>
    {sessions.length === 0 ? <p className="text-sm text-muted">No session booked yet.</p> :
      <ul className="space-y-3">{sessions.map((s) => {
        const state = stateOf(s.status, s.startsAt, s.durationMin);
        return <li key={s.id} className="rounded-xl border border-line p-3">
          <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{s.kind === 'demo_lecture' ? 'Demo lecture' : 'Counselling session'}</span>
            <StateChip state={state} />{s.simulated && <SimulatedBadge />}</div>
          <p className="mt-1 text-sm">{fmtDateTime(s.startsAt)} · {s.durationMin} min</p>
          <p className="text-xs text-muted">{s.counsellorName ? `With ${s.counsellorName}` : 'Counsellor not set'} · booked {BOOKED_VIA[s.bookedVia] ?? s.bookedVia}</p>
          {s.note && <p className="mt-1 text-xs text-faint">Note: {s.note}</p>}
          <div className="mt-2"><SessionActions session={{ id: s.id, name: lead.name, kind: s.kind, startsAt: s.startsAt, durationMin: s.durationMin, counsellorId: s.counsellorId, counsellorName: s.counsellorName, note: s.note }}
            state={state} canAct={!readOnly && canAct(s, lead.ownerId)} onChanged={onChanged} /></div>
        </li>;
      })}</ul>}
    {booking && <BookModal lead={{ id: lead.id, name: lead.name, ownerId: lead.ownerId, ownerName: lead.ownerName }} onClose={() => setBooking(false)} onDone={() => { setBooking(false); onChanged(); }} />}
  </Card>;
}

const CLOSE_LABEL: Record<string, string> = { booked: 'Closed: counselling booked', replied: 'Closed: the lead replied', silent: 'Closed: no reply after Day 21', taken_over: 'Closed: a person took over', stage_changed: 'Closed: a person moved the lead', opted_out: 'Closed: asked not to be contacted' };
function CycleCard({ cycle }: { cycle: Cycle | null }) {
  return <Card className="p-5"><h2 className="mb-3 font-semibold">Follow-up cycle</h2>
    {!cycle ? <p className="text-sm text-muted">The cycle starts after the first WhatsApp messages go out.</p> : <>
      <DayDots lastDaySent={cycle.lastDaySent} />
      <p className="mt-3 text-sm text-muted">{cycle.closedAt ? <>{CLOSE_LABEL[cycle.closeReason ?? ''] ?? 'Closed'} · {ago(cycle.closedAt)}</> : 'Running. The next message goes out on schedule.'}</p>
      <Link href="/follow-ups" className="mt-2 inline-block text-sm font-medium text-brand hover:underline">All follow-ups</Link></>}
  </Card>;
}

const KIND_ICON: Record<string, React.ReactNode> = { ai_call: <PhoneCall size={14} />, call: <Phone size={14} />, whatsapp: <MessageCircle size={14} />, counselling: <CalendarCheck size={14} />, takeover: <Hand size={14} />, merge: <GitMerge size={14} /> };
const TONE_CLS: Record<TimelineTone, string> = {
  violet: 'bg-violet-soft text-violet', good: 'bg-good-soft text-good', cool: 'bg-cool-soft text-cool', warm: 'bg-warm-soft text-warm', brand: 'bg-brand-soft text-brand', plain: 'bg-sunken text-muted',
};
/** Everything that happened to the lead, newest first, in days. The dot's colour follows the kind of event; the words always say what it was. */
function Timeline({ items }: { items: TimelineItem[] }) {
  const [now] = useState(() => Date.now());
  if (!items.length) return <EmptyState title="Nothing has happened yet">Every call, message and change shows up here.</EmptyState>;
  return <div className="space-y-6">{groupByDay(items, now).map((g) => <section key={g.key + g.items[0]!.id} aria-label={g.label}>
    <h3 className="eyebrow mb-3">{g.label}</h3>
    <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-[11px] before:top-2 before:w-px before:bg-line">{g.items.map((t) => <li key={t.id} className="relative flex gap-3">
      <span className={cx('relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full ring-4 ring-card', TONE_CLS[timelineTone(t.kind)])} aria-hidden>{KIND_ICON[t.kind] ?? <span className="size-1.5 rounded-full bg-current" />}</span>
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-3"><p className="text-sm font-medium">{t.title}</p><time dateTime={t.at} className="shrink-0 pt-0.5 text-xs tabular-nums text-faint">{fmtTime(t.at)}</time></div>
        {t.body && <p className="mt-0.5 text-sm text-muted">{t.body}</p>}
        <p className="mt-0.5 text-xs text-faint">{t.actorName}</p></div>
    </li>)}</ol></section>)}</div>;
}

function Notes({ notes, leadId, canWrite, unowned, draft, setDraft, onAdded }: { notes: LeadNote[]; leadId: string; canWrite: boolean; unowned: boolean; draft: string; setDraft: (v: string) => void; onAdded: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const empty = draft.trim().length === 0;
  const save = async () => {
    if (empty || busy) return;
    setBusy(true); setError(null);
    try { await api(`/leads/${leadId}/notes`, { method: 'POST', body: { body: draft } }); setDraft(''); onAdded(); }
    catch (e) { setError((e as Error).message); }   // the text stays in the box, so nothing typed is lost
    finally { setBusy(false); }
  };
  return <div>
    {canWrite ? <div className="mb-5">
      <label htmlFor="note-text" className="mb-1 block text-xs font-medium text-ink">Add a note</label>
      <textarea id="note-text" value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={NOTE_MAX} placeholder="What should the next person know about this lead?"
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); void save(); } }}
        className="w-full rounded-xl border border-line bg-card px-3 py-2 text-sm text-ink outline-none focus:border-brand" />
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted">Everyone who can see this lead can read the note. Don't paste phone numbers or passwords.<span className="ml-2 tabular-nums text-faint">{draft.length}/{NOTE_MAX}</span></p>
        <Button size="sm" variant="primary" onClick={save} disabled={empty || busy}>{busy ? 'Saving…' : 'Add note'}</Button>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-hot">{error}</p>}
    </div> : <p className="mb-5 rounded-xl bg-sunken/70 px-3 py-2 text-xs text-muted">{unowned ? 'Take this lead to add notes.' : 'Only the lead\'s owner, managers and admins can add notes.'}</p>}
    {notes.length === 0 ? <EmptyState icon={<FileText size={22} />} title="No notes yet">Notes are a place for what a person learned that the automatic messages cannot know. They cannot be edited or deleted, so add a correcting note if something changes.</EmptyState>
      : <ul className="space-y-3" aria-label="Notes">{notes.map((n) => <li key={n.id} className="rounded-xl border border-line p-4">
        <p className="whitespace-pre-wrap text-sm [overflow-wrap:anywhere]">{n.body}</p>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-xs text-faint">{n.authorName} · {fmtDateTime(n.at)}{n.isSample && <SampleBadge label="Sample" />}</p></li>)}</ul>}
  </div>;
}

function Calls({ calls }: { calls: Call[] }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!calls.length) return <EmptyState icon={<PhoneCall size={22} />} title="No AI calls yet">The first call goes out about 2 minutes after the lead arrives, between 9 AM and 8 PM.</EmptyState>;
  return <ul className="space-y-3">{calls.map((c) => <li key={c.id} className="rounded-xl border border-line p-4">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold">Call {c.attempt}</span>
      <span className={cx('rounded-full px-2 py-0.5 text-xs font-medium', c.status === 'answered' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}>{CALL_STATUS_LABEL[c.status] ?? c.status}</span>
      {c.temperature && <TempChip temperature={c.temperature} />}{c.simulated && <SimulatedBadge />}
    </div>
    <p className="mt-1.5 text-sm text-muted">{c.startedAt ? fmtDateTime(c.startedAt) : ''}{c.durationSec ? ` · ${fmtDuration(c.durationSec)}` : ''}{c.outcome ? ` · ${OUTCOME_LABEL[c.outcome] ?? c.outcome}` : ''}{c.language ? ` · ${languageLabel(c.language)}` : ''}</p>
    {c.summary && <p className="mt-2 text-sm">{c.summary}</p>}
    {c.transcript && <><Button size="sm" variant="ghost" className="mt-2 -ml-2" onClick={() => setOpen(open === c.id ? null : c.id)} aria-expanded={open === c.id}>{open === c.id ? 'Hide transcript' : 'Show transcript'}</Button>
      {open === c.id && <div className="mt-2"><Transcript text={c.transcript} /></div>}</>}
  </li>)}</ul>;
}

function Chat({ messages, leadId, readOnly }: { messages: Message[]; leadId: string; readOnly: boolean }) {
  if (!messages.length) return <EmptyState icon={<MessageCircle size={22} />} title="No WhatsApp messages yet">A thank-you with the brochure goes out after the call ends.</EmptyState>;
  return <div>
    {messages.some((m) => m.simulated) && <p className="mb-4 rounded-xl bg-sunken/70 px-3 py-2 text-xs text-muted">These messages were made by the simulated engine. Nothing was sent to a real phone.</p>}
    {!readOnly && <p className="mb-4 text-sm"><Link href={`/inbox?lead=${leadId}`} className="font-medium text-brand hover:underline">Open in the Inbox</Link><span className="text-muted"> to reply.</span></p>}
    <ul className="space-y-3">{messages.map((m) => <MessageBubble key={m.id} m={m} />)}</ul>
  </div>;
}

/** Undo a merge (managers and admins). Asks first, and says the automatic calls and messages stay stopped. */
function UndoMerge({ leadId, name, onUndone, onError }: { leadId: string; name: string; onUndone: () => void; onError: (m: string) => void }) {
  const me = useMe();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  if (me.role === 'counsellor') return null;
  const go = async () => {
    setBusy(true);
    try { await api(`/leads/${leadId}/unmerge`, { method: 'POST' }); setAsking(false); onUndone(); }
    catch (e) { setAsking(false); onError((e as Error).message); }
    finally { setBusy(false); }
  };
  return <>
    <Button size="sm" onClick={() => setAsking(true)}>Undo merge</Button>
    {asking && <Modal title={`Undo the merge of ${name}?`} onClose={() => !busy && setAsking(false)}
      footer={<><Button onClick={() => setAsking(false)} disabled={busy}>Cancel</Button><Button variant="primary" onClick={go} disabled={busy}>{busy ? 'Undoing…' : 'Undo merge'}</Button></>}>
      {name} comes back into the lists exactly as it was. Its automatic calls and WhatsApp messages stay stopped, so ask someone to follow up by hand.
    </Modal>}
  </>;
}

/** The leads that were merged into this one. Everyone who can see this lead sees the list; managers and admins can open each one (read-only) and undo. */
function MergedLeadsCard({ items, canManage, onChanged, onError }: { items: MergedLead[]; canManage: boolean; onChanged: () => void; onError: (m: string) => void }) {
  return <Card className="p-5"><h2 className="mb-1 font-semibold">Merged leads</h2>
    <p className="mb-3 text-xs text-muted">Duplicates of this person that were merged into this lead. They are hidden from the lists.</p>
    <ul className="space-y-3">{items.map((m) => <li key={m.id} className="rounded-xl border border-line p-3">
      <div className="flex flex-wrap items-center gap-2"><span className="text-sm font-medium">{m.name}</span>{m.isSample && <SampleBadge label="Sample" />}</div>
      <p className="text-xs text-muted">{m.courseName ?? 'No course'} · {stageLabel(m.stage)}</p>
      <p className="text-xs text-faint">Merged {fmtDate(m.mergedAt)}{m.mergedByName ? ` by ${m.mergedByName}` : ''}</p>
      {canManage && <div className="mt-2 flex flex-wrap items-center gap-2">
        <Link href={`/leads/${m.id}`} className="text-sm font-medium text-brand hover:underline">View (read-only)</Link>
        <UndoMerge leadId={m.id} name={m.name} onUndone={onChanged} onError={onError} /></div>}
    </li>)}</ul></Card>;
}
