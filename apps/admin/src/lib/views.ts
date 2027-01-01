import { STAGES } from '@crm/shared/stages';
import { SOURCES } from '@crm/shared/domain';

/**
 * Saved views are a shortcut to a set of filters, kept only in this browser (localStorage), per signed-in person.
 * They are not shared with the team and are not in the database. Search text is never saved, because it can hold a name or a number.
 */
export interface SavedView { name: string; filters: Record<string, string> }
export const MAX_VIEWS = 12;
export const VIEW_NAME_MAX = 40;
const VALUE_MAX = 80;

export const viewsKey = (screen: string, personId: string) => `crm-views:${screen}:${personId}`;

/** Keeps only the named filters that have a value. */
export function cleanFilters(f: Record<string, string | undefined>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of keys) { const v = f[k]; if (typeof v === 'string' && v !== '' && v.length <= VALUE_MAX) out[k] = v; }
  return out;
}

/** Reads what was stored. Anything that does not look right is dropped, never trusted. */
export function parseViews(raw: string | null, keys: readonly string[]): SavedView[] {
  if (!raw) return [];
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; }
  if (!Array.isArray(data)) return [];
  const out: SavedView[] = [];
  for (const v of data) {
    if (!v || typeof v !== 'object') continue;
    const name = (v as { name?: unknown }).name; const filters = (v as { filters?: unknown }).filters;
    if (typeof name !== 'string' || !name.trim() || name.length > VIEW_NAME_MAX || !filters || typeof filters !== 'object') continue;
    const clean = cleanFilters(filters as Record<string, string>, keys);
    if (Object.keys(clean).length === 0) continue;
    if (out.some((o) => o.name.toLowerCase() === name.trim().toLowerCase())) continue;
    out.push({ name: name.trim(), filters: clean });
    if (out.length >= MAX_VIEWS) break;
  }
  return out;
}

export function addView(views: SavedView[], name: string, filters: Record<string, string | undefined>, keys: readonly string[]): { views: SavedView[]; error?: string } {
  const n = name.trim();
  if (!n) return { views, error: 'Give the view a name.' };
  if (n.length > VIEW_NAME_MAX) return { views, error: `Keep the name under ${VIEW_NAME_MAX} letters.` };
  const clean = cleanFilters(filters, keys);
  if (Object.keys(clean).length === 0) return { views, error: 'Choose at least one filter first.' };
  const same = views.findIndex((v) => v.name.toLowerCase() === n.toLowerCase());
  if (same === -1 && views.length >= MAX_VIEWS) return { views, error: `You can keep ${MAX_VIEWS} views. Remove one first.` };
  const next = same === -1 ? [...views, { name: n, filters: clean }] : views.map((v, i) => (i === same ? { name: n, filters: clean } : v));
  return { views: next };
}
export const removeView = (views: SavedView[], name: string): SavedView[] => views.filter((v) => v.name !== name);

/** Whether the filters on screen are exactly those of a saved view (so it can show as the current one). */
export function isView(view: SavedView, current: Record<string, string | undefined>, keys: readonly string[]): boolean {
  const a = cleanFilters(current, keys); const b = view.filters;
  const ka = Object.keys(a); return ka.length === Object.keys(b).length && ka.every((k) => a[k] === b[k]);
}

export interface Chip { key: string; label: string }
export interface ChipContext { courses?: { id: string; name: string }[]; people?: { id: string; name: string }[]; meId?: string }
const TEMP: Record<string, string> = { hot: 'Hot', warm: 'Warm', cool: 'Cool' };

/** One chip per filter that is on, in a fixed order, each in plain words. */
export function activeChips(p: Record<string, string | undefined>, ctx: ChipContext = {}): Chip[] {
  const out: Chip[] = [];
  if (p.q) out.push({ key: 'q', label: `Search: “${p.q.length > 24 ? p.q.slice(0, 24) + '…' : p.q}”` });
  if (p.stage) out.push({ key: 'stage', label: `Stage: ${STAGES.find((s) => s.id === p.stage)?.label ?? p.stage}` });
  if (p.temperature) out.push({ key: 'temperature', label: `Temperature: ${TEMP[p.temperature] ?? p.temperature}` });
  if (p.courseId) out.push({ key: 'courseId', label: `Course: ${ctx.courses?.find((c) => c.id === p.courseId)?.name ?? 'selected course'}` });
  if (p.source) out.push({ key: 'source', label: `Source: ${SOURCES.find((s) => s.id === p.source)?.label ?? p.source}` });
  if (p.owner) out.push({ key: 'owner', label: `Owner: ${p.owner === 'me' || p.owner === ctx.meId ? 'Mine' : p.owner === 'unassigned' ? 'Unassigned' : ctx.people?.find((x) => x.id === p.owner)?.name ?? 'selected person'}` });
  return out;
}
