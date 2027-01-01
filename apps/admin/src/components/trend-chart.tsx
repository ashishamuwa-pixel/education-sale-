'use client';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { linePoints, niceMax, smoothPath, tickCount, ticks, weekLabel } from '@/lib/chart';
import type { WeeklyPoint } from '@/lib/types';

const LEFT = 34, TOP = 10, BOTTOM = 26, RIGHT = 14;

/**
 * Leads per week, with how many of those are now Qualified or further. Drawn by hand as SVG: no chart library.
 * Hover or use the arrow keys to read one week; the same numbers are in a table for screen readers.
 * Colours come from the chart tokens, so it follows the light and dark themes.
 */
export function TrendChart({ weeks, tall = false }: { weeks: WeeklyPoint[]; tall?: boolean }) {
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
  const H = tall ? 300 : W < 480 ? 190 : 240;
  const IW = W - LEFT - RIGHT, IH = H - TOP - BOTTOM;
  const [at, setAt] = useState<number | null>(null);
  const labelEvery = W < 480 ? 3 : 2; // counted back from the newest week, so the last label is always there and none touch
  const top = niceMax(Math.max(0, ...weeks.map((w) => w.leads)));
  const leads = linePoints(weeks.map((w) => w.leads), IW, IH, top);
  const reached = linePoints(weeks.map((w) => w.reached), IW, IH, top);
  const area = `${smoothPath(leads)} L${IW},${IH} L0,${IH} Z`;
  const step = weeks.length > 1 ? IW / (weeks.length - 1) : IW;
  const show = at ?? weeks.length - 1;
  const w = weeks[show];
  const summary = `Leads per week for the last ${weeks.length} weeks: ${weeks.map((x) => `${weekLabel(x.weekStart)} ${x.leads}`).join(', ')}.`;
  const key = (e: KeyboardEvent) => {
    const last = weeks.length - 1;
    const next = e.key === 'ArrowRight' ? Math.min(last, show + 1) : e.key === 'ArrowLeft' ? Math.max(0, show - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault(); setAt(next);
  };
  // The reading sits above the point, or below it when the point is near the top.
  const px = leads[show] ? LEFT + leads[show]![0] : 0;
  const py = leads[show] && reached[show] ? TOP + Math.min(leads[show]![1], reached[show]![1]) : 0;
  const below = py < 70;

  return <figure className="m-0">
    <p className="m-0 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-muted">
      <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded-full bg-chart-1" aria-hidden />Leads that arrived</span>
      <span className="flex items-center gap-1.5"><i className="h-0.5 w-4 rounded-full bg-chart-2" aria-hidden />Now Qualified or further</span>
    </p>
    <div ref={box} tabIndex={0} role="group" aria-label="Leads per week. Use the left and right arrow keys to read each week."
      onKeyDown={key} onBlur={() => setAt(null)} className="relative mt-2 w-full rounded-lg">
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={summary} className="block" onMouseLeave={() => setAt(null)}>
        <g transform={`translate(${LEFT},${TOP})`}>
          {ticks(top, tickCount(top)).map((t) => { const y = IH - (t / top) * IH; return <g key={t}>
            <line x1={0} x2={IW} y1={y} y2={y} stroke="var(--chart-grid)" />
            <text x={-8} y={y + 4} textAnchor="end" fontSize="11" fill="var(--muted)" className="tabular-nums">{t}</text></g>; })}
          <path d={area} fill="var(--chart-1)" fillOpacity="0.09" />
          <path d={smoothPath(leads)} fill="none" stroke="var(--chart-1)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d={smoothPath(reached)} fill="none" stroke="var(--chart-2)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          {weeks.map((x, i) => ((weeks.length - 1 - i) % labelEvery === 0 || weeks.length < 7) && <text key={x.weekStart} x={leads[i]![0]} y={IH + 18} textAnchor={i === 0 ? 'start' : i === weeks.length - 1 ? 'end' : 'middle'} fontSize="11" fill="var(--muted)">{weekLabel(x.weekStart)}</text>)}
          {w && <g aria-hidden>
            {at !== null && <line x1={leads[show]![0]} x2={leads[show]![0]} y1={0} y2={IH} stroke="var(--line-2)" strokeDasharray="3 3" />}
            <circle cx={reached[show]![0]} cy={reached[show]![1]} r="4" fill="var(--card)" stroke="var(--chart-2)" strokeWidth="2" />
            <circle cx={leads[show]![0]} cy={leads[show]![1]} r="4.5" fill="var(--card)" stroke="var(--chart-1)" strokeWidth="2" />
          </g>}
          {weeks.map((x, i) => <rect key={x.weekStart} x={leads[i]![0] - step / 2} y={0} width={step} height={IH} fill="transparent" onMouseEnter={() => setAt(i)} onMouseMove={() => setAt(i)} />)}
        </g>
      </svg>
      {w && at !== null && <div aria-hidden className="pointer-events-none absolute z-10 min-w-36 rounded-lg border border-line-2/70 bg-card px-3 py-2 text-xs shadow-pop"
        style={{ left: Math.min(Math.max(px, 84), W - 84), top: below ? py + 14 : py - 12, transform: `translate(-50%, ${below ? '0' : '-100%'})` }}>
        <p className="m-0 font-medium text-ink">Week of {weekLabel(w.weekStart)}</p>
        <p className="m-0 mt-1 flex items-center justify-between gap-4 text-muted"><span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-chart-1" />Arrived</span><b className="font-semibold text-ink tabular-nums">{w.leads}</b></p>
        <p className="m-0 mt-0.5 flex items-center justify-between gap-4 text-muted"><span className="flex items-center gap-1.5"><i className="size-2 rounded-full bg-chart-2" />Qualified or further</span><b className="font-semibold text-ink tabular-nums">{w.reached}</b></p>
      </div>}
    </div>
    {w && <p className="sr-only" aria-live="polite">Week of {weekLabel(w.weekStart)}: {w.leads} {w.leads === 1 ? 'lead' : 'leads'}, {w.reached} now Qualified or further.</p>}
    <table className="sr-only"><caption>Leads per week</caption><thead><tr><th>Week starting</th><th>Leads that arrived</th><th>Now Qualified or further</th></tr></thead>
      <tbody>{weeks.map((x) => <tr key={x.weekStart}><td>{weekLabel(x.weekStart)}</td><td>{x.leads}</td><td>{x.reached}</td></tr>)}</tbody></table>
  </figure>;
}
