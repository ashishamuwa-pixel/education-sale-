import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const TABS = ['upcoming', 'today', 'needs_outcome', 'completed', 'no_show', 'cancelled'] as const;
const Id = (what: string) => z.string().regex(UUID, `Pick ${what} from the list`);
const When = z.string().datetime({ offset: true, message: 'Pick a date and time' });
const Minutes = z.number().int().min(10, 'A session lasts 10 to 240 minutes').max(240, 'A session lasts 10 to 240 minutes');

const Query = z.object({
  tab: z.enum(['all', ...TABS]).default('upcoming'),
  q: z.string().trim().max(80).optional(),
  courseId: Id('a course').optional(),
  kind: z.enum(['counselling', 'demo_lecture']).optional(),
  counsellorId: Id('a person').optional(),
  /** How far back to look at sessions that are over and closed. 0 means all time. Open sessions always show. */
  days: z.coerce.number().int().refine((d) => [0, 7, 30, 90].includes(d), 'Pick 7, 30 or 90 days, or 0 for all').default(30),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

/** The word a screen shows for a session. "needs_outcome" is an open session whose time has passed and that nobody has closed. */
const STATE = `case when ses.status in ('scheduled', 'confirmed') then (case when ses.starts_at + make_interval(mins => ses.duration_min) < now() then 'needs_outcome' else 'upcoming' end) else ses.status end`;
const TODAY = `((ses.starts_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date)`;
/** What each tab keeps. Fixed text, never built from the request. */
const TAB_WHERE: Record<string, string> = {
  all: 'true', upcoming: `s.st = 'upcoming'`, needs_outcome: `s.st = 'needs_outcome'`, completed: `s.st = 'completed'`, no_show: `s.st = 'no_show'`, cancelled: `s.st = 'cancelled'`, today: 's.is_today',
};
const ASCENDING = new Set(['upcoming', 'today', 'needs_outcome']);

const Book = z.object({
  leadId: Id('a lead'), kind: z.enum(['counselling', 'demo_lecture'], { message: 'Choose counselling or a demo lecture' }), startsAt: When,
  durationMin: Minutes.optional(), counsellorId: Id('a person').nullish(), note: z.string().max(500, 'A note can be up to 500 characters').nullish(),
});
const Reschedule = z.object({ startsAt: When, durationMin: Minutes.optional(), counsellorId: Id('a person').nullish() });
const Status = z.object({ status: z.enum(['completed', 'no_show', 'cancelled'], { message: 'Choose completed, no show or cancelled' }) });
const Note = z.object({ note: z.string().max(500, 'A note can be up to 500 characters').nullable() });
const Clash = z.object({ counsellorId: Id('a person'), startsAt: When, durationMin: z.coerce.number().int().min(10).max(240).default(30), excludeId: Id('a session').optional() });

const bad = (p: { error: z.ZodError }) => { const i = p.error.issues[0]!; return new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); };
const body = async (c: Context) => c.req.json().catch(() => ({}));
const sessionId = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Session not found'); return id; };

/**
 * Counselling sessions and demo lectures. Which sessions a person sees is decided by the database (the lead's visibility); the rules for booking, moving and
 * closing are database functions. Counts are totals of sessions for the filters chosen, never split by person.
 */
export const counselling = {
  /** GET /counselling */
  list: async (c: Context) => {
    const p = Query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) throw bad(p);
    const f = p.data;
    const args: unknown[] = []; const where: string[] = [];
    const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
    if (f.q) add(`ll.customer_name ilike ?`, '%' + likeEscape(f.q) + '%');
    if (f.courseId) add('ses.course_id = ?', f.courseId);
    if (f.kind) add('ses.kind = ?', f.kind);
    if (f.counsellorId) add('ses.counsellor_id = ?', f.counsellorId);
    if (f.days > 0) add(`(ses.status in ('scheduled', 'confirmed') or ses.starts_at >= now() - make_interval(days => ?::int))`, f.days);
    const base = `with ses_all as (
      select ses.id, ses.lead_id, ses.kind, ses.starts_at, ses.duration_min, ses.status, ses.booked_via, ses.simulated, ses.note, ses.counsellor_id, ses.course_id,
             ll.customer_name, ll.stage, ll.is_sample, ll.owner_id as lead_owner_id, ${STATE} as st, ${TODAY} as is_today
      from public.counselling_sessions ses join public.lead_list ll on ll.id = ses.lead_id ${where.length ? 'where ' + where.join(' and ') : ''})`;
    const dir = ASCENDING.has(f.tab) ? 'asc' : 'desc';

    const out = await asCaller(c.get('caller').claims, async (tx) => {
      const rows = await tx.query(
        `${base} select s.*, co.name as course_name, p.full_name as counsellor_name, count(*) over() as total
         from ses_all s left join public.courses co on co.id = s.course_id left join public.profiles p on p.id = s.counsellor_id
         where ${TAB_WHERE[f.tab]}
         order by s.starts_at ${dir}, s.id limit $${args.length + 1} offset $${args.length + 2}`,
        [...args, f.pageSize, (f.page - 1) * f.pageSize]);
      const counts = await tx.query(
        `${base} select count(*)::int as "all", count(*) filter (where st = 'upcoming')::int as upcoming, count(*) filter (where is_today)::int as today,
                count(*) filter (where st = 'needs_outcome')::int as needs_outcome, count(*) filter (where st = 'completed')::int as completed,
                count(*) filter (where st = 'no_show')::int as no_show, count(*) filter (where st = 'cancelled')::int as cancelled from ses_all`, args);
      return { rows: rows.rows, counts: counts.rows[0] };
    }).catch((e) => { throw fromDb(e, 'list counselling'); });

    return ok(c, {
      items: out.rows.map((r) => ({
        id: r.id, leadId: r.lead_id, name: r.customer_name, stage: r.stage, isSample: r.is_sample, kind: r.kind, startsAt: r.starts_at, durationMin: r.duration_min,
        status: r.status, state: r.st, bookedVia: r.booked_via, simulated: r.simulated, note: r.note, counsellorId: r.counsellor_id, counsellorName: r.counsellor_name, leadOwnerId: r.lead_owner_id, courseName: r.course_name,
      })),
      total: out.rows[0] ? Number(out.rows[0].total) : 0, page: f.page, pageSize: f.pageSize, days: f.days, counts: out.counts,
    });
  },

  /** GET /counselling/clashes: how many other open sessions the counsellor has at that time (a number only). */
  clashes: async (c: Context) => {
    const p = Clash.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) throw bad(p);
    const n = await asCaller(c.get('caller').claims, (tx) => tx.query<{ n: number }>(
      'select public.session_clashes($1, $2, $3, $4) as n', [p.data.counsellorId, p.data.startsAt, p.data.durationMin, p.data.excludeId ?? null])).then((r) => r.rows[0]!.n)
      .catch((e) => { throw fromDb(e, 'check the counsellor\'s time'); });
    return ok(c, { clashes: n });
  },

  /** POST /counselling: book a session (booking again for the same lead and kind moves it). */
  book: async (c: Context) => {
    const p = Book.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const b = p.data;
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; moved: boolean; clash: boolean } }>(
      'select public.book_session($1, $2, $3, $4, $5, $6) as r', [b.leadId, b.kind, b.startsAt, b.durationMin ?? 30, b.counsellorId ?? null, b.note ?? null])).then((x) => x.rows[0]!.r)
      .catch((e) => { throw fromDb(e, 'book the session'); });
    return ok(c, r, 201);
  },

  /** POST /counselling/:id/reschedule */
  reschedule: async (c: Context) => {
    const id = sessionId(c);
    const p = Reschedule.safeParse(await body(c));
    if (!p.success) throw bad(p);
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; clash: boolean } }>(
      'select public.reschedule_session($1, $2, $3, $4) as r', [id, p.data.startsAt, p.data.durationMin ?? null, p.data.counsellorId ?? null])).then((x) => x.rows[0]!.r)
      .catch((e) => { throw fromDb(e, 'reschedule the session'); });
    return ok(c, r);
  },

  /** POST /counselling/:id/status: Completed, No show or Cancelled. */
  setStatus: async (c: Context) => {
    const id = sessionId(c);
    const p = Status.safeParse(await body(c));
    if (!p.success) throw bad(p);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_session_status($1, $2)', [id, p.data.status])).catch((e) => { throw fromDb(e, 'change the session'); });
    return ok(c, { id, status: p.data.status });
  },

  /** PUT /counselling/:id/note */
  setNote: async (c: Context) => {
    const id = sessionId(c);
    const p = Note.safeParse(await body(c));
    if (!p.success) throw bad(p);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_session_note($1, $2)', [id, p.data.note])).catch((e) => { throw fromDb(e, 'save the note'); });
    return ok(c, { id });
  },
};
