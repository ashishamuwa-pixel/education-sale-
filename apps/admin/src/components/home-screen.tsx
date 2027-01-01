'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Bell, CalendarCheck, CheckCheck, Flame, Inbox, ListTodo, Maximize2, Minimize2, UserPlus } from 'lucide-react';
import { STAGES } from '@crm/shared/stages';
import { api } from '@/lib/api';
import { ago, fmtTime } from '@/lib/format';
import { greeting, NOTIFICATION_LABEL, percentText, sessionState, stageShares, todayLong, weeklySummary } from '@/lib/home';
import type { HomeData, HomeNotification, WeeklyPoint } from '@/lib/types';
import { TrendChart } from './trend-chart';
import { useMe } from './shell';
import { Button, Card, cx, EmptyState, ErrorNote, ErrorState, SampleBadge, Skeleton } from './ui';

const POLL_MS = 30_000;
const num = (v: number) => v.toLocaleString('en-IN');

function Tile({ href, icon, label, value, note, warn, big }: { href?: string; icon: ReactNode; label: string; value: number; note?: string; warn?: boolean; big?: boolean }) {
  const inner = <>
    <div className={cx('flex items-start justify-between gap-2', big ? 'min-h-[2.75rem]' : 'min-h-[2.25rem]')}>
      <span className={cx('text-muted', big ? 'text-base leading-snug' : 'text-[13px] leading-4')}>{label}</span>
      <span className={cx('flex shrink-0 items-center justify-center rounded-lg', big ? 'size-9' : 'size-7', warn ? 'bg-warm-soft text-warm' : 'bg-brand-soft text-brand')}>{icon}</span>
    </div>
    <p className={cx('mt-2 font-semibold tabular-nums tracking-tight', big ? 'text-4xl leading-none' : 'text-[1.75rem] leading-none')}>{num(value)}</p>
    {note && <p className={cx('mt-1.5 text-muted', big ? 'text-sm' : 'text-xs')}>{note}</p>}
  </>;
  const cls = cx('group min-w-0 rounded-xl border border-line bg-card shadow-card transition', big ? 'p-4' : 'p-3.5', href && 'hover:border-brand/40 hover:shadow-pop');
  return href ? <Link href={href} className={cls}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

function Section({ title, hint, action, children, className }: { title: string; hint?: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return <Card className={cx('min-w-0 p-4 sm:p-5', className)}>
    <div className="flex items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>{hint && <p className="mt-0.5 max-w-prose text-xs text-muted">{hint}</p>}</div>{action && <div className="shrink-0 whitespace-nowrap">{action}</div>}</div>
    <div className="mt-3">{children}</div>
  </Card>;
}

/** One number with a label, used in the summary strip above the chart and in Automation today. */
function Fact({ label, value, note, tone }: { label: string; value: string; note?: string; tone?: 'good' | 'warn' }) {
  return <div className="min-w-0"><dt className="text-xs text-muted">{label}</dt>
    <dd className="mt-0.5 text-2xl font-semibold tabular-nums tracking-tight">{value}</dd>
    {note && <p className={cx('text-xs', tone === 'good' ? 'text-good' : tone === 'warn' ? 'text-warm' : 'text-muted')}>{note}</p>}</div>;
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
  // Presentation mode: the page fills the screen with totals only (no lead names), for showing the numbers to a room.
  const stage = useRef<HTMLDivElement>(null);
  const [canPresent, setCanPresent] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [presentError, setPresentError] = useState<string | null>(null);
  useEffect(() => {
    setCanPresent(typeof document.fullscreenEnabled === 'boolean' && document.fullscreenEnabled);
    const change = () => setPresenting(document.fullscreenElement !== null && document.fullscreenElement === stage.current);
    document.addEventListener('fullscreenchange', change);
    return () => { document.removeEventListener('fullscreenchange', change); if (document.fullscreenElement === stage.current) void document.exitFullscreen().catch(() => {}); };
  }, []);
  const present = async () => {
    setPresentError(null);
    try { await stage.current?.requestFullscreen(); }
    catch { setPresentError('This browser did not allow full screen.'); }
  };
  const leavePresenting = () => { void document.exitFullscreen().catch(() => {}); };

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

  const header = <div className={cx('flex flex-wrap items-center gap-3', presenting ? 'mb-6' : 'mb-5')}>
    <div className="min-w-0 flex-1"><h1 className={presenting ? 'text-3xl font-semibold tracking-tight' : 'page-title'}>{greeting(now, me.name)}</h1>
      <p className={cx('text-muted', presenting ? 'text-base' : 'text-sm')}>{todayLong(now)}{data ? <span className="text-faint"> · Updated {fmtTime(new Date(now).toISOString())}</span> : null}</p></div>
    {presenting
      ? <Button onClick={leavePresenting}><Minimize2 size={15} aria-hidden />Exit full screen</Button>
      : canPresent && data ? <Button onClick={present} title="Fill the screen with today's totals. Lead names are left out."><Maximize2 size={15} aria-hidden />Present</Button> : null}
  </div>;
  const wrap = (body: ReactNode) => <div ref={stage} className={presenting ? 'min-h-dvh overflow-y-auto bg-page p-6 sm:p-8' : ''}>{body}</div>;
  if (error && !data) return wrap(<div>{header}<Card><ErrorState message={error} onRetry={load} /></Card></div>);
  if (!data) return wrap(<div>{header}<div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-[5.5rem]" />)}</div><Skeleton className="mt-4 h-72 w-full" /></div>);

  const t = data.tiles; const sim = data.notes.sampleLeads + data.notes.simulatedCalls + data.notes.simulatedMessages;
  const totalLeads = data.stages.reduce((a, s) => a + s.count, 0);
  const shares = stageShares(data.stages);
  const n = data.notifications;
  const sum = weeks ? weeklySummary(weeks) : null;
  const P = presenting;
  const link = (href: string) => (P ? undefined : href);

  return wrap(<div>
    {header}
    {presentError && <p role="alert" className="mb-3 text-sm text-hot">{presentError}</p>}
    {error && <div className="mb-4"><ErrorNote message={error} onRetry={load} /></div>}
    {sim > 0 && <p role="note" className="mb-4 rounded-xl border border-dashed border-line bg-card px-4 py-3 text-xs text-muted">
      <SampleBadge label="Sample" /> These numbers include made-up data: {data.notes.sampleLeads} sample {data.notes.sampleLeads === 1 ? 'lead' : 'leads'}, {data.notes.simulatedCalls} simulated {data.notes.simulatedCalls === 1 ? 'call' : 'calls'} and {data.notes.simulatedMessages} simulated {data.notes.simulatedMessages === 1 ? 'message' : 'messages'} today. They are not real people or events.</p>}

    <div className={cx('grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6', P ? 'gap-4' : 'gap-3')} aria-label="Today at a glance">
      <Tile big={P} href={link('/leads')} icon={<UserPlus size={P ? 18 : 15} aria-hidden />} label="New leads today" value={t.newToday} />
      <Tile big={P} href={link('/leads?stage=qualified&temperature=hot')} icon={<Flame size={P ? 18 : 15} aria-hidden />} label="Hot leads waiting" value={t.hotWaiting} note="Hot and not yet booked" />
      <Tile big={P} href={link('/counselling')} icon={<CalendarCheck size={P ? 18 : 15} aria-hidden />} label="Sessions today" value={t.sessionsToday} />
      <Tile big={P} href={link('/inbox')} icon={<Inbox size={P ? 18 : 15} aria-hidden />} label="Waiting for a reply" value={t.waitingReply} note="The lead wrote last" warn={t.waitingReply > 0} />
      <Tile big={P} href={link('/counselling')} icon={<CheckCheck size={P ? 18 : 15} aria-hidden />} label="Sessions to close" value={t.sessionsToClose} note="Happened, no outcome yet" warn={t.sessionsToClose > 0} />
      <Tile big={P} href={link(`/follow-ups?view=todos&tab=${t.todosOverdue > 0 ? 'overdue' : 'today'}`)} icon={<ListTodo size={P ? 18 : 15} aria-hidden />} label="To-dos due" value={t.todosDue} note="Today or overdue" warn={t.todosOverdue > 0} />
    </div>

    <div className={cx('mt-4 grid gap-4', P ? 'lg:grid-cols-5' : 'xl:grid-cols-3')}>
      <Section className={P ? 'lg:col-span-3' : 'xl:col-span-2'} title="Leads per week" hint="Leads that arrived in each of the last 12 weeks, and how many of them are now Qualified or further. Weeks start on Monday.">
        {weeks ? (weeks.some((x) => x.leads > 0) ? <>
            {sum && <dl className="mb-4 grid grid-cols-3 gap-4 border-b border-line pb-4" aria-label="Summary of the last 12 weeks">
              <Fact label="Leads in 12 weeks" value={num(sum.total)} />
              <Fact label="Now Qualified or further" value={num(sum.reached)} note={`${sum.reachedText} of those leads`} />
              <Fact label="This week so far" value={sum.thisWeek === null ? '–' : num(sum.thisWeek)}
                note={sum.change === null ? undefined : sum.change === 0 ? 'Same as last week' : `${sum.change > 0 ? '+' : '−'}${num(Math.abs(sum.change))} on last week`} />
            </dl>}
            <TrendChart weeks={weeks} tall={P} /></>
          : <p className="py-6 text-center text-sm text-muted">No leads in the last 12 weeks.</p>)
          : weeksError ? <p role="alert" className="py-6 text-center text-sm text-muted">The chart could not load. <button type="button" onClick={load} className="font-medium text-brand hover:underline">Try again</button></p>
          : <Skeleton className="h-64 w-full" />}
      </Section>

      <Section className={P ? 'lg:col-span-2' : undefined} title="Where the leads are" hint="How many leads are in each stage right now." action={P ? undefined : <Link href="/pipeline" className="text-sm font-medium text-brand hover:underline">Open Pipeline</Link>}>
        {totalLeads === 0 ? <p className="py-6 text-center text-sm text-muted">No leads yet.</p> :
          <ul className="space-y-3" aria-label="Leads by stage">{shares.map((s) => { const inner = <>
              <span className="flex items-baseline justify-between gap-3 text-sm"><span className={s.count > 0 ? 'text-ink' : 'text-muted'}>{STAGES.find((x) => x.id === s.stage)?.label}</span>
                <span className="tabular-nums"><b className="font-semibold">{num(s.count)}</b><span className="ml-2 text-xs text-muted">{percentText(s.count, totalLeads)}</span></span></span>
              <span className="mt-1.5 block h-1.5 rounded-full bg-sunken" aria-hidden><span className="block h-full rounded-full bg-chart-1" style={{ width: `${s.width}%` }} /></span></>;
            return <li key={s.stage}>{P ? <div>{inner}</div> : <Link href={`/leads?stage=${s.stage}`} className="block rounded-md hover:text-brand">{inner}</Link>}</li>; })}
            <li className="flex items-baseline justify-between gap-3 border-t border-line pt-3 text-sm"><span className="text-muted">All stages</span><b className="font-semibold tabular-nums">{num(totalLeads)}</b></li></ul>}
      </Section>
    </div>

    <div className={cx('mt-4 grid gap-4', P ? '' : 'md:grid-cols-2 xl:grid-cols-3')}>
      {!P && <Section title="Needs you now" hint={n.unread > n.items.length ? `Showing ${n.items.length} of ${n.unread} unread` : undefined}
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
      </Section>}

      {!P && <Section title="Today's sessions" action={<Link href="/counselling" className="text-sm font-medium text-brand hover:underline">Open Counselling</Link>}>
        {data.sessions.length === 0 ? <p className="py-6 text-center text-sm text-muted">No counselling sessions or demo lectures today.</p> :
          <ul className="divide-y divide-line" aria-label="Today's sessions">{data.sessions.map((s) => { const st = sessionState(s); return <li key={s.id} className="flex items-center gap-3 py-2.5">
            <span className="w-16 shrink-0 text-sm font-medium tabular-nums">{fmtTime(s.startsAt)}</span>
            <div className="min-w-0 flex-1"><Link href={`/leads/${s.leadId}`} className="block truncate text-sm font-medium hover:text-brand">{s.leadName}</Link>
              <p className="truncate text-xs text-muted">{s.kind === 'demo_lecture' ? 'Demo lecture' : 'Counselling'}{s.counsellorName ? ` · ${s.counsellorName}` : ''}{s.simulated ? ' · Simulated' : ''}</p></div>
            <span className={cx('shrink-0 rounded-full px-2 py-0.5 text-xs', st.tone === 'warn' ? 'bg-warm-soft text-warm' : st.tone === 'good' ? 'bg-good-soft text-good' : 'bg-sunken text-muted')}>{st.label}</span>
          </li>; })}</ul>}
      </Section>}

      {data.automation && <Section title="Automation today" hint="Counts for the whole business. Never split by person.">
        <dl className={cx('grid gap-x-6 gap-y-5', P ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2')}>
          <Fact label="AI calls made" value={num(data.automation.callsMade)} />
          <Fact label="Calls answered" value={num(data.automation.callsAnswered)} note={data.automation.callsMade > 0 ? `${percentText(data.automation.callsAnswered, data.automation.callsMade)} of calls made` : undefined} />
          <Fact label="WhatsApp messages sent" value={num(data.automation.messagesSent)} />
          <Fact label="Follow-up cycles running" value={num(data.automation.cyclesRunning)} />
        </dl>
        {!P && <p className="mt-4 text-xs"><Link href="/ai-calls" className="font-medium text-brand hover:underline">Open AI Calls</Link> · <Link href="/follow-ups" className="font-medium text-brand hover:underline">Open Follow-ups</Link></p>}
      </Section>}
    </div>
    {P && <p className="mt-4 text-center text-xs text-faint">{me.business.footerText}</p>}
  </div>);
}
