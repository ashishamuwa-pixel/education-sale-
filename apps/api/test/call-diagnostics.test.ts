import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Handoff } from '@crm/shared';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { setEngineForTests } from '../src/engine';
import { BolifyEngine } from '../src/engine/bolify/engine';
import { MockEngine } from '../src/engine/mock/engine';
import { resetCallLogForTests } from '../src/engine/calllog';
import type { FetchFn } from '../src/engine/bolify/client';
import { workerTick } from '../src/worker';
import { FakeClock, admin, api, app, ist, makeWorld, nextPhone, post, q, type World } from './support/helpers';

// The AI calling workflow from a new lead to the AI Calls screen, with the structured log lines it writes.
// Nothing here touches the network: every Bolify request goes to a fake fetch, the key below is not a real key, and the people are made up.
const KEY = 'test-key-not-a-real-key-123';
const SECRET = 'bolify-callback-secret-bolify-callback-secret';
let w: World;
let clock: FakeClock;
let fetchMock: ReturnType<typeof vi.fn<FetchFn>>;
let logs: string[] = [];
const lines = () => logs.map((l) => { try { return JSON.parse(l) as Record<string, any>; } catch { return null; } }).filter((x): x is Record<string, any> => !!x && x.component === 'calls');
const events = (name: string) => lines().filter((l) => l.event === name);
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });

const setEnv = (over: Record<string, string | undefined> = {}) => {
  const base: Record<string, string | undefined> = { ENGINE_MODE: 'bolify', BOLIFY_API_KEY: KEY, BOLIFY_ASSISTANT_ID: 'assistant-test', BOLIFY_DIALER_ID: 'dialer-test', BOLIFY_WEBHOOK_SECRET: SECRET, BOLIFY_BASE_URL: undefined };
  for (const [k, v] of Object.entries({ ...base, ...over })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  resetEnvForTests();
};
const useEngine = (impl: FetchFn = async () => reply(200, { id: 'prov-' + randomUUID().slice(0, 8), status: 'queued' })) => {
  fetchMock = vi.fn<FetchFn>(impl);
  setEngineForTests(new BolifyEngine({ fetch: fetchMock, clock }));
};

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => {
  for (const k of ['BOLIFY_API_KEY', 'BOLIFY_ASSISTANT_ID', 'BOLIFY_DIALER_ID', 'BOLIFY_WEBHOOK_SECRET', 'BOLIFY_BASE_URL']) delete process.env[k];
  process.env.ENGINE_MODE = 'mock'; resetEnvForTests(); setEngineForTests(undefined); await closePool(); await admin.end();
});
beforeEach(async () => {
  await admin.query(`update public.engine_handoffs set status = 'sent' where status in ('pending', 'sending')`);
  await admin.query(`update public.call_attempts set status = 'cancelled' where status in ('queued', 'retry_pending', 'sending')`);
  clock = new FakeClock(ist('2030-01-07T11:00:00'));   // a Monday, inside the calling window
  logs = []; resetCallLogForTests();
  for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.join(' ')); });
  setEnv(); useEngine();
});
afterEach(() => { vi.restoreAllMocks(); });

const addLead = async (name = 'Asha Patil Shah') => {
  const phone = nextPhone();
  expect((await post(w.source, { name, phone, language: 'Hindi', course: 'CA', message: 'Fees?' })).status).toBe(202);
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
  return { id, phone };
};
const attempts = (leadId: string) => q<{ id: string; attempt: number; status: string; provider_call_id: string | null; http_status: number | null; failure_reason: string | null; scheduled_at: Date }>(
  `select id, attempt, status, provider_call_id, http_status, failure_reason, scheduled_at from public.call_attempts where lead_id = $1 order by attempt`, [leadId]);
const tickAt = (t: string) => { clock.set(ist(t)); return workerTick(); };
const handoff = (leadId: string, over: Partial<Handoff['lead']> = {}): Handoff => ({
  idempotencyKey: randomUUID(), reason: 'created', control: 'automation',
  lead: { id: leadId, businessId: w.businessId, name: 'Asha Patil', phone: '+919876543210', email: null, language: 'hi', courseId: null, courseName: null, brochureUrl: null, source: 'website_form', enquiryMessage: null, ...over },
  policy: { callWindow: { start: '09:00', end: '20:00' }, firstCallDelayMinutes: 2, retries: { max: 3, spanHours: 48 }, followUpDays: [1, 3, 7, 15, 21], silenceCloseDays: 3, languages: ['en', 'hi', 'mr'], demoSpeed: false },
});
const tool = (body: unknown) => app.request('/api/v1/hooks/bolify-tool', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` }, body: JSON.stringify(body) });
const noSecrets = (...personal: string[]) => {
  const all = logs.join('\n');
  expect(all).not.toContain(KEY); expect(all).not.toContain(SECRET);
  for (const p of personal) expect(all).not.toContain(p);
};

describe('a new lead during calling hours, from capture to the AI Calls screen', () => {
  it('is scheduled 2 minutes out, sent to Bolify once due, recorded when the AI reports, and shown on the AI Calls screen, all under one correlation id', async () => {
    const { id, phone } = await addLead('Asha Patil Shah');
    await tickAt('2030-01-07T11:00:00');

    // scheduled: one attempt, due 2 minutes after the lead arrived, with a log line that names it
    const [a] = await attempts(id);
    expect(a).toMatchObject({ attempt: 1, status: 'queued' });
    expect(a!.scheduled_at.toISOString()).toBe(ist('2030-01-07T11:02:00').toISOString());
    const scheduled = events('call.scheduled');
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]).toMatchObject({ correlationId: a!.id, leadId: id, delayMinutes: 2, deferredByWindow: false, scheduledAt: ist('2030-01-07T11:02:00').toISOString(), level: 'info' });
    expect(fetchMock).not.toHaveBeenCalled();   // not before it is due

    // due: the request goes out, valid and complete
    await tickAt('2030-01-07T11:03:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://api.bolifyai.com/api/v1/playground/call');
    expect(init.headers).toMatchObject({ 'x-api-key': KEY, 'content-type': 'application/json' });
    expect(JSON.parse(init.body as string)).toEqual({ first_name: 'Asha', last_name: 'Patil Shah', email: '', phone_number: ['+91' + phone], assistant_id: 'assistant-test', dialer_id: 'dialer-test', description: '' });
    expect(events('call.sending')[0]).toMatchObject({ correlationId: a!.id, leadId: id, attempt: 1 });
    expect(events('call.submitted')[0]).toMatchObject({ correlationId: a!.id, leadId: id, http: 200, providerCallId: 'present', responseKeys: ['id', 'status'] });
    expect(await attempts(id)).toMatchObject([{ status: 'submitted', http_status: 200, provider_call_id: expect.stringMatching(/^prov-/) }]);

    // the AI reports during the call: the webhook is logged under the same id and the call is recorded
    const res = await tool({ phone, outcome: 'interested_now', summary: 'Wants the weekend batch.' });
    expect(res.status).toBe(200);
    expect(events('call.webhook').find((l) => l.outcome === 'applied')).toMatchObject({ source: 'bolify-tool', correlationId: a!.id, leadId: id, finalStatus: 'answered', http: 200 });
    expect(await attempts(id)).toMatchObject([{ status: 'completed' }]);

    // the AI Calls screen reads the same record
    const list = await (await api(w.people.admin!.id, 'GET', '/calls')).json() as any;
    const mine = list.data.items.filter((c: any) => c.leadId === id);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: 'answered', attempt: 1, simulated: false });
    const reqs = await (await api(w.people.admin!.id, 'GET', '/calls/attempts')).json() as any;
    expect(reqs.data.items.find((c: any) => c.leadId === id)).toMatchObject({ status: 'completed' });

    // nothing personal or secret in any log line
    noSecrets(phone, 'Asha', 'Patil', 'Wants the weekend');
  });

  it('a lead arriving at night is scheduled for 9 AM India time, says so in the log, and nothing goes out before then', async () => {
    clock.set(ist('2030-01-07T22:30:00'));
    const { id } = await addLead();
    await tickAt('2030-01-07T22:30:00');
    const [a] = await attempts(id);
    expect(a!.scheduled_at.toISOString()).toBe(ist('2030-01-08T09:00:00').toISOString());
    expect(events('call.scheduled')[0]).toMatchObject({ correlationId: a!.id, deferredByWindow: true, scheduledAt: ist('2030-01-08T09:00:00').toISOString() });
    await tickAt('2030-01-08T02:00:00');
    await tickAt('2030-01-08T08:59:00');
    expect(fetchMock).not.toHaveBeenCalled();
    await tickAt('2030-01-08T09:01:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('what is logged when a call cannot go ahead', () => {
  it('an invalid phone number is logged as "refused", with its category, and never sent', async () => {
    const { id } = await addLead();
    await new BolifyEngine({ fetch: fetchMock, clock }).captureLead(handoff(id, { phone: '98765' }));
    expect(events('call.refused')[0]).toMatchObject({ leadId: id, category: 'invalid_lead', level: 'warn' });
    expect(await attempts(id)).toMatchObject([{ status: 'cancelled', failure_reason: expect.stringContaining('phone number is not valid') }]);
    await tickAt('2030-01-07T11:10:00');
    expect(fetchMock).not.toHaveBeenCalled();
    noSecrets('98765');
  });

  it('a missing API key is logged once by name, the value is never printed, and the lead is not lost', async () => {
    setEnv({ BOLIFY_API_KEY: undefined });
    const { id } = await addLead();
    await tickAt('2030-01-07T11:00:00');
    await tickAt('2030-01-07T11:05:00');
    const w1 = events('call.blocked_not_configured');
    expect(w1.length).toBe(1);   // said once, not every five seconds
    expect(w1[0]).toMatchObject({ level: 'warn', missing: ['BOLIFY_API_KEY'] });
    expect((await q(`select status from public.engine_handoffs where lead_id = $1`, [id]))[0]!.status).toBe('pending');
    expect(fetchMock).not.toHaveBeenCalled();
    setEnv({ BOLIFY_API_KEY: undefined, BOLIFY_DIALER_ID: undefined }); resetCallLogForTests(); logs = [];
    await tickAt('2030-01-07T11:10:00');
    expect(events('call.blocked_not_configured')[0]).toMatchObject({ missing: ['BOLIFY_API_KEY', 'BOLIFY_DIALER_ID'] });
    noSecrets();
  });

  it.each([
    [401, 'auth', false, 'failed'], [500, 'provider_error', false, 'failed'], [400, 'rejected', false, 'failed'], [429, 'rate_limited', true, 'retry_pending'],
  ])('a provider answer of HTTP %i is logged as %s (retry scheduled: %s) and recorded on the request', async (status, category, retry, recorded) => {
    useEngine(async () => reply(status, { error: 'secret provider words' }));
    const { id, phone } = await addLead();
    await tickAt('2030-01-07T11:00:00'); await tickAt('2030-01-07T11:03:00');
    const f = events('call.failed');
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ leadId: id, category, http: status, retryScheduled: retry });
    expect((await attempts(id)).map((r) => r.status)).toContain(recorded);
    noSecrets(phone, 'secret provider words');
  });

  it('a timeout is logged as "timeout" and is not retried on its own', async () => {
    useEngine(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    const { id } = await addLead();
    await tickAt('2030-01-07T11:00:00'); await tickAt('2030-01-07T11:03:00');
    expect(events('call.failed')[0]).toMatchObject({ leadId: id, category: 'timeout', http: null, retryScheduled: false });
    expect(await attempts(id)).toMatchObject([{ status: 'failed' }]);
    await tickAt('2030-01-07T11:20:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('duplicates', () => {
  it('the same lead handed over twice is logged as a duplicate and calls once', async () => {
    const { id } = await addLead();
    const e = new BolifyEngine({ fetch: fetchMock, clock });
    await e.captureLead(handoff(id)); await e.captureLead(handoff(id));
    expect(events('call.scheduled')).toHaveLength(1);
    expect(events('call.duplicate_ignored')).toHaveLength(1);
    expect(await attempts(id)).toHaveLength(1);
    await tickAt('2030-01-07T11:10:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('the webhooks are visible in the log', () => {
  it('a wrong secret and a report for a number with no waiting call are logged without the number', async () => {
    const { phone } = await addLead();
    expect((await app.request('/api/v1/hooks/bolify-tool', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong' }, body: JSON.stringify({ phone, outcome: 'callback' }) })).status).toBe(401);
    expect((await tool({ phone, outcome: 'callback' })).status).toBe(404);
    expect(events('call.webhook').map((l) => l.outcome)).toEqual(['refused_secret', 'no_waiting_call']);
    noSecrets(phone);
  });
  it('Bolify\'s own callback is logged as received and NOT applied, so nobody thinks results arrive that way', async () => {
    const res = await app.request('/api/v1/hooks/bolify', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ any: 'thing' }) });
    expect(res.status).toBe(200);
    expect(events('call.webhook')[0]).toMatchObject({ source: 'bolify-callback', http: 200, applied: false });
  });
});

describe('the server says which engine it is running', () => {
  const get = async (path: string) => (await (await api(w.people.admin!.id, 'GET', path)).json() as any).data;
  it('health shows the mode, and a server left on "mock" says it places no real call', async () => {
    expect((await (await app.request('/api/v1/health')).json() as any).data).toEqual({ ok: true, engine: 'bolify' });
    setEnv({ ENGINE_MODE: 'mock' }); setEngineForTests(new MockEngine());
    expect((await (await app.request('/api/v1/health')).json() as any).data).toEqual({ ok: true, engine: 'mock' });
    expect((await get('/calls')).engine).toEqual({ mode: 'mock', ready: false, missing: [] });
  });
  it('the AI Calls data says whether Bolify is ready, or which settings (by name) are missing', async () => {
    expect((await get('/calls')).engine).toEqual({ mode: 'bolify', ready: true, missing: [] });
    setEnv({ BOLIFY_API_KEY: undefined });
    expect((await get('/calls')).engine).toEqual({ mode: 'bolify', ready: false, missing: ['BOLIFY_API_KEY'] });
    expect(JSON.stringify(await get('/calls'))).not.toContain(KEY);
  });
});
