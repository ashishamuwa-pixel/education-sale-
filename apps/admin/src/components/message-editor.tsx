'use client';
import { useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Sparkles } from 'lucide-react';
import { FLOW_STAGES, FLOW_STAGE_HINT, FLOW_STAGE_LABEL, type FlowStage } from '@crm/shared/flow';
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_LABEL, MESSAGE_LIMITS, MESSAGE_STATUS_HELP, MESSAGE_STATUS_LABEL, checkButtons, checkMessage, checkMove, messageWarnings, movesFrom, renderMessage, type MessageChannel, type MessageLanguage, type MessageStatus } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { cleanParts } from '@/lib/messages';
import { ago } from '@/lib/format';
import type { AiDraft, MessageItem, MessagesData } from '@/lib/types';
import { PictureThumb } from './carousel-parts';
import { MessageCarouselTile, MessageVideo } from './media-preview';
import { Button, Card, cx, Modal, SampleBadge } from './ui';

const FIELD = 'h-10 w-full rounded-xl border border-line bg-card px-3 text-sm text-ink outline-none focus:border-brand disabled:bg-sunken disabled:text-muted';
const AREA = 'w-full rounded-xl border border-line bg-card px-3 py-2 text-sm text-ink outline-none focus:border-brand disabled:bg-sunken disabled:text-muted';
const LABEL = 'mb-1 block text-xs font-medium text-muted';

export const STATUS_STYLE: Record<MessageStatus, string> = { draft: 'bg-sunken text-muted', in_review: 'bg-warm-soft text-warm', approved: 'bg-good-soft text-good', retired: 'bg-sunken text-faint' };
export const StatusChip = ({ status }: { status: MessageStatus }) => <span className={cx('rounded-full px-2.5 py-0.5 text-xs font-medium', STATUS_STYLE[status])}>{MESSAGE_STATUS_LABEL[status]}</span>;

const MOVE_LABEL: Record<MessageStatus, string> = { draft: 'Send back to draft', in_review: 'Send for review', approved: 'Approve', retired: 'Retire' };

export interface EditorProps {
  item: MessageItem | null;                                 // null: a new message
  defaults: { channel: MessageChannel; stage: FlowStage; language: MessageLanguage; /** A name to start with, for a message written from an empty Timeline step. */ name?: string };
  data: MessagesData; meId: string; role: 'admin' | 'manager' | 'counsellor';
  onData: (d: MessagesData, selectId?: string) => void; onClose: () => void;
  /** Show the editor as a large popup (words on the left, what the customer sees on the right) instead of a panel. `nav` adds previous and next. */
  popup?: boolean; nav?: { onPrev?: () => void; onNext?: () => void };
}

/** The editor for one message: the words, a phone or email preview, the review buttons, and (when the server has a key) a helper that writes a first draft. */
export function MessageEditor({ item, defaults, data, meId, role, onData, onClose, popup, nav }: EditorProps) {
  const channel = item?.channel ?? defaults.channel;
  const email = channel === 'email'; const rcs = channel === 'rcs'; const single = email || rcs;   // an email and an RCS message have one body; a WhatsApp message has up to three parts
  const [stage, setStage] = useState<FlowStage>(item?.stage ?? defaults.stage);
  const [name, setName] = useState(item?.name ?? defaults.name ?? '');
  const [language, setLanguage] = useState<MessageLanguage>(item?.language ?? defaults.language);
  const [courseId, setCourseId] = useState<string>(item?.courseId ?? '');
  const [subject, setSubject] = useState(item?.subject ?? '');
  const [parts, setParts] = useState<string[]>(item?.parts ?? ['']);
  const [busy, setBusy] = useState(false);
  const [videoId, setVideoId] = useState<string>(item?.video?.id ?? '');
  const [carouselId, setCarouselId] = useState<string>(item?.carousel?.id ?? '');
  const [pictureId, setPictureId] = useState<string>(item?.picture?.id ?? '');
  const [buttons, setButtons] = useState<string[]>(item?.buttons ?? []);
  const [error, setError] = useState<string | null>(null);
  const [ask, setAsk] = useState<'approved' | 'retired' | null>(null);
  const [brief, setBrief] = useState('');
  const [writing, setWriting] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const focused = useRef<{ kind: 'subject' } | { kind: 'part'; i: number }>({ kind: 'part', i: 0 });
  const canEdit = data.canEdit;
  const status: MessageStatus = item?.status ?? 'draft';

  const draft = useMemo(() => ({ channel, stage, name, language, courseId: courseId || null, subject: email ? subject : null, parts: single ? [parts[0] ?? ''] : cleanParts(parts) }), [channel, stage, name, language, courseId, subject, parts, email]);
  const problem = checkMessage(draft);
  const warnings = useMemo(() => messageWarnings(draft), [draft]);
  const dirty = !item || item.stage !== stage || item.name !== name.trim() || item.language !== language || (item.courseId ?? '') !== courseId || (item.subject ?? '') !== (email ? subject.trim() : '')
    || JSON.stringify(item.parts) !== JSON.stringify(draft.parts.map((p) => p.trim()));
  const bodyLimit = email ? MESSAGE_LIMITS.bodyMax : rcs ? MESSAGE_LIMITS.rcsBodyMax : MESSAGE_LIMITS.partMax;
  const buttonsProblem = rcs ? checkButtons(buttons.map((b) => b.trim()).filter(Boolean)) : null;
  const buttonsDirty = !!item && JSON.stringify(item.buttons) !== JSON.stringify(buttons.map((b) => b.trim()).filter(Boolean));
  const courseName = data.courses.find((c) => c.id === courseId)?.name ?? 'your course';
  const suggestions = data.steps.filter((s) => s.stage === stage && s.channel === channel).map((s) => s.label);

  const put = async () => {
    setBusy(true); setError(null);
    try {
      const body = { ...draft, name: name.trim(), subject: email ? subject.trim() : null, version: item?.version };
      const r = await api<MessagesData & { id: string }>(item ? `/templates/${item.id}` : '/templates', { method: item ? 'PUT' : 'POST', body });
      onData(r, r.id); setAiNote(null);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not save the message'); }
    finally { setBusy(false); }
  };
  const move = async (to: MessageStatus) => {
    if (!item) return; setBusy(true); setError(null);
    try { onData(await api<MessagesData>(`/templates/${item.id}/status`, { method: 'POST', body: { to } }), item.id); setAsk(null); }
    catch (e) { setAsk(null); setError(e instanceof Error ? e.message : 'Could not change the message'); }
    finally { setBusy(false); }
  };
  const putVideo = async () => {
    if (!item) return; setBusy(true); setError(null);
    try { await api(`/templates/${item.id}/video`, { method: 'PUT', body: { videoId: videoId || null } }); onData(await api<MessagesData>('/templates'), item.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the video'); }
    finally { setBusy(false); }
  };
  const putButtons = async () => {
    if (!item) return; setBusy(true); setError(null);
    try { onData(await api<MessagesData>(`/templates/${item.id}/buttons`, { method: 'PUT', body: { buttons: buttons.map((b) => b.trim()).filter(Boolean) } }), item.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the buttons'); }
    finally { setBusy(false); }
  };
  const putPicture = async () => {
    if (!item) return; setBusy(true); setError(null);
    try { await api(`/templates/${item.id}/image`, { method: 'PUT', body: { imageId: pictureId || null } }); onData(await api<MessagesData>('/templates'), item.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the picture'); }
    finally { setBusy(false); }
  };
  const putCarousel = async () => {
    if (!item) return; setBusy(true); setError(null);
    try { await api(`/templates/${item.id}/carousel`, { method: 'PUT', body: { carouselId: carouselId || null } }); onData(await api<MessagesData>('/templates'), item.id); }
    catch (e) { setError(e instanceof Error ? e.message : 'Could not change the carousel'); }
    finally { setBusy(false); }
  };
  const write = async () => {
    setWriting(true); setError(null);
    try {
      const r = await api<AiDraft>('/templates/ai-draft', { method: 'POST', body: { channel, stage, name: name.trim() || suggestions[0] || 'Message', language, courseId: courseId || null, brief } });
      if (single) { if (email) setSubject(r.subject ?? ''); setParts([r.parts[0] ?? '']); } else setParts(r.parts.length ? r.parts : ['']);
      if (!name.trim()) setName(suggestions[0] ?? '');
      setAiNote('Written by AI. Read every word before you save: it can get things wrong, and it does not know your fees, dates or offers.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not get a draft'); }
    finally { setWriting(false); }
  };
  const insert = (word: string) => {
    const f = focused.current;
    if (f.kind === 'subject') setSubject((s) => s + word); else setParts((p) => p.map((x, i) => (i === f.i ? x + word : x)));
  };
  const setPart = (i: number, v: string) => setParts((p) => p.map((x, j) => (j === i ? v : x)));

  const preview = (t: string) => renderMessage(t, { firstName: 'Asha', course: courseName });
  const moves = item ? movesFrom(status).map((to) => ({ to, why: canEdit ? checkMove(status, to, role, item.updatedBy === meId) : 'Only a manager or an admin can change a message' })) : [];

  const headerEl = (<>
    <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="text-lg font-semibold">{item ? item.name : 'New message'}</h2>{item && <StatusChip status={status} />}{item?.isSample && <SampleBadge label="Sample wording" />}</div>
        {item && <p className="mt-1 text-xs text-muted">{MESSAGE_STATUS_HELP[status]} Last edited {ago(item.updatedAt)}{item.updatedByName ? ` by ${item.updatedByName}` : ''}{status === 'approved' && item.approvedByName ? `. Approved by ${item.approvedByName}` : ''}.</p>}</div>
      <Button size="sm" onClick={onClose}>Close</Button>
    </div>
  </>);
  const noticesEl = (<>
    {item?.isSample && <p className="mb-4 rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm">This is sample wording made for testing. Rewrite it in your own words before you approve it.</p>}
    {canEdit && status !== 'draft' && item && <p className="mb-4 rounded-xl bg-sunken px-4 py-3 text-sm text-ink-2">Saving a change sends this message back to draft, and it must be approved again.</p>}
  </>);
  const gridEl = (<>
    <div className="grid gap-3 sm:grid-cols-2">
      <div><label className={LABEL} htmlFor="me-stage">Stage</label><select id="me-stage" className={FIELD} value={stage} disabled={!canEdit} onChange={(e) => setStage(e.target.value as FlowStage)}>{FLOW_STAGES.map((s) => <option key={s} value={s}>{FLOW_STAGE_LABEL[s]}</option>)}</select></div>
      <div><label className={LABEL} htmlFor="me-name">Name (matches a Timeline step)</label><input id="me-name" list="me-names" className={FIELD} value={name} maxLength={MESSAGE_LIMITS.nameMax} disabled={!canEdit} onChange={(e) => setName(e.target.value)} placeholder="for example Follow-up" />
        <datalist id="me-names">{suggestions.map((s) => <option key={s} value={s} />)}</datalist></div>
      <div><label className={LABEL} htmlFor="me-lang">Language</label><select id="me-lang" className={FIELD} value={language} disabled={!canEdit} onChange={(e) => setLanguage(e.target.value as MessageLanguage)}>{MESSAGE_LANGUAGES.map((l) => <option key={l} value={l}>{MESSAGE_LANGUAGE_LABEL[l]}</option>)}</select></div>
      <div><label className={LABEL} htmlFor="me-course">Course</label><select id="me-course" className={FIELD} value={courseId} disabled={!canEdit} onChange={(e) => setCourseId(e.target.value)}><option value="">All courses</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
    </div>
  </>);
  const mediaEl = (<>
    <div className="mt-4 rounded-xl border border-line px-4 py-3">
      <label className={LABEL} htmlFor="me-picture">Picture (optional)</label>
      {!item ? <p className="text-sm text-muted">Save the message first, then you can put a picture on it.</p>
        : <>
          <div className="flex flex-wrap items-center gap-2">
            <select id="me-picture" className={cx(FIELD, 'max-w-sm flex-1')} value={pictureId} disabled={!canEdit || busy || dirty || !!item.video || !!item.carousel} onChange={(e) => setPictureId(e.target.value)}>
              <option value="">No picture</option>
              {data.pictures.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              {item.picture && !data.pictures.some((p) => p.id === item.picture!.id) && <option value={item.picture.id}>{item.picture.name}</option>}</select>
            {canEdit && <Button size="sm" onClick={putPicture} disabled={busy || dirty || !!item.video || !!item.carousel || pictureId === (item.picture?.id ?? '')}>{pictureId ? 'Put this picture on the message' : 'Take the picture off'}</Button>}
          </div>
          {(pictureId || item.picture) && <PictureThumb id={pictureId || item.picture!.id} alt="The chosen picture" className="mt-3 max-h-40 w-auto max-w-full rounded-xl" />}
          <p className="mt-2 text-xs text-muted">{dirty ? 'Save your changes first.' : item.video ? 'This message carries a video. Take the video off to choose a picture.' : item.carousel ? 'This message carries a carousel. Take the carousel off to choose a picture.' : `The picture shows above the words. Add pictures on the Carousel screen (the picture shelf). Putting a picture on sends this message back to draft, and approving the message approves the picture with it. ${rcs ? 'RCS sending is not built yet, so nothing is sent: the picture shows in the preview only.' : email ? 'In an email the picture sits above the words; your footer and the unsubscribe link still end the email. Many mail apps hide pictures until the reader allows them, so the words must make sense without it.' : 'The template at Meta must have an image header.'}`}</p>
        </>}
    </div>

    {channel === 'whatsapp' && <div className="mt-4 rounded-xl border border-line px-4 py-3">
      <label className={LABEL} htmlFor="me-video">Video (optional)</label>
      {!item ? <p className="text-sm text-muted">Save the message first, then you can put a video on it.</p>
        : <>
          <div className="flex flex-wrap items-center gap-2">
            <select id="me-video" className={cx(FIELD, 'max-w-sm flex-1')} value={videoId} disabled={!canEdit || busy || dirty || !!item.carousel || !!item.picture} onChange={(e) => setVideoId(e.target.value)}>
              <option value="">No video</option>
              {data.videos.map((v) => <option key={v.id} value={v.id}>{v.name} ({MESSAGE_STATUS_LABEL[v.status].toLowerCase()})</option>)}
              {item.video && !data.videos.some((v) => v.id === item.video!.id) && <option value={item.video.id}>{item.video.name} ({MESSAGE_STATUS_LABEL[item.video.status].toLowerCase()})</option>}</select>
            {canEdit && <Button size="sm" onClick={putVideo} disabled={busy || dirty || !!item.carousel || !!item.picture || videoId === (item.video?.id ?? '')}>{videoId ? 'Put this video on the message' : 'Take the video off'}</Button>}
          </div>
          <p className="mt-2 text-xs text-muted">{dirty ? 'Save your changes first.' : 'Changing the video sends this message back to draft, and it must be approved again. The template at Meta must have a video header.'}</p>
          {item.video && item.video.status !== 'approved' && <p className="mt-2 text-sm text-warm">The video is not approved yet, so the Timeline step for this message is skipped until it is.</p>}
          {item.carousel && <p className="mt-2 text-xs text-muted">This message carries a carousel. A message carries a video, a carousel or a picture, only one: take the carousel off to choose a video.</p>}
          {item.picture && <p className="mt-2 text-xs text-muted">This message carries a picture. A message carries a video, a carousel or a picture, only one: take the picture off to choose a video.</p>}
        </>}
    </div>}

    {channel === 'whatsapp' && <div className="mt-4 rounded-xl border border-line px-4 py-3">
      <label className={LABEL} htmlFor="me-carousel">Carousel (optional)</label>
      {!item ? <p className="text-sm text-muted">Save the message first, then you can put a carousel on it.</p>
        : <>
          <div className="flex flex-wrap items-center gap-2">
            <select id="me-carousel" className={cx(FIELD, 'max-w-sm flex-1')} value={carouselId} disabled={!canEdit || busy || dirty || !!item.video || !!item.picture} onChange={(e) => setCarouselId(e.target.value)}>
              <option value="">No carousel</option>
              {data.carousels.map((k) => <option key={k.id} value={k.id}>{k.name} ({MESSAGE_STATUS_LABEL[k.status].toLowerCase()})</option>)}
              {item.carousel && !data.carousels.some((k) => k.id === item.carousel!.id) && <option value={item.carousel.id}>{item.carousel.name} ({MESSAGE_STATUS_LABEL[item.carousel.status].toLowerCase()})</option>}</select>
            {canEdit && <Button size="sm" onClick={putCarousel} disabled={busy || dirty || !!item.video || !!item.picture || carouselId === (item.carousel?.id ?? '')}>{carouselId ? 'Put this carousel on the message' : 'Take the carousel off'}</Button>}
          </div>
          <p className="mt-2 text-xs text-muted">{dirty ? 'Save your changes first.' : item.video ? 'This message carries a video. Take the video off to choose a carousel.' : item.picture ? 'This message carries a picture. Take the picture off to choose a carousel.' : 'The words of this message are the intro above the cards. Changing the carousel sends this message back to draft, and it must be approved again. The template at Meta must be a carousel template that matches this carousel (the Sending screen lists what to create).'}</p>
          {item.carousel && item.carousel.status !== 'approved' && <p className="mt-2 text-sm text-warm">The carousel is not approved yet, so the Timeline step for this message is skipped until it is.</p>}
        </>}
    </div>}

    {rcs && <div className="mt-4 rounded-xl border border-line px-4 py-3">
      <p className={LABEL}>Buttons (optional, up to {MESSAGE_LIMITS.rcsButtons})</p>
      {!item ? <p className="text-sm text-muted">Save the message first, then you can add buttons.</p>
        : <>
          <div className="space-y-2">{buttons.map((b, i) => <div key={i} className="flex items-center gap-2">
            <input aria-label={`Button ${i + 1}`} className={cx(FIELD, 'max-w-xs')} value={b} maxLength={MESSAGE_LIMITS.rcsButtonMax} disabled={!canEdit || busy || dirty} onChange={(e) => setButtons((x) => x.map((y, j) => (j === i ? e.target.value : y)))} />
            {canEdit && <button type="button" className="text-xs text-muted hover:text-hot" disabled={busy || dirty} onClick={() => setButtons((x) => x.filter((_, j) => j !== i))}>Remove button {i + 1}</button>}</div>)}</div>
          {canEdit && <div className="mt-3 flex flex-wrap items-center gap-2">
            {buttons.length < MESSAGE_LIMITS.rcsButtons && <Button size="sm" onClick={() => setButtons((x) => [...x, ''])} disabled={busy || dirty}>Add a button</Button>}
            <Button size="sm" onClick={putButtons} disabled={busy || dirty || !buttonsDirty || !!buttonsProblem}>Save the buttons</Button></div>}
          {buttonsProblem && buttonsDirty && <p role="alert" className="mt-2 text-sm text-hot">{buttonsProblem.message}</p>}
          <p className="mt-2 text-xs text-muted">{dirty ? 'Save your changes first.' : 'A button is a short reply the lead can tap, up to 25 characters, plain words. Changing the buttons sends this message back to draft, and it must be approved again. RCS sending is not built yet: nothing is sent.'}</p>
        </>}
    </div>}
  </>);
  const aiEl = (<>
    {canEdit && <details className="mt-4 rounded-xl border border-line px-4 py-3" open={!!aiNote}>
      <summary className="flex cursor-pointer items-center gap-2 text-sm font-medium"><Sparkles size={16} aria-hidden className="text-brand" /> Ask AI for a first draft</summary>
      {data.aiAvailable ? <div className="mt-3 space-y-2">
        <label className={LABEL} htmlFor="me-brief">What is this message for? A few words, no names or phone numbers</label>
        <textarea id="me-brief" className={AREA} rows={2} maxLength={500} value={brief} onChange={(e) => setBrief(e.target.value)} placeholder="for example: a warm hello after they fill the form, ask when we can call" />
        <div className="flex flex-wrap items-center gap-3"><Button onClick={write} disabled={writing || brief.trim().length < 3}>{writing ? 'Writing…' : 'Write a draft'}</Button>
          <span className="text-xs text-muted">Only these words, the stage, the language and the course name are sent. Nothing about any lead.</span></div>
      </div> : <p className="mt-3 text-sm text-muted">AI writing help is off. It is switched on by adding a writing key on the server, and it is never needed: you can write every message yourself.</p>}
    </details>}
    {aiNote && <p role="status" className="mt-3 rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm">{aiNote}</p>}
  </>);
  const wordsEl = (
      <div className="space-y-3">
        {email && <div><label className={LABEL} htmlFor="me-subject">Subject</label><input id="me-subject" className={FIELD} value={subject} maxLength={MESSAGE_LIMITS.subjectMax} disabled={!canEdit} onFocus={() => { focused.current = { kind: 'subject' }; }} onChange={(e) => setSubject(e.target.value)} /></div>}
        {(single ? [parts[0] ?? ''] : parts).map((p, i) => <div key={i}>
          <div className="mb-1 flex items-center justify-between"><label className="text-xs font-medium text-muted" htmlFor={`me-part-${i}`}>{single ? 'Body' : `Part ${i + 1}`}</label>
            <span className={cx('text-xs tabular-nums', p.length > bodyLimit ? 'text-hot' : 'text-faint')}>{p.length}/{bodyLimit}</span></div>
          <textarea id={`me-part-${i}`} className={AREA} rows={email ? 8 : rcs ? 6 : 3} value={p} disabled={!canEdit} onFocus={() => { focused.current = { kind: 'part', i }; }} onChange={(e) => setPart(i, e.target.value)} />
          {!single && canEdit && parts.length > 1 && <button type="button" className="mt-1 text-xs text-muted hover:text-hot" onClick={() => setParts((x) => x.filter((_, j) => j !== i))}>Remove part {i + 1}</button>}
        </div>)}
        {canEdit && <div className="flex flex-wrap items-center gap-2">
          {!single && parts.length < MESSAGE_LIMITS.whatsappParts && <Button size="sm" onClick={() => setParts((x) => [...x, ''])}>Add a part</Button>}
          <span className="text-xs text-muted">Insert:</span>
          <Button size="sm" onClick={() => insert('{first_name}')}>first name</Button><Button size="sm" onClick={() => insert('{course}')}>course</Button>
        </div>}
        {warnings.length > 0 && <ul className="space-y-1 rounded-xl bg-warm-soft px-4 py-3 text-sm text-warm" aria-label="Things to check">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>}
        {canEdit && dirty && name.trim() !== '' && problem && <p role="alert" className="text-sm text-hot">{problem.message}</p>}
      </div>
  );
  const previewEl = (
      <div aria-label="Preview" className="rounded-2xl bg-sunken p-4">
        <p className="mb-2 text-xs font-medium text-muted">Preview for Asha{courseId ? `, ${courseName}` : ''}</p>
        {email ? <div className="rounded-xl bg-card p-3 text-sm"><p className="font-semibold">{preview(subject) || 'Subject'}</p>{item?.picture && <PictureThumb id={item.picture.id} alt={`Picture: ${item.picture.name}`} className="mt-2 max-h-44 w-auto max-w-full" />}<p className="mt-2 whitespace-pre-wrap text-ink-2">{preview(parts[0] ?? '') || 'Body'}</p>
          <p className="mt-3 border-t border-line pt-2 text-xs text-faint">An unsubscribe link is added to the end of every email automatically. Do not write one yourself.</p></div>
          : rcs ? <div className="max-w-[92%] space-y-1.5">
            <div className="overflow-hidden rounded-2xl rounded-tl-sm bg-card text-sm text-ink shadow-card">
              {item?.picture && <PictureThumb id={item.picture.id} alt={`Picture: ${item.picture.name}`} className="max-h-44 w-full" />}
              <p className="whitespace-pre-wrap px-3 py-2">{preview(parts[0] ?? '') || <span className="text-faint">Body</span>}</p></div>
            {buttons.some((b) => b.trim()) && <div className="flex flex-wrap gap-1.5" aria-label="Buttons in the preview">{buttons.filter((b) => b.trim()).map((b, i) => <span key={i} className="rounded-full border border-line bg-card px-3 py-1 text-xs text-brand">{b.trim()}</span>)}</div>}
            <p className="pt-1 text-[11px] text-faint">A rough picture of an RCS message. Nothing is sent.</p></div>
          : <div className="space-y-1.5">{parts.map((p, i) => <div key={i} className="max-w-[90%] rounded-2xl rounded-tl-sm bg-good-soft px-3 py-2 text-sm text-ink">{preview(p) || <span className="text-faint">Part {i + 1}</span>}</div>)}</div>}
      </div>
  );
  const errEl = (<>
    {error && <p role="alert" className="mt-4 rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot">{error}</p>}
  </>);
  const actionsEl = (<>
    {canEdit ? <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
      <Button variant="primary" onClick={put} disabled={busy || !dirty || !!problem}><Check size={16} /> {item ? 'Save changes' : 'Save as draft'}</Button>
      {moves.map(({ to, why }) => <Button key={to} variant={to === 'approved' ? 'primary' : 'secondary'} disabled={busy || dirty || !!why} title={dirty ? 'Save your changes first' : why ?? undefined}
        onClick={() => (to === 'approved' || to === 'retired' ? setAsk(to) : move(to))}>{MOVE_LABEL[to]}</Button>)}
      {item && moves.some((m) => m.to === 'approved' && m.why) && <span className="text-xs text-muted">{moves.find((m) => m.to === 'approved')!.why}</span>}
    </div> : <p className="mt-5 border-t border-line pt-4 text-sm text-muted">Only a manager or an admin can change messages.</p>}

  </>);
  const actionsPopupEl = (<>
    {canEdit ? <div className="flex flex-wrap items-center gap-2">
      <Button variant="primary" onClick={put} disabled={busy || !dirty || !!problem}><Check size={16} /> {item ? 'Save changes' : 'Save as draft'}</Button>
      {moves.map(({ to, why }) => <Button key={to} variant={to === 'approved' ? 'primary' : 'secondary'} disabled={busy || dirty || !!why} title={dirty ? 'Save your changes first' : why ?? undefined}
        onClick={() => (to === 'approved' || to === 'retired' ? setAsk(to) : move(to))}>{MOVE_LABEL[to]}</Button>)}
      {item && moves.some((m) => m.to === 'approved' && m.why) && <span className="text-xs text-muted">{moves.find((m) => m.to === 'approved')!.why}</span>}
    </div> : <p className="text-sm text-muted">Only a manager or an admin can change messages.</p>}

  </>);
  const askEl = (<>
    {ask && <Modal title={ask === 'approved' ? 'Approve this message?' : 'Retire this message?'} onClose={() => setAsk(null)} footer={<>
      <Button onClick={() => setAsk(null)} disabled={busy}>Go back</Button><Button variant="primary" onClick={() => move(ask)} disabled={busy}>{busy ? 'Working…' : ask === 'approved' ? 'Approve' : 'Retire'}</Button></>}>
      {ask === 'approved'
        ? <p>You are saying these words are correct and allowed to go to leads, including any fee, date or offer they mention. Nothing is sent in this step. Later, only approved messages can be used.</p>
        : <p>It will never be used again, but it stays in the library for the record. You can bring it back as a draft.</p>}
    </Modal>}
  </>);

  if (popup) {
    const kindLabel = channel === 'whatsapp' ? 'WhatsApp' : channel === 'email' ? 'Email' : 'RCS';
    const hasEdits = item ? dirty : parts.some((p) => p.trim()) || subject.trim() !== '';
    const navBlocked = hasEdits ? 'Save your changes first' : undefined;
    const arrow = 'rounded-lg p-1.5 text-muted hover:bg-sunken hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent';
    return <>
      <Modal size="xl" title={item ? item.name : 'New message'} onClose={() => { if (!ask) onClose(); }}
        subtitle={<>{FLOW_STAGE_LABEL[stage]} · {kindLabel} · {MESSAGE_STATUS_LABEL[status]}{item?.isSample && <span className="ml-2 align-middle"><SampleBadge label="Sample wording" /></span>}</>}
        actions={nav && <>
          <button type="button" className={arrow} aria-label="Previous message" title={navBlocked ?? 'Previous message'} disabled={!nav.onPrev || !!navBlocked} onClick={nav.onPrev}><ChevronLeft size={18} /></button>
          <button type="button" className={arrow} aria-label="Next message" title={navBlocked ?? 'Next message'} disabled={!nav.onNext || !!navBlocked} onClick={nav.onNext}><ChevronRight size={18} /></button></>}
        footer={<div className="flex w-full flex-wrap items-center justify-between gap-3">
          <p className="min-w-0 text-sm text-muted"><span className="font-medium text-ink">{MESSAGE_STATUS_LABEL[status]}</span>{item ? ` · last edited ${ago(item.updatedAt)}${item.updatedByName ? ` by ${item.updatedByName}` : ''}` : ' · not saved yet'}</p>
          {actionsPopupEl}</div>}>
        <div className="grid gap-6 text-ink lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
          <div className="min-w-0 space-y-4">
            <p className="text-sm text-muted">{FLOW_STAGE_HINT[stage]}.{item ? '' : ' Write the words, then save as a draft.'}</p>
            {noticesEl}{aiEl}
            {wordsEl}
            {gridEl}
            {mediaEl}
            {errEl}
          </div>
          <aside aria-label="What the customer sees" className="min-w-0 lg:sticky lg:top-0 lg:self-start">
            <h3 className="mb-2 text-sm font-semibold">What the customer sees</h3>
            <div className="space-y-3 rounded-2xl bg-sunken p-4">
              {channel === 'whatsapp' && <>
                {item?.video && <MessageVideo id={item.video.id} name={item.video.name} status={item.video.status} />}
                {item?.picture && <PictureThumb id={item.picture.id} alt={`Picture: ${item.picture.name}`} className="max-h-56 w-full rounded-xl" />}
                {item?.carousel && <MessageCarouselTile name={item.carousel.name} cards={item.carousel.cards} />}</>}
              {previewEl}
            </div>
          </aside>
        </div>
      </Modal>
      {askEl}
    </>;
  }

  return <Card className="min-w-0 p-5">
    {headerEl}
    {noticesEl}
    {gridEl}
    {mediaEl}
    {aiEl}
    <div className="mt-4 grid gap-5 xl:grid-cols-[minmax(0,1fr)_16rem]">
      {wordsEl}
      {previewEl}
    </div>
    {errEl}
    {actionsEl}
    {askEl}
  </Card>;

}
