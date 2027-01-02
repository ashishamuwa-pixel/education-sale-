import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkImageLink, imageLink } from '../src/carousels/token';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { setWhatsAppForTests } from '../src/whatsapp';
import { GatedWhatsApp } from '../src/whatsapp';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import { LiveWhatsApp } from '../src/whatsapp/live';
import type { OutgoingText, SentText, WhatsAppProvider } from '../src/whatsapp/types';
import { videoLink } from '../src/videos/token';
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
const link = (t: string, name = 'our_courses_en', status = 'approved') => call(A(), 'PUT', `/sending/templates/${t}`, { name, status });
const overviewOf = async (t: string) => (await call(A(), 'GET', '/sending')).body.data.templates.find((x: any) => x.id === t);
class Spy implements WhatsAppProvider {
  seen: OutgoingText[] = []; constructor(private readonly real: boolean) {}
  async sendText(m: OutgoingText): Promise<SentText> { this.seen.push(m); return { providerRef: (this.real ? 'wamid.' : 'mock-wa:') + m.idempotencyKey, simulated: !this.real }; }
}
/** An approved message carrying an approved carousel, linked to a "Meta-approved" template, a listed test number, sending on: everything the gate wants. */
async function ready(name = 'Our courses') {
  await reset(); const label = await firstStep(); const k = await make(name); await approve(k.id); const t = await waMessage(label);
  await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, k.id]);
  expect((await link(t)).status).toBe(200);
  const mine = await lead(); expect((await call(A(), 'POST', '/sending/recipients', { value: mine.phone, label: 'Owner' })).status).toBeLessThan(300); await setBiz(`sending_enabled_at = now()`);
  return { label, k, t, mine };
}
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

describe('pictures for WhatsApp', () => {
  it('are served only through a genuine, unexpired address, and only while an approved carousel uses them', async () => {
    const k = await make('Picture links'); const [a] = k.ids as [string, string]; const lone = await pic();
    const url = imageLink(a)!; expect(url).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/media\/image\/[0-9a-f-]{36}\/[0-9]+\/[A-Za-z0-9_-]+$/);
    expect((await app.request(path(url))).status).toBe(404);   // the carousel is still a draft
    await approve(k.id);
    const r = await app.request(path(url)); expect(r.status).toBe(200); expect(r.headers.get('content-type')).toBe('image/png'); expect(r.headers.get('cache-control')).toMatch(/no-store/); expect((await r.arrayBuffer()).byteLength).toBe(1200);
    const [id, exp, sig] = path(url).split('/').slice(-3) as [string, string, string];
    expect((await app.request(`/api/v1/media/image/${id}/${exp}/${sig.slice(0, -2)}xx`)).status).toBe(404);   // altered signature
    expect((await app.request(`/api/v1/media/image/${lone}/${exp}/${sig}`)).status).toBe(404);              // another picture
    expect((await app.request(path(imageLink(lone)!))).status).toBe(404);                                     // a picture no approved carousel uses
    expect(checkImageLink(id, exp, sig)).toBe(true); expect(checkImageLink(id, exp, sig, Date.now() + 2 * 3600_000)).toBe(false);
    const asVideo = path(videoLink(a)!).split('/').slice(-2); expect((await app.request(`/api/v1/media/image/${a}/${asVideo[0]}/${asVideo[1]}`)).status).toBe(404);   // an address made for a video opens no picture
    await call(A(), 'POST', `/carousels/${k.id}/status`, { to: 'retired' }); expect((await app.request(path(url))).status).toBe(404);
  });
  it('have no address until the two settings exist', () => {
    const s = process.env.MEDIA_LINK_SECRET; delete process.env.MEDIA_LINK_SECRET; resetEnvForTests();
    try { expect(imageLink(randomUUID())).toBeNull(); } finally { process.env.MEDIA_LINK_SECRET = s; resetEnvForTests(); }
    expect(imageLink('not-an-id')).toBeNull();
  });
});

describe('linking the Meta template of a carousel message', () => {
  it('needs an approved carousel, records which version it was made for, and goes out of date when the carousel changes', async () => {
    await reset(); const label = await firstStep(); const draft = await make('Draft one'); const t0 = await waMessage(label);
    await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t0, draft.id]);
    const no = await link(t0); expect(no.status).toBe(422); expect(JSON.stringify(no.body)).toMatch(/Approve the carousel/);
    await approve(draft.id); await admin.query(`delete from public.message_templates where id = $1`, [t0]);
    const t = await waMessage(label); await admin.query(`update public.message_templates set carousel_id = $2 where id = $1`, [t, draft.id]);
    expect((await link(t)).status).toBe(200);
    const o = await overviewOf(t);
    expect(o).toMatchObject({ linkName: 'our_courses_en', linkStatus: 'approved', linkValid: true, intro: 'Sample wording for {first_name} about {course}' });
    expect(o.carousel).toMatchObject({ name: 'Draft one', status: 'approved', width: 800, height: 800, linkedVersion: o.carousel.version });
    expect(o.carousel.cards).toEqual([{ text: 'Card 1 sample wording', buttons: BUTTONS }, { text: 'Card 2 sample wording', buttons: BUTTONS }]);
    // Changing the carousel: back to draft, so the link is out of date; approving it again does not bring the link back.
    expect((await call(M(), 'PUT', `/carousels/${draft.id}`, { name: 'Draft one', cards: cardsOf(draft.ids).map((c) => ({ ...c, text: c.text + ' (changed)' })), version: o.carousel.version })).status).toBe(200);
    expect(await overviewOf(t)).toMatchObject({ linkValid: false }); await approve(draft.id);
    expect(await overviewOf(t)).toMatchObject({ linkValid: false }); expect((await link(t)).status).toBe(200); expect(await overviewOf(t)).toMatchObject({ linkValid: true });
    // Taking the carousel off the message changes the message, so the link is out of date here too.
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: null })).status).toBe(200); await admin.query(`update public.message_templates set status = 'approved' where id = $1`, [t]);
    expect(await overviewOf(t)).toMatchObject({ linkValid: false, carousel: null });
    await reset();
  });
});

describe('Timeline steps with a linked carousel', () => {
  it('queue a real message to a listed number, carrying the carousel and the version the template was linked for', async () => {
    const { k, mine } = await ready(); await run(mine);
    expect(await doneStep(mine.id)).toMatchObject({ status: 'done', simulated: false, note: 'Queued to send to a test number' });
    const m = (await q<any>(`select status, template, body, meta from public.messages where lead_id = $1`, [mine.id]))[0];
    const version = (await q<any>(`select version from public.media_carousels where id = $1`, [k.id]))[0].version;
    expect(m).toMatchObject({ status: 'queued', template: 'our_courses_en' }); expect(m.meta).toMatchObject({ wa_template: 'our_courses_en', wa_carousel: k.id, wa_carousel_version: version }); expect(m.meta.wa_video).toBeUndefined();
    await reset();
  });
  it('stay simulated, saying why, when the template no longer matches the carousel', async () => {
    const { k, t, mine } = await ready(); const v = (await q<any>(`select version from public.media_carousels where id = $1`, [k.id]))[0].version;
    await call(M(), 'PUT', `/carousels/${k.id}`, { name: 'Our courses', cards: cardsOf(k.ids).map((c) => ({ ...c, text: 'New words' })), version: v }); await approve(k.id);
    await run(mine); expect(await doneStep(mine.id)).toMatchObject({ status: 'done', simulated: true,
      note: 'Simulated: a WhatsApp message with the carousel "Our courses" (2 cards) would go out now (not real: no current approved Meta template is linked for this carousel)' });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [mine.id]))[0].c).toBe(0);
    // Linking the template again for the new version brings real sending back.
    expect((await link(t)).status).toBe(200); const again = await lead(); await call(A(), 'POST', '/sending/recipients', { value: again.phone, label: 'Owner 2' }); await run(again);
    expect((await q<any>(`select status from public.messages where lead_id = $1`, [again.id]))[0]?.status).toBe('queued');
    await reset();
  });
  it('stay simulated for a number that is not on the list, with sending off, and for a template Meta has not approved', async () => {
    const { t, mine } = await ready(); await setBiz(`sending_enabled_at = null`); await run(mine);
    expect(await doneStep(mine.id)).toMatchObject({ simulated: true, note: 'Simulated: a WhatsApp message with the carousel "Our courses" (2 cards) would go out now' });
    await setBiz(`sending_enabled_at = now()`); const stranger = await lead(); await run(stranger);
    expect(await doneStep(stranger.id)).toMatchObject({ simulated: true, note: 'Simulated: a WhatsApp message with the carousel "Our courses" (2 cards) would go out now' });
    expect((await link(t, 'our_courses_en', 'pending')).status).toBe(200); const pending = await lead(); await call(A(), 'POST', '/sending/recipients', { value: pending.phone, label: 'Owner 3' }); await run(pending);
    expect((await doneStep(pending.id)).simulated).toBe(true);
    for (const l of [mine, stranger, pending]) expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [l.id]))[0].c).toBe(0);
    await reset();
  });
});

describe('the worker with a carousel message', () => {
  const queuedOne = async () => { const s = await ready(); await run(s.mine); const id = (await q<any>(`select id from public.messages where lead_id = $1`, [s.mine.id]))[0].id as string; return { ...s, id }; };
  const again = (id: string) => admin.query(`update public.messages set next_try_at = now(), status = 'queued', attempts = 0, last_error = null where id = $1`, [id]);
  const lastError = async (id: string) => (await q<any>(`select last_error from public.messages where id = $1`, [id]))[0].last_error as string;

  it('sends the cards with signed picture addresses through the Meta template, and nothing when the number is not cleared', async () => {
    const s = await queuedOne(); const live = new Spy(true), mock = new Spy(false); await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(mock.seen).toHaveLength(0); expect(live.seen).toHaveLength(1); const sent = live.seen[0]!;
    expect(sent.template).toMatchObject({ name: 'our_courses_en', lang: 'en' }); expect(sent.template!.params).toHaveLength(2); expect(sent.video).toBeUndefined();
    expect(sent.carousel!.cards).toHaveLength(2);
    sent.carousel!.cards.forEach((c) => { expect(c.imageLink).toMatch(/^https:\/\/api\.example\.test\/api\/v1\/media\/image\/[0-9a-f-]{36}\/[0-9]+\/[A-Za-z0-9_-]+$/); expect(c.buttons).toEqual(BUTTONS); });
    expect(sent.carousel!.cards.map((c) => c.imageLink.split('/')[7])).toEqual(s.k.ids);
    expect((await q<any>(`select status, simulated from public.messages where id = $1`, [s.id]))[0]).toMatchObject({ status: 'sent', simulated: false });
    // Number taken off the list before the worker ran: the mock answers, the cards are never built.
    await again(s.id); await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
    const l2 = new Spy(true), m2 = new Spy(false); await dispatchMessages(new GatedWhatsApp(l2, m2)); expect(l2.seen).toHaveLength(0); expect(m2.seen).toHaveLength(1); expect(m2.seen[0]!.carousel).toBeUndefined();
    await reset();
  });
  it('does not send when the carousel was retired, or changed after the message was planned, or the address settings are missing', async () => {
    const s = await queuedOne(); const none = new Spy(true);
    await call(A(), 'POST', `/carousels/${s.k.id}/status`, { to: 'retired' }); expect(await dispatchMessages(new GatedWhatsApp(none, new Spy(false)))).toMatchObject({ sent: 0, failed: 1 });
    expect(await lastError(s.id)).toMatch(/not approved any more/);
    // Retired and brought back with no change is the same carousel (same version), so it may go. A real edit, even approved again, is not what the Meta template was made for.
    await call(A(), 'POST', `/carousels/${s.k.id}/status`, { to: 'draft' });
    const v = (await q<any>(`select version from public.media_carousels where id = $1`, [s.k.id]))[0].version;
    expect((await call(M(), 'PUT', `/carousels/${s.k.id}`, { name: 'Our courses', cards: cardsOf(s.k.ids).map((c) => ({ ...c, text: 'Edited words' })), version: v })).status).toBe(200);
    await approve(s.k.id); await again(s.id);
    await dispatchMessages(new GatedWhatsApp(none, new Spy(false))); expect(await lastError(s.id)).toMatch(/changed after this message was planned/);
    expect(none.seen).toHaveLength(0);
    await reset(); const s2 = await queuedOne(); const was = process.env.MEDIA_LINK_SECRET; delete process.env.MEDIA_LINK_SECRET; resetEnvForTests();
    try { await dispatchMessages(new GatedWhatsApp(none, new Spy(false))); expect(await lastError(s2.id)).toMatch(/MEDIA_LINK_SECRET and PUBLIC_API_URL/); }
    finally { process.env.MEDIA_LINK_SECRET = was; resetEnvForTests(); }
    expect(none.seen).toHaveLength(0); await reset();
  });
});

describe('what goes to Meta', () => {
  const okFetch = (calls: { url: string; init: any }[]) => (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: true, status: 200, json: async () => ({ messages: [{ id: 'wamid.C' }] }) } as Response; }) as unknown as typeof fetch;
  const base = { idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true as const };
  const cards = (n: number, buttons: string[] = BUTTONS) => Array.from({ length: n }, (_, i) => ({ imageLink: `https://api.example.test/p${i}.png`, buttons }));
  it('puts the words first, then each card with its picture and its quick-reply buttons', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls));
    const out = await real.sendText({ ...base, template: { name: 'our_courses_en', lang: 'en', params: ['Asha', 'CA'] }, carousel: { cards: cards(2) } });
    expect(out).toEqual({ providerRef: 'wamid.C', simulated: false });
    expect(JSON.parse(calls[0]!.init.body).template.components).toEqual([
      { type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'CA' }] },
      { type: 'carousel', cards: [0, 1].map((i) => ({ card_index: i, components: [
        { type: 'header', parameters: [{ type: 'image', image: { link: `https://api.example.test/p${i}.png` } }] },
        { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `c${i}b0` }] },
        { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: `c${i}b1` }] }] })) }]);
    await real.sendText({ ...base, template: { name: 'x', lang: 'en', params: [] }, carousel: { cards: cards(3, []) } });
    expect(JSON.parse(calls[1]!.init.body).template.components).toEqual([{ type: 'carousel', cards: [0, 1, 2].map((i) => ({ card_index: i, components: [{ type: 'header', parameters: [{ type: 'image', image: { link: `https://api.example.test/p${i}.png` } }] }] })) }]);
  });
  it('refuses a carousel that breaks the rules, and anything not cleared', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls)); const t = { name: 'x', lang: 'en', params: [] };
    await expect(real.sendText({ ...base, body: 'x', carousel: { cards: cards(2) } })).rejects.toThrow(/template message/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: cards(2) }, video: { link: 'https://a.test/v.mp4' } })).rejects.toThrow(/video or a carousel/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: cards(1) } })).rejects.toThrow(/2 to 10 cards/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: cards(11) } })).rejects.toThrow(/2 to 10 cards/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: [...cards(1), ...cards(1, ['Only one'])] } })).rejects.toThrow(/same number of buttons/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: cards(2, ['a', 'b', 'c']) } })).rejects.toThrow(/at most 2/);
    await expect(real.sendText({ ...base, template: t, carousel: { cards: [{ imageLink: 'http://a.test/p.png', buttons: [] }, ...cards(1, [])] } })).rejects.toThrow(/https/);
    await expect(real.sendText({ ...base, allowed: undefined as any, template: t, carousel: { cards: cards(2) } })).rejects.toThrow(/not cleared/);
    expect(calls).toHaveLength(0);
  });
});

describe('"Send a test carousel"', () => {
  const recipientId = async () => (await call(A(), 'GET', '/sending')).body.data.recipients[0].id as string;
  const test = (uid: string, t: string, rid: string) => call(uid, 'POST', `/sending/templates/${t}/test`, { recipientId: rid });
  it('belongs to admins, does nothing in mock mode, and needs sending on and a current link', async () => {
    const s = await ready(); const rid = await recipientId();
    for (const who of [M(), C1()]) expect((await test(who, s.t, rid)).status).toBe(403);
    expect((await app.request(`/api/v1/sending/templates/${s.t}/test`, { method: 'POST' })).status).toBe(401);
    const mock = await test(A(), s.t, rid); expect(mock.status).toBe(200); expect(mock.body.data).toMatchObject({ sent: false, simulated: true });
    expect((await q<any>(`select count(*)::int as c from public.audit_events where business_id = $1 and action = 'Sent a WhatsApp test carousel'`, [w.businessId]))[0].c).toBe(0);
    const spy = new Spy(true); setWhatsAppForTests(spy);
    await setBiz(`sending_enabled_at = null`); const off = await test(A(), s.t, rid); expect(off.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(off.body)).toMatch(/Switch sending on first/);
    await setBiz(`sending_enabled_at = now()`);
    expect((await test(A(), randomUUID(), rid)).status).toBeGreaterThanOrEqual(400); expect((await test(A(), s.t, randomUUID())).status).toBeGreaterThanOrEqual(400);
    await admin.query(`update public.whatsapp_template_links set provider_status = 'pending' where template_id = $1`, [s.t]);
    const pending = await test(A(), s.t, rid); expect(pending.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(pending.body)).toMatch(/Link the Meta template/);
    expect(spy.seen).toHaveLength(0); await reset();
  });
  it('sends one carousel to the listed number, audits the label only, and counts against the daily cap', async () => {
    const s = await ready(); const rid = await recipientId(); const spy = new Spy(true); setWhatsAppForTests(spy);
    const r = await test(A(), s.t, rid); expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ sent: true, simulated: false });
    expect(spy.seen).toHaveLength(1); const sent = spy.seen[0]!; expect(sent.allowed).toBe(true); expect(sent.to).toBe(`+91${s.mine.phone}`);
    expect(sent.template).toMatchObject({ name: 'our_courses_en', lang: 'en', params: ['Test', 'your course'] }); expect(sent.carousel!.cards).toHaveLength(2);
    const audit = await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Sent a WhatsApp test carousel'`, [w.businessId]);
    expect(audit).toEqual([{ target: 'Owner, Our courses' }]); expect(JSON.stringify(audit)).not.toMatch(/\d{8}/);
    await setBiz(`sending_daily_cap = 1`); const over = await test(A(), s.t, rid); expect(over.status).toBeGreaterThanOrEqual(400); expect(JSON.stringify(over.body)).toMatch(/cap/i); expect(spy.seen).toHaveLength(1);
    await reset();
  });
  it('reports a picture-address problem plainly and does not send', async () => {
    const s = await ready(); const rid = await recipientId(); const spy = new Spy(true); setWhatsAppForTests(spy);
    const was = process.env.PUBLIC_API_URL; delete process.env.PUBLIC_API_URL; resetEnvForTests();
    try { const r = await test(A(), s.t, rid); expect(r.status).toBe(502); expect(JSON.stringify(r.body)).toMatch(/MEDIA_LINK_SECRET and PUBLIC_API_URL/); }
    finally { process.env.PUBLIC_API_URL = was; resetEnvForTests(); }
    expect(spy.seen).toHaveLength(0); await reset();
  });
});
