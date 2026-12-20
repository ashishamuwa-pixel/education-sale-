import type { Context } from 'hono';
import { z } from 'zod';
import { SOURCE_IDS } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';
import { hashSecret, newSecret } from '../capture/secret';

const createBody = z.object({
  kind: z.enum(SOURCE_IDS, { message: 'Pick a source' }),
  label: z.string().trim().min(1, 'Name the source').max(80),
  courseId: z.string().regex(UUID, 'Pick a course').optional(),
});
const importBody = z.object({ rows: z.array(z.unknown()).min(1, 'The file has no rows').max(2000, 'Import at most 2000 rows at a time') });
const bad = (r: z.SafeParseError<unknown>) => { const i = r.error.issues[0]!; return new ApiError(422, 'INVALID', i.message, i.path.length ? String(i.path[0]) : undefined); };

/** Lead sources: list with numbers, add (secret shown once), rotate, turn off, and CSV import. Signed-in people only. */
export const sources = {
  list: async (c: Context) => {
    const rows = await asCaller(c.get('caller').claims, (tx) => tx.query('select * from public.lead_source_stats()')).then((r) => r.rows)
      .catch((e) => { throw fromDb(e, 'list sources'); });
    return ok(c, rows.map((r) => ({ id: r.source_id, kind: r.kind, label: r.label, active: r.active, leads30d: r.leads_30d, qualifiedPct: r.qualified_pct, lastLead: r.last_lead_at })));
  },
  create: async (c: Context) => {
    const r = createBody.safeParse(await c.req.json().catch(() => ({})));
    if (!r.success) throw bad(r);
    const secret = newSecret();
    const id = await asCaller(c.get('caller').claims, (tx) =>
      tx.query<{ id: string }>('select public.create_lead_source($1, $2, $3, $4) as id', [r.data.kind, r.data.label, r.data.courseId ?? null, hashSecret(secret)]))
      .then((x) => x.rows[0]!.id).catch((e) => { throw fromDb(e, 'create source'); });
    // The secret is shown once and never stored in a form that can be read back.
    return ok(c, { id, secret, address: r.data.kind === 'csv_import' ? null : `/api/v1/capture/${id}` }, 201);
  },
  rotate: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Source not found');
    const secret = newSecret();
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.rotate_lead_source_secret($1, $2)', [id, hashSecret(secret)])).catch((e) => { throw fromDb(e, 'rotate source'); });
    return ok(c, { id, secret });
  },
  deactivate: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Source not found');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.deactivate_lead_source($1)', [id])).catch((e) => { throw fromDb(e, 'deactivate source'); });
    return ok(c, { id, active: false });
  },
  importRows: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Source not found');
    const r = importBody.safeParse(await c.req.json().catch(() => ({})));
    if (!r.success) throw bad(r);
    const out = await asCaller(c.get('caller').claims, (tx) => tx.query('select * from public.import_leads($1, $2::jsonb)', [id, JSON.stringify(r.data.rows)]))
      .then((x) => x.rows[0]).catch((e) => { throw fromDb(e, 'import'); });
    return ok(c, { created: out.created, duplicate: out.duplicate, invalid: out.invalid, invalidRows: out.invalid_rows });
  },
};
