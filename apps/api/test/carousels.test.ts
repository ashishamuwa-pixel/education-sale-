import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { runFlow } from '../src/flow/controller';
import { admin, api, app, makeWorld, post, q, token, type World } from './support/helpers';

// Made-up pictures (a few bytes that start like a PNG or a JPEG), made-up people, a fake network. Nothing here reaches Meta or sends anything.
let w: World, other: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };

/** A PNG or JPEG that is only a header: enough for the server to read what it is and how big. */
const png = (width = 800, height = 800, size = 1200) => { const b = Buffer.alloc(Math.max(size, 33), 3); Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); return b; };
const jpg = (width = 800, height = 800, size = 1200) => {
  const b = Buffer.alloc(Math.max(size, 40), 0); let i = 0;
  b[i++] = 0xff; b[i++] = 0xd8; b[i++] = 0xff; b[i++] = 0xe0; b.writeUInt16BE(16, i); i += 2; i += 14;        // APP0 segment (16 bytes long)
  b[i++] = 0xff; b[i++] = 0xc0; b.writeUInt16BE(17, i); i += 2; b[i++] = 8; b.writeUInt16BE(height, i); i += 2; b.writeUInt16BE(width, i); i += 2; return b;
};
async function upload(uid: string, f: { name?: string }, file: Buffer | null = png(), fileName = 'card.png') {
  const fd = new FormData();
  if (f.name !== undefined) fd.set('name', f.name);
  if (file) fd.set('file', new File([new Uint8Array(file)], fileName, { type: 'image/png' }));
  const r = await app.request('/api/v1/images', { method: 'POST', headers: { Authorization: `Bearer ${await token(uid)}` }, body: fd });
  return { status: r.status, body: await r.json() as any };
}
const pic = async (uid = M(), o: { w?: number; h?: number; jpeg?: boolean; name?: string } = {}) => {
  const r = await upload(uid, { name: o.name ?? `Picture ${++n}` }, o.jpeg ? jpg(o.w, o.h) : png(o.w, o.h), o.jpeg ? 'card.jpg' : 'card.png'); expect(r.status).toBe(201); return r.body.data.id as string;
};
const cards = (ids: string[], o: { buttons?: string[]; text?: (i: number) => string } = {}) => ids.map((imageId, i) => ({ imageId, text: o.text ? o.text(i) : `Card ${i + 1} sample wording`, buttons: o.buttons ?? [] }));
const make = async (uid: string, name = `Carousel ${++n}`, ids?: string[], extra: Record<string, unknown> = {}) => {
  const use = ids ?? [await pic(uid), await pic(uid)]; const r = await call(uid, 'POST', '/carousels', { name, cards: cards(use), ...extra }); expect(r.status).toBe(201); return r.body.data.id as string;
};
const row = async (id: string) => (await q<any>(`select status, version, approved_by, updated_by, name from public.media_carousels where id = $1`, [id]))[0];
const approve = async (id: string) => { await call(M(), 'POST', `/carousels/${id}/status`, { to: 'in_review' }); expect((await call(A(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(200); };
const waMessage = async (name: string, o: { status?: string; channel?: string } = {}) =>
  (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample, approved_at) values ($1, $2, 'new_lead', $3, 'en', $4, $5::jsonb, $6, true, now()) returning id`,
    [w.businessId, o.channel ?? 'whatsapp', name, o.channel === 'email' ? 'Hello' : null, JSON.stringify(['Sample wording for {first_name} about {course}']), o.status ?? 'approved']))[0]!.id;

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('reading and adding pictures', () => {
  it('needs a sign-in, starts empty, shows only its own business, and a counsellor cannot add', async () => {
    expect((await app.request('/api/v1/carousels')).status).toBe(401); expect((await app.request('/api/v1/images/' + randomUUID() + '/file')).status).toBe(401);
    const r = await call(C1(), 'GET', '/carousels'); expect(r.status).toBe(200); expect(r.body.data.items).toEqual([]); expect(r.body.data.images).toEqual([]); expect(r.body.data.canEdit).toBe(false);
    expect((await call(M(), 'GET', '/carousels')).body.data.canEdit).toBe(true);
    expect((await upload(C1(), { name: 'Nope' })).status).toBe(403); expect((await app.request('/api/v1/images', { method: 'POST' })).status).toBe(401);
    const id = await pic(M(), { name: 'Mine only' });
    expect((await call(other.people.admin!.id, 'GET', '/carousels')).body.data.images).toEqual([]);
    expect((await call(C1(), 'GET', '/carousels')).body.data.images.map((i: any) => i.id)).toContain(id);
    expect((await call(other.people.admin!.id, 'GET', `/images/${id}/file`)).status).toBe(404); expect((await call(other.people.admin!.id, 'DELETE', `/images/${id}`)).status).toBe(403);
  });
  it('reads what a picture is from its own bytes, PNG or JPEG, and keeps its size', async () => {
    const a = await pic(M(), { w: 1200, h: 628 }); const b = await pic(M(), { jpeg: true, w: 600, h: 400 });
    const list = (await call(A(), 'GET', '/carousels')).body.data; const pa = list.images.find((i: any) => i.id === a), pb = list.images.find((i: any) => i.id === b);
    expect(pa).toMatchObject({ mime: 'image/png', width: 1200, height: 628, isSample: false, usedBy: 0 }); expect(pb).toMatchObject({ mime: 'image/jpeg', width: 600, height: 400 });
    expect(JSON.stringify(list)).not.toMatch(/bytes|\\u0000/); expect(list.limits).toMatchObject({ maxFileBytes: 5242880, spaceBytes: 209715200, minCards: 2, maxCards: 10, textMax: 160, buttonMax: 25 });
    const f = await app.request(`/api/v1/images/${a}/file`, { headers: { Authorization: `Bearer ${await token(C1())}` } });
    expect(f.status).toBe(200); expect(f.headers.get('content-type')).toBe('image/png'); expect(f.headers.get('cache-control')).toMatch(/no-store/); expect((await f.arrayBuffer()).byteLength).toBe(1200);
    expect((await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Added a picture'`, [w.businessId])).length).toBeGreaterThan(0);
  });
  it('says what is wrong before anything is kept', async () => {
    const bad = async (r: Promise<{ status: number; body: any }>, field: string, msg: RegExp) => { const x = await r; expect(x.status).toBe(422); if (field) expect(x.body.error.field).toBe(field); expect(x.body.error.message).toMatch(msg); };
    await bad(upload(A(), { name: 'No file' }, null), 'file', /Choose a picture file/);
    await bad(upload(A(), { name: 'Text' }, Buffer.from('this is plain text pretending to be a picture, long enough to pass'), 'fake.png'), '', /JPEG or a PNG/);
    const gif = Buffer.alloc(200, 1); gif.write('GIF89a', 0, 'ascii'); await bad(upload(A(), { name: 'Gif' }, gif, 'a.gif'), '', /JPEG or a PNG/);
    await bad(upload(A(), { name: '' }), '', /name of 1 to 60/); await bad(upload(A(), { name: 'x'.repeat(61) }), '', /name of 1 to 60/);
    await bad(upload(A(), { name: 'Big' }, png(800, 800, 5 * 1024 * 1024 + 1)), 'file', /5 MB/);
    await bad(upload(A(), { name: 'Huge' }, png(9000, 100)), '', /8000 pixels/); await bad(upload(A(), { name: 'Zero' }, png(0, 100)), '', /8000 pixels|JPEG or a PNG/);
    expect((await upload(A(), { name: 'Exactly 5 MB' }, png(800, 800, 5 * 1024 * 1024))).status).toBe(201);
  });
  it('refuses a picture once the 200 MB space is full, and keeps only the file name, never a path', async () => {
    const fill = await makeWorld({ counsellors: 0 });
    await admin.query(`insert into public.media_images (business_id, name, file_name, mime, width, height, size_bytes, sha256) select $1, 'big ' || g, 'b.png', 'image/png', 10, 10, 5000000, $2 from generate_series(1, 42) g`, [fill.businessId, 'a'.repeat(64)]);
    const r = await upload(fill.people.admin!.id, { name: 'One more' }, png(100, 100, 2 * 1024 * 1024)); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/200 MB/);
    const ok = await upload(A(), { name: 'Path test' }, png(), 'C:\\Users\\me\\Pictures\\..\\secret.png'); expect(ok.status).toBe(201);
    expect((await q<any>(`select file_name from public.media_images where id = $1`, [ok.body.data.id]))[0].file_name).toBe('secret.png');
  });
  it('removes a picture nobody uses, and not one on a card', async () => {
    const free = await pic(M()); expect((await call(M(), 'DELETE', `/images/${free}`)).status).toBe(200);
    expect((await q<any>(`select count(*)::int as c from public.media_image_files where image_id = $1`, [free]))[0].c).toBe(0);
    const a = await pic(M()), b = await pic(M()); await make(M(), 'Uses a', [a, b]);
    const r = await call(M(), 'DELETE', `/images/${a}`); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/still uses this picture/);
    expect((await call(C1(), 'DELETE', `/images/${free}`)).status).toBe(403);
  });
  it('can not be read from the file table by anyone signed in', async () => {
    const id = await pic(M()); const c = await admin.connect();
    try {
      for (const role of ['authenticated', 'anon', 'service_role']) {
        await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role })]); await c.query(`set local role ${role}`);
        await expect(c.query(`select bytes from public.media_image_files where image_id = $1`, [id])).rejects.toThrow(/permission denied/); await c.query('rollback');
      }
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
});

describe('building a carousel', () => {
  it('saves 2 to 10 picture cards in order, with the same number of buttons on each', async () => {
    const [a, b, c] = [await pic(M()), await pic(M(), { jpeg: true }), await pic(M())];
    const r = await call(M(), 'POST', '/carousels', { name: 'Course intro', cards: [{ imageId: a, text: 'First', buttons: ['Tell me more', 'Call me'] }, { imageId: b, text: 'Second', buttons: ['Tell me more', 'Not now'] }, { imageId: c, text: 'Third', buttons: ['Yes', 'No'] }] });
    expect(r.status).toBe(201); const id = r.body.data.id; expect(await row(id)).toMatchObject({ status: 'draft', version: 1, updated_by: M() });
    const item = r.body.data.items.find((i: any) => i.id === id);
    expect(item).toMatchObject({ name: 'Course intro', status: 'draft', isSample: false, usedBy: 0 }); expect(item.cards.map((k: any) => k.text)).toEqual(['First', 'Second', 'Third']);
    expect(item.cards[0]).toEqual({ imageId: a, text: 'First', buttons: ['Tell me more', 'Call me'] });
    expect((await q<any>(`select count(*)::int as c from public.audit_events where business_id = $1 and action = 'Added a carousel' and target = 'Course intro (3 cards)'`, [w.businessId]))[0].c).toBe(1);
    const ten = await Promise.all(Array.from({ length: 10 }, () => pic(M()))); expect((await call(M(), 'POST', '/carousels', { name: 'Ten', cards: cards(ten) })).status).toBe(201);
    expect((await call(C1(), 'POST', '/carousels', { name: 'Nope', cards: cards([a, b]) })).status).toBe(403);
  });
  it('says what is wrong, card by card', async () => {
    const [a, b] = [await pic(M()), await pic(M())]; const bad = async (body: any, msg: RegExp) => { const x = await call(M(), 'POST', '/carousels', body); expect(x.status).toBe(422); expect(x.body.error.message).toMatch(msg); };
    await bad({ name: 'One', cards: cards([a]) }, /at least 2 cards/);
    await bad({ name: 'Eleven', cards: cards(await Promise.all(Array.from({ length: 11 }, () => pic(M())))) }, /at most 10 cards/);
    await bad({ name: '', cards: cards([a, b]) }, /name of 1 to 60/);
    await bad({ name: 'Text', cards: cards([a, b], { text: (i) => (i === 1 ? '' : 'ok') }) }, /Card 2: write one line of 1 to 160/);
    await bad({ name: 'Text', cards: cards([a, b], { text: () => 'x'.repeat(161) }) }, /Card 1: write one line of 1 to 160/);
    await bad({ name: 'Lines', cards: cards([a, b], { text: () => 'two\nlines' }) }, /one line/);
    expect((await call(M(), 'POST', '/carousels', { name: 'Exact', cards: cards([a, b], { text: () => 'x'.repeat(160) }) })).status).toBe(201);
    await bad({ name: 'Btn', cards: [{ imageId: a, text: 'x', buttons: ['One'] }, { imageId: b, text: 'y', buttons: [] }] }, /Card 2: every card must have the same number of buttons/);
    await bad({ name: 'Btn', cards: cards([a, b], { buttons: ['1', '2', '3'] }) }, /At most 2 buttons/);
    await bad({ name: 'Btn', cards: cards([a, b], { buttons: ['x'.repeat(26)] }) }, /Card 1: a button label is 1 to 25/);
    await bad({ name: 'Btn', cards: cards([a, b], { buttons: [' '] }) }, /a button label is 1 to 25/);
    expect((await call(M(), 'POST', '/carousels', { name: 'Btn ok', cards: cards([a, b], { buttons: ['x'.repeat(25)] }) })).status).toBe(201);
    await bad({ name: 'Pic', cards: [{ imageId: a, text: 'x', buttons: [] }, { imageId: randomUUID(), text: 'y', buttons: [] }] }, /Card 2: choose a picture from the list/);
    await bad({ name: 'Pic', cards: [{ imageId: a, text: 'x', buttons: [] }, { imageId: 'nope', text: 'y', buttons: [] }] }, /Choose a picture/);
    const foreign = (await upload(other.people.admin!.id, { name: 'Theirs' })).body.data.id; await bad({ name: 'Pic', cards: [{ imageId: a, text: 'x', buttons: [] }, { imageId: foreign, text: 'y', buttons: [] }] }, /Card 2: choose a picture from the list/);
    await bad({ name: 'Course', courseId: randomUUID(), cards: cards([a, b]) }, /Choose a course/);
    await bad({ name: 'Course', courseId: Object.values(other.courses)[0]!, cards: cards([a, b]) }, /Choose a course/);
  });
  it('needs every picture to have the same shape', async () => {
    const sq = await pic(M(), { w: 800, h: 800 }), sq2 = await pic(M(), { jpeg: true, w: 500, h: 500 }), wide = await pic(M(), { w: 1200, h: 628 });
    expect((await call(M(), 'POST', '/carousels', { name: 'Squares', cards: cards([sq, sq2]) })).status).toBe(201);
    const r = await call(M(), 'POST', '/carousels', { name: 'Mixed', cards: cards([sq, wide]) }); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/Card 2: this picture has a different shape/);
    expect((await q<any>(`select count(*)::int as c from public.media_carousels where business_id = $1 and name = 'Mixed'`, [w.businessId]))[0].c).toBe(0);
  });
  it('changes a carousel under the version it was read at, sends an approved one back to draft, and keeps a retired one as it is', async () => {
    const id = await make(M(), 'Editable'); const cur = await row(id);
    const one = async (v: number, name: string, ids?: string[]) => call(M(), 'PUT', `/carousels/${id}`, { name, version: v, cards: cards(ids ?? [await pic(M()), await pic(M())]) });
    expect((await call(M(), 'PUT', `/carousels/${id}`, { name: 'x', cards: cards([await pic(M()), await pic(M())]) })).status).toBe(422);
    const changed = await one(cur.version, 'Renamed'); expect(changed.status).toBe(200); expect(await row(id)).toMatchObject({ name: 'Renamed', version: cur.version + 1 });
    const stale = await one(cur.version, 'Stale'); expect(stale.status).toBe(409); expect(stale.body.error.message).toMatch(/Someone else changed/);
    await approve(id); expect((await row(id)).status).toBe('approved');
    expect((await one((await row(id)).version, 'After approval')).status).toBe(200); expect(await row(id)).toMatchObject({ status: 'draft', approved_by: null });
    await call(M(), 'POST', `/carousels/${id}/status`, { to: 'retired' }); const r = await one((await row(id)).version, 'Retired edit'); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/retired carousel cannot be changed/);
    expect((await call(other.people.admin!.id, 'PUT', `/carousels/${id}`, { name: 'Steal', version: 1, cards: cards([await pic(other.people.admin!.id), await pic(other.people.admin!.id)]) })).status).toBe(403);
    expect((await call(C1(), 'PUT', `/carousels/${id}`, { name: 'x', version: 1, cards: [] })).status).toBe(403);
  });
});

describe('approving a carousel', () => {
  it('goes draft, in review, approved, and someone else must approve what a manager built', async () => {
    const id = await make(M(), 'Needs review');
    expect((await call(M(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(422);
    expect((await call(M(), 'POST', `/carousels/${id}/status`, { to: 'in_review' })).status).toBe(200);
    const own = await call(M(), 'POST', `/carousels/${id}/status`, { to: 'approved' }); expect(own.status).toBe(403); expect(own.body.error.message).toMatch(/Someone else must approve/);
    expect((await call(C1(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(403);
    expect((await call(A(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(200); expect(await row(id)).toMatchObject({ status: 'approved', approved_by: A() });
    expect((await call(M(), 'POST', `/carousels/${id}/status`, { to: 'nonsense' })).status).toBe(422);
    expect((await q<any>(`select count(*)::int as c from public.audit_events where business_id = $1 and action = 'Moved a carousel to approved' and target = 'Needs review'`, [w.businessId]))[0].c).toBe(1);
  });
  it('lets an admin approve their own, and removes only a retired carousel that no message carries', async () => {
    const id = await make(A(), 'Admin own'); await call(A(), 'POST', `/carousels/${id}/status`, { to: 'in_review' }); expect((await call(A(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(200);
    expect((await call(A(), 'DELETE', `/carousels/${id}`)).body.error.message).toMatch(/Retire the carousel first/);
    await call(A(), 'POST', `/carousels/${id}/status`, { to: 'retired' });
    const t = await waMessage(`Carries ${++n}`); await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, id]);
    expect((await call(A(), 'DELETE', `/carousels/${id}`)).body.error.message).toMatch(/still carries this carousel/);
    await admin.query(`update public.message_templates set carousel_id = null where id = $1`, [t]);
    expect((await call(C1(), 'DELETE', `/carousels/${id}`)).status).toBe(403); expect((await call(A(), 'DELETE', `/carousels/${id}`)).status).toBe(200);
    expect((await q<any>(`select count(*)::int as c from public.media_carousel_cards where carousel_id = $1`, [id]))[0].c).toBe(0);
  });
});

describe('putting a carousel on a message', () => {
  it('works for a WhatsApp message only, sends the message back to draft, and shows in the message list', async () => {
    const id = await make(M(), 'Carried'); const t = await waMessage(`Msg ${++n}`); const mail = await waMessage(`Mail ${++n}`, { channel: 'email' });
    expect((await call(C1(), 'PUT', `/templates/${t}/carousel`, { carouselId: id })).status).toBe(403);
    const e = await call(M(), 'PUT', `/templates/${mail}/carousel`, { carouselId: id }); expect(e.status).toBe(422); expect(e.body.error.message).toMatch(/Only a WhatsApp message/);
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: id })).status).toBe(200);
    expect((await q<any>(`select status, carousel_id, version from public.message_templates where id = $1`, [t]))[0]).toMatchObject({ status: 'draft', carousel_id: id });
    const list = (await call(C1(), 'GET', '/templates')).body.data; const item = list.items.find((i: any) => i.id === t);
    expect(item.carousel).toMatchObject({ id, name: 'Carried', status: 'draft', cards: 2 }); expect(list.carousels.map((c: any) => c.id)).toContain(id);
    expect((await call(M(), 'GET', '/carousels')).body.data.items.find((i: any) => i.id === id).usedBy).toBe(1);
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: null })).status).toBe(200); expect((await q<any>(`select carousel_id from public.message_templates where id = $1`, [t]))[0].carousel_id).toBeNull();
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: 'nope' })).status).toBe(422); expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: randomUUID() })).status).toBe(422);
    expect((await call(other.people.admin!.id, 'PUT', `/templates/${t}/carousel`, { carouselId: null })).status).toBe(403);
    await call(M(), 'POST', `/carousels/${id}/status`, { to: 'retired' }); expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: id })).body.error.message).toMatch(/retired carousel cannot be used/);
  });
  it('carries a video or a carousel, never both, whichever goes on first', async () => {
    const id = await make(M(), 'Exclusive'); const t = await waMessage(`Excl ${++n}`);
    const fd = new FormData(); fd.set('name', 'Clip'); const mp4 = Buffer.alloc(2048, 7); mp4.writeUInt32BE(24, 0); mp4.write('ftyp', 4, 'ascii'); fd.set('file', new File([new Uint8Array(mp4)], 'c.mp4', { type: 'video/mp4' }));
    const v = await app.request('/api/v1/videos', { method: 'POST', headers: { Authorization: `Bearer ${await token(M())}` }, body: fd }); const vid = (await v.json() as any).data.id;
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: id })).status).toBe(200);
    const a = await call(M(), 'PUT', `/templates/${t}/video`, { videoId: vid }); expect(a.status).toBe(422); expect(a.body.error.message).toMatch(/carries a carousel/);
    await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: null }); expect((await call(M(), 'PUT', `/templates/${t}/video`, { videoId: vid })).status).toBe(200);
    const b = await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: id }); expect(b.status).toBe(422); expect(b.body.error.message).toMatch(/carries a video/);
    await expect(admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, id])).rejects.toThrow(/one_attachment/);
  });
});

describe('Timeline WhatsApp steps with a carousel', () => {
  const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
  async function lead() {
    const nm = `Carousel Lead ${++n} Person`; const phone = `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
    await post(w.source, { name: nm, phone, course: 'CA', email: `c${n}@example.test`, language: 'English' });
    const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
    await admin.query(`update public.leads set is_sample = true, created_at = now() where id = $1`, [id]); return { id, phone };
  }
  async function tick() { for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the flow pass never got its turn'); }
  const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
  const firstStep = async () => (await q<any>(`select label from public.flow_timeline where business_id = $1 and stage = 'new_lead' and channel = 'whatsapp' order by day limit 1`, [w.businessId]))[0].label as string;
  const doneStep = async (leadId: string) => (await q<any>(`select day, status, note, simulated from public.lead_flow_steps where lead_id = $1 and channel = 'whatsapp' and status in ('done', 'skipped') order by plan_no, day limit 1`, [leadId]))[0];
  const reset = async () => { await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await admin.query(`delete from public.messages where business_id = $1`, [w.businessId]);
    await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]); await setBiz(`sending_enabled_at = null, flow_enabled_at = now() - interval '1 second', demo_speed = true`); };
  const run = async (l: { id: string }) => { await tick(); await due(l.id); await tick(); };

  it('skips the step while the carousel is not approved, notes the carousel when simulated, and leaves a plain message alone', async () => {
    await reset(); const label = await firstStep(); const id = await make(A(), 'Welcome carousel'); const t = await waMessage(label);
    const plain = await lead(); await run(plain); expect(await doneStep(plain.id)).toMatchObject({ status: 'done', simulated: true, note: 'Simulated: a WhatsApp message would go out now' });
    await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, id]);
    const draft = await lead(); await run(draft); expect(await doneStep(draft.id)).toMatchObject({ status: 'skipped', note: 'No approved carousel is ready for this step (the carousel "Welcome carousel" is not approved)' });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [draft.id]))[0].c).toBe(0);
    await approve(id);
    const ready = await lead(); await run(ready); expect(await doneStep(ready.id)).toMatchObject({ status: 'done', simulated: true, note: 'Simulated: a WhatsApp message with the carousel "Welcome carousel" (2 cards) would go out now' });
    await reset();
  });

  it('does not really send a carousel with a Meta template that was not linked for that carousel, even to a listed number (real carousel sending is in carousel-sending.test.ts)', async () => {
    await reset(); const label = await firstStep(); const id = await make(A(), 'Real carousel'); await approve(id); const t = await waMessage(label);
    await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, id]);
    await admin.query(`insert into public.whatsapp_template_links (template_id, business_id, provider_name, provider_status, template_version) select id, business_id, 'welcome_carousel_en', 'approved', version from public.message_templates where id = $1`, [t]);
    const mine = await lead(); expect((await call(A(), 'POST', '/sending/recipients', { value: mine.phone, label: 'Owner' })).status).toBeLessThan(300);
    await setBiz(`sending_enabled_at = now()`); await run(mine);
    expect(await doneStep(mine.id)).toMatchObject({ status: 'done', simulated: true,
      note: 'Simulated: a WhatsApp message with the carousel "Real carousel" (2 cards) would go out now (not real: no current approved Meta template is linked for this carousel)' });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [mine.id]))[0].c).toBe(0);
    // Without the carousel, the same setup really queues the message (so the gate above is the carousel rule, not a broken setup).
    await admin.query(`update public.message_templates set carousel_id = null where id = $1`, [t]);
    const plain = await lead(); expect((await call(A(), 'POST', '/sending/recipients', { value: plain.phone, label: 'Owner 2' })).status).toBeLessThan(300);
    await run(plain);
    await run(plain); expect((await q<any>(`select status from public.messages where lead_id = $1`, [plain.id]))[0]?.status).toBe('queued');
    await reset();
  });
});
