'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Bell, CalendarCheck, CheckCheck, Flame, Inbox, ListTodo, UserPlus } from 'lucide-react';
import { STAGES } from '@crm/shared/stages';
import { api } from '@/lib/api';
import { ago, fmtTime } from '@/lib/format';
import { barPercent, greeting, NOTIFICATION_LABEL, sessionState, todayLong } from '@/lib/home';
import type { HomeData, HomeNotification, WeeklyPoint } from '@/lib/types';
import { TrendChart } from './trend-chart';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorNote, ErrorState, SampleBadge, Skeleton } from './ui';

const POLL_MS = 30_000;
const num = (v: number) => v.toLocaleString('en-IN');

function Tile({ href, icon, label, value, note, warn }: { href: string; icon: ReactNode; label: string; value: number; note?: string; warn?: boolean }) {
  return <Link href={href} className="group min-w-0 rounded-2xl border border-line bg-card p-4 shadow-card transition hover:border-brand/40">
    <div className="flex items-center gap-2 text-muted"><span className={cx('flex size-8 items-center justify-center rounded-xl', warn ? 'bg-warm-soft text-warm' : 'bg-brand-soft text-brand')}>{icon}</span>
      <span className="text-sm">{label}</span></div>
    <p className="mt-3 text-3xl font-semibold tabular-nums">{num(value)}</p>
    {note && <p className="mt-0.5 text-xs text-muted">{note}</p>}
  </Link>;
}

function Section({ title, hint, action, children }: { title: string; hint?: string; action?: ReactNode; children: ReactNode }) {
  return <Card className="min-w-0 p-4 sm:p-5">
    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-base font-semibold">{title}</h2>{hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}</div>{action}</div>
    <div className="mt-3">{children}</div>
  </Card>;
}

export function HomeScreen() {
  const me = useMe();
  const router = useRouter();
  const [data, setData] = useState<HomeData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [weeks, setWeeks] = useState<WeeklyPoint[] | null>(null);
  const [weeksError, setWeeksError] = useState(false);
  const [marking, setMarking] = useState(false);
  const [markError, setMarkError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const requestId = useRef(0);

  const load = useCallback(() => {
    const id = ++requestId.current;
    api<HomeData>('/home').then((d) => { if (id === requestId.current) { setData(d); setError(null); setNow(Date.now()); } })
      .catch((e) => { if (id === requestId.current) setError(e.message); });
    // The chart has its own request, so a problem with it never hides the rest of Home.
    api<{ weeks: WeeklyPoint[] }>('/home/weekly').then((d) => { if (id === requestId.current) { setWeeks(d.weeks); setWeeksError(false); } })
      .catch(() => { if (id === requestId.current) setWeeksError(true); });
  }, []);
  useEffect(load, [load]);
  // Every 30 seconds while the tab is showing, and straight away when you come back to it.
  useEffect(() => {
    const tick = setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
    const back = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', back);
    return () => { clearInterval(tick); document.removeEventListener('visibilitychange', back); };
  }, [load]);

  const markRead = async (ids?: string[]) => {
    setMarking(true); setMarkError(null);
    try { await api('/notifications/read', { method: 'POST', body: ids ? { ids } : {} }); load(); }
    catch (e) { setMarkError(e instanceof Error ? e.message : 'Could not mark as read'); }
    finally { setMarking(false); }
  };
  const open = async (n: HomeNotification) => {
    if (!n.leadId || !n.leadVisible) return;
    try { await api('/notifications/read', { method: 'POST', body: { ids: [n.id] } }); } catch { /* opening the lead matters more than the mark */ }
    router.push(`/leads/${n.leadId}`);
  };

  const header = <div className="mb-5 flex flex-wrap items-center gap-3">
    <div className="min-w-0 flex-1"><h1 className="text-xl font-semibold">{greeting(now, me.name)}</h1><p className="text-sm text-muted">{todayLong(now)}</p></div>
  </div>;
  if (error && !data) return <div>{header}<Card><ErrorState message={error} onRetry={load} /></Card></div>;
  if (!data) return <div>{header}<div className="grid grid-cols-2 gap-3 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div><Skeleton className="mt-4 h-64 w-full" /></div>;

  const t = data.tiles; const sim = data.notes.sampleLeads + data.notes.simulatedCalls + data.notes.simulatedMessages;
  const maxStage = Math.max(0, ...data.stages.map((s) => s.count));
  const totalLeads = data.stages.reduce((a, s) => a + s.count, 0);
  const n = data.notifications;

  return <div>
    {header}
    {error && <div className="mb-4"><ErrorNote message={error} onRetry={load} /></div>}
    {sim > 0 && <p role="note" className="mb-4 rounded-xl border border-dashed border-line bg-card px-4 py-3 text-xs text-muted">
      <SampleBadge label="Sample" /> These numbers include made-up data: {data.notes.sampleLeads} sample {data.notes.sampleLeads === 1 ? 'lead' : 'leads'}, {data.notes.simulatedCalls} simulated {data.notes.simulatedCalls === 1 ? 'call' : 'calls'} and {data.notes.simulatedMessages} simulated {data.notes.simulatedMessages === 1 ? 'message' : 'messages'} today. They are not real people or events.</p>}

    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6" aria-label="Today at a glance">
      <Tile href="/leads" icon={<UserPlus size={16} aria-hidden />} label="New leads today" value={t.newToday} />
      <Tile href="/leads?stage=qualified&temperature=hot" icon={<Flame size={16} aria-hidden />} label="Hot leads waiting" value={t.hotWaiting} note="Hot and not yet booked" />
      <Tile href="/counselling" icon={<CalendarCheck size={16} aria-hidden />} label="Sessions today" value={t.sessionsToday} />
      <Tile href="/inbox" icon={<Inbox size={16} aria-hidden />} label="Waiting for a reply" value={t.waitingReply} note="The lead wrote last" warn={t.waitingReply > 0} />
      <Tile href="/counselling" icon={<CheckCheck size={16} aria-hidden />} label="Sessions to close" value={t.sessionsToClose} note="Happened, no outcome yet" warn={t.sessionsToClose > 0} />
      <Tile href={`/follow-ups?view=todos&tab=${t.todosOverdue > 0 ? 'overdue' : 'today'}`} icon={<ListTodo size={16} aria-hidden />} label="To-dos due" value={t.todosDue} note="Today or overdue" warn={t.todosOverdue > 0} />
    </div>

    <div className="mt-4"><Section title="Leads per week" hint="Leads that arrived in each of the last 12 weeks, and how many of them are now Qualified or further. Weeks start on Monday.">
      {weeks ? (weeks.some((x) => x.leads > 0) ? <TrendChart weeks={weeks} /> : <p className="py-6 text-center text-sm text-muted">No leads in the last 12 weeks.</p>)
        : weeksError ? <p role="alert" className="py-6 text-center text-sm text-muted">The chart could not load. <button type="button" onClick={load} className="font-medium text-brand hover:underline">Try again</button></p>
        : <Skeleton className="h-56 w-full" />}
    </Section></div>

    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <Section title="Needs you now" hint={n.unread > n.items.length ? `Showing ${n.items.length} of ${n.unread} unread` : undefined}
        action={n.unread > 0 ? <Button size="sm" variant="ghost" onClick={() => markRead()} disabled={marking}>Mark all as read</Button> : undefined}>
        {markError && <p role="alert" className="mb-2 text-sm text-hot">{markError}</p>}
        {n.items.length === 0 ? <EmptyState icon={<Bell size={20} />} title="You are all caught up">Hot leads, replies and bookings that need you will show up here.</EmptyState> :
          <ul className="divide-y divide-line" aria-label="Unread notifications">{n.items.map((x) => <li key={x.id} className="flex items-start gap-3 py-2.5">
            <span className="mt-0.5 shrink-0 rounded-md bg-brand-soft px-1.5 py-0.5 text-[11px] font-medium text-brand">{NOTIFICATION_LABEL[x.kind] ?? x.kind}</span>
            <div className="min-w-0 flex-1">
              {x.leadId && x.leadVisible
                ? <button type="button" onClick={() => open(x)} className="block max-w-full truncate text-left text-sm font-medium text-ink hover:text-brand">{x.title}</button>
                : <p className="truncate text-sm font-medium">{x.title}</p>}
              {x.body && <p className="line-clamp-2 text-xs text-muted">{x.body}</p>}
              <p className="text-xs text-faint">{ago(x.createdAt, now)}</p>
            </div>
            {!(x.leadId && x.leadVisible) && <Button size="sm" variant="ghost" onClick={() => markRead([x.id])} disabled={marking} aria-label={`Mark "${x.title}" as read`}>Mark read</Button>}
          </li>)}</ul>}
      </Section>

      <Section title="Today's sessions" action={<Link href="/counselling" className="text-sm font-medium text-brand hover:underline">Open Counselling</Link>}>
        {data.sessions.length === 0 ? <p className="py-6 text-center text-sm text-muted">No counselling sessions or demo lectures today.</p> :
          <ul className="divide-y divide-line" aria-label="Today's sessions">{data.sessions.map((s) => { const st = sessionState(s); return <li key={s.id} className="flex items-center gap-3 py-2.5">
            <span className="w-16 shrink-0 text-sm font-medium tabular-nums">{fmtTime(s.startsAt)}</span>
            <div className="min-w-0 flex-1"><Link href={`/leads/${s.leadId}`} className="block truncate text-sm font-medium hover:text-brand">{s.leadName}</Link>
              <p className="truncate text-xs text-muted">{s.kind === 'demo_lecture' ? 'Demo lecture' : 'Counselling'}{s.counsellorName ? ` · ${s.counsellorName}` : ''}{s.simulated ? ' · Simulated' : ''}</p></div>
            <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-xs', st.tone === 'warn' ? 'bg-warm-soft text-warm' : st.tone === 'good' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}>{st.label}</span>
          </li>; })}</ul>}
      </Section>

      <Section title="Where the leads are" hint="How many leads are in each stage right now." action={<Link href="/pipeline" className="text-sm font-medium text-brand hover:underline">Open Pipeline</Link>}>
        {totalLeads === 0 ? <p className="py-6 text-center text-sm text-muted">No leads yet.</p> :
          <ul className="space-y-2" aria-label="Leads by stage">{data.stages.map((s) => <li key={s.stage}>
            <Link href={`/leads?stage=${s.stage}`} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 text-sm hover:text-brand sm:grid-cols-[10rem_1fr_auto]">
              <span className="text-muted">{STAGES.find((x) => x.id === s.stage)?.label}</span>
              <span className="h-2.5 rounded-full bg-sunken" aria-hidden><span className="block h-full rounded-full bg-gradient-to-r from-grad-a to-grad-b" style={{ width: `${barPercent(s.count, maxStage)}%` }} /></span>
              <span className="w-10 text-right font-medium tabular-nums">{num(s.count)}</span>
            </Link></li>)}</ul>}
      </Section>

      {data.automation && <Section title="Automation today" hint="Counts for the whole business. Never split by person.">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4">
          <div><dt className="text-xs text-muted">AI calls made</dt><dd className="text-2xl font-semibold tabular-nums">{num(data.automation.callsMade)}</dd></div>
          <div><dt className="text-xs text-muted">Calls answered</dt><dd className="text-2xl font-semibold tabular-nums">{num(data.automation.callsAnswered)}</dd></div>
          <div><dt className="text-xs text-muted">WhatsApp messages sent</dt><dd className="text-2xl font-semibold tabular-nums">{num(data.automation.messagesSent)}</dd></div>
          <div><dt className="text-xs text-muted">Follow-up cycles running</dt><dd className="text-2xl font-semibold tabular-nums">{num(data.automation.cyclesRunning)}</dd></div>
        </dl>
        <p className="mt-3 text-xs"><Link href="/ai-calls" className="font-medium text-brand hover:underline">Open AI Calls</Link> · <Link href="/follow-ups" className="font-medium text-brand hover:underline">Open Follow-ups</Link></p>
      </Section>}
    </div>
  </div>;
}
