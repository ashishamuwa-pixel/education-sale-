import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkEmailImageLink, emailImageLink, imageLink } from '../src/carousels/token';
import { closePool } from '../src/db';
import { composeLeadEmail } from '../src/email/compose';
import { dispatchEmails } from '../src/email/dispatcher';
import { GatedEmail, setEmailForTests } from '../src/email';
import type { EmailProvider, OutgoingEmail, SentEmail } from '../src/email/types';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { setWhatsAppForTests } from '../src/whatsapp';
import { admin, api, app, makeWorld, post, q, token, type World } from './support/helpers';

// Made-up pictures (a few bytes that start like a PNG), made-up people and addresses on example.test, a FAKE email provider and a fake network.
// Nothing here reaches Resend or sends an email, a message or a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const png = (width = 800, height = 800, size = 1200) => { const b = Buffer.alloc(Math.max(size, 33), 3); Buffer.from('89504e470d0a1a0a', 'hex').copy(b, 0); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20); return b; };
const pic = async (name = `Email picture ${++n}`) => {
  const fd = new FormData(); fd.set('name', name); fd.set('file', new File([new Uint8Array(png())], 'card.png', { type: 'image/png' }));
  const r = await app.request('/api/v1/images', { method: 'POST', headers: { Authorization: `Bearer ${await token(M())}` }, body: fd }); expect(r.status).toBe(201); return ((await r.json()) as any).data.id as string;
};
const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const address = () => `pic${++n}.${randomUUID().slice(0, 6)}@example.test`;
async function lead(email = address()) {
  const nm = `Picture Mail ${++n} Person`;
  await post(w.source, { name: nm, phone: digits(), course: 'CA', email, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true where id = $1`, [id]);
  return { id, email };
}
const listEmail = (value: string, label = 'Test inbox') => call(A(), 'POST', '/sending/email/recipients', { value, label });
const emailOn = () => call(A(), 'PUT', '/sending/email/enabled', { on: true });
const rows = (id: string) => q<any>(`select id, status, simulated, last_error, attempts, image_id, subject from public.lead_emails where lead_id = $1 order by created_at, id`, [id]);
const steps = (id: string) => q<any>(`select day, status, simulated, note from public.lead_flow_steps where lead_id = $1 and channel = 'email' order by plan_no, day`, [id]);
class Spy implements EmailProvider {
  seen: OutgoingEmail[] = []; constructor(private readonly real: boolean) {}
  async send(m: OutgoingEmail): Promise<SentEmail> { this.seen.push(m); return { providerRef: (this.real ? 're_' : 'mock-email:') + m.idempotencyKey, simulated: !this.real }; }
}
const reset = async () => {
  await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.lead_emails where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.message_templates where business_id = $1 and channel = 'email'`, [w.businessId]);
  await setBiz(`sending_enabled_at = null, email_sending_enabled_at = null, email_daily_cap = 20, flow_enabled_at = null, demo_speed = false`);
};
async function tick() { for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the flow pass never got its turn'); }
const flowOn = () => setBiz(`flow_enabled_at = now() - interval '1 second', demo_speed = true`);
const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
async function mail(o: { image?: string | null; status?: string } = {}) {
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample, approved_at, image_id)
    values ($1, 'email', 'new_lead', 'Email', 'en', 'Hello {first_name}', $2::jsonb, $3, true, now(), $4) returning id`,
    [w.businessId, JSON.stringify(['Sample wording about {course} for {first_name}']), o.status ?? 'approved', o.image ?? null]))[0]!.id;
}
async function emailed(email = address()) { const l = await lead(email); await tick(); await due(l.id); await tick(); return l; }
const item = async (id: string) => (await call(M(), 'GET', '/templates')).body.data.items.find((x: any) => x.id === id);
const picName = async (id: string) => (await q<{ name: string }>(`select name from public.media_images where id = $1`, [id]))[0]!.name;
const path = (u: string) => new URL(u).pathname;
const envWith = (o: Record<string, string | undefined>) => { const was: Record<string, string | undefined> = {}; for (const [k, v] of Object.entries(o)) { was[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); return () => { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); }; };

// The limiter allows a few calls a minute; only Date.now moves (sign-in tokens and the database keep real time).
const realNow = Date.now.bind(Date); let skew = 0;
beforeAll(async () => {
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
  process.env.MEDIA_LINK_SECRET = 'test-media-link-secret-test-media-link'; process.env.PUBLIC_API_URL = 'https://api.example.test'; resetEnvForTests();
  w = await makeWorld({ counsellors: 2 });
});
beforeEach(async () => { skew += 61_000; setEmailForTests(undefined); setWhatsAppForTests(undefined); await reset(); });
afterAll(async () => {
  vi.restoreAllMocks(); setEmailForTests(undefined); setWhatsAppForTests(undefined); delete process.env.MEDIA_LINK_SECRET; delete process.env.PUBLIC_API_URL; resetEnvForTests();
  await reset(); await closePool(); await admin.end();
});

describe('a picture on an email message', () => {
  it('goes to draft, is audited, is for managers and admins, and shows on the message list', async () => {
    const t = await mail(); const img = await pic(); const v = (await item(t)).version;
    expect((await call(C1(), 'PUT', `/templates/${t}/image`, { imageId: img })).status).toBe(403);
    const r = await call(M(), 'PUT', `/templates/${t}/image`, { imageId: img }); expect(r.status).toBe(200);
    const it1 = await item(t); expect(it1.status).toBe('draft'); expect(it1.version).toBe(v + 1); expect(it1.picture).toMatchObject({ id: img }); expect(it1.channel).toBe('email');
    const line = (await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Put a picture on a message' order by at desc limit 1`, [w.businessId]))[0]; expect(line.target).toContain('Email picture');
    expect((await call(M(), 'PUT', `/templates/${t}/image`, { imageId: null })).status).toBe(200); expect((await item(t)).picture).toBeNull();
  });
  it('carries only a picture: never a video or a carousel; and the picture cannot be deleted while a message carries it', async () => {
    const img = await pic(); const t = await mail({ image: img });
    expect((await call(M(), 'PUT', `/templates/${t}/video`, { videoId: randomUUID() })).status).toBe(422);
    expect((await call(M(), 'PUT', `/templates/${t}/carousel`, { carouselId: randomUUID() })).status).toBe(422);
    const del = await call(M(), 'DELETE', `/images/${img}`); expect(del.status).toBe(422); expect(del.body.error.message).toMatch(/A message still carries this picture/);
    const chg = await call(M(), 'PUT', `/templates/${t}`, { channel: 'whatsapp', stage: 'new_lead', name: 'Email', language: 'en', courseId: null, subject: null, parts: ['Hello there'], version: (await item(t)).version });
    expect(chg.status).toBe(422); expect(chg.body.error.message).toMatch(/Take the video, carousel, picture or buttons off/);
  });
});

describe('the Timeline and an email with a picture', () => {
  it('writes the picture on the email and names it in the simulated note', async () => {
    const img = await pic('Spring offer'); await mail({ image: img }); await flowOn();
    const a = await emailed(); const ra = await rows(a.id);
    expect(ra.length).toBe(2); expect(ra.every((x) => x.status === 'simulated' && x.simulated && x.image_id === img)).toBe(true);
    expect((await steps(a.id)).every((s) => s.simulated && s.note === 'Simulated: this email would go out now, with the picture "Spring offer" and an unsubscribe link')).toBe(true);
  });
  it('keeps the note as it was for an email with no picture', async () => {
    await mail(); await flowOn(); const a = await emailed();
    expect((await rows(a.id)).every((x) => x.image_id === null)).toBe(true);
    expect((await steps(a.id)).every((s) => s.note === 'Simulated: this email would go out now, with an unsubscribe link')).toBe(true);
  });
});

describe('a real email with a picture (fake provider)', () => {
  async function queued() {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn();
    const img = await pic('Our campus'); const t = await mail({ image: img }); const l = await emailed(mine); return { l, img, t, mine };
  }
  it('puts the picture above the words, with its name as the alternative text, and the footer and unsubscribe link still last', async () => {
    const { l, img, mine } = await queued(); const live = new Spy(true);
    expect(await dispatchEmails(new GatedEmail(live, new Spy(false)))).toMatchObject({ sent: 2, failed: 0 });
    const m = live.seen[0]!; expect(m.to).toBe(mine);
    const src = /<img src="([^"]+)" alt="Our campus"/.exec(m.html)?.[1]; expect(src).toBeTruthy();
    expect(src!.startsWith(`https://api.example.test/api/v1/media/email-image/${img}/`)).toBe(true);
    const at = (s: string) => m.html.indexOf(s);
    expect(at('<img')).toBeGreaterThan(-1); expect(at('<img')).toBeLessThan(at('Sample wording about CA')); expect(at('Sample wording about CA')).toBeLessThan(at('Example Classes')); expect(at('Example Classes')).toBeLessThan(at('>Unsubscribe</a>'));
    expect(m.text).toContain('Example Classes'); expect(m.text).toMatch(/Unsubscribe: http\S+/); expect(m.text).not.toContain('api.example.test');   // the words-only part never carries the picture address
    expect((await rows(l.id)).every((x) => x.status === 'sent' && x.image_id === img)).toBe(true);
  });
  it('is served to a mail app only by a genuine address, only for an approved email message, and never by a WhatsApp address', async () => {
    const { img, t } = await queued();
    const good = emailImageLink(img)!; const ok = await app.request(path(good)); expect(ok.status).toBe(200); expect(ok.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await ok.arrayBuffer()).length).toBe(1200);
    const [, exp, sig] = path(good).split('/').slice(-3) as [string, string, string];
    expect((await app.request(`/api/v1/media/email-image/${img}/${exp}/${sig.slice(0, -2)}xx`)).status).toBe(404);   // wrong signature
    expect((await app.request(`/api/v1/media/email-image/${randomUUID()}/${exp}/${sig}`)).status).toBe(404);          // another picture
    const wa = path(imageLink(img)!).split('/').slice(-2);                                                             // a WhatsApp address (one hour) of the same picture
    expect((await app.request(`/api/v1/media/email-image/${img}/${wa[0]}/${wa[1]}`)).status).toBe(404);
    expect((await app.request(path(imageLink(img)!))).status).toBe(404);                                               // and it does not open on the WhatsApp route either
    await admin.query(`update public.message_templates set status = 'draft' where id = $1`, [t]);                       // the message is no longer approved
    expect((await app.request(path(good))).status).toBe(404);
  });
  it('lives 90 days and not a day more, and only while both settings exist', () => {
    const img = randomUUID(); const now = Date.now(); const l = emailImageLink(img, now)!; const [, exp, sig] = path(l).split('/').slice(-3) as [string, string, string];
    expect(checkEmailImageLink(img, exp, sig, now + 89 * 86_400_000)).toBe(true); expect(checkEmailImageLink(img, exp, sig, now + 91 * 86_400_000)).toBe(false);
    const undo = envWith({ MEDIA_LINK_SECRET: undefined });
    try { expect(emailImageLink(img)).toBeNull(); expect(checkEmailImageLink(img, exp, sig)).toBe(false); } finally { undo(); }
    const undo2 = envWith({ PUBLIC_API_URL: undefined }); try { expect(emailImageLink(img)).toBeNull(); } finally { undo2(); }
  });
  it('is refused, and kept waiting with its reason, when a setting is missing: the words never go out without their picture', async () => {
    const { l } = await queued(); const live = new Spy(true);
    const undo = envWith({ PUBLIC_API_URL: undefined });
    try { expect(await dispatchEmails(new GatedEmail(live, new Spy(false)))).toMatchObject({ sent: 0, failed: 2 }); } finally { undo(); }
    expect(live.seen).toHaveLength(0);
    const r = await rows(l.id); expect(r.every((x) => x.status === 'queued' && x.attempts === 1 && /MEDIA_LINK_SECRET and PUBLIC_API_URL/.test(x.last_error))).toBe(true);
  });
  it('is refused when the picture was taken off, or the message changed, after the email was planned', async () => {
    const { l, t } = await queued(); const live = new Spy(true);
    await admin.query(`update public.message_templates set status = 'draft' where id = $1`, [t]);
    expect(await dispatchEmails(new GatedEmail(live, new Spy(false)))).toMatchObject({ sent: 0, failed: 2 });
    expect(live.seen).toHaveLength(0);
    expect((await rows(l.id)).every((x) => /not approved any more/.test(x.last_error))).toBe(true);
  });
  it('sends an email without a picture exactly as before', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await mail(); await emailed(mine);
    const live = new Spy(true); expect(await dispatchEmails(new GatedEmail(live, new Spy(false)))).toMatchObject({ sent: 2, failed: 0 });
    expect(live.seen.every((m) => !m.html.includes('<img'))).toBe(true);
  });
});

describe('building the email', () => {
  it('escapes the address and the alternative text', () => {
    const c = composeLeadEmail({ leadId: randomUUID(), subject: 'S', body: 'Words', image: { link: 'https://api.example.test/x?a=1&b="2"', alt: 'A "big" <b>offer</b>' } });
    expect(c.html).toContain('src="https://api.example.test/x?a=1&amp;b=&quot;2&quot;"'); expect(c.html).toContain('alt="A &quot;big&quot; &lt;b&gt;offer&lt;/b&gt;"');
    expect(c.html).not.toContain('<b>offer'); expect(c.text).not.toContain('api.example.test');
  });
  it('adds no picture when there is none', () => {
    expect(composeLeadEmail({ leadId: randomUUID(), subject: 'S', body: 'Words' }).html).not.toContain('<img');
    expect(composeLeadEmail({ leadId: randomUUID(), subject: 'S', body: 'Words', image: null }).html).not.toContain('<img');
  });
});

describe('the database', () => {
  it('keeps the new functions for the service role, and the claim for the service role only', async () => {
    const t = await q<any>(`select has_function_privilege('anon','public.email_image_public_file(uuid)','execute') a, has_function_privilege('authenticated','public.email_image_public_file(uuid)','execute') u,
      has_function_privilege('service_role','public.email_image_public_file(uuid)','execute') s, has_function_privilege('authenticated','public.email_image_send_info(uuid)','execute') u2,
      has_function_privilege('service_role','public.email_image_send_info(uuid)','execute') s2, has_function_privilege('authenticated','public.claim_emails(int)','execute') u3, has_function_privilege('service_role','public.claim_emails(int)','execute') s3`);
    expect(t[0]).toEqual({ a: false, u: false, s: true, u2: false, s2: true, u3: false, s3: true });
  });
  it('still refuses a second attachment on a message that carries a picture', async () => {
    const img = await pic(); const t = await mail({ image: img });
    await expect(admin.query(`update public.message_templates set video_id = gen_random_uuid() where id = $1`, [t])).rejects.toThrow(/message_templates_one_attachment/);
    expect(await picName(img)).toBeTruthy();
  });
});
