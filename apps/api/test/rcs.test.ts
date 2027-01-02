import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { imageLink } from '../src/carousels/token';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { usable } from '../src/templates/writer';
import { admin, api, app, makeWorld, post, q, token, type World } from './support/helpers';

// RCS, part 1: the library, the buttons, a picture, and the Timeline's RCS steps. All of it is simulated: made-up people and numbers, and nothing is sent anywhere.
let w: World; let n = 0; let original: any[] = [];
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const png = (width = 800, height = 800, size = 1200) => { const b = Buffer.alloc(Math.max(size, 33), 3); Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); return b; };
const pic = async () => {
  const fd = new FormData(); fd.set('name', `Rcs picture ${++n}`); fd.set('file', new File([new Uint8Array(png())], 'card.png', { type: 'image/png' }));
  const r = await app.request('/api/v1/images', { method: 'POST', headers: { Authorization: `Bearer ${await token(M())}` }, body: fd }); expect(r.status).toBe(201); return ((await r.json()) as any).data.id as string;
};
const BODY = 'Hello {first_name}, thank you for your interest in {course}.\nA counsellor will be in touch.';
const rcsBody = (over: Record<string, unknown> = {}) => ({ channel: 'rcs', stage: 'new_lead', name: `Rcs note ${++n}`, language: 'en', subject: null, parts: [BODY], ...over });
const write = async (over: Record<string, unknown> = {}) => { const r = await call(M(), 'POST', '/templates', rcsBody(over)); expect(r.status).toBe(201); return r.body.data.id as string; };
const approve = async (id: string) => { expect((await call(M(), 'POST', `/templates/${id}/status`, { to: 'in_review' })).status).toBe(200); expect((await call(A(), 'POST', `/templates/${id}/status`, { to: 'approved' })).status).toBe(200); };
const row = async (id: string) => (await q<any>(`select status, version, buttons, image_id, channel from public.message_templates where id = $1`, [id]))[0];
const item = async (id: string) => (await call(A(), 'GET', '/templates')).body.data.items.find((x: any) => x.id === id);
const audit = async (action: string) => (await q<any>(`select target from public.audit_events where business_id = $1 and action = $2 order by at desc limit 1`, [w.businessId, action]))[0];
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead() {
  const nm = `Rcs Person ${++n} Test`; const phone = digits();
  await post(w.source, { name: nm, phone, course: 'CA', email: `rcs${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true, created_at = now() where id = $1`, [id]); return { id, phone };
}
async function tick() { for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the flow pass never got its turn'); }
const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
const run = async (l: { id: string }) => { await tick(); await due(l.id); await tick(); };
const rcsStep = async (leadId: string) => (await q<any>(`select status, note, simulated from public.lead_flow_steps where lead_id = $1 and channel = 'rcs' order by plan_no, day limit 1`, [leadId]))[0];
const addRcsStep = async (label: string, day = 1) => {
  const tl = (await call(A(), 'GET', '/flow/timeline')).body.data.steps as any[];
  if (tl.some((s) => s.channel === 'rcs' && s.label === label && s.day === day)) return;
  const r = await call(A(), 'PUT', '/flow/timeline', { steps: [...tl, { stage: 'new_lead', day, channel: 'rcs', label }] }); expect(r.status).toBe(200);
};
const clean = async () => {
  await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await admin.query(`delete from public.messages where business_id = $1`, [w.businessId]);
  await setBiz(`sending_enabled_at = null, flow_enabled_at = now() - interval '1 second', demo_speed = true`);
};
const path = (u: string) => new URL(u).pathname;

beforeAll(async () => {
  process.env.MEDIA_LINK_SECRET = 'test-media-link-secret-test-media-link'; process.env.PUBLIC_API_URL = 'https://api.example.test'; resetEnvForTests();
  w = await makeWorld({ counsellors: 2 }); original = (await call(A(), 'GET', '/flow/timeline')).body.data.steps;
});
afterAll(async () => {
  await call(A(), 'PUT', '/flow/timeline', { steps: original });
  delete process.env.MEDIA_LINK_SECRET; delete process.env.PUBLIC_API_URL; resetEnvForTests();
  await clean(); await closePool(); await admin.end();
});

describe('RCS messages in the library', () => {
  it('are written like any message: one body (line breaks allowed), no subject, the same two words, and the same approval path', async () => {
    await clean(); const id = await write();
    expect((await item(id)).channel).toBe('rcs'); expect((await item(id)).buttons).toEqual([]); expect((await item(id)).status).toBe('draft');
    expect((await call(C1(), 'POST', '/templates', rcsBody())).status).toBe(403);
    await approve(id); expect((await row(id)).status).toBe('approved');
    // editing an approved RCS message sends it back to draft
    const v = (await row(id)).version; expect((await call(M(), 'PUT', `/templates/${id}`, { ...rcsBody({ name: (await item(id)).name }), parts: ['Hello {first_name}, a new line'], version: v })).status).toBe(200);
    expect((await row(id)).status).toBe('draft');
  });

  it('refuse what an RCS message cannot be: two parts, a subject, a long body, a made-up word, a http link', async () => {
    await clean();
    const bad = async (over: Record<string, unknown>) => { const r = await call(M(), 'POST', '/templates', rcsBody(over)); expect(r.status).toBe(422); return r.body.error.message as string; };
    expect(await bad({ parts: ['one', 'two'] })).toMatch(/one body/);
    expect(await bad({ subject: 'Hello' })).toMatch(/no subject/);
    expect(await bad({ parts: ['x'.repeat(1001)] })).toMatch(/at most 1000/);
    expect(await bad({ parts: ['Fee is {fee}'] })).toMatch(/not one of the words/);
    expect(await bad({ parts: ['see http://example.test'] })).toMatch(/https/);
    expect(await bad({ parts: ['   '] })).toMatch(/empty/);
    expect((await call(M(), 'POST', '/templates', rcsBody({ parts: ['x'.repeat(1000)] }))).status).toBe(201);
    // the database says the same when asked directly
    await expect(admin.query(`select public.save_message_template(null, null, 'rcs', 'new_lead', 'Db check', 'en', null, null, '["a","b"]'::jsonb)`)).rejects.toThrow();
  });

  it('cannot change channel while a picture or buttons are on the message', async () => {
    await clean(); const id = await write(); const img = await pic();
    expect((await call(M(), 'PUT', `/templates/${id}/image`, { imageId: img })).status).toBe(200);
    const v = (await row(id)).version;
    const r = await call(M(), 'PUT', `/templates/${id}`, { channel: 'whatsapp', stage: 'new_lead', name: (await item(id)).name, language: 'en', parts: ['Hello'], version: v });
    expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/Take the video, carousel, picture or buttons off/);
  });

  it('can be drafted by the AI helper as one body of the right size (the helper is only asked, never trusted)', () => {
    const req = { channel: 'rcs' as const, stage: 'new_lead' as const, name: 'Hello', language: 'en' as const, courseName: null, brief: 'say hello' };
    expect(usable(req, { subject: null, parts: ['Hello {first_name}', 'extra part'] })?.parts).toEqual(['Hello {first_name}']);
    expect(usable(req, { subject: null, parts: ['x'.repeat(1001)] })).toBeNull();
  });
});

describe('RCS buttons', () => {
  it('are set by managers and admins only, send the message back to draft, and are audited with a count only', async () => {
    await clean(); const id = await write(); await approve(id); const v = (await row(id)).version;
    expect((await call(C1(), 'PUT', `/templates/${id}/buttons`, { buttons: ['Yes'] })).status).toBe(403);
    expect((await app.request(`/api/v1/templates/${id}/buttons`, { method: 'PUT' })).status).toBe(401);
    const r = await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: [' Tell me more ', 'Call me'] }); expect(r.status).toBe(200);
    const after = await row(id); expect(after.status).toBe('draft'); expect(after.version).toBe(v + 1); expect(after.buttons).toEqual(['Tell me more', 'Call me']);
    expect((await item(id)).buttons).toEqual(['Tell me more', 'Call me']);
    expect((await audit('Changed the buttons of an RCS message')).target).toMatch(/2 button\(s\)/); expect((await audit('Changed the buttons of an RCS message')).target).not.toMatch(/Tell me more/);
    // the same buttons again change nothing
    expect((await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: ['Tell me more', 'call me'] })).status).toBe(200);
    expect((await row(id)).version).toBe(v + 1 + 1);   // "call me" is the same wording as "Call me" but a different button text: stored as typed
    const v2 = (await row(id)).version; expect((await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: ['Tell me more', 'call me'] })).status).toBe(200); expect((await row(id)).version).toBe(v2);
    // an empty list takes them all off
    expect((await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: [] })).status).toBe(200); expect((await row(id)).buttons).toEqual([]);
  });

  it('follow the rules: three at most, 25 characters, one line of plain words, no links, none twice, RCS only', async () => {
    await clean(); const id = await write();
    const bad = async (buttons: unknown) => { const r = await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons }); expect(r.status).toBe(422); return r.body.error.message as string; };
    expect(await bad(['a', 'b', 'c', 'd'])).toMatch(/at most 3/);
    expect(await bad(['x'.repeat(26)])).toMatch(/at most 25/);
    expect(await bad([''])).toMatch(/empty/);
    expect(await bad(['Hi {first_name}'])).toMatch(/curly brackets/);
    expect(await bad(['https://example.test'])).toMatch(/words only/);
    expect(await bad(['Yes', 'yes'])).toMatch(/say the same/);
    expect(await bad('Yes')).toMatch(/list of texts/);
    expect((await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: ['x'.repeat(25), 'Call me', 'Not now'] })).status).toBe(200);
    // a WhatsApp or email message has no buttons: the function says so and the table refuses them anyway
    const wa = (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, parts, is_sample) values ($1, 'whatsapp', 'new_lead', 'Wa x', 'en', '["hi"]'::jsonb, true) returning id`, [w.businessId]))[0]!.id;
    const r = await call(M(), 'PUT', `/templates/${wa}/buttons`, { buttons: ['Yes'] }); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/Only an RCS message/);
    await expect(admin.query(`update public.message_templates set buttons = '["Yes"]'::jsonb where id = $1`, [wa])).rejects.toThrow();
    expect((await call(M(), 'PUT', `/templates/${randomUUID()}/buttons`, { buttons: [] })).status).toBe(403);   // an unknown message is answered like any message that is not yours
    expect((await call(M(), 'PUT', `/templates/not-an-id/buttons`, { buttons: [] })).status).toBe(404);
  });
});

describe('a picture on an RCS message', () => {
  it('can be put on and taken off, cannot be deleted while there, and is never served to WhatsApp or anyone else', async () => {
    await clean(); const id = await write(); const img = await pic(); const v = (await row(id)).version;
    expect((await call(M(), 'PUT', `/templates/${id}/image`, { imageId: img })).status).toBe(200);
    const it1 = await item(id); expect(it1.picture.id).toBe(img); expect((await row(id)).version).toBe(v + 1);
    const del = await call(M(), 'DELETE', `/images/${img}`); expect(del.status).toBe(422); expect(del.body.error.message).toMatch(/A message still carries this picture/);
    // an approved RCS message does not make its picture public: only WhatsApp messages and approved carousels do
    await approve(id);
    const res = await app.request(path(imageLink(img)!)); expect(res.status).not.toBe(200);
    // a video and a carousel are WhatsApp only
    const wrong = await call(M(), 'PUT', `/templates/${id}/carousel`, { carouselId: randomUUID() }); expect(wrong.status).toBe(422);
    expect((await call(M(), 'PUT', `/templates/${id}/image`, { imageId: null })).status).toBe(200); expect((await item(id)).picture).toBeNull();
    expect((await call(M(), 'DELETE', `/images/${img}`)).status).toBe(200);
  });
});

describe('the Timeline and RCS', () => {
  it('lets only an admin add an RCS step, and says so plainly when the channel is wrong', async () => {
    const tl = (await call(A(), 'GET', '/flow/timeline')).body.data.steps as any[]; const step = { stage: 'new_lead', day: 2, channel: 'rcs', label: 'Who can add' };
    expect((await call(M(), 'PUT', '/flow/timeline', { steps: [...tl, step] })).status).toBe(403);
    const r = await call(A(), 'PUT', '/flow/timeline', { steps: [...tl, { ...step, channel: 'sms' }] }); expect(r.status).toBe(422); expect(r.body.error.message).toBe('Choose WhatsApp, AI call, email or RCS');
    expect((await call(A(), 'PUT', '/flow/timeline', { steps: [...tl, step] })).status).toBe(200);
    expect((await call(A(), 'GET', '/flow/timeline')).body.data.steps.some((s: any) => s.channel === 'rcs' && s.label === 'Who can add')).toBe(true);
    expect((await call(A(), 'PUT', '/flow/timeline', { steps: tl })).status).toBe(200);
    // the Messages list offers every RCS step of the Timeline as a card to write
    await addRcsStep('On the board'); const d = (await call(A(), 'GET', '/templates')).body.data;
    expect(d.plan.some((s: any) => s.channel === 'rcs' && s.label === 'On the board')).toBe(true); expect(d.steps.some((s: any) => s.channel === 'rcs' && s.label === 'On the board')).toBe(true);
    expect(d.coverage[0].missing.some((m: any) => m.channel === 'rcs' && m.label === 'On the board')).toBe(true);
    expect((await call(A(), 'PUT', '/flow/timeline', { steps: tl })).status).toBe(200);
  });

  it('skips an RCS step with a reason when no approved RCS message is written, and never writes anything to send', async () => {
    await clean(); await addRcsStep('Rcs hello'); const l = await lead(); await run(l);
    const s = await rcsStep(l.id); expect(s.status).toBe('skipped'); expect(s.note).toBe('No approved English RCS message is written for this step');
    // a draft or an in-review message is not enough
    await write({ name: 'Rcs hello' }); const l2 = await lead(); await run(l2); expect((await rcsStep(l2.id)).status).toBe('skipped');
  });

  it('writes an approved RCS step down as simulated, naming the picture and buttons, and sends nothing even with WhatsApp sending open', async () => {
    await clean(); await addRcsStep('Rcs hello'); const id = await write({ name: 'Rcs hello' }); const img = await pic();
    expect((await call(M(), 'PUT', `/templates/${id}/image`, { imageId: img })).status).toBe(200);
    expect((await call(M(), 'PUT', `/templates/${id}/buttons`, { buttons: ['Tell me more', 'Call me'] })).status).toBe(200);
    await approve(id);
    const name = (await q<any>(`select name from public.media_images where id = $1`, [img]))[0].name;
    // the gate of WhatsApp sending is fully open for this lead's number; RCS must still be simulated and must queue no message
    const l = await lead(); await admin.query(`insert into public.test_recipients (business_id, channel, value_norm, label) select $1, 'whatsapp', phone_e164, 'Owner' from public.leads where id = $2`, [w.businessId, l.id]);
    await setBiz(`sending_enabled_at = now()`); await run(l);
    const s = await rcsStep(l.id); expect(s.status).toBe('done'); expect(s.simulated).toBe(true);
    expect(s.note).toBe(`Simulated: an RCS message with the picture "${name}" and 2 buttons would go out now`);
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1 and direction = 'out' and template is not null`, [l.id]))[0].c).toBe(0);
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1 and status in ('queued', 'sending')`, [l.id]))[0].c).toBe(0);
    expect((await q<any>(`select title from public.timeline_events where lead_id = $1 and title like 'Simulated RCS%'`, [l.id]))[0].title).toBe('Simulated RCS, Rcs hello (Day 1)');
    // a plain message, one button, no picture
    const id2 = await write({ name: 'Rcs plain', language: 'en' }); await approve(id2); await addRcsStep('Rcs plain', 2);
    await call(M(), 'PUT', `/templates/${id2}/buttons`, { buttons: ['Yes'] }); await approve(id2);
    const l2 = await lead(); await run(l2);
    expect((await q<any>(`select note from public.lead_flow_steps where lead_id = $1 and channel = 'rcs' and label = 'Rcs plain'`, [l2.id]))[0].note).toBe('Simulated: an RCS message and 1 button would go out now');
  });

  it('follows the lead: a lead who asked not to be contacted, or was taken over by a person, gets no RCS step', async () => {
    await clean(); await addRcsStep('Rcs hello'); const id = await write({ name: 'Rcs hello' }); await approve(id);
    const out = await lead(); await tick(); await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [out.id]); await due(out.id); await tick();
    expect((await rcsStep(out.id)).status).toBe('cancelled'); expect((await rcsStep(out.id)).note).toMatch(/asked not to be contacted/);
    const taken = await lead(); await tick(); await admin.query(`update public.leads set taken_over_by = $2 where id = $1`, [taken.id, M()]); await due(taken.id); await tick();
    expect((await rcsStep(taken.id)).status).toBe('cancelled'); expect((await rcsStep(taken.id)).note).toMatch(/person took over/);
  });

  it('shows up in the Campaign plan like any other channel', async () => {
    await clean(); await addRcsStep('Rcs hello'); const id = await write({ name: 'Rcs hello' }); await approve(id); const l = await lead(); await run(l);
    const rows = (await call(A(), 'GET', '/flow/campaign-plan')).body.data.steps as any[];
    const r = rows.find((x) => x.channel === 'rcs' && x.label === 'Rcs hello'); expect(r).toBeTruthy(); expect(r.onTimeline).toBe(true);
    expect(JSON.stringify(r)).not.toMatch(/98\d{8}/);
  });
});
