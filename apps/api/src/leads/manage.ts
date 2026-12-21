import type { Context } from 'hono';
import { z } from 'zod';
import { LANGUAGES, NOTE_MAX, emailProblem, personNameProblem } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, UUID, fromDb, ok } from '../http';

const bad = (message: string, field?: string) => new ApiError(422, 'INVALID', message, field);
const body = async (c: Context) => c.req.json().catch(() => ({})) as Promise<Record<string, unknown>>;
const idOf = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Lead not found'); return id; };
const parse = <T extends z.ZodTypeAny>(s: T, v: unknown): z.infer<T> => { const r = s.safeParse(v); if (!r.success) { const i = r.error.issues[0]!; throw bad(i.message, String(i.path[0] ?? '')); } return r.data; };
const uuid = (what: string) => z.string({ message: what }).regex(UUID, what);

const Owner = z.object({ ownerId: uuid('Choose a person').nullable() });
const Bulk = z.object({ leadIds: z.array(uuid('Pick the leads'), { message: 'Pick the leads' }).min(1, 'Pick at least one lead').max(100, 'Assign up to 100 leads at a time'), ownerId: uuid('Choose a person').nullable() });
const Details = z.object({
  name: z.string({ message: 'Give the name' }).superRefine((v, ctx) => { const p = personNameProblem(v); if (p) ctx.addIssue({ code: 'custom', message: p }); }),
  email: z.string({ message: 'Give an email address, or leave it empty' }).max(200, 'The email address is too long').nullish()
    .superRefine((v, ctx) => { if (v && v.trim()) { const p = emailProblem(v); if (p) ctx.addIssue({ code: 'custom', message: 'Give a proper email address, or leave it empty' }); } }),
  language: z.enum(LANGUAGES.map((l) => l.id) as [string, ...string[]], { message: 'Choose English, Hindi, Marathi or not known' }).nullish(),
  courseId: uuid('Choose a course, or none').nullish(),
});
const Note = z.object({ body: z.string({ message: 'Write something first' }).refine((v) => v.trim().length > 0, 'Write something first').refine((v) => v.trim().length <= NOTE_MAX, `A note can be up to ${NOTE_MAX} characters`) });
const Create = z.object({
  name: Details.shape.name,
  phone: z.string({ message: 'Give a phone number' }).trim().min(1, 'Give a phone number').max(40, 'That phone number is too long'),
  email: Details.shape.email, language: Details.shape.language, courseId: Details.shape.courseId,
  message: z.string().max(1100, 'What they asked can be up to 1000 characters').nullish(),
  ownerId: uuid('Choose a person').nullish(),
  confirmed: z.boolean({ message: 'Confirm that this person asked to be contacted' }).refine((v) => v === true, 'Confirm that this person asked to be contacted'),
});
const db = <T>(c: Context, what: string, fn: Parameters<typeof asCaller<T>>[1]) => asCaller(c.get('caller').claims, fn).catch((e) => { throw fromDb(e, what); });

/**
 * Assigning an owner and editing a lead's details. The database functions do the real checking (who is asking, which business, which lead, taken-over chats)
 * and leave the history lines; this only reads the request and answers in plain words. The phone number is never editable.
 */
export const leadsManage = {
  /** GET /leads/assignees: who can be chosen as an owner (active people in the business). Managers and admins only. */
  assignees: async (c: Context) => {
    const people = await db(c, 'read the people', (tx) => tx.query<{ p: unknown[] | null }>('select public.assignable_people() as p')).then((r) => r.rows[0]!.p);
    if (!people) throw new ApiError(403, 'FORBIDDEN', 'Only managers and admins can assign leads');
    return ok(c, { people });
  },

  /** POST /leads/:id/owner { ownerId }: a manager or admin gives the lead to someone (or null: the unassigned pool); a counsellor can only take an unassigned lead for themselves. */
  setOwner: async (c: Context) => {
    const id = idOf(c); const v = parse(Owner, await body(c));
    const changed = await db(c, 'assign the lead', (tx) => tx.query<{ c: boolean }>('select public.assign_lead_owner($1, $2) as c', [id, v.ownerId])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /leads/assign { leadIds, ownerId }: up to 100 at once, managers and admins. */
  assignMany: async (c: Context) => {
    const v = parse(Bulk, await body(c));
    const r = await db(c, 'assign the leads', (tx) => tx.query<{ r: { changed: number; unchanged: number; blocked: number } }>('select public.assign_leads($1::uuid[], $2) as r', [v.leadIds, v.ownerId])).then((x) => x.rows[0]!.r);
    return ok(c, r);
  },

  /** PUT /leads/:id { name, email, language, courseId }: managers and admins any lead, a counsellor their own. */
  update: async (c: Context) => {
    const id = idOf(c); const v = parse(Details, await body(c));
    const changed = await db(c, 'save the lead', (tx) => tx.query<{ c: boolean }>('select public.update_lead_details($1, $2, $3, $4, $5) as c', [id, v.name, v.email ?? null, v.language ?? null, v.courseId ?? null])).then((r) => r.rows[0]!.c);
    return ok(c, { changed });
  },

  /** POST /leads/:id/notes { body }: a manager or admin on any lead, a counsellor on their own. The text is kept only in the notes table. */
  addNote: async (c: Context) => {
    const id = idOf(c); const v = parse(Note, await body(c));
    const noteId = await db(c, 'add the note', (tx) => tx.query<{ id: string }>('select public.add_lead_note($1, $2) as id', [id, v.body])).then((r) => r.rows[0]!.id);
    return ok(c, { id: noteId });
  },

  /** POST /leads: add a lead by hand. A duplicate (same phone and course) is refused with { created: false } and nothing changes. */
  create: async (c: Context) => {
    const v = parse(Create, await body(c));
    const out = await db(c, 'add the lead', (tx) => tx.query<{ r: { created: boolean; id?: string; duplicate?: { visible: boolean; leadId: string | null } } }>(
      'select public.add_lead_by_hand($1, $2, $3, $4, $5, $6, $7, $8) as r', [v.name, v.phone, v.email ?? null, v.language ?? null, v.courseId ?? null, v.message ?? null, v.ownerId ?? null, v.confirmed])).then((r) => r.rows[0]!.r);
    return ok(c, out, out.created ? 201 : 200);
  },
};
