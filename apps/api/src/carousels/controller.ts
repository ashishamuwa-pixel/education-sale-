import type { Context } from 'hono';
import { z } from 'zod';
import { asCaller, asService } from '../db';
import { ApiError, fromDb, ok, UUID } from '../http';
import { checkEmailImageLink, checkImageLink } from './token';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const IMAGE_SPACE_BYTES = 200 * 1024 * 1024;
export const CAROUSEL_LIMITS = { minCards: 2, maxCards: 10, textMax: 160, buttonMax: 25, maxButtons: 2, nameMax: 60 } as const;
type Status = 'draft' | 'in_review' | 'approved' | 'retired';

interface CardRow { carousel_id: string; position: number; image_id: string; body: string; button_1: string | null; button_2: string | null }
interface Row {
  id: string; name: string; course_id: string | null; course_name: string | null; status: Status; version: number; is_sample: boolean;
  created_by_name: string | null; updated_by: string | null; updated_by_name: string | null; updated_at: Date; approved_by_name: string | null; approved_at: Date | null; used_by: number;
}
interface ImageRow { id: string; name: string; file_name: string; mime: string; width: number; height: number; size_bytes: number; is_sample: boolean; created_at: Date; used_by: number }

const shape = (r: Row, cards: CardRow[]) => ({
  id: r.id, name: r.name, courseId: r.course_id, courseName: r.course_name, status: r.status, version: r.version, isSample: r.is_sample,
  createdByName: r.created_by_name, updatedBy: r.updated_by, updatedByName: r.updated_by_name, updatedAt: new Date(r.updated_at).toISOString(),
  approvedByName: r.approved_by_name, approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null, usedBy: r.used_by,
  cards: cards.filter((k) => k.carousel_id === r.id).sort((a, b) => a.position - b.position)
    .map((k) => ({ imageId: k.image_id, text: k.body, buttons: [k.button_1, k.button_2].filter((x): x is string => x !== null) })),
});

/** The carousels and the picture shelf as the caller may read them (never a file itself), the courses to choose from, and how much picture space is used. */
async function read(c: Context) {
  const r = await asCaller(c.get('caller').claims, async (tx) => ({
    items: (await tx.query<Row>(
      `select k.id, k.name, k.course_id, co.name as course_name, k.status, k.version, k.is_sample, k.updated_by, k.updated_at, k.approved_at,
              cb.full_name as created_by_name, ub.full_name as updated_by_name, ab.full_name as approved_by_name,
              (select count(*)::int from public.message_templates t where t.carousel_id = k.id) as used_by
       from public.media_carousels k left join public.courses co on co.id = k.course_id
       left join public.profiles cb on cb.id = k.created_by left join public.profiles ub on ub.id = k.updated_by left join public.profiles ab on ab.id = k.approved_by
       order by k.updated_at desc, k.id limit 200`)).rows,
    cards: (await tx.query<CardRow>(`select carousel_id, position, image_id, body, button_1, button_2 from public.media_carousel_cards order by carousel_id, position`)).rows,
    images: (await tx.query<ImageRow>(
      `select i.id, i.name, i.file_name, i.mime, i.width, i.height, i.size_bytes, i.is_sample, i.created_at,
              (select count(*)::int from public.media_carousel_cards c where c.image_id = i.id) as used_by
       from public.media_images i order by i.created_at desc, i.id limit 500`)).rows,
    courses: (await tx.query<{ id: string; name: string; code: string }>(`select id, name, code from public.courses where active order by sort_order, name`)).rows,
    role: (await tx.query<{ r: string | null }>('select private.my_role() as r')).rows[0]?.r ?? null,
  })).catch((e) => { throw fromDb(e, 'read the carousels'); });
  const used = r.images.reduce((n, i) => n + i.size_bytes, 0);
  return {
    items: r.items.map((i) => shape(i, r.cards)),
    images: r.images.map((i) => ({ id: i.id, name: i.name, fileName: i.file_name, mime: i.mime, width: i.width, height: i.height, sizeBytes: i.size_bytes, isSample: i.is_sample, createdAt: new Date(i.created_at).toISOString(), usedBy: i.used_by })),
    courses: r.courses, canEdit: r.role === 'admin' || r.role === 'manager',
    limits: { ...CAROUSEL_LIMITS, maxFileBytes: MAX_IMAGE_BYTES, spaceBytes: IMAGE_SPACE_BYTES, usedBytes: used },
  };
}

const Card = z.object({ imageId: z.string().regex(UUID, 'Choose a picture'), text: z.string({ message: 'Write the card text' }), buttons: z.array(z.string()).max(2, 'At most 2 buttons').default([]) });
const Save = z.object({
  name: z.string({ message: 'Give the carousel a name' }), courseId: z.string().regex(UUID, 'Choose a course from the list, or all courses').nullish(),
  version: z.number().int().positive().optional(), cards: z.array(Card, { message: 'Add the cards of the carousel' }),
});
const Move = z.object({ to: z.enum(['draft', 'in_review', 'approved', 'retired'], { message: 'Choose draft, in review, approved or retired' }) });
const LinkPicture = z.object({ imageId: z.string().regex(UUID, 'Choose a picture from the list').nullable() });
const Link = z.object({ carouselId: z.string().regex(UUID, 'Choose a carousel from the list').nullable() });
const uid = (c: Context, what: string) => { const id = c.req.param('id') ?? ''; if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', `${what} not found`); return id; };

export const carousels = {
  list: async (c: Context) => ok(c, await read(c)),

  /** POST /images (multipart: name, file). JPEG or PNG only, 5 MB at most; the database reads the file's own bytes and checks again. */
  addImage: async (c: Context) => {
    const form = await c.req.parseBody().catch(() => { throw new ApiError(422, 'INVALID', 'Choose a picture file', 'file'); });
    const file = form['file'];
    if (!(file instanceof File)) throw new ApiError(422, 'INVALID', 'Choose a picture file', 'file');
    if (file.size > MAX_IMAGE_BYTES) throw new ApiError(422, 'INVALID', 'The picture is bigger than 5 MB. Make it smaller and try again', 'file');
    const name = typeof form['name'] === 'string' ? form['name'] : '';
    const bytes = Buffer.from(await file.arrayBuffer());
    const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string } }>('select public.add_image($1, $2, $3) as r', [name, file.name || 'picture', bytes])).then((x) => x.rows[0]!.r)
      .catch((e) => { throw fromDb(e, 'add the picture'); });
    return ok(c, { ...r, ...(await read(c)) }, 201);
  },

  removeImage: async (c: Context) => {
    const id = uid(c, 'Picture');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.delete_image($1)', [id])).catch((e) => { throw fromDb(e, 'remove the picture'); });
    return ok(c, await read(c));
  },

  /** GET /images/:id/file: the picture for a signed-in person of this business (for the shelf and the previews). */
  imageFile: async (c: Context) => {
    const id = uid(c, 'Picture');
    const row = await asCaller(c.get('caller').claims, (tx) => tx.query<{ mime: string; bytes: Buffer }>('select mime, bytes from public.image_preview($1)', [id])).then((x) => x.rows[0] ?? null)
      .catch((e) => { throw fromDb(e, 'read the picture'); });
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Picture not found');
    return new Response(new Uint8Array(row.bytes), { headers: { 'content-type': row.mime, 'content-length': String(row.bytes.length), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  },

  /** GET /media/image/:id/:exp/:sig (public): the picture WhatsApp fetches. Only a genuine, unexpired address, and only a picture an approved carousel uses; anything else is a plain 404. */
  serveImage: async (c: Context) => {
    const id = c.req.param('id') ?? '', exp = c.req.param('exp') ?? '', sig = c.req.param('sig') ?? '';
    if (!checkImageLink(id, exp, sig)) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    const row = await asService((tx) => tx.query<{ mime: string; bytes: Buffer }>('select mime, bytes from public.image_public_file($1)', [id])).then((x) => x.rows[0] ?? null);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    return new Response(new Uint8Array(row.bytes), { headers: { 'content-type': row.mime, 'content-length': String(row.bytes.length), 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' } });
  },

  /** GET /media/email-image/:id/:exp/:sig (public): the picture a mail app fetches. Only a genuine, unexpired address, and only a picture an approved email message carries; anything else is a plain 404. */
  serveEmailImage: async (c: Context) => {
    const id = c.req.param('id') ?? '', exp = c.req.param('exp') ?? '', sig = c.req.param('sig') ?? '';
    if (!checkEmailImageLink(id, exp, sig)) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    const row = await asService((tx) => tx.query<{ mime: string; bytes: Buffer }>('select mime, bytes from public.email_image_public_file($1)', [id])).then((x) => x.rows[0] ?? null);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'This link is not valid');
    return new Response(new Uint8Array(row.bytes), { headers: { 'content-type': row.mime, 'content-length': String(row.bytes.length), 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff' } });
  },

  /** POST /carousels makes one; PUT /carousels/:id replaces its name, course and cards (send the version you read). Checked again in public.save_carousel. */
  create: async (c: Context) => save(c, null),
  update: async (c: Context) => save(c, uid(c, 'Carousel')),

  move: async (c: Context) => {
    const id = uid(c, 'Carousel');
    const b = Move.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'to');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.set_carousel_status($1, $2)', [id, b.data.to])).catch((e) => { throw fromDb(e, 'change the carousel'); });
    return ok(c, await read(c));
  },

  remove: async (c: Context) => {
    const id = uid(c, 'Carousel');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.delete_carousel($1)', [id])).catch((e) => { throw fromDb(e, 'remove the carousel'); });
    return ok(c, await read(c));
  },

  /** PUT /templates/:id/image: put one picture on a WhatsApp message, or (null) take it off. The message goes back to draft. */
  linkPicture: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = LinkPicture.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'imageId');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.link_message_image($1, $2)', [id, b.data.imageId])).catch((e) => { throw fromDb(e, 'change the message'); });
    return ok(c, { done: true });
  },

  /** PUT /templates/:id/carousel: put a carousel on a WhatsApp message, or (null) take it off. */
  link: async (c: Context) => {
    const id = c.req.param('id') ?? '';
    if (!UUID.test(id)) throw new ApiError(404, 'NOT_FOUND', 'Message not found');
    const b = Link.safeParse(await c.req.json().catch(() => ({})));
    if (!b.success) throw new ApiError(422, 'INVALID', b.error.issues[0]!.message, 'carouselId');
    await asCaller(c.get('caller').claims, (tx) => tx.query('select public.link_message_carousel($1, $2)', [id, b.data.carouselId])).catch((e) => { throw fromDb(e, 'change the message'); });
    return ok(c, { done: true });
  },
};

async function save(c: Context, id: string | null) {
  const b = Save.safeParse(await c.req.json().catch(() => ({})));
  if (!b.success) { const i = b.error.issues[0]!; throw new ApiError(422, 'INVALID', i.message, String(i.path[0] ?? '')); }
  if (id && b.data.version === undefined) throw new ApiError(422, 'INVALID', 'Reload the carousel and try again', 'version');
  const cards = b.data.cards.map((k) => ({ imageId: k.imageId, text: k.text, buttons: k.buttons }));
  const r = await asCaller(c.get('caller').claims, (tx) => tx.query<{ r: { id: string; status: string; version: number } }>(
    'select public.save_carousel($1, $2, $3, $4, $5::jsonb) as r', [id, b.data.version ?? null, b.data.name, b.data.courseId ?? null, JSON.stringify(cards)])).then((x) => x.rows[0]!.r)
    .catch((e) => { throw fromDb(e, id ? 'change the carousel' : 'add the carousel'); });
  return ok(c, { ...r, ...(await read(c)) }, id ? 200 : 201);
}
