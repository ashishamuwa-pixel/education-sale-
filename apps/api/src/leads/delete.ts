import type { Context } from 'hono';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const db = <T>(c: Context, what: string, fn: Parameters<typeof asCaller<T>>[1]) => asCaller(c.get('caller').claims, fn).catch((e) => { throw fromDb(e, what); });
const idOf = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found'); return id; };

/**
 * Deleting a lead hides it and keeps it. The database functions check who is asking (managers and admins delete, only admins restore or list), stop the automation,
 * cancel booked sessions and open to-dos, and write the history and audit lines; this reads the request and answers in plain words. Nothing is erased.
 */
export const leadsDelete = {
  /** POST /leads/:id/delete: the lead is hidden everywhere and its automation stopped. */
  remove: async (c: Context) => {
    const id = idOf(c);
    const r = await db(c, 'delete the lead', (tx) => tx.query<{ r: { id: string; cancelledSessions: number; cancelledTodos: number } }>('select public.delete_lead($1) as r', [id])).then((x) => x.rows[0]!.r);
    return ok(c, r);
  },

  /** GET /leads/deleted: the deleted leads (names only), newest first. Admins only. */
  list: async (c: Context) => {
    const items = await db(c, 'read the deleted leads', (tx) => tx.query<{ r: unknown[] }>('select public.deleted_leads() as r')).then((x) => x.rows[0]!.r);
    return ok(c, { items });
  },

  /** POST /leads/:id/restore: a deleted lead is back in the lists (its automation stays stopped). Admins only. */
  restore: async (c: Context) => {
    const id = idOf(c);
    const changed = await db(c, 'restore the lead', (tx) => tx.query<{ c: boolean }>('select public.restore_lead($1) as c', [id])).then((x) => x.rows[0]!.c);
    return ok(c, { changed });
  },
};
