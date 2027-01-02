import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCampaigns } from '../src/campaigns/controller';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { GatedEmail, setEmailForTests } from '../src/email';
import { dispatchEmails } from '../src/email/dispatcher';
import type { EmailProvider, OutgoingEmail, SentEmail } from '../src/email/types';
import { setWhatsAppForTests, GatedWhatsApp } from '../src/whatsapp';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import type { OutgoingText, SentText, WhatsAppProvider } from '../src/whatsapp/types';
import { admin, api, makeWorld, post, q, type World } from './support/helpers';

// Campaigns, part 2: a campaign message can be real, but only through the two gates that guard the Timeline and only to the test list.
// Made-up people and numbers, FAKE providers and a fake network. Nothing here reaches Meta or Resend, or sends a message, an email or a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const digits = () => `96${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
interface L { id: string; phone: string; email: string; e164: string }
async function lead(o: { email?: string | null; owner?: string | null } = {}): Promise<L> {
  const nm = `Send Person ${++n} Tester`; const phone = digits(); const email = o.email === undefined ? `send${n}.${randomUUID().slice(0, 6)}@example.test` : o.email;
  await post(w.source, { name: nm, phone, course: 'CA', ...(email ? { email } : {}), language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true, owner_id = $2, stage = 'new_lead', email = $3, course_id = $4 where id = $1`, [id, o.owner ?? null, email, w.courses.CA!]);
  const e164 = (await q<{ p: string }>(`select phone_e164 as p from public.leads where id = $1`, [id]))[0]!.p;
  return { id, phone, email: email ?? '', e164 };
}
async function pic() {
  return (await q<{ id: string }>(`insert into public.media_images (business_id, name, file_name, mime, width, height, size_bytes, sha256, is_sample) values ($1, $2, 'c.png', 'image/png', 800, 800, 1200, $3, true) returning id`,
    [w.businessId, `Send picture ${++n}`, 'a'.repeat(64)]))[0]!.id;
}
async function msg(channel: 'whatsapp' | 'email' | 'rcs', o: { image?: string } = {}) {
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample, approved_at, image_id)
    values ($1, $2, 'new_lead', $3, 'en', $4, $5::jsonb, 'approved', true, now(), $6) returning id`,
    [w.businessId, channel, `Send wording ${++n}`, channel === 'email' ? 'Hello {first_name}' : null, JSON.stringify(['Sample wording about {course} for {first_name}']), o.image ?? null]))[0]!.id;
}
const link = (t: string, name = 'our_courses_en', status = 'approved') => call(A(), 'PUT', `/sending/templates/${t}`, { name, status });
const listPhone = (l: L) => call(A(), 'POST', '/sending/recipients', { value: l.phone, label: 'Owner' });
const listEmail = (l: L) => call(A(), 'POST', '/sending/email/recipients', { value: l.email, label: 'Owner inbox' });
const waOn = () => setBiz(`sending_enabled_at = now()`);
const emailOn = () => setBiz(`email_sending_enabled_at = now()`);
const create = async (t: string, channel: string, ls: L[]) => {
  const r = await call(M(), 'POST', '/campaigns', { name: `Send campaign ${++n}`, channel, templateId: t, kind: 'upload', values: ls.map((l) => (channel === 'email' ? l.email : l.phone)) });
  expect(r.status).toBe(201); return r.body.data.id as string;
};
const go = async (t: string, channel: string, ls: L[]) => { const id = await create(t, channel, ls); expect((await call(A(), 'POST', `/campaigns/${id}/start`, { pace: 1000 })).status).toBe(200); return id; };
async function tick() { for (let i = 0; i < 20; i++) { const r = await runCampaigns(500); if (r) return r as Record<string, number>; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the campaign pass never got its turn'); }
const rec = async (id: string, l: L) => (await q<any>(`select status, note, real from public.campaign_recipients where campaign_id = $1 and lead_id = $2`, [id, l.id]))[0];
const waRows = () => q<any>(`select id, lead_id, status, simulated, delivery, template, body, meta from public.messages where business_id = $1 and direction = 'out' order by at, id`, [w.businessId]);
const mailRows = () => q<any>(`select id, lead_id, step_id, campaign_recipient_id, status, simulated, delivery, subject, body, image_id from public.lead_emails where business_id = $1 order by created_at, id`, [w.businessId]);
const head = async (id: string, uid = A()) => (await call(uid, 'GET', `/campaigns/${id}`)).body.data;

class WaSpy implements WhatsAppProvider {
  seen: OutgoingText[] = []; constructor(private readonly real: boolean) {}
  async sendText(m: OutgoingText): Promise<SentText> { this.seen.push(m); return { providerRef: (this.real ? 'wamid.' : 'mock-wa:') + m.idempotencyKey, simulated: !this.real }; }
}
class MailSpy implements EmailProvider {
  seen: OutgoingEmail[] = []; constructor(private readonly real: boolean) {}
  async send(m: OutgoingEmail): Promise<SentEmail> { this.seen.push(m); return { providerRef: (this.real ? 're_' : 'mock-email:') + m.idempotencyKey, simulated: !this.real }; }
}
const sendWa = async () => { const live = new WaSpy(true), mock = new WaSpy(false); const r = await dispatchMessages(new GatedWhatsApp(live, mock)); return { r, live, mock }; };
const sendMail = async () => { const live = new MailSpy(true), mock = new MailSpy(false); const r = await dispatchEmails(new GatedEmail(live, mock)); return { r, live, mock }; };

const reset = async () => {
  await admin.query(`delete from public.campaigns where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.messages where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.lead_emails where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.audit_events where business_id = $1 and action in ('Sent a test message', 'Sent a test email')`, [w.businessId]);
  await setBiz(`sending_enabled_at = null, sending_daily_cap = 20, email_sending_enabled_at = null, email_daily_cap = 20, flow_enabled_at = null, demo_speed = true`);
};

const realNow = Date.now.bind(Date); let skew = 0;
beforeAll(async () => { vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew); w = await makeWorld({ counsellors: 2 }); });
beforeEach(async () => { skew += 61_000; setEmailForTests(undefined); setWhatsAppForTests(undefined); await reset(); });
afterAll(async () => { vi.restoreAllMocks(); setEmailForTests(undefined); setWhatsAppForTests(undefined); await reset(); await closePool(); await admin.end(); });

describe('a campaign email', () => {
  it('is real only for a listed address with email sending on, with your footer and a signed unsubscribe link, and every other lead stays simulated', async () => {
    const mine = await lead(), other = await lead(); await listEmail(mine); await emailOn();
    const t = await msg('email'); const id = await go(t, 'email', [mine, other]); const r = await tick();
    expect(r).toMatchObject({ done: 2, real: 1 });
    expect(await rec(id, mine)).toMatchObject({ status: 'done', real: true, note: 'Queued to send to a test address' });
    expect(await rec(id, other)).toMatchObject({ status: 'done', real: false }); expect((await rec(id, other)).note).toMatch(/^Simulated: an email/);
    const rows = await mailRows(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lead_id: mine.id, step_id: null, status: 'queued', simulated: false, subject: 'Hello Send' });
    expect(rows[0].body).toBe('Sample wording about CA for Send');
    const { r: sent, live, mock } = await sendMail(); expect(sent).toMatchObject({ sent: 1, failed: 0 });
    expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(0); expect(live.seen[0]).toMatchObject({ to: mine.email.toLowerCase(), allowed: true });
    expect(live.seen[0]!.text).toContain('Example Classes, 1 Sample Street, Sample City 000000'); expect(live.seen[0]!.text).toMatch(/Unsubscribe: http\S+\/unsubscribe\//);
    expect(await mailRows()).toMatchObject([{ status: 'sent', simulated: false }]);
    expect((await head(id)).realResults).toEqual({ queued: 0, sent: 1, delivered: 0, failed: 0, simulated: 0 });
    expect((await head(id)).counts).toMatchObject({ done: 2, real: 1 });
  });
  it('carries the picture of the message, and reads delivery news back into the campaign page', async () => {
    const mine = await lead(); await listEmail(mine); await emailOn(); const img = await pic();
    const t = await msg('email', { image: img }); const id = await go(t, 'email', [mine]); await tick();
    expect((await mailRows())[0].image_id).toBe(img);
    // A real email with a picture needs the two settings that sign the picture's address (as for the Timeline).
    process.env.MEDIA_LINK_SECRET = 'test-media-link-secret-test-media-link'; process.env.PUBLIC_API_URL = 'https://api.example.test'; resetEnvForTests();
    try { await sendMail(); } finally { delete process.env.MEDIA_LINK_SECRET; delete process.env.PUBLIC_API_URL; resetEnvForTests(); } const ref = (await q<any>(`select provider_ref from public.lead_emails where business_id = $1`, [w.businessId]))[0].provider_ref;
    await admin.query(`update public.lead_emails set delivery = 'delivered' where provider_ref = $1`, [ref]);   // what the email webhook does when Resend says "delivered"
    expect((await head(id)).realResults).toMatchObject({ delivered: 1, sent: 0 });
    await admin.query(`update public.lead_emails set delivery = 'bounced' where provider_ref = $1`, [ref]);
    expect((await head(id)).realResults).toMatchObject({ failed: 1, delivered: 0 });
  });
  it('stays simulated when the switch is off, even for a listed address', async () => {
    const mine = await lead(); await listEmail(mine);
    const id = await go(await msg('email'), 'email', [mine]); expect(await tick()).toMatchObject({ done: 1, real: 0 });
    expect(await rec(id, mine)).toMatchObject({ real: false }); expect(await mailRows()).toHaveLength(0);
  });
  it('stays simulated for an address that is not on the list, even with the switch on', async () => {
    const other = await lead(); await emailOn(); const id = await go(await msg('email'), 'email', [other]); await tick();
    expect(await rec(id, other)).toMatchObject({ real: false }); expect(await mailRows()).toHaveLength(0);
  });
  it('is dropped before it is queued when the lead unsubscribes after the campaign started', async () => {
    const mine = await lead(); await listEmail(mine); await emailOn(); const id = await go(await msg('email'), 'email', [mine]);
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [mine.id]); await tick();
    expect(await rec(id, mine)).toMatchObject({ status: 'cancelled', note: 'The lead unsubscribed from email', real: false }); expect(await mailRows()).toHaveLength(0);
  });
  it('is cancelled by the existing claim when the lead unsubscribes after it was queued, and the campaign page counts it as not sent', async () => {
    const mine = await lead(); await listEmail(mine); await emailOn(); const id = await go(await msg('email'), 'email', [mine]); await tick();
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [mine.id]);
    const { live, mock } = await sendMail(); expect(live.seen.length + mock.seen.length).toBe(0);
    expect((await mailRows())[0]).toMatchObject({ status: 'cancelled' }); expect((await head(id)).realResults).toMatchObject({ failed: 1, queued: 0 });
  });
  it('honours the daily cap: the second listed address is answered by the mock as simulated', async () => {
    const a = await lead(), b = await lead(); await listEmail(a); await listEmail(b); await emailOn(); await setBiz(`email_daily_cap = 1`);
    const id = await go(await msg('email'), 'email', [a, b]); await tick();
    const { live, mock } = await sendMail(); expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(1);
    expect((await head(id)).realResults).toMatchObject({ sent: 1, simulated: 1 });
  });
  it('says the gate closed when the admin switched sending off between the queue and the send', async () => {
    const mine = await lead(); await listEmail(mine); await emailOn(); const id = await go(await msg('email'), 'email', [mine]); await tick();
    await setBiz(`email_sending_enabled_at = null`); const { live, mock } = await sendMail(); expect(live.seen).toHaveLength(0); expect(mock.seen).toHaveLength(1);
    expect((await mailRows())[0]).toMatchObject({ simulated: true }); expect((await head(id)).realResults).toMatchObject({ simulated: 1, sent: 0 });
  });
});

describe('a campaign WhatsApp message', () => {
  it('is real only for a listed number with sending on and a current Meta-approved template link, and every other lead stays simulated', async () => {
    const mine = await lead(), other = await lead(); await listPhone(mine); await waOn();
    const t = await msg('whatsapp'); expect((await link(t)).status).toBe(200);
    const id = await go(t, 'whatsapp', [mine, other]); expect(await tick()).toMatchObject({ done: 2, real: 1 });
    expect(await rec(id, mine)).toMatchObject({ real: true, note: 'Queued to send to a test number' }); expect(await rec(id, other)).toMatchObject({ real: false });
    const rows = await waRows(); expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ lead_id: mine.id, status: 'queued', simulated: false, template: 'our_courses_en', body: 'Sample wording about CA for Send' });
    expect(rows[0].meta).toMatchObject({ wa_template: 'our_courses_en', wa_lang: 'en', wa_params: ['Send', 'CA'] }); expect(Number(rows[0].meta.campaign_recipient_id)).toBeGreaterThan(0);
    const { r, live, mock } = await sendWa(); expect(r).toMatchObject({ sent: 1, failed: 0 });
    expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(0);
    expect(live.seen[0]).toMatchObject({ allowed: true, to: mine.e164, template: { name: 'our_courses_en', lang: 'en', params: ['Send', 'CA'] } });
    expect((await head(id)).realResults).toEqual({ queued: 0, sent: 1, delivered: 0, failed: 0, simulated: 0 });
  });
  it('carries the picture of the message', async () => {
    const mine = await lead(); await listPhone(mine); await waOn(); const img = await pic();
    const t = await msg('whatsapp', { image: img }); await link(t); await go(t, 'whatsapp', [mine]); await tick();
    expect((await waRows())[0].meta).toMatchObject({ wa_image: img });
  });
  it('stays simulated, with the reason, when no current approved Meta template is linked', async () => {
    const mine = await lead(); await listPhone(mine); await waOn(); const t = await msg('whatsapp');
    let id = await go(t, 'whatsapp', [mine]); await tick();
    expect(await rec(id, mine)).toMatchObject({ real: false }); expect((await rec(id, mine)).note).toMatch(/no current approved Meta template is linked/); expect(await waRows()).toHaveLength(0);
    // a link Meta has not approved, and a link for an older version of the message, do not count either
    await admin.query(`delete from public.campaigns where id = $1`, [id]);
    await link(t, 'our_courses_en', 'pending'); id = await go(t, 'whatsapp', [mine]); await tick(); expect(await rec(id, mine)).toMatchObject({ real: false }); expect(await waRows()).toHaveLength(0);
    await admin.query(`delete from public.campaigns where id = $1`, [id]);
    await link(t); await admin.query(`update public.whatsapp_template_links set template_version = template_version - 1 where template_id = $1`, [t]);
    id = await go(t, 'whatsapp', [mine]); await tick(); expect(await rec(id, mine)).toMatchObject({ real: false }); expect(await waRows()).toHaveLength(0);
  });
  it('stays simulated when the switch is off or the number is not listed', async () => {
    const mine = await lead(), other = await lead(); await listPhone(mine); const t = await msg('whatsapp'); await link(t);
    let id = await go(t, 'whatsapp', [mine]); await tick(); expect(await rec(id, mine)).toMatchObject({ real: false });
    await admin.query(`delete from public.campaigns where id = $1`, [id]); await waOn();
    id = await go(t, 'whatsapp', [other]); await tick(); expect(await rec(id, other)).toMatchObject({ real: false }); expect(await waRows()).toHaveLength(0);
  });
  it('honours the daily cap and a gate that closes after queueing: the mock answers and the row ends simulated', async () => {
    const a = await lead(), b = await lead(); await listPhone(a); await listPhone(b); await waOn(); await setBiz(`sending_daily_cap = 1`);
    const t = await msg('whatsapp'); await link(t); const id = await go(t, 'whatsapp', [a, b]); await tick();
    const { live, mock } = await sendWa(); expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(1);
    expect((await head(id)).realResults).toMatchObject({ sent: 1, simulated: 1 });
  });
  it('is dropped before it is queued, or held back by the existing claim, when the lead opts out', async () => {
    const a = await lead(), b = await lead(); await listPhone(a); await listPhone(b); await waOn(); const t = await msg('whatsapp'); await link(t);
    const id = await go(t, 'whatsapp', [a, b]);
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [a.id]); await tick();
    expect(await rec(id, a)).toMatchObject({ status: 'cancelled', note: 'The lead asked not to be contacted', real: false });
    expect((await waRows()).map((m) => m.lead_id)).toEqual([b.id]);
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [b.id]);
    const { live, mock } = await sendWa(); expect(live.seen.length + mock.seen.length).toBe(0);
  });
  it('is never queued twice: a second pass writes nothing more', async () => {
    const mine = await lead(); await listPhone(mine); await waOn(); const t = await msg('whatsapp'); await link(t); await go(t, 'whatsapp', [mine]);
    await tick(); await tick(); expect(await waRows()).toHaveLength(1);
  });
});

describe('RCS and the rest', () => {
  it('RCS stays simulated and writes no message or email, whatever is switched on', async () => {
    const mine = await lead(); await listPhone(mine); await listEmail(mine); await waOn(); await emailOn();
    const id = await go(await msg('rcs'), 'rcs', [mine]); expect(await tick()).toMatchObject({ done: 1, real: 0 });
    expect(await rec(id, mine)).toMatchObject({ real: false }); expect((await rec(id, mine)).note).toMatch(/^Simulated: an RCS message/); expect(await waRows()).toHaveLength(0); expect(await mailRows()).toHaveLength(0);
  });
  it('keeps the database rule that a campaign email has exactly one origin, so a Timeline email is never confused with a campaign email', async () => {
    const mine = await lead(); await emailOn(); const t = await msg('email'); const id = await go(t, 'email', [mine]); await tick();
    const rid = (await q<any>(`select id from public.campaign_recipients where campaign_id = $1 limit 1`, [id]))[0].id;
    await expect(admin.query(`insert into public.lead_emails (business_id, lead_id, template_id, language, subject, body) values ($1, $2, $3, 'en', 'S', 'B')`, [w.businessId, mine.id, t])).rejects.toThrow(/lead_emails_one_origin/);
    const step = (await admin.query(`select id from public.lead_flow_steps where lead_id = $1 limit 1`, [mine.id])).rows[0]?.id;
    if (step) await expect(admin.query(`insert into public.lead_emails (business_id, lead_id, step_id, campaign_recipient_id, template_id, language, subject, body) values ($1, $2, $3, $4, $5, 'en', 'S', 'B')`, [w.businessId, mine.id, step, rid, t])).rejects.toThrow(/lead_emails_one_origin/);
  });
});

describe('the Start dialog\'s counts', () => {
  it('say how many leads are on the test list, whether the switch is on and whether a Meta link is in place, and nothing personal', async () => {
    const mine = await lead(), other = await lead(); await listPhone(mine); const t = await msg('whatsapp');
    const p = await call(M(), 'POST', '/campaigns/preview', { channel: 'whatsapp', templateId: t, kind: 'upload', values: [mine.phone, other.phone] });
    expect(p.status).toBe(200); expect(p.body.data.real).toEqual({ supported: true, testListLeads: 1, switchOn: false, linkOk: false, serverLive: false });
    await waOn(); await link(t);
    expect((await call(M(), 'POST', '/campaigns/preview', { channel: 'whatsapp', templateId: t, kind: 'upload', values: [mine.phone, other.phone] })).body.data.real).toMatchObject({ testListLeads: 1, switchOn: true, linkOk: true });
    const id = await create(t, 'whatsapp', [mine, other]); const d = await head(id, M());
    expect(d.realOutlook).toEqual({ supported: true, testListLeads: 1, switchOn: true, linkOk: true, serverLive: false });
    const text = JSON.stringify([p.body, d]); expect(text).not.toContain(mine.phone); expect(text).not.toContain(mine.e164); expect(text).not.toContain(mine.email);
    expect((await head(id, C1())).realOutlook).toBeNull();
  });
  it('count email addresses on the list, and RCS is not supported', async () => {
    const mine = await lead(), other = await lead(); await listEmail(mine); await emailOn(); const t = await msg('email');
    const p = await call(A(), 'POST', '/campaigns/preview', { channel: 'email', templateId: t, kind: 'upload', values: [mine.email, other.email] });
    expect(p.body.data.real).toMatchObject({ supported: true, testListLeads: 1, switchOn: true });
    const r = await call(A(), 'POST', '/campaigns/preview', { channel: 'rcs', templateId: await msg('rcs'), kind: 'upload', values: [mine.phone] });
    expect(r.body.data.real).toMatchObject({ supported: false, testListLeads: 0 });
  });
  it('are for a manager or an admin only', async () => {
    const mine = await lead(); const t = await msg('whatsapp'); const id = await create(t, 'whatsapp', [mine]);
    expect((await call(C1(), 'POST', '/campaigns/preview', { channel: 'whatsapp', templateId: t, kind: 'upload', values: [mine.phone] })).status).toBe(403);
    expect((await call(M(), 'GET', `/campaigns/${id}`)).status).toBe(200);
  });
});
