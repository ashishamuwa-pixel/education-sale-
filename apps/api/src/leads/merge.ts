import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb } from '../http';
import { ok } from '../http';

const bad = (message: string, field?: string) => new ApiError(422, 'INVALID', message, field);
const body = async (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, unknown>>;
const uuid = (what: string) => z.string({ message: what }).regex(UUID, what);
const Merge = z.object({ keepId: uuid('Pick the lead that stays'), mergeId: uuid('Pick the lead to merge') });
const db = <T>(c: Context, what: string, fn: Parameters<typeof asCaller<T>>[1]) => asCaller(c.get('caller').claims, fn).catch((e) => { throw fromDb(e, what); });
const idOf = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found'); return id; };

/**
 * Merging duplicate leads. The database functions do the real checking (who is asking, same business, not already merged, sample with sample, no booked
 * session or open to-do on the lead that is hidden) and leave the history lines; this reads the request and answers in plain words. Nothing is deleted.
 */
export const leadsMerge = {
  /** GET /leads/:id/merge-candidates?q=: other leads that may be the same person. Managers and admins only. */
  candidates: async (c: Context) => {
    const id = idOf(c); const q = (new URL(c.req.url).searchParams.get('q') ?? '').slice(0, 200);
    const people = await db(c, 'find leads', (tx) => tx.query<{ r: unknown[] }>('select public.merge_candidates($1, $2) as r', [id, q])).then((r) => r.rows[0]!.r);
    return ok(c, { candidates: people });
  },

  /** POST /leads/merge { keepId, mergeId }: the lead in mergeId is hidden and its automation stopped; keepId stays. */
  merge: async (c: Context) => {
    const p = Merge.safeParse(await body(c)); if (!p.success) { const i = p.error.issues[0]!; throw bad(i.message, String(i.path[0] ?? '')); }
    const r = await db(c, 'merge the leads', (tx) => tx.query<{ r: { keepId: string; mergedId: string } }>('select public.merge_leads($1, $2) as r', [p.data.keepId, p.data.mergeId])).then((x) => x.rows[0]!.r);
    return ok(c, r);
  },

  /** POST /leads/:id/unmerge: the merged lead comes back unchanged (its automation stays stopped). */
  unmerge: async (c: Context) => {
    const id = idOf(c);
    const changed = await db(c, 'undo the merge', (tx) => tx.query<{ c: boolean }>('select public.unmerge_lead($1) as c', [id])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },
};
