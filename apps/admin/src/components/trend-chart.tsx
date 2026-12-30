'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { linePoints, niceMax, smoothPath, ticks, weekLabel } from '@/lib/chart';
import type { WeeklyPoint } from '@/lib/types';

const LEFT = 34, TOP = 12, BOTTOM = 26, RIGHT = 18;

/** Leads per week, with how many of those are now Qualified or further. Drawn by hand as SVG: no chart library. */
export function TrendChart({ weeks }: { weeks: WeeklyPoint[] }) {
  const id = useId();
  // Drawn at the real width of its box, so the text stays the same size on a phone and on a wide screen.
  const box = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(640);
  useEffect(() => {
    const el = box.current; if (!el) return;
    const read = () => setW(Math.max(280, Math.round(el.getBoundingClientRect().width)));
    read();
    const ro = new ResizeObserver(read); ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = W < 480 ? 190 : 230;
  const IW = W - LEFT - RIGHT, IH = H - TOP - BOTTOM;
  const [at, setAt] = useState<number | null>(null);
  const top = niceMax(Math.max(0, ...weeks.map((w) => w.leads)));
  const leads = linePoints(weeks.map((w) => w.leads), IW, IH, top);
  const reached = linePoints(weeks.map((w) => w.reached), IW, IH, top);
  const area = `${smoothPath(leads)} L${IW},${IH} L0,${IH} Z`;
  const step = weeks.length > 1 ? IW / (weeks.length - 1) : IW;
  const show = at ?? weeks.length - 1;
  const w = weeks[show];
  const summary = `Leads per week for the last ${weeks.length} weeks: ${weeks.map((x) => `${weekLabel(x.weekStart)} ${x.leads}`).join(', ')}.`;

  return <figure className="m-0">
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-1 text-muted">
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-gradient-to-br from-grad-a to-grad-b" aria-hidden />Leads that arrived</span>
        <span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-good" aria-hidden />Now Qualified or further</span>
      </p>
      {w && <p className="m-0 text-muted" aria-live="polite">Week of <b className="font-medium text-ink">{weekLabel(w.weekStart)}</b>: <b className="font-medium text-ink tabular-nums">{w.leads}</b> {w.leads === 1 ? 'lead' : 'leads'}, <b className="font-medium text-ink tabular-nums">{w.reached}</b> qualified or further</p>}
    </div>
    <div ref={box} className="mt-2 w-full"><svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="block" onMouseLeave={() => setAt(null)}>
      <defs>
        <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--grad-a)" stopOpacity="0.45" /><stop offset="1" stopColor="var(--grad-a)" stopOpacity="0.03" /></linearGradient>
        <linearGradient id={`${id}-line`} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="var(--grad-a)" /><stop offset="1" stopColor="var(--grad-b)" /></linearGradient>
      </defs>
      <g transform={`translate(${LEFT},${TOP})`}>
        {ticks(top).map((t) => { const y = IH - (t / top) * IH; return <g key={t}>
          <line x1={0} x2={IW} y1={y} y2={y} stroke="var(--line)" strokeDasharray={t === 0 ? undefined : '3 4'} />
          <text x={-8} y={y + 4} textAnchor="end" fontSize="11" fill="var(--muted)" className="tabular-nums">{t}</text></g>; })}
        <path d={area} fill={`url(#${id}-fill)`} />
        <path d={smoothPath(leads)} fill="none" stroke={`url(#${id}-line)`} strokeWidth="2.5" strokeLinecap="round" />
        <path d={smoothPath(reached)} fill="none" stroke="var(--good)" strokeWidth="2" strokeLinecap="round" />
        {weeks.map((x, i) => (i % 2 === (weeks.length - 1) % 2 || weeks.length < 7) && <text key={x.weekStart} x={leads[i]![0]} y={IH + 18} textAnchor={i === 0 ? 'start' : i === weeks.length - 1 ? 'end' : 'middle'} fontSize="11" fill="var(--muted)">{weekLabel(x.weekStart)}</text>)}
        {w && <g aria-hidden>
          <line x1={leads[show]![0]} x2={leads[show]![0]} y1={0} y2={IH} stroke="var(--line-2)" />
          <circle cx={leads[show]![0]} cy={leads[show]![1]} r="4.5" fill="var(--card)" stroke="var(--grad-b)" strokeWidth="2" />
          <circle cx={reached[show]![0]} cy={reached[show]![1]} r="4" fill="var(--card)" stroke="var(--good)" strokeWidth="2" />
        </g>}
        {weeks.map((x, i) => <rect key={x.weekStart} x={leads[i]![0] - step / 2} y={0} width={step} height={IH} fill="transparent" onMouseEnter={() => setAt(i)} onMouseMove={() => setAt(i)} />)}
      </g>
    </svg></div>
    <table className="sr-only"><caption>Leads per week</caption><thead><tr><th>Week starting</th><th>Leads that arrived</th><th>Now Qualified or further</th></tr></thead>
      <tbody>{weeks.map((x) => <tr key={x.weekStart}><td>{weekLabel(x.weekStart)}</td><td>{x.leads}</td><td>{x.reached}</td></tr>)}</tbody></table>
  </figure>;
}
