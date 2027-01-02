import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { imageLink } from '../src/carousels/token';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { setWhatsAppForTests } from '../src/whatsapp';
import { GatedWhatsApp } from '../src/whatsapp';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import { LiveWhatsApp } from '../src/whatsapp/live';
import type { OutgoingText, SentText, WhatsAppProvider } from '../src/whatsapp/types';
import { admin, api, app, makeWorld, post, q, token, type World } from './support/helpers';

// Made-up pictures (a few bytes that start like a PNG), made-up people and numbers, a FAKE WhatsApp provider and a fake network. Nothing here reaches Meta or sends anything.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const png = (width = 800, height = 800, size = 1200) => { const b = Buffer.alloc(Math.max(size, 33), 3); Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); return b; };
const pic = async () => {
  const fd = new FormData(); fd.set('name', `Send picture ${++n}`); fd.set('file', new File([new Uint8Array(png())], 'card.png', { type: 'image/png' }));
  const r = await app.request('/api/v1/images', { method: 'POST', headers: { Authorization: `Bearer ${await token(M())}` }, body: fd }); expect(r.status).toBe(201); return ((await r.json()) as any).data.id as string;
};
const BUTTONS = ['Tell me more', 'Call me'];
const cardsOf = (ids: string[], buttons = BUTTONS) => ids.map((imageId, i) => ({ imageId, text: `Card ${i + 1} sample wording`, buttons }));
const make = async (name: string, ids?: string[]) => { const use = ids ?? [await pic(), await pic()]; const r = await call(M(), 'POST', '/carousels', { name, cards: cardsOf(use) }); expect(r.status).toBe(201); return { id: r.body.data.id as string, ids: use }; };
const approve = async (id: string) => { await call(M(), 'POST', `/carousels/${id}/status`, { to: 'in_review' }); expect((await call(A(), 'POST', `/carousels/${id}/status`, { to: 'approved' })).status).toBe(200); };
const waMessage = async (name: string) =>
  (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, parts, status, is_sample, approved_at) values ($1, 'whatsapp', 'new_lead', $2, 'en', $3::jsonb, 'approved', true, now()) returning id`,
    [w.businessId, name, JSON.stringify(['Sample wording for {first_name} about {course}'])]))[0]!.id;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead() {
  const nm = `Carousel Send ${++n} Person`; const phone = digits();
  await post(w.source, { name: nm, phone, course: 'CA', email: `cs${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true, created_at = now() where id = $1`, [id]); return { id, phone };
}
async function tick() { for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the flow pass never got its turn'); }
const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
const run = async (l: { id: string }) => { await tick(); await due(l.id); await tick(); };
const firstStep = async () => (await q<any>(`select label from public.flow_timeline where business_id = $1 and stage = 'new_lead' and channel = 'whatsapp' order by day limit 1`, [w.businessId]))[0].label as string;
const doneStep = async (leadId: string) => (await q<any>(`select day, status, note, simulated from public.lead_flow_steps where lead_id = $1 and channel = 'whatsapp' and status in ('done', 'skipped') order by plan_no, day limit 1`, [leadId]))[0];
const reset = async () => {
  await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await admin.query(`delete from public.messages where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]); await setBiz(`sending_enabled_at = null, sending_daily_cap = 20, flow_enabled_at = now() - interval '1 second', demo_speed = true`);
};
const link = (t: string, name = 'our_picture_en', status = 'approved') => call(A(), 'PUT', `/sending/templates/${t}`, { name, status });
const overviewOf = async (t: string) => (await call(A(), 'GET', '/sending')).body.data.templates.find((x: any) => x.id === t);
class Spy implements WhatsAppProvider {
  seen: OutgoingText[] = []; constructor(private readonly real: boolean) {}
  async sendText(m: OutgoingText): Promise<SentText> { this.seen.push(m); return { providerRef: (this.real ? 'wamid.' : 'mock-wa:') + m.idempotencyKey, simulated: !this.real }; }
}
/** An approved message carrying one picture, linked to a "Meta-approved" template, a listed test number, sending on: everything the gate wants. */
async function ready(name = 'Our picture') {
  await reset(); const label = await firstStep(); const img = await pic(); const t = await waMessage(label);
  expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(200);
  await approveMessage(t);
  expect((await link(t, 'our_picture_en')).status).toBe(200);
  const mine = await lead(); expect((await call(A(), 'POST', '/sending/recipients', { value: mine.phone, label: 'Owner' })).status).toBeLessThan(300); await setBiz(`sending_enabled_at = now()`);
  return { label, img, t, mine, name };
}
const approveMessage = (t: string) => admin.query(`update public.message_templates set status = 'approved', approved_at = now() where id = $1`, [t]);
const path = (u: string) => new URL(u).pathname;

beforeAll(async () => {
  process.env.MEDIA_LINK_SECRET = 'test-media-link-secret-test-media-link'; process.env.PUBLIC_API_URL = 'https://api.example.test'; resetEnvForTests();
  w = await makeWorld({ counsellors: 2 });
});
beforeEach(() => setWhatsAppForTests(undefined));
afterAll(async () => {
  setWhatsAppForTests(undefined); delete process.env.MEDIA_LINK_SECRET; delete process.env.PUBLIC_API_URL; resetEnvForTests();
  await reset(); await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await closePool(); await admin.end();
});


describe('putting a picture on a message', () => {
  it('goes to draft, is audited, is for managers and admins, and shows on the message list', async () => {
    await reset(); const label = await firstStep(); const img = await pic(); const t = await waMessage(label); await approveMessage(t);
    expect((await call(C1(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(403);
    expect((await app.request(`/api/v1/templates/${t}/image`, { method: 'PUT' })).status).toBe(401);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: 'not-an-id' })).status).toBe(422);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: randomUUID() })).status).toBeGreaterThanOrEqual(400);
    const before = (await q<any>(`select version from public.message_templates where id = $1`, [t]))[0].version;
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(200);
    expect((await q<any>(`select status, version, image_id, approved_at from public.message_templates where id = $1`, [t]))[0]).toMatchObject({ status: 'draft', version: before + 1, image_id: img, approved_at: null });
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(200);   // same picture again changes nothing
    expect((await q<any>(`select version from public.message_templates where id = $1`, [t]))[0].version).toBe(before + 1);
    const list = (await call(M(), 'GET', '/templates')).body.data;
    expect(list.items.find((x: any) => x.id === t).picture).toMatchObject({ id: img, width: 800, height: 800 }); expect(list.pictures.map((p: any) => p.id)).toContain(img);
    expect((await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Put a picture on a message'`, [w.businessId])).length).toBeGreaterThan(0);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: null })).status).toBe(200);
    expect((await q<any>(`select image_id from public.message_templates where id = $1`, [t]))[0].image_id).toBeNull();
    const email = (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample) values ($1, 'email', 'new_lead', 'E', 'en', 's', '["x"]'::jsonb, 'draft', true) returning id`, [w.businessId]))[0]!.id;
    // an email message may carry a picture too (email pictures, migration 1300); see email-pictures.test.ts
    expect((await call(M(), 'PUT', `/templates/${email}/image`, { imageId: img })).status).toBe(200);
    await reset();
  });
  it('carries a video, a carousel or a picture, only one, whichever is added second', async () => {
    await reset(); const img = await pic(); const t = await waMessage('Only one');
    const car = await make('Exclusive carousel'); await approve(car.id);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(200);
    const carTry = await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: car.id }); expect(carTry.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(carTry.body)).toMatch(/only one/);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: null })).status).toBe(200);
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: car.id })).status).toBe(200);
    const picTry = await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img }); expect(picTry.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(picTry.body)).toMatch(/only one/);
    await expect(admin.query(`update public.message_templates set image_id = $2 where id = $1`, [t, img])).rejects.toThrow(/one_attachment/);   // the database refuses it too
    await reset();
  });
  it('keeps a picture that a message carries from being deleted', async () => {
    await reset(); const img = await pic(); const t = await waMessage('Keep me');
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(200);
    const no = await call(M(), 'DELETE', `/images/${img}`); expect(no.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(no.body)).toMatch(/message still carries/);
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: null })).status).toBe(200);
    expect((await call(M(), 'DELETE', `/images/${img}`)).status).toBe(200);
    await reset();
  });
});

describe('pictures for WhatsApp, served to Meta', () => {
  it('are served only while an approved message (or carousel) uses the picture', async () => {
    await reset(); const img = await pic(); const t = await waMessage('Served'); const url = path(imageLink(img)!);
    expect((await app.request(url)).status).toBe(404);   // on no message
    await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img }); expect((await app.request(url)).status).toBe(404);   // the message is a draft
    await approveMessage(t); const r = await app.request(url); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/png');
    await admin.query(`update public.message_templates set status = 'retired' where id = $1`, [t]); expect((await app.request(url)).status).toBe(404);
    await reset();
  });
});

describe('Timeline steps with a picture', () => {
  it('queue a real message to a listed number, carrying the picture', async () => {
    const { img, mine } = await ready(); await run(mine);
    expect(await doneStep(mine.id)).toMatchObject({ status: 'done', simulated: false, note: 'Queued to send to a test number' });
    const m = (await q<any>(`select status, template, meta from public.messages where lead_id = $1`, [mine.id]))[0];
    expect(m).toMatchObject({ status: 'queued', template: 'our_picture_en' }); expect(m.meta).toMatchObject({ wa_template: 'our_picture_en', wa_image: img }); expect(m.meta.wa_video).toBeUndefined(); expect(m.meta.wa_carousel).toBeUndefined();
    await reset();
  });
  it('stay simulated, saying which picture, with sending off, an unlisted number or a template Meta has not approved', async () => {
    const { t, mine } = await ready(); await setBiz(`sending_enabled_at = null`); await run(mine);
    const note = (await doneStep(mine.id)).note as string; expect(note).toMatch(/^Simulated: a WhatsApp message with the picture "Send picture \d+" would go out now$/);
    await setBiz(`sending_enabled_at = now()`); const stranger = await lead(); await run(stranger); expect((await doneStep(stranger.id)).simulated).toBe(true);
    expect((await link(t, 'our_picture_en', 'pending')).status).toBe(200); const pending = await lead(); await call(A(), 'POST', '/sending/recipients', { value: pending.phone, label: 'Owner 3' }); await run(pending);
    expect((await doneStep(pending.id)).simulated).toBe(true);
    for (const l of [mine, stranger, pending]) expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [l.id]))[0].c).toBe(0);
    await reset();
  });
  it('go simulated again when the picture is changed, until the message is approved and linked again', async () => {
    const { t, mine } = await ready(); const other = await pic();
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: other })).status).toBe(200);   // back to draft: no approved message, plain simulation
    await run(mine); expect((await doneStep(mine.id)).simulated).toBe(true);
    await approveMessage(t); const second = await lead(); await call(A(), 'POST', '/sending/recipients', { value: second.phone, label: 'Owner 2' }); await run(second);
    expect((await doneStep(second.id)).simulated).toBe(true);   // approved again but the Meta link is for the older version
    expect((await link(t)).status).toBe(200); const third = await lead(); await call(A(), 'POST', '/sending/recipients', { value: third.phone, label: 'Owner 4' }); await run(third);
    expect((await q<any>(`select meta from public.messages where lead_id = $1`, [third.id]))[0].meta.wa_image).toBe(other);
    await reset();
  });
});

describe('the worker with a picture message', () => {
  const queuedOne = async () => { const s = await ready(); await run(s.mine); const id = (await q<any>(`select id from public.messages where lead_id = $1`, [s.mine.id]))[0].id as string; return { ...s, id }; };
  const lastError = async (id: string) => (await q<any>(`select last_error from public.messages where id = $1`, [id]))[0].last_error as string;
  it('sends the picture as a signed address through the Meta template, and nothing when the number is not cleared', async () => {
    const s = await queuedOne(); const live = new Spy(true), mock = new Spy(false); await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(mock.seen).toHaveLength(0); expect(live.seen).toHaveLength(1); const sent = live.seen[0]!;
    expect(sent.template).toMatchObject({ name: 'our_picture_en', lang: 'en' }); expect(sent.carousel).toBeUndefined(); expect(sent.video).toBeUndefined();
    expect(sent.image!.link).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/media\/image\/[0-9a-f-]{36}\/[0-9]+\/[A-Za-z0-9_-]+$/); expect(sent.image!.link.split('/')[7]).toBe(s.img);
    expect((await app.request(path(sent.image!.link))).status).toBe(200);   // and Meta can fetch it
    await admin.query(`update public.messages set next_try_at = now(), status = 'queued', attempts = 0 where id = $1`, [s.id]); await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
    const l2 = new Spy(true), m2 = new Spy(false); await dispatchMessages(new GatedWhatsApp(l2, m2)); expect(l2.seen).toHaveLength(0); expect(m2.seen[0]!.image).toBeUndefined();
    await reset();
  });
  it('does not send when the message was retired after it was planned, or the address settings are missing', async () => {
    const s = await queuedOne(); const none = new Spy(true);
    await admin.query(`update public.message_templates set status = 'retired' where id = $1`, [s.t]);
    expect(await dispatchMessages(new GatedWhatsApp(none, new Spy(false)))).toMatchObject({ sent: 0, failed: 1 }); expect(await lastError(s.id)).toMatch(/not approved any more/);
    await reset(); const s2 = await queuedOne(); const was = process.env.PUBLIC_API_URL; delete process.env.PUBLIC_API_URL; resetEnvForTests();
    try { await dispatchMessages(new GatedWhatsApp(none, new Spy(false))); expect(await lastError(s2.id)).toMatch(/MEDIA_LINK_SECRET and PUBLIC_API_URL/); }
    finally { process.env.PUBLIC_API_URL = was; resetEnvForTests(); }
    expect(none.seen).toHaveLength(0); await reset();
  });
});

describe('what goes to Meta', () => {
  const okFetch = (calls: { url: string; init: any }[]) => (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.P' }] }) } as Response; }) as unknown as typeof fetch;
  const base = { idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true as const };
  it('puts the picture as the header, then the words', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls));
    expect(await real.sendText({ ...base, template: { name: 'our_picture_en', lang: 'en', params: ['Asha', 'CA'] }, image: { link: 'https://api.example.test/p.png' } })).toEqual({ providerRef: 'wamid.P', simulated: false });
    expect(JSON.parse(calls[0]!.init.body).template.components).toEqual([
      { type: 'header', parameters: [{ type: 'image', image: { link: 'https://api.example.test/p.png' } }] },
      { type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'CA' }] }]);
  });
  it('refuses a picture outside a template, with an http address, with a video or a carousel, or when not cleared', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls)); const t = { name: 'x', lang: 'en', params: [] }; const image = { link: 'https://a.test/p.png' };
    await expect(real.sendText({ ...base, body: 'x', image })).rejects.toThrow(/template message/);
    await expect(real.sendText({ ...base, template: t, image: { link: 'http://a.test/p.png' } })).rejects.toThrow(/https/);
    await expect(real.sendText({ ...base, template: t, image, video: { link: 'https://a.test/v.mp4' } })).rejects.toThrow(/only one/);
    await expect(real.sendText({ ...base, template: t, image, carousel: { cards: [{ imageLink: 'https://a.test/1.png', buttons: [] }, { imageLink: 'https://a.test/2.png', buttons: [] }] } })).rejects.toThrow(/only one/);
    await expect(real.sendText({ ...base, allowed: undefined as any, template: t, image })).rejects.toThrow(/not cleared/);
    expect(calls).toHaveLength(0);
  });
});

describe('the Sending screen and "Send a test message" for a picture', () => {
  const recipientId = async () => (await call(A(), 'GET', '/sending')).body.data.recipients[0].id as string;
  const test = (uid: string, t: string, rid: string) => call(uid, 'POST', `/sending/templates/${t}/test`, { recipientId: rid });
  it('shows the picture on its message and goes out of date when the message changes', async () => {
    const s = await ready(); const o = (await call(A(), 'GET', '/sending')).body.data.templates.find((x: any) => x.id === s.t);
    expect(o).toMatchObject({ linkValid: true, carousel: null, intro: 'Sample wording for {first_name} about {course}' }); expect(o.picture).toMatchObject({ id: s.img, width: 800, height: 800 });
    await admin.query(`update public.message_templates set version = version + 1 where id = $1`, [s.t]);
    expect((await call(A(), 'GET', '/sending')).body.data.templates.find((x: any) => x.id === s.t)).toMatchObject({ linkValid: false }); await reset();
  });
  it('belongs to admins, does nothing in mock mode, needs sending on and a current link, and refuses a plain message', async () => {
    const s = await ready(); const rid = await recipientId();
    for (const who of [M(), C1()]) expect((await test(who, s.t, rid)).status).toBe(403);
    const mock = await test(A(), s.t, rid); expect(mock.status).toBe(200); expect(mock.body.data).toMatchObject({ sent: false, simulated: true });
    const spy = new Spy(true); setWhatsAppForTests(spy);
    await setBiz(`sending_enabled_at = null`); const off = await test(A(), s.t, rid); expect(off.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(off.body)).toMatch(/Switch sending on first/);
    await setBiz(`sending_enabled_at = now()`); await admin.query(`update public.whatsapp_template_links set provider_status = 'pending' where template_id = $1`, [s.t]);
    const pending = await test(A(), s.t, rid); expect(pending.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(pending.body)).toMatch(/Link the Meta template/);
    const plain = await waMessage('Plain'); const none = await test(A(), plain, rid); expect(none.status).toBe(422); expect(JSON.stringify(none.body)).toMatch(/no picture or carousel/);
    expect((await test(A(), randomUUID(), rid)).status).toBe(404); expect(spy.seen).toHaveLength(0); await reset();
  });
  it('sends one test picture to the listed number, audits the label only, and counts against the daily cap', async () => {
    const s = await ready(); const rid = await recipientId(); const spy = new Spy(true); setWhatsAppForTests(spy);
    const r = await test(A(), s.t, rid); expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ sent: true, simulated: false });
    expect(spy.seen).toHaveLength(1); const sent = spy.seen[0]!; expect(sent.allowed).toBe(true); expect(sent.to).toBe(`+91${s.mine.phone}`);
    expect(sent.template).toMatchObject({ name: 'our_picture_en', params: ['Test', 'your course'] }); expect(sent.image!.link).toContain('/api/v1/media/image/');
    const audit = await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Sent a WhatsApp test picture'`, [w.businessId]); expect(audit).toHaveLength(1); expect(audit[0].target).toMatch(/^Owner, Send picture \d+$/);
    await setBiz(`sending_daily_cap = 1`); const over = await test(A(), s.t, rid); expect(over.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(over.body)).toMatch(/cap/i); expect(spy.seen).toHaveLength(1);
    await reset();
  });
});
