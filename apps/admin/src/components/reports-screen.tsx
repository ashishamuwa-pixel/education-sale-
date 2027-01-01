'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { SOURCES } from '@crm/shared/domain';
import { api } from '@/lib/api';
import { fmtDay, fmtDuration, OUTCOME_LABEL, sourceLabel } from '@/lib/format';
import { fmtMinutes, PRESETS, presetRange, rangeError, share, type Preset } from '@/lib/report';
import type { CourseList, ReportData, SessionCounts } from '@/lib/types';
import { useMe } from './shell';
import { Card, cx, ErrorState, SampleBadge, Skeleton } from './ui';

const FIELD = 'h-9 rounded-lg border border-line-2/70 bg-card px-2.5 text-sm text-ink shadow-sm';
const srcName = (id: string) => (id === 'manual' ? 'Added by hand' : sourceLabel(id));
const num = (v: number) => v.toLocaleString('en-IN');

export function ReportsScreen() {
  const me = useMe();
  const [preset, setPreset] = useState<Preset>('30');
  const [custom, setCustom] = useState(() => presetRange('30'));
  const [course, setCourse] = useState(''); const [source, setSource] = useState('');
  const [courses, setCourses] = useState<{ id: string; name: string }[]>([]);
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);

  const range = preset === 'custom' ? custom : presetRange(preset);
  const problem = preset === 'custom' ? rangeError(custom.from, custom.to) : null;

  useEffect(() => { api<CourseList>('/courses?status=all').then((d) => setCourses(d.items.map((c) => ({ id: c.id, name: c.name })))).catch(() => undefined); }, []);

  const load = useCallback(() => {
    if (problem) return;
    const id = ++requestId.current; setLoading(true);
    const u = new URLSearchParams({ from: range.from, to: range.to }); if (course) u.set('courseId', course); if (source) u.set('source', source);
    api<ReportData>('/reports?' + u.toString())
      .then((d) => { if (id === requestId.current) { setData(d); setError(null); } })
      .catch((e) => { if (id === requestId.current) setError(e.message); })
      .finally(() => { if (id === requestId.current) setLoading(false); });
  }, [range.from, range.to, course, source, problem]);
  useEffect(load, [load]);

  const isCounsellor = me.role === 'counsellor';
  const sim = data ? data.notes.sampleLeads + data.notes.simulatedCalls + data.notes.simulatedMessages : 0;

  return <div className="mx-auto max-w-[1200px]">
    <div className="mb-5">
      <h1 className="page-title">Reports</h1>
      <p className="text-sm text-muted">What was done and what came of it. Totals only: nothing here scores or ranks people.{isCounsellor ? ' Numbers cover your leads and the unassigned ones.' : ''}</p>
    </div>

    <Card className="mb-4 p-3 sm:p-4">
      <div role="group" aria-label="Period" className="flex flex-wrap gap-1.5">
        {PRESETS.map((p) => <button key={p.id} aria-pressed={preset === p.id} onClick={() => setPreset(p.id)}
          className={cx('h-8 rounded-lg border px-3 text-sm font-medium transition', preset === p.id ? 'border-brand bg-brand-soft text-brand' : 'border-line bg-card text-muted hover:bg-sunken hover:text-ink')}>{p.label}</button>)}
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        {preset === 'custom' && <>
          <label className="block text-xs font-medium"><span className="mb-1 block">From</span><input type="date" className={FIELD} value={custom.from} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} /></label>
          <label className="block text-xs font-medium"><span className="mb-1 block">To</span><input type="date" className={FIELD} value={custom.to} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} /></label>
        </>}
        <label className="block text-xs font-medium"><span className="mb-1 block">Course</span>
          <select className={cx(FIELD, 'min-w-44')} value={course} onChange={(e) => setCourse(e.target.value)}><option value="">All courses</option>{courses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
        <label className="block text-xs font-medium"><span className="mb-1 block">Source</span>
          <select className={cx(FIELD, 'min-w-44')} value={source} onChange={(e) => setSource(e.target.value)}><option value="">All sources</option>
            {SOURCES.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}<option value="manual">Added by hand</option></select></label>
      </div>
      <p className="mt-3 text-xs text-muted" aria-live="polite">{problem ? <span role="alert" className="text-hot">{problem}</span> : <>Showing {fmtDay(range.from)} to {fmtDay(range.to)}, in India time.{loading && ' Updating…'}</>}</p>
    </Card>

    {error ? <Card><ErrorState message={error} onRetry={load} /></Card>
      : !data ? <div className="space-y-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-32" />)}</div>
      : <div className={cx('space-y-4 transition-opacity', loading && 'opacity-60')}>
        {sim > 0 && <p role="note" className="rounded-xl border border-dashed border-line bg-card px-4 py-3 text-xs text-muted">
          <SampleBadge label="Sample" /> These numbers include made-up data: {data.notes.sampleLeads} sample {data.notes.sampleLeads === 1 ? 'lead' : 'leads'}, {data.notes.simulatedCalls} simulated {data.notes.simulatedCalls === 1 ? 'call' : 'calls'} and {data.notes.simulatedMessages} simulated {data.notes.simulatedMessages === 1 ? 'message' : 'messages'}. They are not real people or events.</p>}

        <Tiles d={data} />
        <FunnelCard d={data} />
        <div className="grid gap-4 lg:grid-cols-2">
          <BreakdownCard title="By source" rows={data.bySource.map((s) => ({ key: s.source, name: srcName(s.source), ...s }))} />
          <BreakdownCard title="By course" rows={[...data.byCourse.map((c) => ({ ...c, key: c.id, name: c.name + (c.active ? '' : ' (switched off)') })), ...(data.noCourse ? [{ key: 'none', name: 'No course named', ...data.noCourse }] : [])]} />
        </div>
        <CallsCard d={data} />
        <div className="grid gap-4 lg:grid-cols-2"><MessagesCard d={data} /><SessionsCard d={data} /></div>
        <TeamCard d={data} counsellor={isCounsellor} />
      </div>}
  </div>;
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return <Card className="min-w-0 p-4 sm:p-5"><h2 className="text-[15px] font-semibold tracking-tight">{title}</h2>{hint && <p className="mt-0.5 text-xs text-muted">{hint}</p>}<div className="mt-3">{children}</div></Card>;
}
const Stat = ({ label, value, note }: { label: string; value: ReactNode; note?: ReactNode }) =>
  <div><dt className="text-[13px] text-muted">{label}</dt><dd className="mt-1 text-xl font-semibold tracking-tight tabular-nums">{value}</dd>{note && <p className="mt-0.5 text-xs text-muted">{note}</p>}</div>;

function Tiles({ d }: { d: ReportData }) {
  const t = d.tiles;
  const tiles: [string, string, string | undefined][] = [
    ['New leads', num(t.newLeads), undefined], ['AI calls made', num(t.callsMade), undefined],
    ['Calls answered', num(t.callsAnswered), t.callsMade ? `${share(t.callsAnswered, t.callsMade)} of calls` : undefined],
    ['Counselling sessions completed', num(t.sessionsCompleted), undefined], ['Admissions made', num(t.admissions), 'Moved to Admitted in this period'],
  ];
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">{tiles.map(([label, value, note]) =>
    <Card key={label} className="min-w-0 px-4 py-3.5"><dt className="min-h-9 text-[13px] leading-[1.15rem] text-muted">{label}</dt>
      <dd className="mt-1.5 text-[1.75rem] font-semibold leading-none tracking-tight tabular-nums">{value}</dd>
      <p className="mt-1.5 min-h-4 text-xs text-muted">{note}</p></Card>)}</dl>;
}

function FunnelCard({ d }: { d: ReportData }) {
  const f = d.funnel;
  const steps: [string, number][] = [['New leads', f.arrived], ['AI calling', f.aiCalling], ['Qualified', f.qualified], ['Counselling booked', f.counsellingBooked], ['Admitted', f.admitted]];
  return <Section title="Funnel" hint="Of the leads that arrived in this period, how many ever reached each step or went past it. A lead that was Qualified and later Lost still counts as Qualified.">
    {f.arrived === 0 ? <p className="text-sm text-muted">No leads arrived in this period.</p> : <ol className="space-y-2">{steps.map(([label, n]) =>
      <li key={label} className="grid grid-cols-[8.5rem_1fr_auto] items-center gap-3 text-sm sm:grid-cols-[11rem_1fr_auto]">
        <span className="text-muted">{label}</span>
        <span className="h-2.5 overflow-hidden rounded-full bg-sunken" aria-hidden><span className="block h-full rounded-full bg-brand" style={{ width: `${f.arrived ? (100 * n) / f.arrived : 0}%` }} /></span>
        <span className="min-w-20 text-right tabular-nums"><span className="font-semibold">{num(n)}</span> <span className="text-xs text-muted">{share(n, f.arrived)}</span></span>
      </li>)}</ol>}
    <p className="mt-3 text-xs text-muted">Right now, of the same leads: {num(f.lost)} Lost and {num(f.nurture)} in Nurture.</p>
  </Section>;
}

function BreakdownCard({ title, rows }: { title: string; rows: { key: string; name: string; leads: number; qualified: number; booked: number; admitted: number }[] }) {
  return <Section title={title} hint="Leads that arrived in this period, and how many reached each step or went past it.">
    <div className="overflow-x-auto"><table className="w-full min-w-[22rem] text-left text-sm">
      <thead className="border-b border-line text-xs text-muted"><tr><th className="py-1.5 pr-3 font-medium">{title.replace('By ', '').replace(/^./, (c) => c.toUpperCase())}</th><th className="px-2 py-1.5 text-right font-medium">Leads</th><th className="px-2 py-1.5 text-right font-medium">Qualified</th><th className="px-2 py-1.5 text-right font-medium">Booked</th><th className="py-1.5 pl-2 text-right font-medium">Admitted</th></tr></thead>
      <tbody>{rows.map((r) => <tr key={r.key} className="border-t border-line/60 hover:bg-sunken/40"><th scope="row" className="py-2 pr-3 font-medium">{r.name}</th>
        <td className="px-2 text-right tabular-nums">{num(r.leads)}</td><td className="px-2 text-right tabular-nums">{num(r.qualified)}</td><td className="px-2 text-right tabular-nums">{num(r.booked)}</td><td className="pl-2 text-right tabular-nums">{num(r.admitted)}</td></tr>)}</tbody>
    </table></div>
  </Section>;
}

/** A label, a count and a thin bar sized against the largest count in its list. */
function CountRow({ label, n, max }: { label: string; n: number; max: number }) {
  return <li><div className="flex justify-between"><span>{label}</span><span className="tabular-nums">{num(n)}</span></div>
    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-sunken" aria-hidden><div className="h-full rounded-full bg-brand" style={{ width: `${(100 * n) / max}%` }} /></div></li>;
}

function CallsCard({ d }: { d: ReportData }) {
  const c = d.calls; const fc = c.firstCall;
  const outcomes = Object.entries(OUTCOME_LABEL).map(([k, label]) => [label, c.outcomes[k] ?? 0] as const);
  const temps = [['Hot', c.temperatures.hot ?? 0], ['Warm', c.temperatures.warm ?? 0], ['Cool', c.temperatures.cool ?? 0]] as const;
  const maxOutcome = Math.max(1, ...outcomes.map(([, n]) => n)), maxTemp = Math.max(1, ...temps.map(([, n]) => n));
  return <Section title="AI calls" hint="Calls started in this period.">
    <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-3 lg:grid-cols-6">
      <Stat label="Made" value={num(c.total)} /><Stat label="Answered" value={num(c.answered)} /><Stat label="Not answered" value={num(c.notAnswered)} /><Stat label="Failed" value={num(c.failed)} />
      <Stat label="Average answered call" value={c.avgAnsweredSec == null ? 'None' : fmtDuration(c.avgAnsweredSec)} />
      <Stat label="Median time to first call" value={fc.medianMinutes == null ? 'None' : fmtMinutes(fc.medianMinutes)} note={`${num(fc.leads)} of the new leads called, ${num(fc.withoutCall)} not yet`} />
    </dl>
    <p className="mt-2 text-xs text-muted">Leads that arrive outside 9 AM to 8 PM India time wait for the next call window on purpose, so the time to first call includes that wait.</p>
    <div className="mt-4 grid gap-4 sm:grid-cols-2">
      <div><h3 className="mb-1 text-xs font-medium text-muted">How answered calls ended</h3><ul className="space-y-2 text-sm">{outcomes.map(([l, n]) => <CountRow key={l} label={l} n={n} max={maxOutcome} />)}</ul></div>
      <div><h3 className="mb-1 text-xs font-medium text-muted">Temperature given</h3><ul className="space-y-2 text-sm">{temps.map(([l, n]) => <CountRow key={l} label={l} n={n} max={maxTemp} />)}</ul></div>
    </div>
  </Section>;
}

function MessagesCard({ d }: { d: ReportData }) {
  const m = d.messages, c = d.cycles;
  return <Section title="WhatsApp and follow-ups" hint="Messages sent in this period, and follow-up cycles started in it.">
    <dl className="grid grid-cols-3 gap-4"><Stat label="Sent by automation" value={num(m.byAutomation)} /><Stat label="Sent by a person" value={num(m.byPerson)} /><Stat label="Replies received" value={num(m.replies)} /></dl>
    <h3 className="mb-1 mt-4 text-xs font-medium text-muted">{num(c.started)} follow-up {c.started === 1 ? 'cycle' : 'cycles'} started</h3>
    <ul className="space-y-1 text-sm">{([['Still running', c.stillOpen], ['Ended: lead replied', c.replied], ['Ended: counselling booked', c.booked], ['Ended: stayed silent', c.silent], ['Ended: a person took over', c.takenOver], ['Ended: a person moved the lead', c.stageChanged]] as const)
      .map(([l, n]) => <li key={l} className="flex justify-between"><span>{l}</span><span className="tabular-nums">{num(n)}</span></li>)}</ul>
  </Section>;
}

function SessionsCard({ d }: { d: ReportData }) {
  const rows: [string, SessionCounts][] = [['Counselling', d.sessions.counselling], ['Demo lectures', d.sessions.demo_lecture]];
  return <Section title="Counselling" hint="Sessions scheduled to start in this period.">
    <table className="w-full text-left text-sm"><thead className="border-b border-line text-xs text-muted"><tr><th className="py-1.5 font-medium">&nbsp;</th><th className="px-2 text-right font-medium">Not closed</th><th className="px-2 text-right font-medium">Completed</th><th className="px-2 text-right font-medium">No-show</th><th className="pl-2 text-right font-medium">Cancelled</th></tr></thead>
      <tbody>{rows.map(([label, s]) => <tr key={label} className="border-t border-line/60 hover:bg-sunken/40"><th scope="row" className="py-2 font-medium">{label}</th>
        <td className="px-2 text-right tabular-nums">{num(s.notClosed)}</td><td className="px-2 text-right tabular-nums">{num(s.completed)}</td><td className="px-2 text-right tabular-nums">{num(s.noShow)}</td><td className="pl-2 text-right tabular-nums">{num(s.cancelled)}</td></tr>)}</tbody></table>
    <p className="mt-2 text-xs text-muted">&ldquo;Not closed&rdquo; means scheduled or confirmed and nobody has recorded how it went yet.</p>
  </Section>;
}

/** What each person did. Plain counts, listed alphabetically by the server and never re-sorted here: no score, no rank, no comparison. */
function TeamCard({ d, counsellor }: { d: ReportData; counsellor: boolean }) {
  return <Section title={counsellor ? 'What you did' : 'What each person did'} hint={`${counsellor ? '' : 'Listed alphabetically. '}These are counts of what was done in this period, not a score. Open leads is a snapshot of today.`}>
    <div className="overflow-x-auto"><table className="w-full min-w-[40rem] text-left text-sm">
      <thead className="border-b border-line text-xs text-muted"><tr><th className="py-1.5 pr-3 font-medium">Person</th><th className="px-2 text-right font-medium">Messages sent</th><th className="px-2 text-right font-medium">Stage moves</th><th className="px-2 text-right font-medium">Take-overs</th>
        <th className="px-2 text-right font-medium">Sessions booked</th><th className="px-2 text-right font-medium">Sessions completed</th><th className="px-2 text-right font-medium">No-shows recorded</th><th className="pl-2 text-right font-medium">Open leads</th></tr></thead>
      <tbody>{d.team.map((p) => <tr key={p.id} className="border-t border-line/60 hover:bg-sunken/40">
        <th scope="row" className="py-2 pr-3 font-medium">{p.name}{p.isSample && <span className="ml-2 align-middle"><SampleBadge label="Sample" /></span>}{p.suspended && <span className="ml-2 rounded-full bg-sunken px-2 py-0.5 text-xs font-medium text-muted">Suspended</span>}</th>
        <td className="px-2 text-right tabular-nums">{num(p.messagesSent)}</td><td className="px-2 text-right tabular-nums">{num(p.stageMoves)}</td><td className="px-2 text-right tabular-nums">{num(p.takeOvers)}</td>
        <td className="px-2 text-right tabular-nums">{num(p.sessionsBooked)}</td><td className="px-2 text-right tabular-nums">{num(p.sessionsCompleted)}</td><td className="px-2 text-right tabular-nums">{num(p.noShows)}</td><td className="pl-2 text-right tabular-nums">{num(p.openLeads)}</td></tr>)}</tbody>
    </table></div>
  </Section>;
}
