import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { setWhatsAppForTests } from '../src/whatsapp';
import { GatedWhatsApp } from '../src/whatsapp';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import { LiveWhatsApp } from '../src/whatsapp/live';
import type { OutgoingText, SentText, WhatsAppProvider } from '../src/whatsapp/types';
import { checkVideoLink, videoLink } from '../src/videos/token';
import { admin, api, app, makeWorld, post, q, token, type World } from './support/helpers';

// Made-up videos (a few bytes that start like an MP4), made-up people, a FAKE WhatsApp provider and a fake network. Nothing here reaches Meta or sends anything.
let w: World, other: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const mp4 = (size = 2048) => { const b = Buffer.alloc(size, 7); b.writeUInt32BE(24, 0); b.write('ftyp', 4, 'ascii'); b.write('isom', 8, 'ascii'); return b; };
async function upload(uid: string, f: { name?: string; courseId?: string }, file: Buffer | null = mp4(), fileName = 'clip.mp4') {
  const fd = new FormData();
  if (f.name !== undefined) fd.set('name', f.name); if (f.courseId) fd.set('courseId', f.courseId);
  if (file) fd.set('file', new File([new Uint8Array(file)], fileName, { type: 'video/mp4' }));
  const r = await app.request('/api/v1/videos', { method: 'POST', headers: { Authorization: `Bearer ${await token(uid)}` }, body: fd });
  return { status: r.status, body: await r.json() as any };
}
const add = async (uid: string, name = `Video ${++n}`) => { const r = await upload(uid, { name }); expect(r.status).toBe(201); return r.body.data.id as string; };
const row = async (id: string) => (await q<any>(`select status, version, approved_by, updated_by, course_id, size_bytes, name from public.media_videos where id = $1`, [id]))[0];
const approve = async (id: string) => { await call(M(), 'POST', `/videos/${id}/status`, { to: 'in_review' }); expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'approved' })).status).toBe(200); };
const waMessage = async (name: string, o: { status?: string; stage?: string } = {}) =>
  (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, parts, status, is_sample, approved_at) values ($1, 'whatsapp', $2, $3, 'en', $4::jsonb, $5, true, now()) returning id`,
    [w.businessId, o.stage ?? 'new_lead', name, JSON.stringify(['Sample wording for {first_name} about {course}']), o.status ?? 'approved']))[0]!.id;

beforeAll(async () => {
  process.env.MEDIA_LINK_SECRET = 'test-media-link-secret-test-media-link'; process.env.PUBLIC_API_URL = 'https://api.example.test'; resetEnvForTests();
  w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 });
});
beforeEach(() => setWhatsAppForTests(undefined));
afterAll(async () => {
  setWhatsAppForTests(undefined); delete process.env.MEDIA_LINK_SECRET; delete process.env.PUBLIC_API_URL; resetEnvForTests();
  await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await closePool(); await admin.end();
});

describe('reading and adding videos', () => {
  it('needs a sign-in, starts empty, and shows only its own business', async () => {
    expect((await app.request('/api/v1/videos')).status).toBe(401);
    const r = await call(C1(), 'GET', '/videos'); expect(r.status).toBe(200); expect(r.body.data.items).toEqual([]); expect(r.body.data.canEdit).toBe(false);
    expect((await call(M(), 'GET', '/videos')).body.data.canEdit).toBe(true);
    const id = await add(M(), 'Mine only');
    expect((await call(other.people.admin!.id, 'GET', '/videos')).body.data.items).toEqual([]);
    expect((await call(C1(), 'GET', '/videos')).body.data.items.map((i: any) => i.id)).toContain(id);
    expect((await call(other.people.admin!.id, 'POST', `/videos/${id}/status`, { to: 'in_review' })).status).toBe(403);
    expect((await call(other.people.admin!.id, 'DELETE', `/videos/${id}`)).status).toBe(403);
  });
  it('lets managers and admins add a draft, and a counsellor not', async () => {
    expect((await upload(C1(), { name: 'Nope' })).status).toBe(403);
    expect((await app.request('/api/v1/videos', { method: 'POST' })).status).toBe(401);
    const id = await add(M(), 'Course intro'); expect(await row(id)).toMatchObject({ status: 'draft', version: 1, updated_by: M(), size_bytes: 2048 });
    const list = (await call(A(), 'GET', '/videos')).body.data; const v = list.items.find((i: any) => i.id === id);
    expect(v).toMatchObject({ name: 'Course intro', fileName: 'clip.mp4', sizeBytes: 2048, status: 'draft', isSample: false, usedBy: 0 });
    expect(JSON.stringify(list)).not.toMatch(/bytes|\\u0000/); expect(list.limits).toMatchObject({ maxFileBytes: 16777216, spaceBytes: 209715200 });
    expect((await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Added a video' and target like 'Course intro%'`, [w.businessId])).length).toBe(1);
  });
  it('says what is wrong before anything is kept', async () => {
    const bad = async (r: Promise<{ status: number; body: any }>, field: string, msg: RegExp) => { const x = await r; expect(x.status).toBe(422); if (field) expect(x.body.error.field).toBe(field); expect(x.body.error.message).toMatch(msg); };
    await bad(upload(A(), { name: 'No file' }, null), 'file', /Choose a video file/);
    const notMp4 = Buffer.from('hello, this is plain text and not a video at all'); await bad(upload(A(), { name: 'Text' }, notMp4, 'notes.txt'), '', /MP4/);
    await bad(upload(A(), { name: '' }), '', /name of 1 to 60/); await bad(upload(A(), { name: 'x'.repeat(61) }), '', /name of 1 to 60/);
    await bad(upload(A(), { name: 'Big' }, mp4(16 * 1024 * 1024 + 1)), 'file', /16 MB/);
    await bad(upload(A(), { name: 'Course', courseId: 'nope' }), 'courseId', /Choose a course/);
    await bad(upload(A(), { name: 'Course', courseId: randomUUID() }), '', /Choose a course/);
    await bad(upload(A(), { name: 'Other course', courseId: Object.values(other.courses)[0]! }), '', /Choose a course/);
    expect((await upload(A(), { name: 'Exactly 16 MB' }, mp4(16 * 1024 * 1024))).status).toBe(201);
  });
  it('refuses a video once the 200 MB space is full, and keeps only the file name, never a path', async () => {
    const fill = await makeWorld({ counsellors: 0 });
    for (let i = 0; i < 12; i++) await admin.query(`insert into public.media_videos (business_id, name, file_name, size_bytes, sha256) values ($1, $2, 'f.mp4', 16777216, $3)`, [fill.businessId, `Filler ${i}`, '0'.repeat(64)]);
    const r = await upload(fill.people.admin!.id, { name: 'One too many' }); expect(r.status).toBe(201);   // 13 x 16 MB = 208 MB is over 200 MB only from the 13th
    const r2 = await upload(fill.people.admin!.id, { name: 'Over' }, mp4(16 * 1024 * 1024)); expect(r2.status).toBe(422); expect(r2.body.error.message).toMatch(/video space \(200 MB\) is full/);
    const id = await add(A(), 'Path test'); await upload(A(), { name: 'Path name' }, mp4(), 'C:\\Users\\me\\secret folder\\intro.mp4');
    expect((await q<any>(`select file_name from public.media_videos where business_id = $1 and name = 'Path name'`, [w.businessId]))[0].file_name).toBe('intro.mp4'); expect(id).toBeTruthy();
  });
});

describe('approving a video', () => {
  it('goes draft, in review, approved, and someone else must approve what a manager added', async () => {
    const id = await add(M());
    expect((await call(M(), 'POST', `/videos/${id}/status`, { to: 'approved' })).status).toBe(422);
    expect((await call(M(), 'POST', `/videos/${id}/status`, { to: 'in_review' })).status).toBe(200);
    const own = await call(M(), 'POST', `/videos/${id}/status`, { to: 'approved' }); expect(own.status).toBe(403); expect(own.body.error.message).toMatch(/Someone else must approve/);
    expect((await call(C1(), 'POST', `/videos/${id}/status`, { to: 'approved' })).status).toBe(403);
    expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'approved' })).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'approved', approved_by: A() });
    expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'in_review' })).status).toBe(422);
    expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'retired' })).status).toBe(200);
    expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'draft' })).status).toBe(200);
    expect((await call(A(), 'POST', `/videos/${id}/status`, { to: 'nope' })).status).toBe(422);
  });
  it('an admin may approve their own; a rename sends an approved video back to draft', async () => {
    const id = await add(A()); await approve(id); expect((await row(id)).status).toBe('approved');
    const v = (await row(id)).version;
    expect((await call(M(), 'PUT', `/videos/${id}`, { name: 'Renamed', courseId: null, version: v + 5 })).status).toBe(409);
    expect((await call(C1(), 'PUT', `/videos/${id}`, { name: 'Renamed', courseId: null, version: v })).status).toBe(403);
    expect((await call(M(), 'PUT', `/videos/${id}`, { name: 'Renamed', courseId: Object.values(w.courses)[0], version: v })).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'draft', name: 'Renamed', version: v + 1, approved_by: null });
    expect((await call(M(), 'PUT', `/videos/${id}`, { name: '', courseId: null, version: v + 1 })).status).toBe(422);
  });
  it('can be removed only when retired and not on any message', async () => {
    const id = await add(A()); const t = await waMessage('Carry one', { status: 'draft' });
    expect((await call(A(), 'DELETE', `/videos/${id}`)).status).toBe(422);
    await call(A(), 'POST', `/videos/${id}/status`, { to: 'retired' });
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: id })).status).toBe(422);   // a retired video cannot be put on a message
    await call(A(), 'POST', `/videos/${id}/status`, { to: 'draft' }); expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: id })).status).toBe(200);
    await call(A(), 'POST', `/videos/${id}/status`, { to: 'retired' });
    const busy = await call(A(), 'DELETE', `/videos/${id}`); expect(busy.status).toBe(422); expect(busy.body.error.message).toMatch(/still carries/);
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: null })).status).toBe(200);
    expect((await call(C1(), 'DELETE', `/videos/${id}`)).status).toBe(403);
    expect((await call(A(), 'DELETE', `/videos/${id}`)).status).toBe(200);
    expect(await row(id)).toBeUndefined(); expect((await q<any>(`select 1 from public.media_video_files where video_id = $1`, [id])).length).toBe(0);
  });
});

describe('putting a video on a message', () => {
  it('sends the message back to draft, only for WhatsApp, only from this business, and shows on the message', async () => {
    const id = await add(A()); const t = await waMessage('Has video'); const email = (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, is_sample) values ($1, 'email', 'new_lead', 'Mail', 'en', 'Hi', '["Body"]'::jsonb, true) returning id`, [w.businessId]))[0]!.id;
    const foreign = await add(other.people.admin!.id, 'Foreign');
    expect((await call(C1(), 'PUT', `/templates/${t}/video`, { videoId: id })).status).toBe(403);
    expect((await call(A(), 'PUT', `/templates/${email}/video`, { videoId: id })).body.error.message).toMatch(/Only a WhatsApp message/);
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: foreign })).status).toBe(422);
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: 'nope' })).status).toBe(422);
    expect((await call(other.people.admin!.id, 'PUT', `/templates/${t}/video`, { videoId: foreign })).status).toBe(403);
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: id })).status).toBe(200);
    const m = (await q<any>(`select status, version, video_id from public.message_templates where id = $1`, [t]))[0]; expect(m).toMatchObject({ status: 'draft', version: 2, video_id: id });
    const list = (await call(A(), 'GET', '/templates')).body.data;
    expect(list.items.find((i: any) => i.id === t).video).toMatchObject({ id, status: 'draft' }); expect(list.videos.map((v: any) => v.id)).toContain(id);
    expect((await call(A(), 'GET', '/videos')).body.data.items.find((i: any) => i.id === id).usedBy).toBe(1);
    await q(`update public.message_templates set status = 'approved' where id = $1`, [t]);
    expect((await call(A(), 'PUT', `/templates/${t}/video`, { videoId: id })).status).toBe(200);   // the same video again changes nothing
    expect((await q<any>(`select status, version from public.message_templates where id = $1`, [t]))[0]).toMatchObject({ status: 'approved', version: 2 });
  });
});

describe('watching a video', () => {
  it('lets anyone signed in to this business watch it in any status, and nobody else', async () => {
    const id = await add(M());
    const r = await api(C1(), 'GET', `/videos/${id}/file`); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('video/mp4');
    expect(Buffer.from(await r.arrayBuffer()).equals(mp4())).toBe(true);
    expect((await api(other.people.admin!.id, 'GET', `/videos/${id}/file`)).status).toBe(404);
    expect((await app.request(`/api/v1/videos/${id}/file`)).status).toBe(401); expect((await api(A(), 'GET', `/videos/nope/file`)).status).toBe(404);
  });
  it('signed-in people can not read the bytes table, even by asking the database directly', async () => {
    const id = await add(A());
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role: 'authenticated' })]); await c.query('set local role authenticated');
      await expect(c.query('select bytes from public.media_video_files where video_id = $1', [id])).rejects.toThrow(/permission denied/);
    } finally { await c.query('rollback').catch(() => undefined); c.release(); }
    const s = await admin.connect();
    try { await s.query('begin'); await s.query('set local role service_role'); await expect(s.query('select bytes from public.media_video_files')).rejects.toThrow(/permission denied/); }
    finally { await s.query('rollback').catch(() => undefined); s.release(); }
  });
});

describe('the address WhatsApp fetches', () => {
  const path = (l: string) => new URL(l).pathname;
  it('serves an approved video at a signed address, and nothing else', async () => {
    const id = await add(A()); const link = videoLink(id)!; expect(link).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/media\/video\//);
    expect((await app.request(path(link))).status).toBe(404);   // still a draft
    await approve(id);
    const r = await app.request(path(link)); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('video/mp4'); expect(Number(r.headers.get('content-length'))).toBe(2048);
    expect(Buffer.from(await r.arrayBuffer()).equals(mp4())).toBe(true);
    const [vid, exp, sig] = path(link).split('/').slice(-3);
    expect((await app.request(`/api/v1/media/video/${vid}/${exp}/${sig!.slice(0, -2)}xx`)).status).toBe(404);
    expect((await app.request(`/api/v1/media/video/${vid}/${Number(exp) + 60}/${sig}`)).status).toBe(404);
    expect((await app.request(`/api/v1/media/video/${randomUUID()}/${exp}/${sig}`)).status).toBe(404);
    const old = videoLink(id, Date.now() - 2 * 3600 * 1000)!; expect((await app.request(path(old))).status).toBe(404);
    await call(A(), 'POST', `/videos/${id}/status`, { to: 'retired' }); expect((await app.request(path(link))).status).toBe(404);
  });
  it('is not offered without its two settings, and a link checks out only for its own video', () => {
    const id = randomUUID(); const good = videoLink(id)!; const [vid, exp, sig] = path(good).split('/').slice(-3);
    expect(checkVideoLink(vid!, exp!, sig!)).toBe(true); expect(checkVideoLink(randomUUID(), exp!, sig!)).toBe(false); expect(checkVideoLink(vid!, exp!, '')).toBe(false);
    const was = process.env.MEDIA_LINK_SECRET; delete process.env.MEDIA_LINK_SECRET; resetEnvForTests();
    expect(videoLink(id)).toBeNull(); expect(checkVideoLink(vid!, exp!, sig!)).toBe(false);
    process.env.MEDIA_LINK_SECRET = was; const url = process.env.PUBLIC_API_URL; delete process.env.PUBLIC_API_URL; resetEnvForTests(); expect(videoLink(id)).toBeNull();
    process.env.PUBLIC_API_URL = url; resetEnvForTests();
  });
});

describe('Timeline WhatsApp steps with a video', () => {
  const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
  const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
  async function lead() {
    const nm = `Video Lead ${++n} Person`; const phone = digits();
    await post(w.source, { name: nm, phone, course: 'CA', email: `v${n}@example.test`, language: 'English' });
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

  it('notes the video when simulated, skips the step while the video is not approved, and leaves a message without a video alone', async () => {
    await reset(); const label = await firstStep(); const vid = await add(A(), 'Welcome video'); const t = await waMessage(label);
    const plain = await lead(); await run(plain); expect(await doneStep(plain.id)).toMatchObject({ status: 'done', simulated: true, note: 'Simulated: a WhatsApp message would go out now' });
    await admin.query(`update public.message_templates set video_id = $2 where id = $1`, [t, vid]);
    const draft = await lead(); await run(draft); expect(await doneStep(draft.id)).toMatchObject({ status: 'skipped', note: 'No approved video is ready for this step (the video "Welcome video" is not approved)' });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [draft.id]))[0].c).toBe(0);
    await approve(vid);
    const ready = await lead(); await run(ready); expect(await doneStep(ready.id)).toMatchObject({ status: 'done', simulated: true, note: 'Simulated: a WhatsApp message with the video "Welcome video" would go out now' });
  });

  it('queues the video with a real message only for a listed number with a linked Meta template, and the worker attaches an address of the approved file', async () => {
    await reset(); const label = await firstStep(); const vid = await add(A(), 'Real video'); await approve(vid); const t = await waMessage(label);
    await admin.query(`update public.message_templates set video_id = $2 where id = $1`, [t, vid]);
    await admin.query(`insert into public.whatsapp_template_links (template_id, business_id, provider_name, provider_status, template_version) select id, business_id, 'welcome_video_en', 'approved', version from public.message_templates where id = $1`, [t]);
    const mine = await lead(); await admin.query(`insert into public.test_recipients (business_id, channel, value, label) select $1, 'phone', phone_e164, 'Owner' from public.leads where id = $2`, [w.businessId, mine.id]).catch(async () => {
      await call(A(), 'POST', '/sending/recipients', { value: mine.phone, label: 'Owner' }); });
    await setBiz(`sending_enabled_at = now()`);
    await run(mine);
    const m = (await q<any>(`select meta, status from public.messages where lead_id = $1`, [mine.id]))[0]; expect(m.status).toBe('queued'); expect(m.meta).toMatchObject({ wa_template: 'welcome_video_en', wa_video: vid });
    class Spy implements WhatsAppProvider { seen: OutgoingText[] = []; constructor(private readonly real: boolean) {} async sendText(x: OutgoingText): Promise<SentText> { this.seen.push(x); return { providerRef: (this.real ? 'wamid.' : 'mock-wa:') + x.idempotencyKey, simulated: !this.real }; } }
    // Retired between planning and sending: not sent, never without its video.
    await call(A(), 'POST', `/videos/${vid}/status`, { to: 'retired' });
    const a = new Spy(true), b = new Spy(false); expect(await dispatchMessages(new GatedWhatsApp(a, b))).toMatchObject({ sent: 0, failed: 1 });
    expect(a.seen.length + b.seen.length).toBe(0);
    expect((await q<any>(`select status, last_error from public.messages where lead_id = $1`, [mine.id]))[0].last_error).toMatch(/not approved any more/);
    await call(A(), 'POST', `/videos/${vid}/status`, { to: 'draft' }); await approve(vid);
    await admin.query(`update public.messages set next_try_at = now(), status = 'queued' where lead_id = $1`, [mine.id]);
    const live = new Spy(true), mock = new Spy(false); await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(live.seen).toHaveLength(1); expect(live.seen[0]!.video!.link).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/media\/video\/[0-9a-f-]{36}\/[0-9]+\/[A-Za-z0-9_-]+$/); expect(live.seen[0]!.template).toMatchObject({ name: 'welcome_video_en' });
    // Without the two settings the message waits and says why.
    await admin.query(`update public.messages set next_try_at = now(), status = 'queued', attempts = 0 where lead_id = $1`, [mine.id]);
    const was = process.env.MEDIA_LINK_SECRET; delete process.env.MEDIA_LINK_SECRET; resetEnvForTests();
    try { const s = new Spy(true); await dispatchMessages(new GatedWhatsApp(s, new Spy(false))); expect(s.seen).toHaveLength(0); expect((await q<any>(`select last_error from public.messages where lead_id = $1`, [mine.id]))[0].last_error).toMatch(/MEDIA_LINK_SECRET and PUBLIC_API_URL/); }
    finally { process.env.MEDIA_LINK_SECRET = was; resetEnvForTests(); }
    await reset();
  });
});

describe('the Meta connection with a video', () => {
  const okFetch = (calls: { url: string; init: any }[]) => (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.V' }] }) } as Response; }) as unknown as typeof fetch;
  it('puts the video in the template header, before the words, and refuses anything unsafe', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls));
    await real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true, template: { name: 'welcome_video_en', lang: 'en', params: ['Asha', 'CA'] }, video: { link: 'https://api.example.test/v.mp4' } });
    expect(JSON.parse(calls[0]!.init.body).template.components).toEqual([
      { type: 'header', parameters: [{ type: 'video', video: { link: 'https://api.example.test/v.mp4' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'CA' }] }]);
    await real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true, template: { name: 'v', lang: 'en', params: [] }, video: { link: 'https://api.example.test/v.mp4' } });
    expect(JSON.parse(calls[1]!.init.body).template.components).toEqual([{ type: 'header', parameters: [{ type: 'video', video: { link: 'https://api.example.test/v.mp4' } }] }]);
    await expect(real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x', allowed: true, video: { link: 'https://a.test/v.mp4' } })).rejects.toThrow(/template message/);
    await expect(real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true, template: { name: 'v', lang: 'en', params: [] }, video: { link: 'http://a.test/v.mp4' } })).rejects.toThrow(/https/);
    expect(calls).toHaveLength(2);
  });
});
