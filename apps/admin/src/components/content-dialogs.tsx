'use client';
import { useMemo, useState } from 'react';
import { CalendarDays, Sparkles } from 'lucide-react';
import { FLOW_STAGE_LABEL, type FlowStage } from '@crm/shared/flow';
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_LABEL, MESSAGE_STATUS_LABEL, renderMessage, type MessageChannel, type MessageLanguage } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { boardCards, dayLabel, type BoardSection } from '@/lib/content-board';
import type { AiDraft, MessagesData } from '@/lib/types';
import { PictureThumb } from './carousel-parts';
import { FILTER_SELECT } from './filter-ui';
import { Button, cx, Modal } from './ui';

const LABEL = 'mb-1 block text-xs font-medium text-muted';
const FIELD = 'w-full rounded-lg border border-line-2/70 bg-card px-2.5 py-2 text-sm text-ink shadow-sm focus:border-brand';

/** What a lead would see: the approved messages of this channel, day by day, exactly as they would be read (a made-up first name and the course chosen). Words that are not approved are not shown as sent. */
export function CustomerViewModal({ sections, channel, courseName, language, onClose }: { sections: BoardSection[]; channel: MessageChannel; courseName: string; language: MessageLanguage; onClose: () => void }) {
  const fill = (t: string) => renderMessage(t, { firstName: 'Asha', course: courseName });
  const shown = sections.map((s) => ({ ...s, cards: s.cards.filter((c) => c.day !== null) })).filter((s) => s.cards.length);
  return <Modal title="Customer view" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
    <p className="mb-3 text-sm text-muted">What a lead would read on {channel === 'email' ? 'email' : channel === 'rcs' ? 'RCS' : 'WhatsApp'}, in {MESSAGE_LANGUAGE_LABEL[language]}, for a lead called Asha{courseName !== 'your course' ? ` asking about ${courseName}` : ''}. Only approved messages would go out. Nothing is sent from here.</p>
    {shown.length === 0 ? <p className="rounded-xl bg-sunken px-4 py-6 text-center text-sm text-muted">The Timeline has no {channel === 'email' ? 'email' : channel === 'rcs' ? 'RCS' : 'WhatsApp'} steps yet.</p>
      : <div className="max-h-[60vh] space-y-5 overflow-y-auto rounded-2xl bg-sunken p-3 sm:p-4">
        {shown.map((s) => <section key={s.id} aria-label={s.title}>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted">{s.title}</h3>
          <div className="space-y-3">
            {s.cards.map((c) => <div key={c.key}>
              <p className="mb-1 text-[11px] font-medium text-faint">{dayLabel(c.day!)} · {c.label}</p>
              {c.message && c.state === 'approved' && ((c.message.video && c.message.video.status !== 'approved') || (c.message.carousel && c.message.carousel.status !== 'approved'))
                ? <p className="rounded-xl border border-dashed border-line-2 px-3 py-2 text-xs text-muted">Skipped: this message carries a {c.message.video && c.message.video.status !== 'approved' ? 'video' : 'carousel'} that is not approved yet.</p>
              : c.message && c.state === 'approved'
                ? channel === 'email'
                  ? <div className="rounded-xl bg-card p-3 text-sm shadow-card"><p className="font-semibold">{fill(c.message.subject ?? '')}</p>{c.message.picture && <PictureThumb id={c.message.picture.id} alt={`Picture: ${c.message.picture.name}`} className="mt-2 max-h-48 w-auto max-w-full" />}<p className="mt-2 whitespace-pre-wrap text-ink-2">{fill(c.message.parts[0] ?? '')}</p></div>
                  : <div className="space-y-1">{c.message.picture && <PictureThumb id={c.message.picture.id} alt={`Picture: ${c.message.picture.name}`} className="max-h-48 w-auto max-w-[88%] rounded-2xl rounded-tl-sm" />}{c.message.parts.map((p, i) => <div key={i} className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-tl-sm bg-good-soft px-3 py-2 text-sm text-ink">{fill(p)}</div>)}
                    {c.message.buttons.length > 0 && <div className="flex flex-wrap gap-1.5" aria-label="Buttons">{c.message.buttons.map((b) => <span key={b} className="rounded-full border border-line bg-card px-3 py-1 text-xs text-brand">{b}</span>)}</div>}
                    {c.message.video && <div className="max-w-[88%] rounded-2xl rounded-tl-sm bg-good-soft px-3 py-2 text-xs text-ink-2">Video: {c.message.video.name}</div>}
                    {c.message.carousel && <div className="max-w-[88%] rounded-2xl rounded-tl-sm bg-good-soft px-3 py-2 text-xs text-ink-2">Carousel: {c.message.carousel.name}, {c.message.carousel.cards} cards (swipe)</div>}</div>
                : <p className="rounded-xl border border-dashed border-line-2 px-3 py-2 text-xs text-muted">{c.message ? `Not sent yet: this message is ${MESSAGE_STATUS_LABEL[c.message.status].toLowerCase()}, not approved.` : 'Nothing is written for this step yet.'}</p>}
            </div>)}
          </div>
        </section>)}
      </div>}
  </Modal>;
}

/** The Timeline days of this channel in date order, each with the message and where it stands. */
export function CalendarModal({ sections, onClose, onOpen }: { sections: BoardSection[]; onClose: () => void; onOpen: (key: string) => void }) {
  const rows = boardCards(sections).filter((c) => c.day !== null).sort((a, b) => a.day! - b.day! || a.stage.localeCompare(b.stage));
  const days = [...new Set(rows.map((r) => r.day!))];
  return <Modal title="Calendar" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Close</Button>}>
    <p className="mb-3 text-sm text-muted">Every day of the Timeline that uses this channel. Days count from the day a lead enters the stage. Choose a row to open its card.</p>
    {days.length === 0 ? <p className="rounded-xl bg-sunken px-4 py-6 text-center text-sm text-muted">The Timeline has no steps for this channel yet.</p>
      : <ol className="max-h-[60vh] space-y-3 overflow-y-auto">
        {days.map((d) => <li key={d}>
          <p className="mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted"><CalendarDays size={13} aria-hidden /> {dayLabel(d)}</p>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {rows.filter((r) => r.day === d).map((r) => <li key={r.key}><button type="button" onClick={() => { onOpen(r.key); onClose(); }} className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-sunken">
              <span className="min-w-0"><span className="font-medium">{r.label}</span> <span className="text-xs text-muted">{FLOW_STAGE_LABEL[r.stage]}</span></span>
              <span className={cx('rounded-full px-2.5 py-0.5 text-xs font-medium', r.state === 'approved' ? 'bg-good-soft text-good' : r.state === 'in_review' ? 'bg-warm-soft text-warm' : 'bg-sunken text-muted')}>{r.state === 'empty' ? 'Empty' : MESSAGE_STATUS_LABEL[r.state]}</span>
            </button></li>)}
          </ul>
        </li>)}
      </ol>}
  </Modal>;
}

/** "Write with AI": the existing writing helper, for a Timeline step that has no message yet. The result is a draft to read, never saved or sent until the person presses Save as draft. */
export function WriteWithAiModal({ data, channel, language: startLanguage, courseId, onSaved, onClose }: {
  data: MessagesData; channel: MessageChannel; language: MessageLanguage; courseId: string | 'all'; onSaved: (d: MessagesData, id: string) => void; onClose: () => void;
}) {
  const [language, setLanguage] = useState<MessageLanguage>(startLanguage);
  const [stepKey, setStepKey] = useState('');
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ subject: string; parts: string[]; warnings: string[] } | null>(null);
  const email = channel === 'email'; const single = email || channel === 'rcs';
  const steps = useMemo(() => {
    // Steps with no message at all in the chosen language (the board may be showing another language).
    const have = new Set(data.items.filter((m) => m.channel === channel && m.language === language).map((m) => `${m.stage}|${m.name.trim().toLowerCase()}`));
    const fromPlan = [...new Map(data.plan.filter((p) => p.channel === channel).map((p) => [`${p.stage}|${p.label.trim().toLowerCase()}`, { stage: p.stage as FlowStage, label: p.label }])).entries()];
    return fromPlan.filter(([k]) => !have.has(k)).map(([k, v]) => ({ key: k, ...v }));
  }, [data.items, data.plan, channel, language]);
  const chosen = steps.find((s) => s.key === stepKey) ?? null;

  const write = async () => {
    if (!chosen) return; setBusy(true); setError(null);
    try {
      const r = await api<AiDraft>('/templates/ai-draft', { method: 'POST', body: { channel, stage: chosen.stage, name: chosen.label, language, courseId: courseId === 'all' ? null : courseId, brief } });
      setDraft({ subject: r.subject ?? '', parts: r.parts.length ? r.parts : [''], warnings: r.warnings ?? [] });
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not get a draft'); }
    finally { setBusy(false); }
  };
  const save = async () => {
    if (!chosen || !draft) return; setBusy(true); setError(null);
    try {
      const body = { channel, stage: chosen.stage, name: chosen.label, language, courseId: courseId === 'all' ? null : courseId, subject: email ? draft.subject.trim() : null, parts: single ? [draft.parts[0] ?? ''] : draft.parts.map((p) => p.trim()).filter(Boolean) };
      const r = await api<MessagesData & { id: string }>('/templates', { method: 'POST', body });
      onSaved(r, r.id);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the message'); setBusy(false); }
  };

  return <Modal title="Write with AI" onClose={busy ? () => undefined : onClose} footer={<>
    <Button onClick={onClose} disabled={busy}>Cancel</Button>
    {data.aiAvailable && (draft ? <><Button onClick={() => setDraft(null)} disabled={busy}>Write again</Button><Button variant="primary" onClick={save} disabled={busy || !draft.parts.some((p) => p.trim())}>{busy ? 'Saving…' : 'Save as draft'}</Button></>
      : <Button variant="primary" onClick={write} disabled={busy || !chosen || brief.trim().length < 3}><Sparkles size={16} /> {busy ? 'Writing…' : 'Write a draft'}</Button>)}</>}>
    {!data.aiAvailable ? <div className="space-y-2 text-sm"><p>AI writing help is switched off on the server, so nothing can be written here.</p>
      <p className="text-muted">It is switched on by adding a writing key (<code>ANTHROPIC_API_KEY</code>) in Render. It is never needed: open any card and write the message yourself.</p></div>
      : draft ? <div className="space-y-3">
        <p role="status" className="rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm">Written by AI for “{chosen?.label}”. Read every word before you save: it can get things wrong, and it does not know your fees, dates or offers. Nothing is saved or sent yet.</p>
        {email && <div><label className={LABEL} htmlFor="wa-subject">Subject</label><input id="wa-subject" className={cx(FIELD, 'h-9 py-0')} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></div>}
        {(single ? [draft.parts[0] ?? ''] : draft.parts).map((p, i) => <div key={i}><label className={LABEL} htmlFor={`wa-part-${i}`}>{single ? 'Body' : `Part ${i + 1}`}</label>
          <textarea id={`wa-part-${i}`} rows={email ? 7 : 3} className={FIELD} value={p} onChange={(e) => setDraft({ ...draft, parts: draft.parts.map((x, j) => (j === i ? e.target.value : x)) })} /></div>)}
        {draft.warnings.length > 0 && <ul className="space-y-1 rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm">{draft.warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        {error && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
      </div>
      : <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className={LABEL} htmlFor="wa-lang">Language</label><select id="wa-lang" className={cx(FILTER_SELECT, 'w-full')} value={language} onChange={(e) => { setLanguage(e.target.value as MessageLanguage); setStepKey(''); }}>{MESSAGE_LANGUAGES.map((l) => <option key={l} value={l}>{MESSAGE_LANGUAGE_LABEL[l]}</option>)}</select></div>
          <div><label className={LABEL} htmlFor="wa-step">Timeline step to write for</label>
            <select id="wa-step" className={cx(FILTER_SELECT, 'w-full')} value={stepKey} onChange={(e) => setStepKey(e.target.value)} disabled={steps.length === 0}>
              <option value="">{steps.length ? 'Choose a step' : 'Every step has a message'}</option>{steps.map((s) => <option key={s.key} value={s.key}>{FLOW_STAGE_LABEL[s.stage]}: {s.label}</option>)}</select></div>
        </div>
        <div><label className={LABEL} htmlFor="wa-brief">What is this message for? A few words, no names or phone numbers</label>
          <textarea id="wa-brief" rows={2} maxLength={500} className={FIELD} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="for example: a warm hello after they fill the form, ask when we can call" /></div>
        <p className="text-xs text-muted">Only these words, the stage, the language and the course name are sent to the AI. Nothing about any lead. The result is a draft that someone must read and approve.</p>
        {error && <p role="alert" className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
      </div>}
  </Modal>;
}

