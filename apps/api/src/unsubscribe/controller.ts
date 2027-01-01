import type { Context } from 'hono';
import { asService } from '../db';
import { ApiError, ok } from '../http';
import { readUnsubscribeToken } from './token';
import { env } from '../env';

/** The two answers for a bad link are the same on purpose: nothing says whether a lead exists. */
const notValid = () => new ApiError(404, 'NOT_FOUND', 'This link is not valid');
function leadOf(c: Context): string {
  if (!env().UNSUBSCRIBE_SECRET) throw new ApiError(503, 'NOT_CONFIGURED', 'Unsubscribing is not set up on this server');
  const id = readUnsubscribeToken(c.req.param('token') ?? '');
  if (!id) throw notValid();
  return id;
}

/** Public pages behind an email's unsubscribe link. Reading never changes anything (mail scanners open links); only the POST does. */
export const unsubscribe = {
  /** GET /unsubscribe/:token: who is asking (the business name only) and whether it is already done. */
  get: async (c: Context) => {
    const id = leadOf(c);
    const r = await asService((tx) => tx.query<{ r: { business: string; already: boolean } | null }>('select public.email_unsubscribe_status($1) as r', [id])).then((x) => x.rows[0]!.r);
    if (!r) throw notValid();
    return ok(c, { business: r.business, already: r.already });
  },
  /** POST /unsubscribe/:token: stop email to this lead. Safe to repeat. */
  post: async (c: Context) => {
    const id = leadOf(c);
    const found = await asService((tx) => tx.query<{ r: boolean }>('select public.email_unsubscribe($1) as r', [id])).then((x) => x.rows[0]!.r);
    if (!found) throw notValid();
    return ok(c, { done: true });
  },
};
