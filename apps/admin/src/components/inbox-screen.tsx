'use client';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Hand, Inbox, MessageCircle, Search, SearchX, Send } from 'lucide-react';
import { api, ApiFailure } from '@/lib/api';
import { TEMPLATE_LABEL, ago, fmtDate, fmtDateTime } from '@/lib/format';
import type { InboxItem, InboxList, InboxTab, Message, Thread } from '@/lib/types';
import { MessageBubble } from './message-bubble';
import { Avatar, Button, Card, cx, EmptyState, ErrorNote, ErrorState, Modal, SampleBadge, Skeleton, StageChip } from './ui';

const TABS: { id: InboxTab; label: string; count: keyof InboxList['counts'] }[] = [
  { id: 'all', label: 'All', count: 'all' }, { id: 'unread', label: 'Unread', count: 'unread' },
  { id: 'needs_reply', label: 'Needs a reply', count: 'needsReply' }, { id: 'with_person', label: 'With a person', count: 'withPerson' },
];
const MAX = 1000;
const LIST_POLL_MS = 8000, THREAD_POLL_MS = 4000;

/** Runs `fn` every `ms` while the page is visible. */
function usePoll(fn: () => void, ms: number) {
  const ref = useRef(fn); ref.current = fn;
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) ref.current(); }, ms); return () => clearInterval(t); }, [ms]);
}

const preview = (i: InboxItem) => {
  const l = i.last;
  const text = l.template ? (TEMPLATE_LABEL[l.template] ?? l.preview) : l.preview;
  return (l.direction === 'out' ? (l.sender === 'human' ? 'You: ' : 'Automation: ') : '') + text;
};

export function InboxScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const selected = params.get('lead');
  const [tab, setTab] = useState<InboxTab>('all');
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<InboxList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  useEffect(() => { const t = setTimeout(() => { setQuery(q); setPage(1); }, 300); return () => clearTimeout(t); }, [q]);
  const qs = useMemo(() => { const u = new URLSearchParams({ tab }); if (query) u.set('q', query); if (page > 1) u.set('page', String(page)); return u.toString(); }, [tab, query, page]);
  const load = useCallback(() => {
    const id = ++requestId.current;
    api<InboxList>('/inbox?' + qs).then((d) => { if (id === requestId.current) { setList(d); setError(null); } }).catch((e) => { if (id === requestId.current) setError(e.message); });
  }, [qs]);
  useEffect(load, [load]);
  usePoll(load, LIST_POLL_MS);

  const pages = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : 1;
  const open = (id: string) => router.push(`/inbox?lead=${id}`);
  const filtered = query !== '' || tab !== 'all';

  return <div className="mx-auto max-w-[1500px]">
    <div className="mb-4"><h1 className="text-2xl font-semibold">Inbox</h1>
      <p className="text-sm text-muted">WhatsApp conversations with leads. Take over a chat to reply yourself.</p></div>

    <div className="grid gap-4 lg:h-[calc(100vh-11rem)] lg:min-h-[520px] lg:grid-cols-[380px_minmax(0,1fr)]">
      {/* Conversations */}
      <Card className={cx('flex min-h-0 flex-col overflow-hidden', selected && 'hidden lg:flex')}>
        <div className="space-y-2 border-b border-line p-3">
          <label className="relative block"><span className="sr-only">Search conversations by name</span>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name" maxLength={80} className="h-10 w-full rounded-xl border border-line bg-card pl-9 pr-3 text-sm outline-none focus:border-brand" /></label>
          <div role="tablist" aria-label="Conversations" className="flex gap-1 overflow-x-auto">
            {TABS.map((t) => <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => { setTab(t.id); setPage(1); }}
              className={cx('whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-medium transition', tab === t.id ? 'bg-brand text-on-brand' : 'text-muted hover:bg-brand-soft')}>
              {t.label}{list && <span className={cx('ml-1.5 tabular-nums', tab === t.id ? 'text-on-brand/80' : 'text-faint')}>{list.counts[t.count]}</span>}</button>)}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? <div className="p-3"><ErrorState message={error} onRetry={load} /></div>
            : !list ? <div className="space-y-2 p-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-16" />)}</div>
            : list.items.length === 0 ? (filtered
              ? <EmptyState icon={<SearchX size={22} />} title="No conversations match" action={<Button onClick={() => { setQ(''); setQuery(''); setTab('all'); }}>Clear filters</Button>}>Try another tab or a different name.</EmptyState>
              : <EmptyState icon={<Inbox size={22} />} title="No conversations yet">A conversation appears here once a lead has been messaged or has written to you.</EmptyState>)
            : <ul>{list.items.map((i) => <li key={i.leadId}>
              <button onClick={() => open(i.leadId)} aria-current={selected === i.leadId} aria-label={`${i.name}${i.unread ? `, ${i.unread} unread` : ''}`}
                className={cx('flex w-full items-start gap-3 border-b border-line/60 px-4 py-3 text-left transition hover:bg-brand-soft/40', selected === i.leadId && 'bg-brand-soft/60')}>
                <Avatar name={i.name} size={36} />
                <span className="min-w-0 flex-1 leading-tight">
                  <span className="flex items-center gap-2"><span className={cx('truncate text-sm', i.unread ? 'font-semibold' : 'font-medium')}>{i.name}</span>
                    {i.isSample && <SampleBadge label="Sample" />}<span className="ml-auto shrink-0 text-xs text-faint">{ago(i.last.at)}</span></span>
                  <span className={cx('mt-1 block truncate text-sm', i.unread ? 'text-ink' : 'text-muted')}>{preview(i)}</span>
                  <span className="mt-1.5 flex items-center gap-2">
                    {i.takenOverBy ? <span className="inline-flex items-center gap-1 rounded-full bg-violet-soft px-2 py-0.5 text-xs font-medium text-violet"><Hand size={11} aria-hidden /> With {i.takenOverByName ?? 'a person'}</span>
                      : <span className="rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">Automation</span>}
                    {i.last.direction === 'in' && <span className="text-xs font-medium text-warm">Needs a reply</span>}
                    {i.unread > 0 && <span className="ml-auto inline-flex min-w-5 justify-center rounded-full bg-brand px-1.5 py-0.5 text-[11px] font-semibold text-on-brand" aria-hidden>{i.unread}</span>}
                  </span>
                </span>
              </button></li>)}</ul>}
        </div>
        {list && list.total > list.pageSize && <div className="flex items-center justify-between border-t border-line px-3 py-2 text-xs text-muted">
          <span>Page {page} of {pages}</span>
          <div className="flex gap-1.5">
            <Button size="sm" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="Previous page"><ChevronLeft size={14} /></Button>
            <Button size="sm" disabled={page >= pages} onClick={() => setPage(page + 1)} aria-label="Next page"><ChevronRight size={14} /></Button>
          </div>
        </div>}
      </Card>

      {/* Conversation */}
      <Card className={cx('flex min-h-[70vh] min-w-0 flex-col overflow-hidden lg:min-h-0', !selected && 'hidden lg:flex')}>
        {selected ? <ThreadPane key={selected} leadId={selected} onChanged={load} />
          : <EmptyState icon={<MessageCircle size={22} />} title="Pick a conversation">Choose one on the left to read it and reply.</EmptyState>}
      </Card>
    </div>
  </div>;
}

function ThreadPane({ leadId, onChanged }: { leadId: string; onChanged: () => void }) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [taking, setTaking] = useState(false);
  const clientKey = useRef(crypto.randomUUID());
  const scroller = useRef<HTMLDivElement>(null);
  const lastSeen = useRef<string | null>(null);
  const stick = useRef(true);   // keep the newest message in view unless the person scrolled up to read

  const load = useCallback(() => {
    api<Thread>(`/inbox/${leadId}`).then((t) => { setThread(t); setError(null); }).catch((e: Error) => {
      if (e instanceof ApiFailure && (e.status === 404 || e.status === 403)) setMissing(true); else setError(e.message);
    });
  }, [leadId]);
  useEffect(load, [load]);
  usePoll(load, THREAD_POLL_MS);

  // Opening a conversation, or a new message arriving while it is open, marks it read for this person.
  const newest = thread?.messages.at(-1)?.id ?? null;
  useEffect(() => {
    if (!thread || newest === lastSeen.current) return;
    lastSeen.current = newest;
    api(`/inbox/${leadId}/read`, { method: 'POST' }).then(onChanged).catch(() => undefined);
    const el = scroller.current;
    if (el && stick.current) requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  }, [thread, newest, leadId, onChanged]);

  const send = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true); setSendError(null);
    try {
      await api(`/inbox/${leadId}/messages`, { method: 'POST', body: { body, clientKey: clientKey.current } });
      setText(''); clientKey.current = crypto.randomUUID(); stick.current = true;
      load(); onChanged();
    } catch (e) { setSendError((e as Error).message); load(); }
    finally { setSending(false); }
  };
  const retry = async (m: Message) => {
    setRetrying(m.id);
    try { await api(`/messages/${m.id}/retry`, { method: 'POST' }); load(); } catch (e) { setSendError((e as Error).message); }
    finally { setRetrying(null); }
  };
  const takeOver = async () => {
    setTaking(true);
    try { await api(`/leads/${leadId}/takeover`, { method: 'POST' }); setConfirm(false); load(); onChanged(); }
    catch (e) { setConfirm(false); setSendError((e as Error).message); load(); }
    finally { setTaking(false); }
  };

  if (missing) return <EmptyState icon={<MessageCircle size={22} />} title="Conversation not found" action={<Link href="/inbox" className="text-sm font-medium text-brand hover:underline">Back to the Inbox</Link>}>It may belong to someone else, or it does not exist.</EmptyState>;
  if (error && !thread) return <div className="p-4"><ErrorState message={error} onRetry={load} /></div>;
  if (!thread) return <div className="space-y-3 p-4"><Skeleton className="h-12" /><Skeleton className="h-24" /><Skeleton className="h-24" /></div>;

  const { lead, messages, compose } = thread;
  const days = messages.reduce<{ day: string; items: Message[] }[]>((acc, m) => {
    const day = fmtDate(m.at); const last = acc.at(-1);
    if (last && last.day === day) last.items.push(m); else acc.push({ day, items: [m] });
    return acc;
  }, []);

  return <>
    <header className="flex items-center gap-3 border-b border-line px-4 py-3">
      <Link href="/inbox" className="-ml-1 rounded-lg p-1.5 text-muted hover:bg-brand-soft lg:hidden" aria-label="Back to conversations"><ChevronLeft size={20} /></Link>
      <Avatar name={lead.name} size={40} />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex flex-wrap items-center gap-2">
          <Link href={`/leads/${lead.id}`} className="truncate text-base font-semibold hover:text-brand">{lead.name}</Link>
          {lead.isSample && <SampleBadge label="Sample" />}<StageChip stage={lead.stage} />
        </div>
        <p className="mt-0.5 truncate text-xs text-muted">
          <span className="tabular-nums">{lead.phone}</span>{lead.courseName && ` · ${lead.courseName}`}
          {' · '}{lead.takenOverBy ? `With ${lead.takenOverByName ?? 'a person'}` : 'Automation is in charge'}
        </p>
      </div>
    </header>

    <div ref={scroller} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }} className="min-h-0 flex-1 overflow-y-auto bg-page/50 px-4 py-4">
      {messages.some((m) => m.simulated) && <p className="mb-4 rounded-xl bg-card px-3 py-2 text-xs text-muted">Some messages here were made by the simulated engine. Nothing was sent to a real phone.</p>}
      {messages.length === 0 ? <p className="py-10 text-center text-sm text-muted">No messages yet.</p>
        : days.map((d) => <section key={d.day} aria-label={d.day} className="mb-4">
          <p className="mb-3 text-center text-xs font-medium text-faint">{d.day}</p>
          <ul className="space-y-3">{d.items.map((m) => <MessageBubble key={m.id} m={m} onRetry={retry} retrying={retrying === m.id} />)}</ul>
        </section>)}
    </div>

    <footer className="border-t border-line bg-card p-3">
      {sendError && <div className="mb-2"><ErrorNote message={sendError} /></div>}
      {compose.canSend ? <>
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1"><span className="sr-only">Message to {lead.name}</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={MAX} placeholder="Write a message"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
              className="max-h-40 min-h-[44px] w-full resize-y rounded-xl border border-line bg-card px-3 py-2.5 text-sm outline-none focus:border-brand" /></label>
          <Button variant="primary" onClick={send} disabled={sending || text.trim() === ''}><Send size={16} aria-hidden /> {sending ? 'Sending…' : 'Send'}</Button>
        </div>
        <p className="mt-1.5 text-xs text-muted">
          Enter sends, Shift+Enter starts a new line.
          {compose.windowClosesAt && ` You can write freely until ${fmtDateTime(compose.windowClosesAt)}.`}
          {text.length > 900 && <span className="ml-2 tabular-nums">{text.length}/{MAX}</span>}
        </p>
        {compose.outsideHours && compose.hours && <p className="mt-1 text-xs text-warm">It is outside calling hours ({compose.hours.start} to {compose.hours.end}). Your message will still be sent.</p>}
      </> : compose.blockedBy === 'opted_out' ? <p className="rounded-xl bg-hot-soft px-4 py-3 text-sm text-hot"><strong>Do not contact.</strong> {lead.name} asked to stop, so nothing can be sent from here. A manager or an admin can allow contact again from the lead&apos;s page.</p>
      : compose.blockedBy === 'not_taken_over' ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-sunken/70 px-4 py-3">
        <p className="text-sm text-muted">Automation is still in charge of this chat.{compose.canTakeOver ? ' Take over to reply yourself.' : ' Only the lead\'s owner or a manager can take it over.'}</p>
        {compose.canTakeOver && <Button variant="primary" onClick={() => setConfirm(true)}><Hand size={16} aria-hidden /> Take over to reply</Button>}
      </div>
      : compose.blockedBy === 'someone_else' ? <p className="rounded-xl bg-sunken/70 px-4 py-3 text-sm text-muted"><strong>{lead.takenOverByName ?? 'Someone else'}</strong> has taken over this chat. Only they or a manager can reply.</p>
      : <p className="rounded-xl bg-sunken/70 px-4 py-3 text-sm text-muted">More than 24 hours have passed since {lead.name} last wrote. WhatsApp now allows only approved message templates, and templates are not set up yet.</p>}
    </footer>

    {confirm && <Modal title={`Take over ${lead.name}?`} onClose={() => !taking && setConfirm(false)}
      footer={<><Button onClick={() => setConfirm(false)} disabled={taking}>Cancel</Button><Button variant="primary" onClick={takeOver} disabled={taking}>{taking ? 'Taking over…' : 'Take over'}</Button></>}>
      Automatic calls and WhatsApp messages to this lead will stop, and the lead stays with you from here. This can&apos;t be undone from the app.
    </Modal>}
  </>;
}
