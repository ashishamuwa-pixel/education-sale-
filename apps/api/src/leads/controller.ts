import type { Context } from 'hono';
import { asCaller } from '../db';
import { z } from 'zod';
import { ApiError, UUID, fromDb, ok } from '../http';

/** A person takes over a lead: automation stops calling and messaging it, and the engine is told through the next hand-off. */
export const leads = {
  takeOver: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.take_over_lead($1)', [id])).catch((e) => { throw fromDb(e, 'take over'); });
    return ok(c, { id, takenOver: true });
  },
  /** A person marks a lead "do not contact" (or, for a manager or admin, allows contact again). Every rule is in the database function. */
  optOut: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    const body = z.object({ out: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new ApiError(422, 'INVALID', 'Say whether this lead should be marked do not contact', 'out');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_lead_opt_out($1, $2)', [id, body.data.out])).catch((e) => { throw fromDb(e, 'change contact permission'); });
    return ok(c, { id, optedOut: body.data.out });
  },
  /** A person records that a lead unsubscribed from email (or, for a manager or admin, allows email again). */
  emailOptOut: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found');
    const body = z.object({ out: z.boolean() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) throw new ApiError(422, 'INVALID', 'Say whether this lead should be marked unsubscribed', 'out');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_lead_email_opt_out($1, $2)', [id, body.data.out])).catch((e) => { throw fromDb(e, 'change email permission'); });
    return ok(c, { id, emailOptedOut: body.data.out });
  },
};
