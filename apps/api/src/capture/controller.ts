import type { Context } from 'hono';
import { capturePayload, type CaptureResult } from '@crm/shared';
import { asService } from '../db';
import { ApiError, UUID, fromDb } from '../http';
import { secretMatches } from './secret';

const refused = () => new ApiError(401, 'UNAUTHORIZED', 'Not accepted');

/**
 * POST /api/v1/capture/:sourceId   Authorization: Bearer <secret>   body: { name, phone, email?, course?, language?, message? }
 * Public (no sign-in). The secret is checked here; the database function is only reachable after that check.
 * A new lead and a known one get the same answer, so the address can't be used to find out who is already a lead.
 */
export const capture = async (c: Context) => {
  const id = c.req.param('sourceId') ?? '';
  const secret = c.req.header('Authorization')?.match(/^Bearer (.+)$/)?.[1];
  if (!UUID.test(id) || !secret) throw refused();

  const source = await asService((tx) =>
    tx.query<{ id: string; kind: string; secret_hash: string; active: boolean }>('select * from public.get_capture_source($1)', [id])).then((r) => r.rows[0]);
  if (!source || !source.active || source.kind === 'csv_import') throw refused();  // CSV import has no posting address
  if (!secretMatches(secret, source.secret_hash)) {
    await asService((tx) => tx.query('select public.record_capture_refusal($1)', [id]));
    throw refused();
  }

  const raw: unknown = await c.req.json().catch(() => ({}));
  const body = capturePayload.safeParse(raw);
  const payload = body.success ? body.data : {};
  const result = await asService((tx) =>
    tx.query<{ result: CaptureResult; lead_id: string | null }>('select * from public.capture_lead($1, $2::jsonb)', [id, JSON.stringify(payload)]),
  ).then((r) => r.rows[0]).catch((e) => { throw fromDb(e, 'capture'); });
  if (!result || result.result === 'refused') throw refused();
  if (result.result === 'invalid') throw new ApiError(422, 'INVALID', 'A mobile number is needed (with its country code if outside India)', 'phone');
  return c.json({ success: true as const, data: { accepted: true } }, 202);
};
