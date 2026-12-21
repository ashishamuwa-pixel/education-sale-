import type { Context } from 'hono';
import { z } from 'zod';
import { TODO_KINDS, TODO_MAX } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const bad = (message: string, field?: string) => new ApiError(422, 'INVALID', message, field);
const body = async (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, unknown>>;
const idOf = (c: Context, what: string) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', what); return id; };
const parse = <T extends z.ZodTypeAny>(s: T, v: unknown): z.infer<T> => { const r = s.safeParse(v); if (!r.success) { const i = r.error.issues[0]!; throw bad(i.message, String(i.path[0] ?? '')); } return r.data; };
const db = <T>(c: Context, what: string, fn: Parameters<typeof asCaller<T>>[1]) => asCaller(c.get('caller').claims, fn).catch((e) => { throw fromDb(e, what); });

const DueAt = z.string({ message: 'Pick a date and time' }).datetime({ offset: true, message: 'Pick a date and time' });
const Add = z.object({
  kind: z.enum(TODO_KINDS.map((k) => k.id) as [string, ...string[]], { message: 'Choose Call, WhatsApp or Other' }),
  body: z.string({ message: 'Say what needs doing' }).refine((v) => v.trim().length > 0, 'Say what needs doing').refine((v) => v.trim().length <= TODO_MAX, `A to-do can be up to ${TODO_MAX} characters`),
  dueAt: DueAt,
});
const Due = z.object({ dueAt: DueAt });
const Query = z.object({
  tab: z.enum(['overdue', 'today', 'upcoming', 'done']).default('overdue'),
  q: z.string().trim().max(80).optional(),
  ownerId: z.string().regex(UUID, 'Pick a person from the list').optional(),
  courseId: z.string().regex(UUID, 'Pick a course from the list').optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/**
 * To-dos for human follow-ups. A to-do belongs to its lead, so it is for whoever owns the lead. The database functions do the real checking (who is asking, which lead,
 * open or closed, the 20-open limit) and leave the history lines; this reads the request and answers in plain words. The text is kept only in lead_todos.
 */
export const todos = {
  /** POST /leads/:id/todos { kind, body, dueAt } */
  add: async (c: Context) => {
    const id = idOf(c, 'Lead not found'); const v = parse(Add, await body(c));
    const todoId = await db(c, 'add the to-do', (tx) => tx.query<{ id: string }>('select public.add_lead_todo($1, $2, $3, $4::timestamptz) as id', [id, v.kind, v.body, v.dueAt])).then((r) => r.rows[0]!.id);
    return ok(c, { id: todoId }, 201);
  },

  /** GET /todos?tab&q&ownerId&courseId&page: the to-dos the caller may see (the database decides), with totals for each tab. */
  list: async (c: Context) => {
    const p = Query.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!p.success) { const i = p.error.issues[0]!; throw bad(i.message, String(i.path[0] ?? '')); }
    const f = p.data;
    const r = await db(c, 'read the to-dos', (tx) => tx.query<{ r: { items: unknown[]; total: number; counts: Record<string, number> } }>(
      'select public.todo_list($1, $2, $3, $4, $5, $6) as r', [f.tab, f.q ?? null, f.ownerId ?? null, f.courseId ?? null, f.pageSize, (f.page - 1) * f.pageSize])).then((x) => x.rows[0]!.r);
    return ok(c, { ...r, page: f.page, pageSize: f.pageSize });
  },

  /** PUT /todos/:id/due { dueAt } */
  setDue: async (c: Context) => {
    const id = idOf(c, 'To-do not found'); const v = parse(Due, await body(c));
    const changed = await db(c, 'move the to-do', (tx) => tx.query<{ c: boolean }>('select public.set_todo_due($1, $2::timestamptz) as c', [id, v.dueAt])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /todos/:id/done */
  done: async (c: Context) => {
    const id = idOf(c, 'To-do not found');
    const changed = await db(c, 'finish the to-do', (tx) => tx.query<{ c: boolean }>('select public.complete_todo($1) as c', [id])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /todos/:id/cancel */
  cancel: async (c: Context) => {
    const id = idOf(c, 'To-do not found');
    const changed = await db(c, 'cancel the to-do', (tx) => tx.query<{ c: boolean }>('select public.cancel_todo($1) as c', [id])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },
};
