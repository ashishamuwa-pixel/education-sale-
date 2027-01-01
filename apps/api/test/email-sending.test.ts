import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePool } from '../src/db';
import { composeLeadEmail } from '../src/email/compose';
import { dispatchEmails } from '../src/email/dispatcher';
import { GatedEmail, setEmailForTests } from '../src/email';
import { LiveEmail } from '../src/email/live';
import { MockEmail } from '../src/email/mock';
import type { EmailProvider, OutgoingEmail, SentEmail } from '../src/email/types';
import { resetEnvForTests } from '../src/env';
import { runFlow } from '../src/flow/controller';
import { readUnsubscribeToken } from '../src/unsubscribe/token';
import { setWhatsAppForTests } from '../src/whatsapp';
import type { WhatsAppProvider } from '../src/whatsapp/types';
import { admin, api, app, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake addresses on example.test, a FAKE provider and a fake network. Nothing here reaches Resend or sends an email, a message or a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const address = () => `real${++n}.${randomUUID().slice(0, 6)}@example.test`;
async function lead(email = address()) {
  const nm = `Mail Lead ${++n} Person`;
  await post(w.source, { name: nm, phone: digits(), course: 'CA', email, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true where id = $1`, [id]);
  return { id, email };
}
const listEmail = (value: string, label = 'Test inbox') => call(A(), 'POST', '/sending/email/recipients', { value, label });
const emailOn = () => call(A(), 'PUT', '/sending/email/enabled', { on: true });
const rows = (id: string) => q<any>(`select id, status, simulated, delivery, provider_ref, last_error, attempts, sent_at, subject, body from public.lead_emails where lead_id = $1 order by created_at, id`, [id]);
const steps = (id: string) => q<any>(`select day, status, simulated, note from public.lead_flow_steps where lead_id = $1 and channel = 'email' order by plan_no, day`, [id]);
const flags = async (id: string) => (await q<any>(`select email_opted_out_at, opted_out_at from public.leads where id = $1`, [id]))[0];
const titles = async (id: string) => (await q<{ title: string }>(`select title from public.timeline_events where lead_id = $1 order by at, id`, [id])).map((r) => r.title);

class Spy implements EmailProvider {
  seen: OutgoingEmail[] = []; constructor(private readonly real: boolean) {}
  async send(m: OutgoingEmail): Promise<SentEmail> { this.seen.push(m); return { providerRef: (this.real ? 're_' : 'mock-email:') + m.idempotencyKey, simulated: !this.real }; }
}
const reset = async () => {
  await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.lead_emails where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.audit_events where business_id = $1 and action = 'Sent a test email'`, [w.businessId]);   // test sends count toward the cap for a day
  await setBiz(`sending_enabled_at = null, sending_daily_cap = 20, email_sending_enabled_at = null, email_daily_cap = 20, flow_enabled_at = null, demo_speed = false`);
};
async function tick(): Promise<Record<string, number>> {
  for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); }
  throw new Error('the flow pass never got its turn');
}
const flowOn = () => setBiz(`flow_enabled_at = now() - interval '1 second', demo_speed = true`);
const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
async function approvedMail(o: { subject?: string; body?: string } = {}) {
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample, approved_at)
    values ($1, 'email', 'new_lead', 'Email', 'en', $2, $3::jsonb, 'approved', true, now()) returning id`, [w.businessId, o.subject ?? 'Hello {first_name}', JSON.stringify([o.body ?? 'Sample wording about {course} for {first_name}'])]))[0]!.id;
}
/** A lead whose two email steps have come due and been written (real and queued if its address is on the list and email sending is on). */
async function emailed(email = address()) { const l = await lead(email); await tick(); await due(l.id); await tick(); return l; }
const envWith = (o: Record<string, string | undefined>) => { const was: Record<string, string | undefined> = {}; for (const [k, v] of Object.entries(o)) { was[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); return () => { for (const [k, v] of Object.entries(was)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } resetEnvForTests(); }; };

// The route limiter allows 6 test sends a minute per person. Each test gets a fresh minute on the limiter's clock (only Date.now moves: sign-in tokens and the database keep real time).
const realNow = Date.now.bind(Date); let skew = 0;
beforeAll(async () => { vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew); w = await makeWorld({ counsellors: 2 }); });
beforeEach(async () => { skew += 61_000; setEmailForTests(undefined); setWhatsAppForTests(undefined); await reset(); await admin.query(`delete from public.message_templates where business_id = $1 and channel = 'email'`, [w.businessId]); });
afterAll(async () => { vi.restoreAllMocks(); setEmailForTests(undefined); setWhatsAppForTests(undefined); await reset(); await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('the admin email controls', () => {
  it('belong to admins only', async () => {
    for (const who of [M(), C1()]) {
      expect((await call(who, 'PUT', '/sending/email/enabled', { on: true })).status).toBe(403);
      expect((await call(who, 'PUT', '/sending/email/cap', { cap: 5 })).status).toBe(403);
      expect((await call(who, 'POST', '/sending/email/recipients', { value: 'me@example.test', label: 'Me' })).status).toBe(403);
      expect((await call(who, 'POST', '/sending/email/test', { recipientId: randomUUID() })).status).toBe(403);
    }
    expect((await app.request('/api/v1/sending/email/enabled', { method: 'PUT' })).status).toBe(401);
    expect((await listEmail('me@example.test', 'Me')).status).toBe(200);
  });
  it('keep a test list that shows addresses hidden, and write no address into the audit log', async () => {
    const r = await listEmail('  Owner.Name@Example.TEST ', 'Owner email'); expect(r.status).toBe(200);
    const item = r.body.data.recipients.find((x: any) => x.channel === 'email');
    expect(item).toMatchObject({ label: 'Owner email', masked: 'o•••@example.test' });
    expect(JSON.stringify(r.body).toLowerCase()).not.toContain('owner.name');
    const lines = await q<any>(`select action, target from public.audit_events where business_id = $1 and action like '%email test address%'`, [w.businessId]);
    expect(lines.length).toBeGreaterThan(0); expect(JSON.stringify(lines)).not.toContain('@');
  });
  it('check the address, the name, duplicates and the size of the list', async () => {
    for (const bad of ['plainaddress', 'a@b', 'two@@example.test', 'space in@example.test', '@example.test', 'a@.test']) expect((await listEmail(bad, 'Bad')).status, bad).toBe(422);
    expect((await listEmail('me@example.test', '')).status).toBe(422);
    expect((await listEmail('me@example.test', 'One')).status).toBe(200);
    const dup = await listEmail('ME@example.test', 'Again'); expect(dup.status).toBe(422); expect(dup.body.error.message).toMatch(/already on the list/);
    await call(A(), 'POST', '/sending/recipients', { value: '9876543210', label: 'A phone' });   // the list holds 10 entries in total, numbers and addresses together
    for (let i = 1; i < 9; i++) expect((await listEmail(`p${i}@example.test`, `P${i}`)).status).toBe(200);
    const full = await listEmail('eleventh@example.test', 'Eleventh'); expect(full.status).toBe(422); expect(full.body.error.message).toMatch(/10 test entries/);
    expect((await call(A(), 'POST', '/sending/recipients', { value: '9800000000', label: 'Phone 2' })).status).toBe(422);
  });
  it('switch email on only with an email address on the list, and keep WhatsApp and email apart', async () => {
    expect((await call(A(), 'POST', '/sending/recipients', { value: '9876543210', label: 'Phone' })).status).toBe(200);
    const no = await emailOn(); expect(no.status).toBe(422); expect(no.body.error.message).toMatch(/at least one test email address/);   // a phone number does not count
    await listEmail('me@example.test', 'Me');
    const noWa = await call(A(), 'DELETE', `/sending/recipients/${(await call(A(), 'GET', '/sending')).body.data.recipients.find((x: any) => x.channel === 'whatsapp').id}`);
    expect(noWa.status).toBe(200);
    const waNo = await call(A(), 'PUT', '/sending/enabled', { on: true }); expect(waNo.status).toBe(422); expect(waNo.body.error.message).toMatch(/at least one test number/);   // an address does not count
    const on = await emailOn(); expect(on.status).toBe(200); expect(on.body.data.email.enabled).toBe(true); expect(on.body.data.enabled).toBe(false);
  });
  it('switch email off when its last address goes, without touching WhatsApp sending', async () => {
    await call(A(), 'POST', '/sending/recipients', { value: '9876543210', label: 'Phone' }); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const added = await listEmail('me@example.test', 'Me'); await emailOn();
    const id = added.body.data.recipients.find((x: any) => x.channel === 'email').id;
    const gone = await call(A(), 'DELETE', `/sending/recipients/${id}`);
    expect(gone.body.data.email.enabled).toBe(false); expect(gone.body.data.enabled).toBe(true);
    const phone = gone.body.data.recipients[0].id;   // and the other way round
    await listEmail('me@example.test', 'Me'); await emailOn();
    const gone2 = await call(A(), 'DELETE', `/sending/recipients/${phone}`);
    expect(gone2.body.data.enabled).toBe(false); expect(gone2.body.data.email.enabled).toBe(true);
  });
  it('keep their own daily cap, between 1 and 200', async () => {
    expect((await call(A(), 'PUT', '/sending/email/cap', { cap: 0 })).status).toBe(422);
    expect((await call(A(), 'PUT', '/sending/email/cap', { cap: 201 })).status).toBe(422);
    const r = await call(A(), 'PUT', '/sending/email/cap', { cap: 7 });
    expect(r.body.data.email.dailyCap).toBe(7); expect(r.body.data.dailyCap).toBe(20);
  });
  it('report the server mode and which settings exist, never their values', async () => {
    const r = await call(A(), 'GET', '/sending'); const s = JSON.stringify(r.body);
    expect(r.body.data.emailServer).toEqual({ mode: 'mock', providerConfigured: true, webhookConfigured: true, footerConfigured: true, unsubscribeConfigured: true });
    for (const secret of ['re_test_not_a_real_key', 'sender@example.test', 'replies@example.test', 'Example Classes', 'whsec_', 'test-unsubscribe-secret']) expect(s).not.toContain(secret);
    const undo = envWith({ EMAIL_FOOTER_TEXT: undefined, EMAIL_API_KEY: undefined });
    try { expect((await call(A(), 'GET', '/sending')).body.data.emailServer).toMatchObject({ providerConfigured: false, footerConfigured: false }); } finally { undo(); }
  });
  it('close the tables and functions to everyone but the right role', async () => {
    const c = await admin.connect();
    try {
      for (const role of ['authenticated', 'anon']) {
        for (const stmt of [`select public.claim_emails(1)`, `select public.complete_email(gen_random_uuid(), 'x', false)`, `select public.fail_email(gen_random_uuid(), 'x')`,
          `select public.email_delivery_update('x', 'delivered', null)`, `select private.email_sending_open(gen_random_uuid(), 'a@example.test')`, `select private.mask_email('a@example.test')`, `select private.emails_sent_today(gen_random_uuid())`]) {
          await c.query('begin'); await c.query(`set local role ${role}`);
          await expect(c.query(stmt), `${role}: ${stmt}`).rejects.toThrow(/permission denied/);
          await c.query('rollback');
        }
      }
      for (const stmt of [`select public.set_email_sending_enabled(true)`, `select public.set_email_sending_cap(5)`, `select public.add_test_email('a@example.test', 'x')`, `select public.email_sending_test_target(gen_random_uuid())`]) {
        await c.query('begin'); await c.query('set local role anon'); await expect(c.query(stmt), stmt).rejects.toThrow(/permission denied/); await c.query('rollback');
      }
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
});

describe('what may really go out', () => {
  it('stays simulated when email sending is off, even for a listed address', async () => {
    await listEmail('x@example.test', 'Inbox'); await flowOn(); await approvedMail();
    const l = await emailed('x@example.test');
    const r = await rows(l.id); expect(r.length).toBe(2);
    expect(r.every((x) => x.simulated && x.status === 'simulated')).toBe(true);
    expect((await steps(l.id)).every((s) => s.status === 'done' && s.simulated && s.note === 'Simulated: this email would go out now, with an unsubscribe link')).toBe(true);
  });
  it('queues a real email only for a listed address while email sending is on, and simulates everyone else', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail({ subject: 'Hello {first_name}', body: 'About {course} for {first_name}.' });
    const a = await emailed(mine), b = await emailed();
    const ra = await rows(a.id); expect(ra.length).toBe(2);
    expect(ra.every((x) => x.status === 'queued' && x.simulated === false)).toBe(true);
    expect(ra[0]).toMatchObject({ subject: 'Hello Mail', body: 'About CA for Mail.' });
    expect((await steps(a.id)).every((s) => s.simulated === false && s.note === 'Queued to send to a test address')).toBe(true);
    expect((await titles(a.id)).some((t) => /^Email, Email \(Day \d+\), to a test address$/.test(t))).toBe(true);
    expect((await rows(b.id)).every((x) => x.status === 'simulated' && x.simulated)).toBe(true);
    expect((await steps(b.id)).every((s) => s.simulated)).toBe(true);
  });
  it('sends only the listed lead\'s emails for real, with your footer and a signed unsubscribe link', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const a = await emailed(mine), b = await emailed();
    const live = new Spy(true), mock = new Spy(false);
    expect(await dispatchEmails(new GatedEmail(live, mock))).toMatchObject({ sent: 2, failed: 0 });
    expect(live.seen.map((m) => m.to)).toEqual([mine, mine]); expect(live.seen.every((m) => m.allowed === true)).toBe(true);
    expect(mock.seen).toHaveLength(0);   // the other lead's emails were already simulated when written
    const m = live.seen[0]!;
    expect(m.text).toContain('Sample wording about CA for Mail\n'); expect(m.text).toContain('Example Classes, 1 Sample Street, Sample City 000000');
    const link = /Unsubscribe: (http\S+)/.exec(m.text)![1]!;
    expect(link.startsWith('http://localhost:3000/unsubscribe/')).toBe(true); expect(readUnsubscribeToken(link.split('/unsubscribe/')[1]!)).toBe(a.id);
    expect(m.html).toContain(`href="${link}"`); expect(m.html).toContain('Example Classes');
    expect(m.headers).toEqual({ 'List-Unsubscribe': `<${link}>` });   // no PUBLIC_API_URL: a link, but no one-click post
    const r = await rows(a.id); expect(r.every((x) => x.status === 'sent' && x.simulated === false && /^re_/.test(x.provider_ref) && x.sent_at)).toBe(true);
    expect(r[0].provider_ref).toBe('re_' + r[0].id);   // the email's own id is the idempotency key
    expect((await rows(b.id)).every((x) => x.simulated)).toBe(true);
  });
  it('offers the mail app a one-click unsubscribe when the API address is known', async () => {
    const undo = envWith({ PUBLIC_API_URL: 'https://api.example.test/' });
    try {
      const id = randomUUID(); const c = composeLeadEmail({ leadId: id, subject: 'S', body: 'B' }); const token = c.text.match(/\/unsubscribe\/(\S+)/)![1]!;
      expect(c.headers).toEqual({ 'List-Unsubscribe': `<https://api.example.test/api/v1/unsubscribe/${token}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
      expect(readUnsubscribeToken(token)).toBe(id);
    } finally { undo(); }
  });
  it('can be unsubscribed with that one-click post, which stops email only', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); const live = new Spy(true); await dispatchEmails(new GatedEmail(live, new Spy(false)));
    const token = /\/unsubscribe\/(\S+)/.exec(live.seen[0]!.text)![1]!;
    const res = await app.request(`/api/v1/unsubscribe/${token}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' });
    expect(res.status).toBe(200); expect(await flags(l.id)).toMatchObject({ opted_out_at: null }); expect((await flags(l.id)).email_opted_out_at).not.toBeNull();
  });
  it('never builds an email without your footer or the means to sign the link, and keeps it waiting', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); const live = new Spy(true);
    let undo = envWith({ EMAIL_FOOTER_TEXT: undefined });
    try { await dispatchEmails(new GatedEmail(live, new Spy(false))); } finally { undo(); }
    expect(live.seen).toHaveLength(0);
    expect((await rows(l.id)).every((x) => x.status === 'queued' && x.attempts === 1 && x.last_error === 'Email is not fully set up: EMAIL_FOOTER_TEXT is missing')).toBe(true);
    await admin.query(`update public.lead_emails set next_try_at = now() - interval '1 second' where lead_id = $1`, [l.id]);
    undo = envWith({ UNSUBSCRIBE_SECRET: undefined });
    try { await dispatchEmails(new GatedEmail(live, new Spy(false))); } finally { undo(); }
    expect(live.seen).toHaveLength(0); expect((await rows(l.id))[0].last_error).toBe('Email is not fully set up: UNSUBSCRIBE_SECRET is missing');
  });
  it('writes the footer with new lines, and escapes everything a lead or a writer typed', () => {
    const undo = envWith({ EMAIL_FOOTER_TEXT: 'Line one\\nLine two <b>' });
    try {
      const c = composeLeadEmail({ leadId: randomUUID(), subject: 'Hi\r\nBcc: x@example.test\tthere', body: '<script>alert(1)</script> & "quoted"\nsecond line' });
      expect(c.subject).toBe('Hi Bcc: x@example.test there'); expect(c.subject).not.toMatch(/[\r\n]/);
      expect(c.text).toContain('Line one\nLine two <b>');
      expect(c.html).not.toContain('<script>'); expect(c.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;quoted&quot;<br>second line'); expect(c.html).toContain('Line two &lt;b&gt;');
    } finally { undo(); }
  });
  it('stops at the daily cap: the rest of the day is simulated', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await call(A(), 'PUT', '/sending/email/cap', { cap: 1 }); await flowOn(); await approvedMail();
    const l = await emailed(mine); const live = new Spy(true), mock = new Spy(false);
    expect(await dispatchEmails(new GatedEmail(live, mock))).toMatchObject({ sent: 2, failed: 0 });
    expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(1);
    const r = await rows(l.id); expect(r.filter((x) => !x.simulated)).toHaveLength(1); expect(r.filter((x) => x.simulated)).toHaveLength(1);
    expect((await steps(l.id)).some((s) => s.note === 'Simulated: email sending was off, or the daily cap was reached, before this email went out' && s.simulated)).toBe(true);
    expect((await call(A(), 'GET', '/sending')).body.data.email).toMatchObject({ dailyCap: 1, sentToday: 1 });
  });
  it('cancels an email whose lead unsubscribed, opted out or lost the address after it was queued', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const a = await emailed(mine), b = await emailed(mine), c = await emailed(mine), d = await emailed(mine);
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [a.id]);
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [b.id]);   // a WhatsApp Stop stops everything
    await admin.query(`update public.leads set email = null where id = $1`, [c.id]);
    await admin.query(`update public.leads set deleted_at = now() where id = $1`, [d.id]);
    const live = new Spy(true), mock = new Spy(false);
    expect(await dispatchEmails(new GatedEmail(live, mock))).toMatchObject({ sent: 0, failed: 0 });
    expect(live.seen).toHaveLength(0); expect(mock.seen).toHaveLength(0);
    for (const l of [a, b, c, d]) expect((await rows(l.id)).every((x) => x.status === 'cancelled' && x.last_error === 'The lead can no longer be emailed')).toBe(true);
  });
  it('keeps an email simulated when the lead\'s address changed to one that is not on the list', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); await admin.query(`update public.leads set email = $2 where id = $1`, [l.id, address()]);
    const live = new Spy(true), mock = new Spy(false); await dispatchEmails(new GatedEmail(live, mock));
    expect(live.seen).toHaveLength(0); expect(mock.seen).toHaveLength(2); expect((await rows(l.id)).every((x) => x.simulated)).toBe(true);
  });
  it('does not care about the case or spaces of the lead\'s address', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await lead(mine); await admin.query(`update public.leads set email = $2 where id = $1`, [l.id, `  ${mine.toUpperCase()} `]);
    await tick(); await due(l.id); await tick(); const live = new Spy(true); await dispatchEmails(new GatedEmail(live, new Spy(false)));
    expect(live.seen.map((m) => m.to)).toEqual([mine, mine]);
  });
  it('uses the mock whenever the server is in mock mode, whatever the database says', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); expect(await dispatchEmails(new MockEmail())).toMatchObject({ sent: 2, failed: 0 });
    expect((await rows(l.id)).every((x) => x.simulated && x.status === 'simulated' && /^mock-email:/.test(x.provider_ref) && x.sent_at === null)).toBe(true);
  });
  it('is refused by the real connection itself unless the database cleared the email', async () => {
    const calls: unknown[] = []; const real = new LiveEmail((async (...a: unknown[]) => { calls.push(a); return { ok: true, status: 200, json: async () => ({ id: 'x' }) } as Response; }) as unknown as typeof fetch);
    const base = { idempotencyKey: 'k', to: 'a@example.test', subject: 'S', text: 'T', html: '<p>T</p>', headers: {} };
    await expect(real.send(base)).rejects.toThrow(/not cleared/); await expect(real.send({ ...base, allowed: false })).rejects.toThrow(/not cleared/);
    expect(calls).toHaveLength(0);
  });
  it('retries a failure with growing waits, gives up after five, and stores no address or key', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); const bad: EmailProvider = { send: async (m) => { throw new Error(`refused for ${m.to} with Bearer re_secret_key_value and re_another_key`); } };
    for (let i = 1; i <= 5; i++) {
      await admin.query(`update public.lead_emails set next_try_at = now() - interval '1 second' where lead_id = $1 and status = 'queued'`, [l.id]);
      await dispatchEmails(new GatedEmail(bad, bad));
      const r = await rows(l.id);
      if (i < 5) expect(r.every((x) => x.status === 'queued' && x.attempts === i)).toBe(true);
    }
    const r = await rows(l.id); expect(r.every((x) => x.status === 'failed' && x.attempts === 5)).toBe(true);
    expect(r[0].last_error).toBe('refused for [address] with Bearer [hidden] and [key]');
    expect((await steps(l.id)).some((s) => s.note === 'The email could not be sent')).toBe(true);
  });
});

describe('the Resend connection', () => {
  const okFetch = (calls: { url: string; init: any }[], reply: unknown = { id: 'em_123' }, status = 200) =>
    (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: status < 300, status, json: async () => reply } as Response; }) as unknown as typeof fetch;
  const mail: OutgoingEmail = { idempotencyKey: 'email-id-1', to: 'owner@example.test', subject: 'Hello', text: 'Plain', html: '<p>Plain</p>', headers: { 'List-Unsubscribe': '<https://x.example.test/u>' }, allowed: true };

  it('posts the email to the right address with the key, an idempotency key, the sender and the reply address, and reads the id', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveEmail(okFetch(calls));
    expect(await real.send(mail)).toEqual({ providerRef: 'em_123', simulated: false });
    expect(calls[0]!.url).toBe('https://api.resend.com/emails'); expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer re_test_not_a_real_key', 'idempotency-key': 'email-id-1' });
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ from: 'Test Sender <sender@example.test>', to: ['owner@example.test'], subject: 'Hello', text: 'Plain', html: '<p>Plain</p>', headers: { 'List-Unsubscribe': '<https://x.example.test/u>' }, reply_to: 'replies@example.test' });
  });
  it('fails with a status and a short error name only: no address, no key, no reply text', async () => {
    const calls: { url: string; init: any }[] = [];
    const bad = new LiveEmail(okFetch(calls, { name: 'validation_error', message: 'The to field owner@example.test re_test_not_a_real_key is wrong' }, 422));
    const err = await bad.send(mail).then(() => new Error('it should have failed'), (e: Error) => e);
    expect(err.message).toBe('The email provider refused the email (HTTP 422, validation_error)');
    expect((await new LiveEmail(okFetch(calls, { name: 'Bad Name! owner@example.test' }, 500)).send(mail).then(() => new Error('no'), (e: Error) => e)).message).toBe('The email provider refused the email (HTTP 500)');
    await expect(new LiveEmail((async () => { throw new Error('net owner@example.test'); }) as any).send(mail)).rejects.toThrow(/^Could not reach the email provider$/);
    await expect(new LiveEmail(okFetch(calls, {})).send(mail)).rejects.toThrow(/gave no email id/);
    await expect(new LiveEmail(okFetch(calls)).send({ ...mail, to: 'not an address' })).rejects.toThrow(/valid email/);
  });
  it('refuses to send when the key or the sender is missing', async () => {
    const undo = envWith({ EMAIL_API_KEY: undefined });
    try { await expect(new LiveEmail(okFetch([])).send(mail)).rejects.toThrow(/not configured/); } finally { undo(); }
  });
  it('sends the test email only to a listed address, only while email sending is on, and never in mock mode', async () => {
    const r = await listEmail('me@example.test', 'Owner'); const id = r.body.data.recipients.find((x: any) => x.channel === 'email').id;
    expect((await call(A(), 'POST', '/sending/email/test', { recipientId: id })).body.data).toMatchObject({ sent: false, simulated: true });   // mock mode: nothing is sent
    const spy = new Spy(true); setEmailForTests(spy);
    const off = await call(A(), 'POST', '/sending/email/test', { recipientId: id }); expect(off.status).toBe(422); expect(off.body.error.message).toMatch(/Switch email sending on first/); expect(spy.seen).toHaveLength(0);
    await emailOn();
    expect((await call(A(), 'POST', '/sending/email/test', { recipientId: randomUUID() })).status).toBe(403);
    const sent = await call(A(), 'POST', '/sending/email/test', { recipientId: id }); expect(sent.status).toBe(200); expect(sent.body.data).toMatchObject({ sent: true });
    expect(spy.seen).toHaveLength(1); expect(spy.seen[0]).toMatchObject({ to: 'me@example.test', allowed: true, subject: 'Test email from your admissions CRM' });
    expect(spy.seen[0]!.text).toContain('Example Classes'); expect(spy.seen[0]!.text).not.toMatch(/unsubscribe/i);
    expect((await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Sent a test email'`, [w.businessId])).map((x) => x.target)).toEqual(['Owner']);
  });
  it('counts test emails against the cap, refuses without a footer, and reports a provider failure plainly', async () => {
    const r = await listEmail('me@example.test', 'Owner'); const id = r.body.data.recipients.find((x: any) => x.channel === 'email').id;
    setEmailForTests(new Spy(true)); await emailOn(); await call(A(), 'PUT', '/sending/email/cap', { cap: 1 });
    const undo = envWith({ EMAIL_FOOTER_TEXT: undefined });
    try { const noFooter = await call(A(), 'POST', '/sending/email/test', { recipientId: id }); expect(noFooter.status).toBe(422); expect(noFooter.body.error.message).toMatch(/EMAIL_FOOTER_TEXT/); } finally { undo(); }
    expect((await call(A(), 'POST', '/sending/email/test', { recipientId: id })).status).toBe(200);
    const capped = await call(A(), 'POST', '/sending/email/test', { recipientId: id }); expect(capped.status).toBe(429); expect(capped.body.error.message).toMatch(/cap is used up/);
    await call(A(), 'PUT', '/sending/email/cap', { cap: 5 });
    setEmailForTests({ send: async () => { throw new Error('The email provider refused the email (HTTP 403, validation_error)'); } });
    const failed = await call(A(), 'POST', '/sending/email/test', { recipientId: id }); expect(failed.status).toBe(502); expect(failed.body.error.message).toBe('The email provider refused the email (HTTP 403, validation_error)');
  });
  it('keeps the WhatsApp test button and the email test button apart', async () => {
    await call(A(), 'POST', '/sending/recipients', { value: '9876543210', label: 'Phone' }); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const r = await listEmail('me@example.test', 'Owner'); await emailOn();
    const lists = r.body.data.recipients; const mailId = lists.find((x: any) => x.channel === 'email').id; const phoneId = (await call(A(), 'GET', '/sending')).body.data.recipients.find((x: any) => x.channel === 'whatsapp').id;
    const wa: WhatsAppProvider = { sendText: async () => { throw new Error('this must not be reached'); } }; setWhatsAppForTests(wa); const spy = new Spy(true); setEmailForTests(spy);
    expect((await call(A(), 'POST', '/sending/test', { recipientId: mailId })).status).toBe(403);       // an address is never treated as a phone number
    expect((await call(A(), 'POST', '/sending/email/test', { recipientId: phoneId })).status).toBe(403); // a phone number is never treated as an address
    expect(spy.seen).toHaveLength(0);
  });
});

describe('what the email provider tells us', () => {
  const SECRET_VALUE = process.env.EMAIL_WEBHOOK_SECRET!; const SECRET = () => SECRET_VALUE;
  const svix = (raw: string, o: { id?: string; ts?: number; secret?: string } = {}) => {
    const id = o.id ?? 'msg_' + randomUUID(), ts = o.ts ?? Math.floor(Date.now() / 1000);
    const key = Buffer.from((o.secret ?? SECRET()).replace(/^whsec_/, ''), 'base64');
    return { 'svix-id': id, 'svix-timestamp': String(ts), 'svix-signature': 'v1,' + createHmac('sha256', key).update(`${id}.${ts}.${raw}`).digest('base64') };
  };
  const hook = async (payload: unknown, o: { headers?: Record<string, string> | null; raw?: string } = {}) => {
    const raw = o.raw ?? JSON.stringify(payload);
    const headers = { 'content-type': 'application/json', ...(o.headers === null ? {} : (o.headers ?? svix(raw))) };
    const r = await app.request('/api/v1/hooks/email', { method: 'POST', headers, body: raw }); return { status: r.status, body: await r.json() as any };
  };
  const event = (type: string, ref: string) => ({ type, created_at: new Date().toISOString(), data: { email_id: ref, to: ['someone@example.test'], subject: 'x' } });
  /** A really sent email for a listed lead, and its provider reference. */
  async function sentFor() {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); await dispatchEmails(new GatedEmail(new Spy(true), new Spy(false)));
    const r = await rows(l.id); return { lead: l, ref: r[0].provider_ref as string, rows: r };
  }

  it('refuses a call that is unsigned, wrongly signed, signed over other bytes, too old or too new', async () => {
    const p = event('email.delivered', 're_1'); const raw = JSON.stringify(p);
    expect((await hook(p, { headers: null })).status).toBe(401);
    expect((await hook(p, { headers: svix(raw, { secret: 'whsec_' + Buffer.from('another-secret-another-secret').toString('base64') }) })).status).toBe(401);
    expect((await hook(p, { headers: svix(raw + ' ') })).status).toBe(401);
    expect((await hook(p, { headers: svix(raw, { ts: Math.floor(Date.now() / 1000) - 3600 }) })).status).toBe(401);
    expect((await hook(p, { headers: svix(raw, { ts: Math.floor(Date.now() / 1000) + 3600 }) })).status).toBe(401);
    expect((await hook(p, { headers: { ...svix(raw), 'svix-timestamp': 'yesterday' } })).status).toBe(401);
    expect((await hook(p, { headers: { ...svix(raw), 'svix-signature': 'v2,abc' } })).status).toBe(401);
    expect((await hook({}, { raw: 'not json', headers: svix('not json') })).status).toBe(400);
    const undo = envWith({ EMAIL_WEBHOOK_SECRET: undefined });
    try { expect((await hook(p)).status).toBe(503); } finally { undo(); }
  });
  it('accepts a call when any one of several signatures is right', async () => {
    const { ref, rows: r } = await sentFor(); const raw = JSON.stringify(event('email.delivered', ref)); const h = svix(raw);
    expect((await hook(null, { raw, headers: { ...h, 'svix-signature': `v1,AAAA ${h['svix-signature']}` } })).status).toBe(200);
    expect((await q<any>(`select delivery from public.lead_emails where id = $1`, [r[0].id]))[0].delivery).toBe('delivered');
  });
  it('records delivery on the email we sent and never moves it backwards', async () => {
    const { ref, rows: r } = await sentFor(); const id = r[0].id; const d = async () => (await q<any>(`select delivery from public.lead_emails where id = $1`, [id]))[0].delivery;
    await hook(event('email.sent', ref)); expect(await d()).toBe('sent');
    await hook(event('email.delivered', ref)); expect(await d()).toBe('delivered');
    await hook(event('email.sent', ref)); expect(await d()).toBe('delivered');
    await hook(event('email.delivered', ref)); expect(await d()).toBe('delivered');
  });
  it('stops all further email to a lead whose address bounced, and leaves WhatsApp and calls alone', async () => {
    const { lead: l, ref } = await sentFor();
    await admin.query(`update public.lead_flow_steps set status = 'waiting', done_at = null where lead_id = $1 and channel = 'email' and day = 8`, [l.id]);   // one email still to come
    expect((await hook(event('email.bounced', ref))).status).toBe(200);
    const f = await flags(l.id); expect(f.email_opted_out_at).not.toBeNull(); expect(f.opted_out_at).toBeNull();
    expect((await rows(l.id)).find((x) => x.provider_ref === ref).delivery).toBe('bounced');
    expect((await steps(l.id)).find((s) => s.day === 8)).toMatchObject({ status: 'cancelled', note: 'The email address bounced' });
    await hook(event('email.bounced', ref));
    expect((await titles(l.id)).filter((t) => t === 'Email address bounced')).toHaveLength(1);
    const waCancelled = await q<any>(`select count(*)::int as c from public.lead_flow_steps where lead_id = $1 and channel = 'whatsapp' and status = 'cancelled'`, [l.id]); expect(waCancelled[0].c).toBe(0);
  });
  it('treats a spam complaint the same way, and a complaint after a delivery still counts', async () => {
    const { lead: l, ref } = await sentFor();
    await hook(event('email.delivered', ref)); await hook(event('email.complained', ref));
    expect((await rows(l.id)).find((x) => x.provider_ref === ref).delivery).toBe('complained');
    expect((await flags(l.id)).email_opted_out_at).not.toBeNull(); expect(await titles(l.id)).toContain('Reported an email as spam');
  });
  it('marks an email the provider could not deliver as failed, with a plain reason', async () => {
    const { ref, rows: r } = await sentFor();
    await hook(event('email.failed', ref));
    expect((await q<any>(`select delivery, last_error from public.lead_emails where id = $1`, [r[0].id]))[0]).toEqual({ delivery: 'failed', last_error: 'The email provider could not deliver this email' });
  });
  it('ignores what it does not use, what it cannot match, and test emails that have no lead', async () => {
    const { ref, rows: r } = await sentFor();
    for (const type of ['email.opened', 'email.clicked', 'email.delivery_delayed', 'contact.created']) expect((await hook(event(type, ref))).body.data).toMatchObject({ ignored: true });
    expect((await q<any>(`select delivery from public.lead_emails where id = $1`, [r[0].id]))[0].delivery).toBeNull();
    expect((await hook(event('email.bounced', 'em_a_test_email_we_sent_to_an_admin'))).status).toBe(200);
    expect((await hook({ type: 'email.delivered', data: {} })).body.data).toMatchObject({ ignored: true });
  });
  it('does not touch a simulated email', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await emailed(mine); await dispatchEmails(new MockEmail());   // the mock answers "simulated", so the email stays a simulation
    const r = await rows(l.id); expect(r[0].simulated).toBe(true); expect(r[0].provider_ref).toMatch(/^mock-email:/);
    await hook(event('email.bounced', r[0].provider_ref));
    expect((await rows(l.id))[0].delivery).toBeNull(); expect((await flags(l.id)).email_opted_out_at).toBeNull();
  });
  it('makes a later email step skip a lead who bounced', async () => {
    const mine = address(); await listEmail(mine, 'Owner inbox'); await emailOn(); await flowOn(); await approvedMail();
    const l = await lead(mine); await tick();
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [l.id]);   // as the bounce does
    await due(l.id); await tick();
    expect((await steps(l.id)).every((s) => s.status === 'skipped' && s.note === 'The lead unsubscribed from email')).toBe(true); expect(await rows(l.id)).toHaveLength(0);
  });
});
