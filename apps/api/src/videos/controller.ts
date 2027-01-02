import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller, asService } from '../db';
import { ApiError, fromDb, ok, UUID } from '../http';
import { checkVideoLink } from './token';

export const MAX_VIDEO_BYTES = 16 * 1024 * 1024;
export const VIDEO_SPACE_BYTES = 200 * 1024 * 1024;
type Status = 'draft' | 'in_review' | 'approved' | 'retired';

interface Row {
  id: string; name: string; course_id: string | null; course_name: string | null; file_name: string; size_bytes: number; status: Status; version: number; is_sample: boolean;
  created_by_name: string | null; updated_by: string | null; updated_by_name: string | null; updated_at: Date; approved_by_name: string | null; approved_at: Date | null; used_by: number;
}
const shape = (r: Row) => ({
  id: r.id, name: r.name, courseId: r.course_id, courseName: r.course_name, fileName: r.file_name, sizeBytes: r.size_bytes, status: r.status, version: r.version, isSample: r.is_sample,
  createdByName: r.created_by_name, updatedBy: r.updated_by, updatedByName: r.updated_by_name, updatedAt: new Date(r.updated_at).toISOString(),
  approvedByName: r.approved_by_name, approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null, usedBy: r.used_by,
});

/** The videos as the caller may read them (never the file itself), the courses to choose from, and how much of the video space is used. */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => ({
    items: (await tx.query<Row>(
      `select v.id, v.name, v.course_id, co.name as course_name, v.file_name, v.size_bytes, v.status, v.version, v.is_sample, v.updated_by, v.updated_at, v.approved_at,
              cb.full_name as created_by_name, ub.full_name as updated_by_name, ab.full_name as approved_by_name,
              (select count(*)::int from public.message_templates t where t.video_id = v.id) as used_by
       from public.media_videos v left join public.courses co on co.id = v.course_id
       left join public.profiles cb on cb.id = v.created_by left join public.profiles ub on ub.id = v.updated_by left join public.profiles ab on ab.id = v.approved_by
       order by v.updated_at desc, v.id limit 200`)).rows,
    courses: (await tx.query<{ id: string; name: string; code: string }>(`select id, name, code from public.courses where active order by sort_order, name`)).rows,
    role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
  })).catch((e) => { throw fromDb(e, 'read the videos'); });
  const used = r.items.reduce((n, i) => n + i.size_bytes, 0);
  return { items: r.items.map(shape), courses: r.courses, canEdit: r.role === 'admin' || r.role === 'manager', limits: { maxFileBytes: MAX_VIDEO_BYTES, spaceBytes: VIDEO_SPACE_BYTES, usedBytes: used } };
}

const Details = z.object({ name: z.string({ message: 'Give the video a name' }), courseId: z.string().regex(UUID, 'Choose a course from the list, or all courses').nullish(), version: z.number().int().positive() });
const Move = z.object({ to: z.enum(['draft', 'in_review', 'approved', 'retired'], { message: 'Choose draft, in review, approved or retired' }) });
const Link = z.object({ videoId: z.string().regex(UUID, 'Choose a video from the list').nullable() });
const idOf = (c: Context) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Video not found'); return id; };

export const videos = {
  list: async (c: Context) => ok(c, await read(c)),

  /** POST /videos (multipart: name, courseId, file). MP4 only, 16 MB at most; the database checks it again. */
  add: async (c: Context) => {
    const form = await c.req.parseBody().catch(() => { throw new ApiError(422, 'INVALID', 'Choose a video file', 'file'); });
    const file = form['file'];
    if (!(file instanceof File)) throw new ApiError(422, 'INVALID', 'Choose a video file', 'file');
    if (file.size > MAX_VIDEO_BYTES) throw new ApiError(422, 'INVALID', 'The video is bigger than 16 MB, which is the most WhatsApp accepts. Make it smaller and try again', 'file');
    const name = typeof form['name'] === 'string' ? form['name'] : '';
    const courseRaw = typeof form['courseId'] === 'string' ? form['courseId'] : '';
    if (courseRaw && !UUID.test(courseRaw)) throw new ApiError(422, 'INVALID', 'Choose a course from the list, or all courses', 'courseId');
    const bytes = Buffer.from(await file.arrayBuffer());
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; status: string; version: number } }>(
      'select public.add_video($1, $2, $3, $4) as r', [name, courseRaw || null, file.name || 'video.mp4', bytes])).then((x) => x.rows[0]!.r)
      .catch((e) => { throw fromDb(e, 'add the video'); });
    return ok(c, { ...r, ...(await read(c)) }, 201);
  },

  update: async (c: Context) => {
    const id = idOf(c);
    const b = Details.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.update_video($1, $2, $3, $4)', [id, b.data.version, b.data.name, b.data.courseId ?? null]))
      .catch((e) => { throw fromDb(e, 'change the video'); });
    return ok(c, await read(c));
  },

  move: async (c: Context) => {
    const id = idOf(c);
    const b = Move.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'to');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_video_status($1, $2)', [id, b.data.to])).catch((e) => { throw fromDb(e, 'change the video'); });
    return ok(c, await read(c));
  },

  remove: async (c: Context) => {
    const id = idOf(c);
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.delete_video($1)', [id])).catch((e) => { throw fromDb(e, 'remove the video'); });
    return ok(c, await read(c));
  },

  /** GET /videos/:id/file: the video for a signed-in person of this business, so a reviewer can watch it before approving. */
  preview: async (c: Context) => {
    const id = idOf(c);
    const bytes = await asCaller(c.get('caller').claims, (tx) => tx.query<{ b: Buffer | null }>('select public.video_preview($1) as b', [id])).then((x) => x.rows[0]?.b ?? null)
      .catch((e) => { throw fromDb(e, 'read the video'); });
    if (!bytes) throw new ApiError(404, 'NOT_FOUND', 'Video not found');
    return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length), 'cache-control': 'private, no-store' } });
  },

  /** PUT /templates/:id/video: put an approved-or-not-yet video on a WhatsApp message, or (null) take it off. */
  link: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Link.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'videoId');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.link_message_video($1, $2)', [id, b.data.videoId])).catch((e) => { throw fromDb(e, 'change the message'); });
    return ok(c, { done: true });
  },

  /** GET /media/video/:id/:exp/:sig (public): the file WhatsApp fetches. Only a genuine, unexpired address, and only an approved video; anything else is a plain 404. */
  serve: async (c: Context) => {
    const id = c.req.param('id') ?? '', exp = c.req.param('exp') ?? '', sig = c.req.param('sig') ?? '';
    if (!checkVideoLink(id, exp, sig)) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    const bytes = await asService((tx) => tx.query<{ b: Buffer | null }>('select public.video_file($1) as b', [id])).then((x) => x.rows[0]?.b ?? null);
    if (!bytes) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    return new Response(new Uint8Array(bytes), { headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length), 'cache-control': 'private, no-store' } });
  },
};
