import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const Query = z.object({
  status: z.enum(['all', 'active', 'inactive']).default('all'),
  q: z.string().trim().max(80).optional(),
});
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

const Course = z.object({
  code: z.string().trim().min(1, 'The code must be 1 to 20 characters').max(20, 'The code must be 1 to 20 characters'),
  name: z.string().trim().min(1, 'The name must be 1 to 80 characters').max(80, 'The name must be 1 to 80 characters'),
  aliases: z.array(z.string().max(60, 'An other name can be up to 60 characters')).max(10, 'A course can have up to 10 other names').default([]),
  brochureUrl: z.string().max(500, 'The brochure link is too long').nullish(),
  sortOrder: z.number().int().min(0, 'The order must be between 0 and 1000').max(1000, 'The order must be between 0 and 1000').optional(),
});
const Active = z.object({ active: z.boolean({ message: 'Choose active or inactive' }) });
const Batch = z.object({
  name: z.string().trim().min(1, 'The batch name must be 1 to 80 characters').max(80, 'The batch name must be 1 to 80 characters'),
  mode: z.enum(['online', 'offline', 'hybrid'], { message: 'Choose online, offline or hybrid' }).nullish(),
  language: z.enum(['en', 'hi', 'mr'], { message: 'Choose English, Hindi or Marathi' }).nullish(),
  startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a real start date').refine((d) => { const t = Date.parse(d + 'T00:00:00Z'); return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d; }, 'Enter a real start date').nullish(),
  seats: z.number().int('Seats must be a whole number').min(0, 'Seats must be a number from 0 to 100000').max(100000, 'Seats must be a number from 0 to 100000').nullish(),
});

const bad = (p: { error: z.ZodError }) => { const i = p.error.issues[0]!; return new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); };
const body = async (c: Context) => c.req.json().catch(() => ({}));
const idOf = (c: Context, what: string) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', `${what} not found`); return id; };
const IN_PROGRESS = `('new_lead', 'ai_calling', 'qualified', 'counselling_booked')`;

/**
 * Courses and their batches. Everyone in the business reads them; only managers and admins change them, and the database functions enforce the rules and write the audit log.
 * Lead counts per course are totals over the leads the caller may see, never split by person.
 */
export const courses = {
  /** GET /courses: every course with its batches and lead counts. */
  list: async (c: Context) => {
    const p = Query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) throw bad(p);
    const f = p.data;
    const args: unknown[] = []; let where = '';
    if (f.q) { args.push('%' + likeEscape(f.q) + '%'); where = `where (c.name ilike $1 or c.code ilike $1 or exists (select 1 from unnest(c.aliases) a where a ilike $1))`; }
    const filter = f.status === 'all' ? '' : `${where ? 'and' : 'where'} c.active = ${f.status === 'active' ? 'true' : 'false'}`;
    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `select c.id, c.code, c.name, c.aliases, c.brochure_url, c.active, c.sort_order, c.is_sample,
                coalesce(l.total, 0)::int as leads, coalesce(l.in_progress, 0)::int as in_progress, coalesce(l.admitted, 0)::int as admitted
         from public.courses c
         left join (select course_id, count(*) as total, count(*) filter (where stage in ${IN_PROGRESS}) as in_progress, count(*) filter (where stage = 'admitted') as admitted
                    from public.leads where course_id is not null group by course_id) l on l.course_id = c.id
         ${where} ${filter} order by c.sort_order, c.name`, args);
      const counts = await tx.query(
        `select count(*)::int as "all", count(*) filter (where c.active)::int as active, count(*) filter (where not c.active)::int as inactive from public.courses c ${where}`, args);
      const ids = rows.rows.map((r) => r.id);
      const batches = ids.length ? await tx.query(
        `select b.id, b.course_id, b.name, b.mode, b.language, to_char(b.starts_on, 'YYYY-MM-DD') as starts_on, b.seats, b.active, b.is_sample
         from public.batches b where b.course_id = any($1) order by b.active desc, b.starts_on nulls last, b.name`, [ids]) : { rows: [] as any[] };
      return { rows: rows.rows, counts: counts.rows[0], batches: batches.rows };
    }).catch((e) => { throw fromDb(e, 'list courses'); });
    return ok(c, {
      items: out.rows.map((r) => ({
        id: r.id, code: r.code, name: r.name, aliases: r.aliases, brochureUrl: r.brochure_url, active: r.active, sortOrder: r.sort_order, isSample: r.is_sample,
        leads: r.leads, inProgress: r.in_progress, admitted: r.admitted,
        batches: out.batches.filter((b) => b.course_id === r.id).map((b) => ({ id: b.id, name: b.name, mode: b.mode, language: b.language, startsOn: b.starts_on, seats: b.seats, active: b.active, isSample: b.is_sample })),
      })),
      counts: out.counts,
    });
  },

  /** POST /courses */
  create: async (c: Context) => {
    const p = Course.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const x = p.data;
    const id = await asCaller(c.get('caller').claims, (tx) => tx.query<{ id: string }>('select public.save_course(null, $1, $2, $3, $4, $5) as id', [x.code, x.name, x.aliases, x.brochureUrl ?? null, x.sortOrder ?? null]))
      .then((r) => r.rows[0]!.id).catch((e) => { throw fromDb(e, 'add the course'); });
    return ok(c, { id }, 201);
  },

  /** PUT /courses/:id */
  update: async (c: Context) => {
    const id = idOf(c, 'Course');
    const p = Course.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const x = p.data;
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.save_course($1, $2, $3, $4, $5, $6)', [id, x.code, x.name, x.aliases, x.brochureUrl ?? null, x.sortOrder ?? null]))
      .catch((e) => { throw fromDb(e, 'save the course'); });
    return ok(c, { id });
  },

  /** POST /courses/:id/active */
  setActive: async (c: Context) => {
    const id = idOf(c, 'Course');
    const p = Active.safeParse(await body(c));
    if (!p.success) throw bad(p);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_course_active($1, $2)', [id, p.data.active])).catch((e) => { throw fromDb(e, 'change the course'); });
    return ok(c, { id, active: p.data.active });
  },

  /** POST /courses/:id/batches */
  createBatch: async (c: Context) => {
    const courseId = idOf(c, 'Course');
    const p = Batch.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const x = p.data;
    const id = await asCaller(c.get('caller').claims, (tx) => tx.query<{ id: string }>('select public.save_batch(null, $1, $2, $3, $4, $5, $6) as id', [courseId, x.name, x.mode ?? null, x.language ?? null, x.startsOn ?? null, x.seats ?? null]))
      .then((r) => r.rows[0]!.id).catch((e) => { throw fromDb(e, 'add the batch'); });
    return ok(c, { id }, 201);
  },

  /** PUT /batches/:id */
  updateBatch: async (c: Context) => {
    const id = idOf(c, 'Batch');
    const p = Batch.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const x = p.data;
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.save_batch($1, null, $2, $3, $4, $5, $6)', [id, x.name, x.mode ?? null, x.language ?? null, x.startsOn ?? null, x.seats ?? null]))
      .catch((e) => { throw fromDb(e, 'save the batch'); });
    return ok(c, { id });
  },

  /** POST /batches/:id/active */
  setBatchActive: async (c: Context) => {
    const id = idOf(c, 'Batch');
    const p = Active.safeParse(await body(c));
    if (!p.success) throw bad(p);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_batch_active($1, $2)', [id, p.data.active])).catch((e) => { throw fromDb(e, 'change the batch'); });
    return ok(c, { id, active: p.data.active });
  },
};
