import type { Context } from 'hono';
import { getEngine } from '../engine';

/** POST /api/v1/hooks/engine: the engine's result webhook. Public; the adapter checks the signature. Fail closed. */
export const engineWebhook = async (c: Context) => {
  const rawBody = await c.req.text();
  const reply = await getEngine().handleResultWebhook({ headers: c.req.raw.headers, rawBody });
  return c.json(reply.body, reply.status);
};
