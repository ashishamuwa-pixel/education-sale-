/** Small helpers for the Home trend chart. Plain numbers in, plain numbers out, so they are easy to test. */

/** A round top for the vertical axis, so the grid lines land on friendly numbers (never below 4, so an empty chart still has a scale). */
export function niceMax(max: number): number {
  if (!(max > 4)) return 4;
  const pow = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * pow >= max) return m * pow;
  return 10 * pow;
}

/** Grid line values from 0 to the top, `steps` gaps apart. */
export const ticks = (top: number, steps = 4): number[] => Array.from({ length: steps + 1 }, (_, i) => Math.round((top / steps) * i * 100) / 100);

/** How many gaps to draw between 0 and the top so every grid line is a whole number (a count of leads is never 1.25). */
export function tickCount(top: number): number {
  for (const n of [4, 5, 3, 2]) if (Number.isInteger(top / n)) return n;
  return 1;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-12-28" becomes "28 Dec". Reads the text, so the viewer's time zone cannot move the day. */
export function weekLabel(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1] ?? ''}`.trim();
}

/** Points for a line or area: x spread evenly across the width, y from the value (0 at the bottom). */
export function linePoints(values: number[], width: number, height: number, top: number): [number, number][] {
  const step = values.length > 1 ? width / (values.length - 1) : 0;
  return values.map((v, i) => [Math.round(i * step * 10) / 10, Math.round((height - (Math.max(0, v) / top) * height) * 10) / 10]);
}

/** A smooth path through the points (a gentle curve that never overshoots a point). */
export function smoothPath(pts: [number, number][]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `M${pts[0]![0]},${pts[0]![1]}`;
  let d = `M${pts[0]![0]},${pts[0]![1]}`;
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!; const [x1, y1] = pts[i]!;
    const mx = Math.round(((x0 + x1) / 2) * 10) / 10;
    d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`;
  }
  return d;
}
