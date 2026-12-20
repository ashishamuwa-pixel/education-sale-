import type { Context } from 'hono';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

/** A person takes over a lead: automation stops calling and messaging it, and the engine is told through the next hand-off. */
export const leads = {
  takeOver: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.take_over_lead($1)', [id])).catch((e) => { throw fromDb(e, 'take over'); });
    return ok(c, { id, takenOver: true });
  },
};
