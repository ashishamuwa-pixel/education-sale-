import type { Context } from 'hono';
import { z } from 'zod';
import { FLOW_STAGES, MESSAGE_CHANNELS, checkButtons, MESSAGE_LANGUAGES, MESSAGE_LIMITS, checkMessage, messageWarnings, type FlowStage, type MessageChannel, type MessageDraft, type MessageLanguage, type MessageStatus } from '@crm/shared';
import { asCaller } from '../db';
import { ApiError, fromDb, ok, UUID } from '../http';
import { WriterError, getWriter, usable, writerAvailable } from './writer';

interface Row {
  id: string; channel: MessageChannel; stage: FlowStage; name: string; language: MessageLanguage; course_id: string | null; course_name: string | null; subject: string | null; parts: string[];
  status: MessageStatus; version: number; is_sample: boolean; created_by_name: string | null; updated_by: string | null; updated_by_name: string | null; updated_at: Date;
  approved_by_name: string | null; approved_at: Date | null; video_id: string | null; video_name: string | null; video_status: string | null;
  carousel_id: string | null; carousel_name: string | null; carousel_status: string | null; carousel_cards: number | null;
  image_id: string | null; image_name: string | null; image_width: number | null; image_height: number | null; buttons: string[];
}

const shape = (r: Row) => ({
  id: r.id, channel: r.channel, stage: r.stage, name: r.name, language: r.language, courseId: r.course_id, courseName: r.course_name, subject: r.subject, parts: r.parts,
  status: r.status, version: r.version, isSample: r.is_sample, createdByName: r.created_by_name, updatedBy: r.updated_by, updatedByName: r.updated_by_name,
  updatedAt: new Date(r.updated_at).toISOString(), approvedByName: r.approved_by_name, approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
  warnings: messageWarnings({ subject: r.subject, parts: r.parts }),
  video: r.video_id ? { id: r.video_id, name: r.video_name, status: r.video_status } : null,
  buttons: r.buttons ?? [],
  picture: r.image_id ? { id: r.image_id, name: r.image_name, width: r.image_width, height: r.image_height } : null,
  carousel: r.carousel_id ? { id: r.carousel_id, name: r.carousel_name, status: r.carousel_status, cards: r.carousel_cards ?? 0 } : null,
});

/** The library as the caller may read it, with which timeline steps already have an approved message in each language. */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => ({
    items: (await tx.query<Row>(
      `select t.id, t.channel, t.stage, t.name, t.language, t.course_id, co.name as course_name, t.subject, t.parts, t.status, t.version, t.is_sample, t.updated_by, t.updated_at, t.approved_at,
              cb.full_name as created_by_name, ub.full_name as updated_by_name, ab.full_name as approved_by_name, t.video_id, vv.name as video_name, vv.status as video_status,
              t.carousel_id, kk.name as carousel_name, kk.status as carousel_status, (select count(*)::int from public.media_carousel_cards cc where cc.carousel_id = kk.id) as carousel_cards,
              t.image_id, ii.name as image_name, ii.width as image_width, ii.height as image_height, t.buttons
       from public.message_templates t left join public.courses co on co.id = t.course_id left join public.media_videos vv on vv.id = t.video_id left join public.media_carousels kk on kk.id = t.carousel_id left join public.media_images ii on ii.id = t.image_id
       left join public.profiles cb on cb.id = t.created_by left join public.profiles ub on ub.id = t.updated_by left join public.profiles ab on ab.id = t.approved_by
       order by t.updated_at desc, t.id limit 500`)).rows,
    steps: (await tx.query<{ stage: FlowStage; channel: MessageChannel; label: string }>(
      `select distinct on (stage, channel, lower(label)) stage, channel, label from public.flow_timeline where channel in ('whatsapp', 'email', 'rcs') order by stage, channel, lower(label), label`)).rows,
    // Every step of the Timeline that uses WhatsApp, email or RCS, with its day: the Content plan shows one card for each.
    plan: (await tx.query<{ stage: FlowStage; day: number; channel: MessageChannel; label: string }>(
      `select stage, day, channel, label from public.flow_timeline where channel in ('whatsapp', 'email', 'rcs') order by day, stage, channel, lower(label), label`)).rows,
    courses: (await tx.query<{ id: string; name: string; code: string }>(`select id, name, code from public.courses where active order by sort_order, name`)).rows,
    videos: (await tx.query<{ id: string; name: string; status: string }>(`select id, name, status from public.media_videos where status <> 'retired' order by name, id`)).rows,
    pictures: (await tx.query<{ id: string; name: string; width: number; height: number }>(`select id, name, width, height from public.media_images order by name, id`)).rows,
    carousels: (await tx.query<{ id: string; name: string; status: string }>(`select id, name, status from public.media_carousels where status <> 'retired' order by name, id`)).rows,
    role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
  })).catch((e) => { throw fromDb(e, 'read the messages'); });
  const approved = new Set(r.items.filter((i) => i.status === 'approved').map((i) => `${i.stage}|${i.channel}|${i.name.toLowerCase()}|${i.language}`));
  const coverage = MESSAGE_LANGUAGES.map((language) => {
    const missing = r.steps.filter((s) => !approved.has(`${s.stage}|${s.channel}|${s.label.toLowerCase()}|${language}`));
    return { language, steps: r.steps.length, covered: r.steps.length - missing.length, missing };
  });
  return { items: r.items.map(shape), coverage, steps: r.steps, plan: r.plan, courses: r.courses, videos: r.videos, carousels: r.carousels, pictures: r.pictures, canEdit: r.role === 'admin' || r.role === 'manager', aiAvailable: writerAvailable(), limits: MESSAGE_LIMITS };
}

const Body = z.object({
  channel: z.enum(MESSAGE_CHANNELS, { message: 'Choose WhatsApp, email or RCS' }), stage: z.enum(FLOW_STAGES, { message: 'Choose one of the four stages' }),
  name: z.string({ message: 'Give it a name' }), language: z.enum(MESSAGE_LANGUAGES, { message: 'Choose English, Hindi or Marathi' }),
  courseId: z.string().regex(UUID, 'Choose a course from the list, or all courses').nullish(), subject: z.string().nullish(), parts: z.array(z.string(), { message: 'Send the words as a list of texts' }),
  version: z.number().int().positive().optional(),
});
const Buttons = z.object({ buttons: z.array(z.string()) });
const Move = z.object({ to: z.enum(['draft', 'in_review', 'approved', 'retired'], { message: 'Choose draft, in review, approved or retired' }) });
const Ask = z.object({
  channel: z.enum(MESSAGE_CHANNELS), stage: z.enum(FLOW_STAGES), name: z.string().trim().min(1).max(MESSAGE_LIMITS.nameMax), language: z.enum(MESSAGE_LANGUAGES),
  courseId: z.string().regex(UUID).nullish(), brief: z.string({ message: 'Write a few words about what the message is for' }).trim().min(3, 'Write a few words about what the message is for').max(500, 'Keep the notes under 500 characters'),
});

function parse(c: Context, raw: unknown): MessageDraft & { version?: number } {
  const b = Body.safeParse(raw);
  if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
  const m = { channel: b.data.channel, stage: b.data.stage, name: b.data.name, language: b.data.language, courseId: b.data.courseId ?? null, subject: b.data.channel === 'email' ? (b.data.subject ?? '') : (b.data.subject || null), parts: b.data.parts };
  const bad = checkMessage(m);
  if (bad) throw new ApiError(422, 'INVALID', bad.message, bad.field);
  return { ...m, version: b.data.version };
}

const WRITES = new Map<string, number[]>();   // the writing helper is slow and costs money: a few asks a minute for each person
function throttle(userId: string) {
  const now = Date.now(); const list = (WRITES.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= 6) throw new ApiError(429, 'RATE_LIMITED', 'Wait a minute before asking for more drafts');
  WRITES.set(userId, [...list, now]);
}

export const templates = {
  list: async (c: Context) => ok(c, await read(c)),

  save: async (c: Context) => {
    const id = c.req.param('id') ?? null;
    if (id !== null && !UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const m = parse(c, await c.req.json().catch(() => ({})));
    if (id !== null && m.version === undefined) throw new ApiError(422, 'INVALID', 'Reload the message and try again', 'version');
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; status: string; version: number } }>(
      'select public.save_message_template($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb) as r',
      [id, m.version ?? null, m.channel, m.stage, m.name, m.language, m.courseId, m.channel === 'email' ? m.subject : null, JSON.stringify(m.parts)])).then((x) => x.rows[0]!.r)
      .catch((e) => { throw fromDb(e, 'save the message'); });
    return ok(c, { ...r, ...(await read(c)) }, id ? 200 : 201);
  },

  move: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Move.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'to');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_message_status($1, $2)', [id, b.data.to])).catch((e) => { throw fromDb(e, 'change the message'); });
    return ok(c, await read(c));
  },

  /** PUT /templates/:id/buttons: set the tap-reply buttons of an RCS message (an empty list takes them off). The message goes back to draft. */
  saveButtons: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Buttons.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', 'Send the buttons as a list of texts', 'buttons');
    const bad = checkButtons(b.data.buttons);
    if (bad) throw new ApiError(422, 'INVALID', bad.message, bad.field);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.save_message_buttons($1, $2::jsonb)', [id, JSON.stringify(b.data.buttons.map((x) => x.trim()))])).catch((e) => { throw fromDb(e, 'change the message'); });
    return ok(c, await read(c));
  },

  /** POST /templates/ai-draft: a draft written from a short brief. Saves nothing. */
  aiDraft: async (c: Context) => {
    const writer = getWriter();
    if (!writer) throw new ApiError(503, 'NOT_CONFIGURED', 'AI writing help is not switched on. Ask whoever set up the server to add the writing key');
    const b = Ask.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    const { userId } = c.get('caller');
    // Only a manager or an admin writes messages; the check is the database's, asked through a read that a counsellor cannot pass.
    const who = await asCaller(c.get('caller').claims, async (tx) => ({
      role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
      course: b.data.courseId ? (await tx.query<{ name: string }>('select name from public.courses where id = $1', [b.data.courseId])).rows[0]?.name ?? null : null,
    })).catch((e) => { throw fromDb(e, 'check who is asking'); });
    if (who.role !== 'admin' && who.role !== 'manager') throw new ApiError(403, 'FORBIDDEN', 'Only a manager or an admin can ask for a draft');
    throttle(userId);
    const req = { channel: b.data.channel, stage: b.data.stage, name: b.data.name, language: b.data.language, courseName: who.course, brief: b.data.brief };
    try {
      const d = usable(req, await writer.write(req));
      if (!d) throw new WriterError('The writing helper gave something that cannot be used. Try again', 'unusable');
      return ok(c, { ...d, warnings: messageWarnings({ subject: d.subject, parts: d.parts }), draftOnly: true });
    } catch (e) {
      if (e instanceof WriterError) throw new ApiError(502, e.kind === 'unusable' ? 'BAD_DRAFT' : 'UNAVAILABLE', e.message);
      throw e;
    }
  },
};
