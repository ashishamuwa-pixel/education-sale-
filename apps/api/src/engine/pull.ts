import { timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { z } from 'zod';
import type { Handoff, HandoffLead, HandoffPolicy, HandoffReceipt } from '@crm/shared';
import { asService } from '../db';
import { env } from '../env';
import { ApiError, UUID, ok } from '../http';
import { handleCanonicalWebhook } from './results';
import type { AutomationEngine, WebhookReply, WebhookRequest } from './types';

/**
 * Pull mode (ENGINE_MODE=pull): the CRM does not send leads out; the automation team collects them.
 *   POST /api/v1/engine/handoffs/claim            -> the hand-offs waiting (oldest first), each in the same shape the push mode sends
 *   POST /api/v1/engine/handoffs/:id/received     -> "got it" (optionally with the team's own reference)
 *   POST /api/v1/engine/handoffs/:id/failed       -> "could not use it": it is offered again later, and after five failures the managers are told
 * A hand-off that is claimed but not confirmed within 5 minutes is offered again (same id), so a crash on their side loses nothing.
 * Results still come back through the signed webhook, like in the other modes.
 */
export class PullEngine implements AutomationEngine {
  async captureLead(): Promise<HandoffReceipt> {
    throw new Error('Hand-offs are collected by the automation team (ENGINE_MODE=pull); the CRM does not send them');
  }
  handleResultWebhook(req: WebhookRequest): Promise<WebhookReply> {
    return handleCanonicalWebhook(req);
  }
}

interface ClaimedRow { handoff_id: string; attempts: number; reason: Handoff['reason']; control: Handoff['control']; payload: { lead: HandoffLead; policy: HandoffPolicy } }

/** Mode and key checks, in this order: wrong mode (409), no key set (503), missing or wrong key (401). The key is compared in constant time. */
function guard(c: Context) {
  const e = env();
  if (e.ENGINE_MODE !== 'pull') throw new ApiError(409, 'NOT_IN_PULL_MODE', 'This server does not hold hand-offs for collection (ENGINE_MODE is not pull)');
  if (!e.ENGINE_PULL_KEY) throw new ApiError(503, 'NOT_CONFIGURED', 'ENGINE_PULL_KEY is not set on this server');
  const presented = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1] ?? '';
  const a = Buffer.from(presented); const b = Buffer.from(e.ENGINE_PULL_KEY);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new ApiError(401, 'UNAUTHORIZED', 'Not accepted');
}

const json = async (c: Context) => { try { return await c.req.json(); } catch { return {}; } };
const idOf = (c: Context) => {
  const id = c.req.param('id') ?? '';
  if (!UUID.test(id)) throw new ApiError(422, 'INVALID', 'The hand-off id is not valid');
  return id;
};
/** Keep a failure reason short and free of numbers and keys: it is stored and shown to managers. */
const clean = (s: string) => s.replace(/\+?\d[\d\s-]{8,}\d/g, '[number]').replace(/Bearer\s+\S+/gi, 'Bearer [hidden]').slice(0, 200);

export const pullHandoffs = {
  /** POST /engine/handoffs/claim   body (optional): { "limit": 1-50, default 20 } */
  claim: async (c: Context) => {
    guard(c);
    const body = z.object({ limit: z.number().int().min(1).max(50).default(20) }).safeParse(await json(c));
    if (!body.success) throw new ApiError(422, 'INVALID', 'limit must be a whole number from 1 to 50');
    const rows = await asService((tx) => tx.query<ClaimedRow>('select * from public.claim_handoffs($1)', [body.data.limit])).then((r) => r.rows);
    const handoffs: Handoff[] = rows.map((r) => ({ idempotencyKey: r.handoff_id, reason: r.reason, control: r.control, lead: r.payload.lead, policy: r.payload.policy }));
    return ok(c, { handoffs });
  },
  /** POST /engine/handoffs/:id/received   body (optional): { "engineRef": "their id" } */
  received: async (c: Context) => {
    guard(c);
    const id = idOf(c);
    const body = z.object({ engineRef: z.union([z.string(), z.number().transform(String)]).optional() }).safeParse(await json(c));
    if (!body.success) throw new ApiError(422, 'INVALID', 'engineRef must be text');
    await asService((tx) => tx.query('select public.complete_handoff($1, $2)', [id, body.data.engineRef?.trim() || id]));
    return ok(c, { received: true });
  },
  /** POST /engine/handoffs/:id/failed   body (optional): { "error": "why" } */
  failed: async (c: Context) => {
    guard(c);
    const id = idOf(c);
    const body = z.object({ error: z.string().optional() }).safeParse(await json(c));
    if (!body.success) throw new ApiError(422, 'INVALID', 'error must be text');
    await asService((tx) => tx.query('select public.fail_handoff($1, $2)', [id, clean(body.data.error ?? 'The automation team could not use this hand-off')]));
    return ok(c, { failed: true });
  },
};
