'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { CalendarDays, Film, ImageIcon, Info, LayoutList, MoreHorizontal, Plus, Smartphone, Sparkles, Workflow } from 'lucide-react';
import { FLOW_STAGE_LABEL } from '@crm/shared/flow';
import { MESSAGE_LANGUAGES, MESSAGE_LANGUAGE_LABEL, MESSAGE_STATUS_LABEL, type MessageChannel, type MessageLanguage } from '@crm/shared/messages';
import { api } from '@/lib/api';
import { boardCards, boardCounts, buildBoard, dayLabel, emptySteps, inFilter, offeredFilters, type BoardCard, type BoardFilter } from '@/lib/content-board';
import { snippet } from '@/lib/messages';
import type { MessagesData } from '@/lib/types';
import { CalendarModal, CustomerViewModal, WriteWithAiModal } from './content-dialogs';
import { FILTER_SELECT } from './filter-ui';
import { MessageEditor, StatusChip } from './message-editor';
import { CONTENT_CHANNELS, type ContentChannel } from './nav';
import { Popover } from './popover';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorState, Skeleton } from './ui';
import { CarouselScreen } from './carousel-screen';
import { VideosScreen } from './videos-screen';

const LABEL = 'mb-1 block text-xs font-medium text-muted';

/** Outreach, Content plan: one screen for each channel. WhatsApp and Email are the card boards; Videos is the video library; RCS and Carousel say plainly that they are not built. */
export function ContentScreen({ channel }: { channel: ContentChannel }) {
  if (channel === 'videos') return <VideosScreen />;
  if (channel === 'carousel') return <CarouselScreen />;
  if (channel === 'whatsapp' || channel === 'email') return <ContentBoard key={channel} channel={channel} />;
  return <NotBuiltChannel channel={channel as 'rcs'} />;
}

const SOON: Record<'rcs', { why: string; need: string }> = {
  rcs: { why: 'RCS is a richer kind of text message with pictures and buttons.', need: 'The CRM has no RCS sender and no RCS message type yet, and nothing here can be approved or sent through it.' },
};
function NotBuiltChannel({ channel }: { channel: 'rcs' }) {
  const meta = CONTENT_CHANNELS.find((c) => c.key === channel)!;
  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div><h1 className="page-title">{meta.title}</h1><p className="mt-1 max-w-2xl text-sm text-muted">Part of the Content plan, next to WhatsApp, Email and Videos.</p></div>
    <Card><EmptyState icon={<Smartphone size={22} />} title={`${meta.label} is not built yet`}>{SOON[channel].why} {SOON[channel].need} WhatsApp, Email and Videos are ready in the menu on the left.</EmptyState></Card>
  </div>;
}

type Target = { kind: 'edit'; id: string } | { kind: 'new'; card: BoardCard } | null;

function ContentBoard({ channel }: { channel: 'whatsapp' | 'email' }) {
  const me = useMe();
  const meta = CONTENT_CHANNELS.find((c) => c.key === channel)!;
  const email = channel === 'email';
  const [data, setData] = useState<MessagesData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [language, setLanguage] = useState<MessageLanguage>('en');
  const [courseId, setCourseId] = useState<string>('all');
  const [filter, setFilter] = useState<BoardFilter>('all');
  const [target, setTarget] = useState<Target>(null);
  const [dialog, setDialog] = useState<'customer' | 'calendar' | 'ai' | null>(null);

  const load = useCallback(() => { api<MessagesData>('/templates').then((d) => { setData(d); setError(null); }).catch((e) => setError(e instanceof Error ? e.message : 'Could not load the messages')); }, []);
  useEffect(load, [load]);

  const sections = useMemo(() => (data ? buildBoard({ plan: data.plan, items: data.items, channel: channel as MessageChannel, language, courseId }) : []), [data, channel, language, courseId]);
  const counts = useMemo(() => boardCounts(sections), [sections]);
  const empties = useMemo(() => emptySteps(sections), [sections]);
  const cards = useMemo(() => boardCards(sections), [sections]);

  if (error) return <Card className="mx-auto mt-6 max-w-xl"><ErrorState message={error} onRetry={load} /></Card>;
  if (!data) return <div className="mx-auto max-w-[1400px] space-y-4"><Skeleton className="h-10 w-72" /><Skeleton className="h-28 w-full" /><Skeleton className="h-64 w-full" /></div>;

  const courseName = data.courses.find((c) => c.id === courseId)?.name ?? 'your course';
  const openCard = (c: BoardCard) => setTarget(c.message ? { kind: 'edit', id: c.message.id } : { kind: 'new', card: c });
  const selectedKey = target?.kind === 'new' ? target.card.key : target?.kind === 'edit' ? cards.find((c) => c.message?.id === target.id)?.key ?? null : null;
  const openItem = target?.kind === 'edit' ? data.items.find((m) => m.id === target.id) ?? null : null;
  const canWrite = data.canEdit && data.aiAvailable;
  const editing = target !== null && (target.kind === 'new' || openItem !== null);
  const shownSections = sections.map((s) => ({ ...s, shown: s.cards.filter((c) => inFilter(c, filter)) })).filter((s) => s.shown.length);

  return <div className="mx-auto max-w-[1400px] space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h1 className="page-title">{meta.title}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted">One card for each {email ? 'email' : 'WhatsApp'} step of the Timeline. Open a card to read it, change it, or approve it. Nothing is sent from this screen.</p></div>
      <div className="flex items-center gap-1.5">
        <Button variant="ghost" onClick={() => setDialog('customer')}><Smartphone size={16} aria-hidden /> Customer view</Button>
        <Button variant="ghost" onClick={() => setDialog('calendar')}><CalendarDays size={16} aria-hidden /> Calendar</Button>
        <Popover label="More actions" width="w-60" button={<MoreHorizontal size={18} aria-hidden />} buttonClassName="size-9 border border-line-2/70 bg-card shadow-sm max-md:size-11">
          {(close) => <div className="p-1.5 text-sm">
            <Link href="/timeline" onClick={close} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-ink-2 hover:bg-sunken hover:text-ink"><Workflow size={16} aria-hidden /> Open the Timeline</Link>
            <Link href="/content/videos" onClick={close} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-ink-2 hover:bg-sunken hover:text-ink"><Film size={16} aria-hidden /> Open Videos</Link>
            {me.role === 'admin' && <Link href="/sending" onClick={close} className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-ink-2 hover:bg-sunken hover:text-ink"><Info size={16} aria-hidden /> Sending settings</Link>}
          </div>}
        </Popover>
      </div>
    </div>

    <Card className="p-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-[12rem] flex-1 sm:max-w-xs"><label className={LABEL} htmlFor="cb-course">Course</label>
          <select id="cb-course" className={cx(FILTER_SELECT, 'w-full')} value={courseId} onChange={(e) => setCourseId(e.target.value)}><option value="all">All courses</option>{data.courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
        <div className="min-w-[10rem]"><label className={LABEL} htmlFor="cb-lang">Language</label>
          <select id="cb-lang" className={cx(FILTER_SELECT, 'w-full')} value={language} onChange={(e) => setLanguage(e.target.value as MessageLanguage)}>{MESSAGE_LANGUAGES.map((l) => <option key={l} value={l}>{MESSAGE_LANGUAGE_LABEL[l]}</option>)}</select></div>
        <Button variant="primary" className="sm:ml-auto" onClick={() => setDialog('ai')} disabled={!canWrite} title={!data.canEdit ? 'Only a manager or an admin can write messages' : !data.aiAvailable ? 'AI writing help is switched off on the server' : undefined}><Sparkles size={16} aria-hidden /> Write with AI</Button>
      </div>
      <p className="mt-3 text-xs text-muted">Every message is written by a person or drafted by AI and then approved by a person. Open a card to change it.
        {!data.aiAvailable && ' AI writing help is switched off on the server, so Write with AI is not available.'}{data.aiAvailable && !data.canEdit && ' Only a manager or an admin can write messages.'}</p>
    </Card>

    {empties.length > 0 && <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-card px-4 py-3 text-sm shadow-card">
      <span className="flex items-center gap-2"><Info size={16} className="shrink-0 text-muted" aria-hidden /><span><b>{empties.length} {empties.length === 1 ? 'step has' : 'steps have'} no message</b> in {MESSAGE_LANGUAGE_LABEL[language]}. A step with no approved message is skipped, never sent empty.</span></span>
      {canWrite && <Button size="sm" onClick={() => setDialog('ai')}><Sparkles size={14} aria-hidden /> Write with AI</Button>}
    </div>}
    <p className="flex items-start gap-2 px-1 text-xs text-muted"><Info size={14} className="mt-px shrink-0" aria-hidden />
      {email ? 'Pictures in emails are not supported yet: an email goes out as its words, plus the footer and the unsubscribe link.' : 'A message goes out as its words, with one approved video, one picture or one carousel if you put one on it (open a card, then choose which). A message carries only one of them.'}</p>

    <Card>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 border-b border-line px-4 py-3">
        <div className="flex items-center gap-3" aria-label={`${counts.approved} of ${counts.total} approved`}>
          <span className="h-2 w-28 overflow-hidden rounded-full bg-sunken" role="img" aria-label={`${counts.approved} of ${counts.total} approved`}><span className="block h-full rounded-full bg-good" style={{ width: `${counts.total ? (100 * counts.approved) / counts.total : 0}%` }} /></span>
          <span className="text-sm text-muted"><b className="text-ink">{counts.approved} of {counts.total}</b> approved</span>
        </div>
        <div role="group" aria-label="Show" className="flex flex-wrap gap-1.5">
          {offeredFilters(counts.by, filter).map((f) => <button key={f.key} type="button" aria-pressed={filter === f.key} onClick={() => setFilter(f.key)}
            className={cx('rounded-full px-3 py-1.5 text-xs font-medium transition', filter === f.key ? 'bg-brand-soft text-brand' : 'bg-sunken text-muted hover:text-ink')}>{f.label} {counts.by[f.key]}</button>)}
        </div>
      </div>

      <div className={cx('grid items-start gap-4 p-4', editing && 'lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]')}>
        <div className={cx('min-w-0 space-y-6', editing && 'hidden lg:block')}>
          {counts.total === 0 ? <EmptyState icon={<Plus size={22} />} title={`The Timeline has no ${email ? 'email' : 'WhatsApp'} steps yet`}>Add a step on the <Link href="/timeline" className="underline">Timeline</Link> and its card appears here, ready to write.</EmptyState>
            : shownSections.length === 0 ? <EmptyState title="Nothing matches this filter"><Button size="sm" onClick={() => setFilter('all')}>Show all {counts.total}</Button></EmptyState>
            : shownSections.map((s) => <section key={s.id} aria-label={s.title}>
              <header className="mb-2 flex flex-wrap items-baseline gap-x-3"><h2 className="text-base font-semibold">{s.title}</h2><span className="text-xs text-muted">{s.note}</span></header>
              <div className={cx('grid gap-3', editing ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2' : 'grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]')}>
                {s.shown.map((c) => <CardView key={c.key} c={c} selected={selectedKey === c.key} onOpen={() => openCard(c)} canEdit={data.canEdit} />)}
              </div>
            </section>)}
        </div>
        {editing && <div className="min-w-0"><MessageEditor key={target!.kind === 'new' ? `new-${target!.card.key}-${language}` : openItem!.id + ':' + openItem!.version} item={openItem}
          defaults={target!.kind === 'new' ? { channel: channel as MessageChannel, stage: target!.card.stage, language, name: target!.card.label } : { channel: channel as MessageChannel, stage: openItem!.stage, language }}
          data={data} meId={me.id} role={me.role} onData={(d, id) => { setData(d); if (id) setTarget({ kind: 'edit', id }); }} onClose={() => setTarget(null)} /></div>}
      </div>
    </Card>

    {dialog === 'customer' && <CustomerViewModal sections={sections} channel={channel as MessageChannel} courseName={courseName} language={language} onClose={() => setDialog(null)} />}
    {dialog === 'calendar' && <CalendarModal sections={sections} onClose={() => setDialog(null)} onOpen={(key) => { const c = cards.find((x) => x.key === key); if (c) openCard(c); }} />}
    {dialog === 'ai' && <WriteWithAiModal data={data} channel={channel as MessageChannel} language={language} courseId={courseId} onClose={() => setDialog(null)}
      onSaved={(d, id) => { setData(d); setDialog(null); setTarget({ kind: 'edit', id }); }} />}
  </div>;
}

function CardView({ c, selected, onOpen, canEdit }: { c: BoardCard; selected: boolean; onOpen: () => void; canEdit: boolean }) {
  const m = c.message;
  const words = m ? (c.channel === 'email' ? (m.parts[0] ?? '') : snippet(m, 160)) : '';
  return <button type="button" onClick={onOpen} aria-current={selected ? 'true' : undefined}
    className={cx('flex h-full min-h-40 w-full flex-col gap-2 rounded-2xl border bg-card p-3 text-left shadow-card transition hover:border-brand/40', selected ? 'border-brand' : 'border-line', c.state === 'empty' && 'border-dashed')}>
    <span className="flex items-center justify-between gap-2">
      <span className="flex items-baseline gap-1.5"><b className="text-sm">{c.day === null ? 'No day' : dayLabel(c.day)}</b>{c.day === null && <span className="text-[11px] text-faint">{FLOW_STAGE_LABEL[c.stage]}</span>}</span>
      {c.state === 'empty' ? <span className="rounded-full bg-sunken px-2.5 py-0.5 text-xs font-medium text-muted">Empty</span> : <StatusChip status={c.state} />}
    </span>
    {m?.picture && <span className="flex items-center gap-2 rounded-lg bg-sunken px-2.5 py-2 text-xs text-ink-2"><ImageIcon size={14} className="shrink-0 text-muted" aria-hidden /><span className="truncate">Picture: {m.picture.name}</span></span>}
    {m?.video && <span className="flex items-center gap-2 rounded-lg bg-sunken px-2.5 py-2 text-xs text-ink-2"><Film size={14} className="shrink-0 text-muted" aria-hidden /><span className="truncate">Video: {m.video.name}</span>{m.video.status !== 'approved' && <span className="shrink-0 text-warm">{MESSAGE_STATUS_LABEL[m.video.status].toLowerCase()}</span>}</span>}
    {m?.carousel && <span className="flex items-center gap-2 rounded-lg bg-sunken px-2.5 py-2 text-xs text-ink-2"><LayoutList size={14} className="shrink-0 text-muted" aria-hidden /><span className="truncate">Carousel: {m.carousel.name}, {m.carousel.cards} cards</span>{m.carousel.status !== 'approved' && <span className="shrink-0 text-warm">{MESSAGE_STATUS_LABEL[m.carousel.status].toLowerCase()}</span>}</span>}
    <b className="text-sm">{c.label}</b>
    {m ? <>
      {c.channel === 'email' && m.subject && <span className="text-xs font-medium text-ink-2">{m.subject}</span>}
      <span className="line-clamp-4 text-sm text-ink-2">{words}</span>
      {m.isSample && <span className="text-[11px] text-faint">Sample wording</span>}
    </> : <span className="mt-auto text-sm text-muted">{canEdit ? 'Write this message' : 'Nothing written yet'}</span>}
  </button>;
}
