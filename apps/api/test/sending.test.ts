import { createHmac, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { runFlow } from '../src/flow/controller';
import { setWhatsAppForTests } from '../src/whatsapp';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import { GatedWhatsApp } from '../src/whatsapp';
import { LiveWhatsApp } from '../src/whatsapp/live';
import type { OutgoingText, SentText, WhatsAppProvider } from '../src/whatsapp/types';
import { admin, api, app, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake numbers, a FAKE provider and a fake network. Nothing here reaches Meta, sends a message or starts a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const digits = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
async function lead(phone = digits()) {
  const nm = `Send Lead ${++n} Person`;
  await post(w.source, { name: nm, phone, course: 'CA', email: `s${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true where id = $1`, [id]);
  return { id, phone, e164: `+91${phone}` };
}
const recipient = (value: string, label = 'Test phone') => call(A(), 'POST', '/sending/recipients', { value, label });
const queued = async (leadId: string, body = 'Hello from a person', meta: Record<string, unknown> = {}) =>
  (await q<{ id: string }>(`insert into public.messages (business_id, lead_id, direction, body, sender, status, next_try_at, meta) values ($1, $2, 'out', $3, 'automation', 'queued', now(), $4::jsonb) returning id`,
    [w.businessId, leadId, body, JSON.stringify(meta)]))[0]!.id;
const msg = async (id: string) => (await q<any>(`select status, simulated, provider_ref, delivery, last_error from public.messages where id = $1`, [id]))[0];
class Spy implements WhatsAppProvider {
  seen: OutgoingText[] = []; constructor(private readonly real: boolean) {}
  async sendText(m: OutgoingText): Promise<SentText> { this.seen.push(m); return { providerRef: (this.real ? 'wamid.' : 'mock-wa:') + m.idempotencyKey, simulated: !this.real }; }
}
const reset = async () => {
  await admin.query(`delete from public.test_recipients where business_id = $1`, [w.businessId]);
  await admin.query(`delete from public.messages where business_id = $1`, [w.businessId]);
  await setBiz(`sending_enabled_at = null, sending_daily_cap = 20, flow_enabled_at = null, demo_speed = false`);
};
async function tick(): Promise<Record<string, number>> {
  for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); }
  throw new Error('the flow pass never got its turn');
}
async function approvedWa(o: { name?: string; language?: string; stage?: string } = {}) {
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, parts, status, is_sample, approved_at)
    values ($1, 'whatsapp', $2, $3, $4, $5::jsonb, 'approved', true, now()) returning id`, [w.businessId, o.stage ?? 'new_lead', o.name ?? 'Thank you', o.language ?? 'en', JSON.stringify(['Sample wording for {first_name} about {course}'])]))[0]!.id;
}

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
beforeEach(async () => { setWhatsAppForTests(undefined); await reset(); });
afterAll(async () => { setWhatsAppForTests(undefined); await reset(); await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('the admin controls', () => {
  it('belong to admins only', async () => {
    for (const who of [M(), C1()]) {
      expect((await call(who, 'GET', '/sending')).status).toBe(403);
      expect((await call(who, 'PUT', '/sending/enabled', { on: true })).status).toBe(403);
      expect((await call(who, 'PUT', '/sending/cap', { cap: 5 })).status).toBe(403);
      expect((await call(who, 'POST', '/sending/recipients', { value: '9876500001', label: 'Me' })).status).toBe(403);
      expect((await call(who, 'POST', '/sending/test', { recipientId: randomUUID() })).status).toBe(403);
    }
    expect((await app.request('/api/v1/sending')).status).toBe(401);
    expect((await call(A(), 'GET', '/sending')).status).toBe(200);
  });
  it('keep a test list that shows numbers masked, and write no number into the audit log', async () => {
    const r = await recipient('98765 43210', 'Owner phone'); expect(r.status).toBe(200);
    const list = r.body.data.recipients; expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ label: 'Owner phone', channel: 'whatsapp' });
    expect(JSON.stringify(r.body)).not.toContain('9876543210'); expect(list[0].masked).toMatch(/\d{2}$/);
    const lines = (await q<any>(`select action, target from public.audit_events where business_id = $1 and action like '%test number%'`, [w.businessId]));
    expect(lines.length).toBeGreaterThan(0); expect(JSON.stringify(lines)).not.toMatch(/\d{8}/);
  });
  it('check the number, the name, duplicates and the size of the list', async () => {
    expect((await recipient('12345', 'Bad')).status).toBe(422);
    expect((await recipient('9876543210', '')).status).toBe(422);
    expect((await recipient('9876543210', 'One')).status).toBe(200);
    const dup = await recipient('+91 98765 43210', 'Again'); expect(dup.status).toBe(422); expect(dup.body.error.message).toMatch(/already on the list/);
    for (let i = 1; i < 10; i++) expect((await recipient(`98765${String(i).padStart(5, '0')}`, `P${i}`)).status).toBe(200);
    const full = await recipient('9800000000', 'Eleventh'); expect(full.status).toBe(422); expect(full.body.error.message).toMatch(/10 test numbers/);
  });
  it('switch sending on only with a number on the list, and switch it off when the last number goes', async () => {
    const no = await call(A(), 'PUT', '/sending/enabled', { on: true }); expect(no.status).toBe(422); expect(no.body.error.message).toMatch(/at least one test number/);
    await recipient('9876543210');
    const on = await call(A(), 'PUT', '/sending/enabled', { on: true }); expect(on.status).toBe(200); expect(on.body.data.enabled).toBe(true);
    await call(A(), 'DELETE', `/sending/recipients/${on.body.data.recipients[0].id}`);
    expect((await call(A(), 'GET', '/sending')).body.data).toMatchObject({ enabled: false, recipients: [] });
    expect((await call(A(), 'PUT', '/sending/cap', { cap: 0 })).status).toBe(422);
    expect((await call(A(), 'PUT', '/sending/cap', { cap: 201 })).status).toBe(422);
    expect((await call(A(), 'PUT', '/sending/cap', { cap: 7 })).body.data.dailyCap).toBe(7);
  });
  it('report the server mode and which Meta settings exist, never their values', async () => {
    const r = await call(A(), 'GET', '/sending'); const s = JSON.stringify(r.body);
    expect(r.body.data.server).toEqual({ mode: 'mock', providerConfigured: true, webhookConfigured: true });
    for (const secret of ['test-whatsapp-token-not-real', 'test-whatsapp-app-secret-1234', 'test-whatsapp-verify-token-1234', '1234567890']) expect(s).not.toContain(secret);
  });
  it('close the tables and functions to everyone but the right role', async () => {
    const c = await admin.connect();
    try {
      for (const role of ['authenticated', 'anon']) {
        for (const stmt of [`select * from public.test_recipients`, `select * from public.whatsapp_template_links`, `select * from public.claim_messages(1)`,
          `select public.whatsapp_lead_for_phone('919876543210')`, `select public.whatsapp_delivery_update('x', 'read', null)`, `select private.sending_open(gen_random_uuid(), '+919876543210')`]) {
          await c.query('begin'); await c.query(`set local role ${role}`);
          await expect(c.query(stmt), `${role}: ${stmt}`).rejects.toThrow(/permission denied/);
          await c.query('rollback');
        }
      }
      await c.query('begin'); await c.query('set local role anon');
      await expect(c.query(`select public.sending_overview()`)).rejects.toThrow(/permission denied/); await c.query('rollback');
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
});

describe('what may really go out', () => {
  it('goes out for real only when the switch is on, the lead is on the list and the server is live', async () => {
    const listed = await lead(), other = await lead();
    await recipient(listed.phone, 'Owner');
    const a = await queued(listed.id), b = await queued(other.id);
    // Switch off: nothing is cleared.
    const live = new Spy(true), mock = new Spy(false);
    await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(live.seen).toHaveLength(0); expect(mock.seen).toHaveLength(2);
    expect(await msg(a)).toMatchObject({ status: 'sent', simulated: true }); expect(await msg(b)).toMatchObject({ status: 'sent', simulated: true });
  });
  it('sends to a listed lead and keeps everyone else simulated, even in live mode', async () => {
    const listed = await lead(), other = await lead();
    await recipient(listed.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const a = await queued(listed.id), b = await queued(other.id);
    const live = new Spy(true), mock = new Spy(false);
    expect(await dispatchMessages(new GatedWhatsApp(live, mock))).toMatchObject({ sent: 2, failed: 0 });
    expect(live.seen.map((m) => m.to)).toEqual([listed.e164]); expect(live.seen[0]!.allowed).toBe(true);
    expect(mock.seen.map((m) => m.to)).toEqual([other.e164]); expect(mock.seen[0]!.allowed).not.toBe(true);
    expect(await msg(a)).toMatchObject({ status: 'sent', simulated: false }); expect((await msg(a)).provider_ref).toMatch(/^wamid\./);
    expect(await msg(b)).toMatchObject({ status: 'sent', simulated: true });
  });
  it('stops at the daily cap: the rest of the day is simulated', async () => {
    const l1 = await lead(), l2 = await lead();
    await recipient(l1.phone, 'One'); await recipient(l2.phone, 'Two'); await call(A(), 'PUT', '/sending/cap', { cap: 1 }); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const a = await queued(l1.id), b = await queued(l2.id);
    const live = new Spy(true), mock = new Spy(false);
    await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(live.seen).toHaveLength(1); expect(mock.seen).toHaveLength(1);
    expect((await msg(a)).simulated).toBe(false); expect((await msg(b)).simulated).toBe(true);
    expect((await call(A(), 'GET', '/sending')).body.data.sentToday).toBe(1);
    const c = await queued(l1.id); await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(live.seen).toHaveLength(1); expect((await msg(c)).simulated).toBe(true);
  });
  it('never sends to a lead who asked not to be contacted', async () => {
    const l = await lead(); await recipient(l.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const id = await queued(l.id); await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [l.id]);
    const live = new Spy(true), mock = new Spy(false);
    await dispatchMessages(new GatedWhatsApp(live, mock)); expect(live.seen.length + mock.seen.length).toBe(0); expect((await msg(id)).status).toBe('queued');
  });
  it('sends a template with the lead\'s first name and course when the message carries one', async () => {
    const l = await lead(); await recipient(l.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true });
    await queued(l.id, 'Sample wording', { wa_template: 'thank_you_en', wa_lang: 'en', wa_params: ['Send', 'CA'] });
    const live = new Spy(true); await dispatchMessages(new GatedWhatsApp(live, new Spy(false)));
    expect(live.seen[0]!.template).toEqual({ name: 'thank_you_en', lang: 'en', params: ['Send', 'CA'] });
  });
  it('is refused by the real adapter itself unless the database cleared the message', async () => {
    const real = new LiveWhatsApp((async () => { throw new Error('must not be called'); }) as any);
    await expect(real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x' })).rejects.toThrow(/not cleared/);
    await expect(real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x', allowed: false })).rejects.toThrow(/not cleared/);
  });
  it('uses the mock whenever the server is in mock mode, whatever the database says', async () => {
    const l = await lead(); await recipient(l.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const id = await queued(l.id);
    const { MockWhatsApp } = await import('../src/whatsapp/mock');
    await dispatchMessages(new MockWhatsApp()); expect((await msg(id)).simulated).toBe(true);
  });
});

describe('the Meta connection', () => {
  const okFetch = (calls: { url: string; init: any }[], reply: unknown = { messages: [{ id: 'wamid.ABC' }] }, status = 200) =>
    (async (url: any, init: any) => { calls.push({ url: String(url), init }); return { ok: status < 300, status, json: async () => reply } as Response; }) as unknown as typeof fetch;
  it('posts a text or a template to the right address with the key, and reads the message id', async () => {
    const calls: { url: string; init: any }[] = []; const real = new LiveWhatsApp(okFetch(calls));
    expect(await real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+91 98765-43210', body: 'Hi', allowed: true })).toEqual({ providerRef: 'wamid.ABC', simulated: false });
    expect(calls[0]!.url).toBe('https://graph.facebook.com/v21.0/1234567890/messages');
    expect(calls[0]!.init.headers.authorization).toBe('Bearer test-whatsapp-token-not-real');
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ messaging_product: 'whatsapp', to: '919876543210', type: 'text', text: { preview_url: false, body: 'Hi' } });
    await real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true, template: { name: 'thank_you_en', lang: 'en', params: ['Asha', 'CA'] } });
    expect(JSON.parse(calls[1]!.init.body).template).toEqual({ name: 'thank_you_en', language: { code: 'en' }, components: [{ type: 'body', parameters: [{ type: 'text', text: 'Asha' }, { type: 'text', text: 'CA' }] }] });
    await real.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: '', allowed: true, template: { name: 'hello_world', lang: 'en_US', params: [] } });
    expect(JSON.parse(calls[2]!.init.body).template).toEqual({ name: 'hello_world', language: { code: 'en_US' } });
  });
  it('fails with a status and a code only: no number, no token, no reply text', async () => {
    const calls: { url: string; init: any }[] = [];
    const bad = new LiveWhatsApp(okFetch(calls, { error: { code: 131047, message: 'Re-engagement: +919876543210 test-whatsapp-token-not-real' } }, 400));
    const err = await bad.sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x', allowed: true }).then(() => new Error('it should have failed'), (e: Error) => e);
    expect(err.message).toBe('WhatsApp refused the message (HTTP 400, code 131047)');
    await expect(new LiveWhatsApp((async () => { throw new Error('net +919876543210'); }) as any).sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x', allowed: true })).rejects.toThrow(/^Could not reach WhatsApp$/);
    await expect(new LiveWhatsApp(okFetch(calls, { messages: [] })).sendText({ idempotencyKey: 'k', leadId: 'l', to: '+919876543210', body: 'x', allowed: true })).rejects.toThrow(/no message id/);
    await expect(new LiveWhatsApp(okFetch(calls)).sendText({ idempotencyKey: 'k', leadId: 'l', to: 'abc', body: 'x', allowed: true })).rejects.toThrow(/valid phone/);
  });
  it('sends the test message only to a listed number, only while sending is on, and never in mock mode', async () => {
    const r = await recipient('9876543210', 'Owner'); const id = r.body.data.recipients[0].id;
    expect((await call(A(), 'POST', '/sending/test', { recipientId: id })).body.data).toMatchObject({ sent: false, simulated: true });   // mock mode: nothing is sent
    const spy = new Spy(true); setWhatsAppForTests(spy);
    const off = await call(A(), 'POST', '/sending/test', { recipientId: id }); expect(off.status).toBe(422); expect(off.body.error.message).toMatch(/Switch sending on first/); expect(spy.seen).toHaveLength(0);
    await call(A(), 'PUT', '/sending/enabled', { on: true });
    expect((await call(A(), 'POST', '/sending/test', { recipientId: randomUUID() })).status).toBe(403);
    const sent = await call(A(), 'POST', '/sending/test', { recipientId: id }); expect(sent.status).toBe(200); expect(sent.body.data).toMatchObject({ sent: true });
    expect(spy.seen).toHaveLength(1); expect(spy.seen[0]).toMatchObject({ to: '+919876543210', allowed: true, template: { name: 'hello_world', lang: 'en_US', params: [] } });
    expect((await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Sent a WhatsApp test message'`, [w.businessId])).map((x) => x.target)).toEqual(['Owner']);
  });
});

describe('Timeline WhatsApp steps', () => {
  const setup = async () => { await setBiz(`flow_enabled_at = now() - interval '1 second', demo_speed = true`); };
  const waSteps = (id: string) => q<any>(`select day, status, note, simulated from public.lead_flow_steps where lead_id = $1 and channel = 'whatsapp' order by plan_no, day`, [id]);
  const due = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
  const newLead = async () => { const l = await lead(); await admin.query(`update public.leads set created_at = now() where id = $1`, [l.id]); return l; };
  const linkOf = async (t: string, name = 'thank_you_en', status = 'approved') => call(A(), 'PUT', `/sending/templates/${t}`, { name, status });

  it('queues a real template message for a listed lead with a linked, Meta-approved template, and simulates everything else', async () => {
    await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]);
    const t = await approvedWa({ name: 'Thank you' });
    const mine = await newLead(), other = await newLead();
    await recipient(mine.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true }); await setup();
    const steps0 = await q<any>(`select day, channel, label from public.flow_timeline where business_id = $1 and stage = 'new_lead' and channel = 'whatsapp' order by day`, [w.businessId]);
    expect(steps0.length).toBeGreaterThan(0);
    // rename a library message to match the first step's name, so the step finds it
    await admin.query(`update public.message_templates set name = $2 where id = $1`, [t, steps0[0].label]);
    await tick(); await due(mine.id); await due(other.id);
    // No link yet: simulated, with the reason.
    await tick(); expect((await waSteps(mine.id)).filter((s) => s.status === 'done')[0]).toMatchObject({ simulated: true, note: 'Simulated: no approved WhatsApp template is linked for this step' });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [mine.id]))[0].c).toBe(0);
    // Link it, and plan a fresh lead.
    expect((await linkOf(t)).status).toBe(200);
    const fresh = await newLead(); await recipient(fresh.phone, 'Second');
    await tick(); await due(fresh.id); await tick();
    const done = (await waSteps(fresh.id)).filter((s) => s.status === 'done');
    expect(done[0]).toMatchObject({ simulated: false, note: 'Queued to send to a test number' });
    const m = (await q<any>(`select direction, sender, status, template, body, meta, simulated from public.messages where lead_id = $1`, [fresh.id]))[0];
    expect(m).toMatchObject({ direction: 'out', sender: 'automation', status: 'queued', template: 'thank_you_en', simulated: false });
    expect(m.body).toBe('Sample wording for Send about CA'); expect(m.meta).toMatchObject({ wa_template: 'thank_you_en', wa_lang: 'en', wa_params: ['Send', 'CA'] });
    // A lead that is not on the list: simulated, no message row.
    await due(other.id); await tick();
    expect((await waSteps(other.id)).filter((s) => s.status === 'done')[0]).toMatchObject({ simulated: true });
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [other.id]))[0].c).toBe(0);
    // The worker sends the queued one, for real, and only that one.
    const live = new Spy(true), mock = new Spy(false); await dispatchMessages(new GatedWhatsApp(live, mock));
    expect(live.seen).toHaveLength(1); expect(live.seen[0]!.template).toMatchObject({ name: 'thank_you_en', lang: 'en', params: ['Send', 'CA'] });
  });
  it('stays simulated while the link is pending, rejected, cleared, or the message was edited after linking', async () => {
    await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]);
    const t = await approvedWa(); const steps0 = await q<any>(`select label from public.flow_timeline where business_id = $1 and stage = 'new_lead' and channel = 'whatsapp' order by day`, [w.businessId]);
    await admin.query(`update public.message_templates set name = $2 where id = $1`, [t, steps0[0].label]);
    await setup();
    for (const how of ['pending', 'rejected', 'cleared', 'edited']) {
      const l = await newLead(); await recipient(l.phone, `P ${how}`.slice(0, 40)); await call(A(), 'PUT', '/sending/enabled', { on: true });
      if (how === 'cleared') { await linkOf(t, 'thank_you_en', 'approved'); await linkOf(t, '', 'approved'); }
      else if (how === 'edited') { await linkOf(t, 'thank_you_en', 'approved'); await admin.query(`update public.message_templates set version = version + 1 where id = $1`, [t]); }
      else await linkOf(t, 'thank_you_en', how);
      await tick(); await due(l.id); await tick();
      const st = (await waSteps(l.id)).filter((s) => s.status === 'done')[0]; expect(st, how).toMatchObject({ simulated: true });
      expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1`, [l.id]))[0].c, how).toBe(0);
    }
  });
  it('checks what can be linked', async () => {
    await admin.query(`delete from public.message_templates where business_id = $1`, [w.businessId]);
    const t = await approvedWa(); const draft = (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, parts, status, is_sample) values ($1, 'whatsapp', 'interested', 'Draft one', 'en', '["x"]'::jsonb, 'draft', true) returning id`, [w.businessId]))[0]!.id;
    expect((await linkOf(t, 'Bad Name')).status).toBe(422);
    expect((await linkOf(t, 'ok_name', 'weird')).status).toBe(422);
    expect((await linkOf(draft, 'ok_name')).status).toBe(422);
    expect((await call(M(), 'PUT', `/sending/templates/${t}`, { name: 'ok_name', status: 'approved' })).status).toBe(403);
    expect((await linkOf(randomUUID())).status).toBe(403);
    expect((await linkOf(t, 'ok_name')).body.data.templates.find((x: any) => x.id === t)).toMatchObject({ linkName: 'ok_name', linkStatus: 'approved', linkValid: true });
    await admin.query(`update public.message_templates set version = version + 1 where id = $1`, [t]);
    expect((await call(A(), 'GET', '/sending')).body.data.templates.find((x: any) => x.id === t)).toMatchObject({ linkValid: false });
  });
});

describe('what Meta tells us', () => {
  const sign = (raw: string, secret = 'test-whatsapp-app-secret-1234') => 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
  const hook = async (payload: unknown, o: { sig?: string | null; raw?: string } = {}) => {
    const raw = o.raw ?? JSON.stringify(payload); const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (o.sig !== null) headers['x-hub-signature-256'] = o.sig ?? sign(raw);
    const r = await app.request('/api/v1/hooks/whatsapp', { method: 'POST', headers, body: raw }); return { status: r.status, body: await r.json() as any };
  };
  const incoming = (from: string, text: string, id = 'wamid.' + randomUUID()) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '1234567890' }, messages: [{ id, from, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }] } }] }] });
  const statusOf = (id: string, status: string, code?: number) => ({ object: 'whatsapp_business_account', entry: [{ changes: [{ value: { metadata: { phone_number_id: '1234567890' }, statuses: [{ id, status, ...(code ? { errors: [{ code }] } : {}) }] } }] }] });

  it('answers Meta\'s address check only with the right text', async () => {
    const get = (qs: string) => app.request(`/api/v1/hooks/whatsapp?${qs}`);
    const ok = await get('hub.mode=subscribe&hub.verify_token=test-whatsapp-verify-token-1234&hub.challenge=12345'); expect(ok.status).toBe(200); expect(await ok.text()).toBe('12345');
    expect((await get('hub.mode=subscribe&hub.verify_token=wrong-wrong-wrong-wrong&hub.challenge=12345')).status).toBe(403);
    expect((await get('hub.mode=subscribe&hub.challenge=12345')).status).toBe(403);
    expect((await get('hub.mode=other&hub.verify_token=test-whatsapp-verify-token-1234&hub.challenge=1')).status).toBe(403);
  });
  it('refuses a call that is unsigned, wrongly signed or signed over other bytes', async () => {
    const p = incoming('919876543210', 'Yes');
    expect((await hook(p, { sig: null })).status).toBe(401);
    expect((await hook(p, { sig: sign(JSON.stringify(p), 'another-secret-another-secret') })).status).toBe(401);
    expect((await hook(p, { sig: 'sha256=zz' })).status).toBe(401);
    expect((await hook(p, { sig: sign(JSON.stringify(p) + ' ') })).status).toBe(401);
    expect((await hook({}, { raw: 'not json', sig: sign('not json') })).status).toBe(400);
  });
  it('turns a lead\'s reply into the normal reply handling: Yes moves them, Stop stops everything', async () => {
    const l = await lead(); await admin.query(`update public.leads set stage = 'ai_calling' where id = $1`, [l.id]);
    const yes = await hook(incoming(`91${l.phone}`, 'Yes please')); expect(yes.status).toBe(200); expect(yes.body.data).toMatchObject({ received: 1, unmatched: 0 });
    expect((await q<any>(`select stage from public.leads where id = $1`, [l.id]))[0].stage).toBe('qualified');
    const row = (await q<any>(`select direction, sender, body, simulated from public.messages where lead_id = $1 and direction = 'in'`, [l.id]))[0]; expect(row).toMatchObject({ sender: 'lead', body: 'Yes please', simulated: false });
    const id = 'wamid.same-one'; await hook(incoming(`91${l.phone}`, 'hello', id));
    expect((await hook(incoming(`91${l.phone}`, 'hello', id))).body.data).toMatchObject({ received: 0, duplicate: 1 });   // Meta sends the same call again: applied once
    const stop = await hook(incoming(`91${l.phone}`, 'STOP')); expect(stop.status).toBe(200);
    expect((await q<any>(`select opted_out_at, stage from public.leads where id = $1`, [l.id]))[0]).toMatchObject({ stage: 'lost' });
    expect((await q<any>(`select opted_out_at from public.leads where id = $1`, [l.id]))[0].opted_out_at).not.toBeNull();
  });
  it('reads a tap on a carousel button as the button\'s own words, a normal reply from that lead', async () => {
    const l = await lead(); await admin.query(`update public.leads set stage = 'ai_calling' where id = $1`, [l.id]);
    const tap = incoming(`91${l.phone}`, 'x'); const m = tap.entry[0]!.changes[0]!.value.messages![0] as any; m.text = undefined; m.type = 'button'; m.button = { payload: 'c1b0', text: 'Tell me more' };
    expect((await hook(tap)).body.data).toMatchObject({ received: 1, unmatched: 0, ignored: 0 });
    expect((await q<any>(`select body, sender, simulated from public.messages where lead_id = $1 and direction = 'in'`, [l.id]))[0]).toMatchObject({ body: 'Tell me more', sender: 'lead', simulated: false });
    expect((await q<any>(`select stage from public.leads where id = $1`, [l.id]))[0].stage).toBe('qualified');   // "Tell me more" is one of the Yes words, so the tap is treated like typing it
    const payloadOnly = incoming(`91${l.phone}`, 'x'); const p = payloadOnly.entry[0]!.changes[0]!.value.messages![0] as any; p.text = undefined; p.button = { payload: 'c0b0' };
    expect((await hook(payloadOnly)).body.data).toMatchObject({ received: 0, ignored: 1 });   // the payload code alone is never shown as a lead's words
  });
  it('ignores what it cannot match or read, and a call for another number id', async () => {
    expect((await hook(incoming('919000000001', 'Hello'))).body.data).toMatchObject({ unmatched: 1, received: 0 });
    const img = incoming('919000000001', 'x'); (img.entry[0]!.changes[0]!.value.messages![0] as any).text = undefined; (img.entry[0]!.changes[0]!.value.messages![0] as any).type = 'image';
    expect((await hook(img)).body.data).toMatchObject({ ignored: 1 });
    const elsewhere = incoming('919000000001', 'Hello'); elsewhere.entry[0]!.changes[0]!.value.metadata.phone_number_id = '999'; expect((await hook(elsewhere)).body.data).toMatchObject({ ignored: 1, unmatched: 0 });
    expect((await hook({ object: 'page', entry: [] })).body.data).toMatchObject({ ignored: true });
  });
  it('records delivery on the message we sent, never moving it backwards, and marks a failure', async () => {
    const l = await lead(); await recipient(l.phone, 'Owner'); await call(A(), 'PUT', '/sending/enabled', { on: true });
    const a = await queued(l.id); const live = new Spy(true); await dispatchMessages(new GatedWhatsApp(live, new Spy(false)));
    const ref = (await msg(a)).provider_ref as string;
    await hook(statusOf(ref, 'delivered')); expect((await msg(a)).delivery).toBe('delivered');
    await hook(statusOf(ref, 'sent')); expect((await msg(a)).delivery).toBe('delivered');
    await hook(statusOf(ref, 'read')); expect((await msg(a)).delivery).toBe('read');
    await hook(statusOf(ref, 'delivered')); expect((await msg(a)).delivery).toBe('read');
    const l2 = await lead(); await recipient(l2.phone, 'Second'); const b = await queued(l2.id); await dispatchMessages(new GatedWhatsApp(new Spy(true), new Spy(false)));
    const ref2 = (await msg(b)).provider_ref as string;
    await hook(statusOf(ref2, 'failed', 131026));
    expect(await msg(b)).toMatchObject({ status: 'failed', delivery: 'failed', last_error: 'WhatsApp could not deliver this message (code 131026)' });
    expect((await hook(statusOf('wamid.unknown', 'read'))).status).toBe(200);
  });
  it('does not touch a simulated message', async () => {
    const l = await lead(); const a = await queued(l.id); await dispatchMessages(new GatedWhatsApp(new Spy(true), new Spy(false)));
    const ref = (await msg(a)).provider_ref as string; await hook(statusOf(ref, 'read')); expect((await msg(a)).delivery).toBeNull();
  });
});
