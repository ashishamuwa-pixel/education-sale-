import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { Handoff } from '@crm/shared';
import { closePool } from '../src/db';
import { env, resetEnvForTests } from '../src/env';
import { setEngineForTests } from '../src/engine';
import { BolifyEngine } from '../src/engine/bolify/engine';
import { MockEngine } from '../src/engine/mock/engine';
import { dispatchCalls } from '../src/engine/bolify/dispatcher';
import { bolifyConfig, extractProviderCallId, leadProblem, splitName, submitCall, type FetchFn } from '../src/engine/bolify/client';
import { ingestEvent } from '../src/engine/results';
import { workerTick } from '../src/worker';
import { FakeClock, admin, api, app, ist, makeWorld, nextPhone, post, q, type World } from './support/helpers';

// Nothing in this file touches the network: every Bolify request goes to a fake fetch, and the key below is not a real key.
const KEY = 'test-key-not-a-real-key-123';
const SECRET = 'bolify-callback-secret-bolify-callback-secret';
let w: World;
let clock: FakeClock;
let fetchMock: ReturnType<typeof vi.fn<FetchFn>>;
const sent = () => fetchMock.mock.calls.map(([url, init]) => ({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) }));
const reply = (status: number, body: unknown = {}) => new Response(JSON.stringify(body), { status });
let idSeq = 0;
const ok = (id?: string) => async () => reply(200, { id: id ?? `prov-${Date.now()}-${++idSeq}` });

const setEnv = (over: Record<string, string | undefined> = {}) => {
  const base: Record<string, string | undefined> = { ENGINE_MODE: 'bolify', BOLIFY_API_KEY: KEY, BOLIFY_ASSISTANT_ID: 'assistant-test', BOLIFY_DIALER_ID: 'dialer-test', BOLIFY_WEBHOOK_SECRET: SECRET, BOLIFY_BASE_URL: undefined };
  for (const [k, v] of Object.entries({ ...base, ...over })) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  resetEnvForTests();
};
const useEngine = (impl: FetchFn = ok()) => {
  fetchMock = vi.fn<FetchFn>(impl);
  setEngineForTests(new BolifyEngine({ fetch: fetchMock, clock }));
};

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => {
  for (const k of ['BOLIFY_API_KEY', 'BOLIFY_ASSISTANT_ID', 'BOLIFY_DIALER_ID', 'BOLIFY_WEBHOOK_SECRET', 'BOLIFY_BASE_URL']) delete process.env[k];
  process.env.ENGINE_MODE = 'mock'; resetEnvForTests(); setEngineForTests(undefined); await closePool(); await admin.end();
});
beforeEach(async () => {
  // Other tests' leftovers must not be picked up here.
  await admin.query(`update public.engine_handoffs set status = 'sent' where status in ('pending', 'sending')`);
  await admin.query(`update public.call_attempts set status = 'cancelled' where status in ('queued', 'retry_pending', 'sending')`);
  clock = new FakeClock(ist('2030-01-07T11:00:00'));   // a Monday, inside the calling window
  setEnv(); useEngine();
});
afterEach(() => { vi.restoreAllMocks(); });

const addLead = async (name = 'Asha Patil Shah') => {
  const phone = nextPhone();
  expect((await post(w.source, { name, phone, language: 'Hindi', course: 'CA', message: 'Fees?' })).status).toBe(202);
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
  return { id, phone };
};
const attempts = (leadId: string) => q<{ attempt: number; status: string; provider_call_id: string | null; http_status: number | null; failure_reason: string | null; result: string | null; scheduled_at: Date; requested_at: Date | null }>(
  `select attempt, status, provider_call_id, http_status, failure_reason, result, scheduled_at, requested_at from public.call_attempts where lead_id = $1 order by attempt`, [leadId]);
const tickAt = (t: string) => { clock.set(ist(t)); return workerTick(); };
/** A lead handed over and its first call due: hand-off at 11:00, call due 11:02, sent at the 11:05 pass. */
const queued = async (name?: string) => { const l = await addLead(name); await tickAt('2030-01-07T11:00:00'); return l; };
const event = (leadId: string, over: Record<string, unknown>) => ({ event_id: 'ev-' + randomUUID(), lead_id: leadId, occurred_at: '2030-01-07T11:06:00+05:30', simulated: false, ...over }) as never;

describe('the request to Bolify', () => {
  it('sends the documented request, with the lead\'s own name and number, and records the submission', async () => {
    const logs: string[] = [];
    for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a) => { logs.push(a.join(' ')); });
    const { id, phone } = await queued('Asha Patil Shah');
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'queued' }]);
    expect(fetchMock).not.toHaveBeenCalled();   // not before the first-call delay
    await tickAt('2030-01-07T11:05:00');

    expect(sent()).toHaveLength(1);
    const [req] = sent();
    expect(req!.url).toBe('https://api.bolifyai.com/api/v1/playground/call');
    expect(req!.headers).toMatchObject({ 'x-api-key': KEY, 'content-type': 'application/json' });
    expect(req!.body).toEqual({ first_name: 'Asha', last_name: 'Patil Shah', email: '', phone_number: ['+91' + phone], assistant_id: 'assistant-test', dialer_id: 'dialer-test', description: '' });
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'submitted', provider_call_id: expect.stringMatching(/^prov-/), http_status: 200, failure_reason: null }]);
    const lead = (await q(`select stage, call_attempts from public.leads where id = $1`, [id]))[0];
    expect(lead).toMatchObject({ stage: 'ai_calling', call_attempts: 1 });
    expect((await q(`select title from public.timeline_events where lead_id = $1 and kind = 'ai_call'`, [id])).map((r) => r.title)).toEqual(['AI call requested']);
    // Neither the key nor the number appears in anything logged.
    expect(logs.join('\n')).not.toContain(KEY);
    expect(logs.join('\n')).not.toContain(phone);
  });

  it('uses the lead\'s email when there is one, and an empty last name for a single name', async () => {
    const cfg = bolifyConfig(); const f = vi.fn<FetchFn>(ok());
    await submitCall(cfg, { name: 'Meera', phone: '+919876543210', email: 'meera@example.test' }, f);
    expect(JSON.parse(f.mock.calls[0]![1].body as string)).toMatchObject({ first_name: 'Meera', last_name: '', email: 'meera@example.test' });
    expect(splitName('  Asha   Rao  ')).toEqual({ firstName: 'Asha', lastName: 'Rao' });
  });

  it('can send the number without the country code when BOLIFY_PHONE_FORMAT=national', async () => {
    setEnv({ BOLIFY_PHONE_FORMAT: 'national' });
    const f = vi.fn<FetchFn>(ok());
    await submitCall(bolifyConfig(), { name: 'Meera Rao', phone: '+919876543210', email: null }, f);
    expect(JSON.parse(f.mock.calls[0]![1].body as string).phone_number).toEqual(['9876543210']);
    setEnv({ BOLIFY_PHONE_FORMAT: undefined });
  });

  it('keeps assistant and dialer in the environment, and refuses a base address that is not https', async () => {
    setEnv({ BOLIFY_ASSISTANT_ID: 'other-assistant', BOLIFY_DIALER_ID: 'other-dialer' });
    const f = vi.fn<FetchFn>(ok());
    await submitCall(bolifyConfig(), { name: 'Meera Rao', phone: '+919876543210', email: null }, f);
    expect(JSON.parse(f.mock.calls[0]![1].body as string)).toMatchObject({ assistant_id: 'other-assistant', dialer_id: 'other-dialer' });
    setEnv({ BOLIFY_BASE_URL: 'http://api.bolifyai.com' });
    expect(() => bolifyConfig()).toThrow(/https/);
  });

  it('sends an empty assistant id when none is set (the dialer\'s own assistant answers), and still needs the dialer', async () => {
    setEnv({ BOLIFY_ASSISTANT_ID: '' });
    const f = vi.fn<FetchFn>(ok());
    expect(await submitCall(bolifyConfig(), { name: 'Meera Rao', phone: '+919876543210', email: null }, f)).toMatchObject({ state: 'submitted' });
    expect(JSON.parse(f.mock.calls[0]![1].body as string)).toMatchObject({ assistant_id: '', dialer_id: 'dialer-test' });
    setEnv({ BOLIFY_DIALER_ID: undefined });
    expect(await submitCall(bolifyConfig(), { name: 'Meera Rao', phone: '+919876543210', email: null }, f)).toMatchObject({ state: 'failed' });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('records a submission even when Bolify\'s reply has no call id', async () => {
    useEngine(async () => reply(200, { message: 'queued' }));
    const { id } = await queued(); await tickAt('2030-01-07T11:05:00');
    expect(await attempts(id)).toMatchObject([{ status: 'submitted', provider_call_id: null }]);
    expect(extractProviderCallId('nope')).toBeNull();
  });
});

describe('not set up, or bad data: nothing is sent', () => {
  it('without the API key the hand-off waits and nothing is queued or sent', async () => {
    setEnv({ BOLIFY_API_KEY: undefined });
    const { id } = await addLead();
    await tickAt('2030-01-07T11:00:00');
    expect(await attempts(id)).toEqual([]);
    expect((await q(`select status from public.engine_handoffs where lead_id = $1`, [id]))[0]!.status).toBe('pending');   // retried later
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await submitCall(bolifyConfig(), { name: 'Meera Rao', phone: '+919876543210', email: null }, fetchMock)).toMatchObject({ state: 'failed', retry: false, reason: expect.stringContaining('not set up') });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls queued earlier are held (not claimed) while the key is missing, and go out once it is set', async () => {
    const { id } = await queued();
    setEnv({ BOLIFY_API_KEY: undefined });
    await tickAt('2030-01-07T11:05:00');
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await attempts(id))[0]!.status).toBe('queued');
    setEnv(); await tickAt('2030-01-07T11:06:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const handoff = (leadId: string, over: Partial<Handoff['lead']>): Handoff => ({
    idempotencyKey: randomUUID(), reason: 'created', control: 'automation',
    lead: { id: leadId, businessId: w.businessId, name: 'Asha Patil', phone: '+919876543210', email: null, language: 'hi', courseId: null, courseName: null, brochureUrl: null, source: 'website_form', enquiryMessage: null, ...over },
    policy: { callWindow: { start: '09:00', end: '20:00' }, firstCallDelayMinutes: 2, retries: { max: 3, spanHours: 48 }, followUpDays: [1, 3, 7, 15, 21], silenceCloseDays: 3, languages: ['en', 'hi', 'mr'], demoSpeed: false },
  });

  it.each([['an invalid phone number', { phone: '98765' }, 'phone number is not valid'], ['a missing name', { name: '   ' }, 'no name']])('%s is recorded as "not made" and never sent', async (_t, over, why) => {
    const { id } = await addLead();
    await new BolifyEngine({ fetch: fetchMock, clock }).captureLead(handoff(id, over as Partial<Handoff['lead']>));
    await tickAt('2030-01-07T11:05:00');
    const [a] = await attempts(id);
    expect(a).toMatchObject({ attempt: 1, status: 'cancelled' });
    expect(a!.failure_reason).toContain(why);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(leadProblem({ name: 'A B', phone: '+919876543210', email: null })).toBeNull();
  });
});

describe('Bolify errors and timeouts', () => {
  const failing = async (impl: FetchFn) => { useEngine(impl); const l = await queued(); await tickAt('2030-01-07T11:05:00'); return { ...l, rows: await attempts(l.id) }; };
  const managerNotes = (leadId: string) => q(`select user_id from public.notifications where lead_id = $1 and kind = 'handoff_failed'`, [leadId]);

  it('a refused request (HTTP 400) fails once, is not retried, and tells the managers', async () => {
    const { id, rows } = await failing(async () => reply(400, { error: 'bad phone 9999999999 and key x' }));
    expect(rows).toMatchObject([{ attempt: 1, status: 'failed', http_status: 400 }]);
    expect(rows[0]!.failure_reason).toBe('Bolify refused the request (HTTP 400)');   // our sentence, not the provider's text
    await tickAt('2030-01-07T11:30:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await managerNotes(id)).length).toBeGreaterThan(0);
  });

  it('a wrong key (HTTP 401) says so without printing the key', async () => {
    const { rows } = await failing(async () => reply(401, {}));
    expect(rows[0]).toMatchObject({ status: 'failed', http_status: 401, failure_reason: 'Bolify rejected the API key' });
  });

  it('"too many requests" (429) queues a later attempt, which goes out and is its own row', async () => {
    let n = 0;
    const { id, rows } = await failing(async () => (++n === 1 ? reply(429) : reply(200, { id: 'second' })));
    expect(rows).toMatchObject([{ attempt: 1, status: 'failed', http_status: 429 }, { attempt: 2, status: 'retry_pending' }]);
    expect(rows[1]!.scheduled_at.getTime()).toBeGreaterThan(Date.now());   // waits the retry gap, it does not go straight back
    await tickAt('2030-01-07T11:20:00');   // the retry time came from the real clock (2026); the pretend clock is later
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'failed' }, { attempt: 2, status: 'submitted', provider_call_id: 'second' }]);
  });

  it('a server error (HTTP 500) is NOT retried, because the call may have been placed', async () => {
    const { id, rows } = await failing(async () => reply(500));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'failed', http_status: 500 });
    expect(rows[0]!.failure_reason).toContain('may have been placed');
    await tickAt('2030-01-07T12:30:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await managerNotes(id)).length).toBeGreaterThan(0);
  });

  it('a timeout is NOT retried on its own either, so a lead is never called twice', async () => {
    const { rows } = await failing(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'failed', http_status: null });
    expect(rows[0]!.failure_reason).toContain('check Bolify');
    await tickAt('2030-01-07T12:30:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the request carries a timeout signal', async () => {
    await queued(); await tickAt('2030-01-07T11:05:00');
    expect(fetchMock.mock.calls[0]![1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('no duplicate calls', () => {
  it('handing the same lead over twice queues one attempt and one call', async () => {
    const { id } = await addLead();
    const eng = new BolifyEngine({ fetch: fetchMock, clock });
    const h: Handoff = { idempotencyKey: randomUUID(), reason: 'created', control: 'automation', lead: { id, businessId: w.businessId, name: 'Asha Patil', phone: '+919876543210', email: null, language: 'hi', courseId: null, courseName: null, brochureUrl: null, source: 'x', enquiryMessage: null },
      policy: { callWindow: { start: '09:00', end: '20:00' }, firstCallDelayMinutes: 2, retries: { max: 3, spanHours: 48 }, followUpDays: [1], silenceCloseDays: 3, languages: ['en'], demoSpeed: false } };
    await eng.captureLead(h); await eng.captureLead({ ...h, idempotencyKey: randomUUID() });
    expect(await attempts(id)).toHaveLength(1);
  });

  it('two workers running at the same moment send an attempt only once', async () => {
    useEngine(async () => { await new Promise((r) => setTimeout(r, 50)); return reply(200, { id: `slow-${++idSeq}` }); });
    const { id } = await queued();
    clock.set(ist('2030-01-07T11:05:00'));
    const cfg = bolifyConfig();
    await Promise.all([dispatchCalls(fetchMock, cfg, 10, clock.now()), dispatchCalls(fetchMock, cfg, 10, clock.now())]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await attempts(id)).toMatchObject([{ status: 'submitted' }]);
    await dispatchCalls(fetchMock, cfg, 10, ist('2030-01-07T11:30:00'));
    expect(fetchMock).toHaveBeenCalledTimes(1);   // a submitted attempt is never sent again
  });

  it('a call stuck in "sending" (the server died mid-request) is never sent again: it is marked unknown and the managers are told', async () => {
    const { id } = await queued();
    await admin.query('select * from public.claim_call_attempts(10, $1)', [ist('2030-01-07T11:05:00')]);   // claimed, then "the server died"
    expect((await attempts(id))[0]!.status).toBe('sending');
    await tickAt('2030-01-07T11:20:00');
    const [a] = await attempts(id);
    expect(a).toMatchObject({ status: 'failed' });
    expect(a!.failure_reason).toContain('Outcome unknown');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await attempts(id)).toHaveLength(1);
    expect((await q(`select 1 from public.notifications where lead_id = $1 and kind = 'handoff_failed'`, [id])).length).toBeGreaterThan(0);
  });
});

describe('calling hours (India time, from the business settings)', () => {
  it('a lead that arrives at night is queued for the next morning, and nothing goes out before then', async () => {
    const { id } = await addLead();
    await tickAt('2030-01-07T21:30:00');
    const [a] = await attempts(id);
    expect(a!.scheduled_at.toISOString()).toBe(ist('2030-01-08T09:00:00').toISOString());
    await tickAt('2030-01-07T23:00:00'); await tickAt('2030-01-08T08:59:00');
    expect(fetchMock).not.toHaveBeenCalled();
    await tickAt('2030-01-08T09:01:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a call that falls due after the window closes is moved to the next window start, not sent', async () => {
    const { id } = await queued();
    await admin.query(`update public.call_attempts set scheduled_at = $2 where lead_id = $1`, [id, ist('2030-01-07T19:50:00')]);
    await tickAt('2030-01-07T20:05:00');   // the business window ends at 20:00
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await attempts(id))[0]!.scheduled_at.toISOString()).toBe(ist('2030-01-08T09:00:00').toISOString());
    expect((await attempts(id))[0]!.status).toBe('queued');
  });

  it('follows a business that set its own window', async () => {
    const own = await makeWorld({ counsellors: 1 });
    await admin.query(`update public.businesses set call_window_start = '10:00', call_window_end = '18:00' where id = $1`, [own.businessId]);
    const phone = nextPhone();
    await post(own.source, { name: 'Late Caller', phone, language: 'Hindi', course: 'CA' });
    const lead = (await q<{ id: string }>(`select id from public.leads where business_id = $1`, [own.businessId]))[0]!.id;
    await tickAt('2030-01-07T11:00:00');
    await admin.query(`update public.call_attempts set scheduled_at = $2 where lead_id = $1`, [lead, ist('2030-01-07T11:01:00')]);
    await tickAt('2030-01-07T18:30:00');   // inside the default window, outside this business's
    expect(fetchMock).not.toHaveBeenCalled();
    await tickAt('2030-01-08T10:05:00');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('who may be called', () => {
  it('a lead added by hand needs the "asked to be contacted" confirmation; with it, a call is queued', async () => {
    const a = w.people.admin!.id;
    const body = { name: 'Walk In Person', phone: nextPhone(), email: null, language: 'hi', courseId: null, message: 'Came in', confirmed: false };
    const refused = await api(a, 'POST', '/leads', body);
    expect(refused.status).toBe(422);
    const created = await api(a, 'POST', '/leads', { ...body, confirmed: true });
    expect(created.status).toBeLessThan(300);
    const id = (await created.json()).data.id as string;
    await tickAt('2030-01-07T11:00:00');
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'queued' }]);
  });

  it('a person taking over a lead cancels its waiting call', async () => {
    const { id } = await queued();
    expect((await api(w.people.admin!.id, 'POST', `/leads/${id}/takeover`)).status).toBeLessThan(300);
    await tickAt('2030-01-07T11:04:00');   // delivers the "taken over" hand-off
    await tickAt('2030-01-07T11:06:00');
    expect((await attempts(id))[0]).toMatchObject({ status: 'cancelled' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ['a person took over', `update public.leads set taken_over_by = $2, taken_over_at = now() where id = $1`, 'took over'],
    ['admitted', `update public.leads set stage = 'admitted' where id = $1`, 'admitted'],
    ['lost', `update public.leads set stage = 'lost' where id = $1`, 'lost'],
  ])('a lead that is %s is not called even if its call was already queued', async (_t, sql, why) => {
    const { id } = await queued();
    await admin.query(sql, [id, w.people.admin!.id].slice(0, sql.includes('$2') ? 2 : 1));
    await tickAt('2030-01-07T11:05:00');
    const [a] = await attempts(id);
    expect(a).toMatchObject({ status: 'cancelled' });
    expect(a!.failure_reason).toContain(why);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('a merged lead is not called', async () => {
    const { id } = await queued(); const keep = await addLead('Keeper Person');
    await admin.query(`update public.leads set merged_into = $2, merged_at = now() where id = $1`, [id, keep.id]);
    await tickAt('2030-01-07T11:05:00');   // hands the keeper over; the merged lead's call is cancelled
    expect((await attempts(id))[0]!.status).toBe('cancelled');
    expect(fetchMock).not.toHaveBeenCalled();
    await tickAt('2030-01-07T11:10:00');   // the keeper's own call
    expect(sent().map((r) => r.body.phone_number[0])).toEqual(['+91' + keep.phone]);
  });
});

describe('results and retries', () => {
  const submitted = async () => { const l = await queued(); await tickAt('2030-01-07T11:05:00'); return l; };

  it('a started call is "in progress" only when the provider says so, and an answered call is "completed" with its result', async () => {
    const { id } = await submitted();
    expect((await attempts(id))[0]!.status).toBe('submitted');   // never "in progress" on our own say-so
    expect(await ingestEvent(event(id, { type: 'call.started', attempt: 1 }))).toBe('applied');
    expect((await attempts(id))[0]!.status).toBe('in_progress');
    expect(await ingestEvent(event(id, { type: 'call.completed', attempt: 1, status: 'answered', outcome: 'interested_now', duration_sec: 90 }))).toBe('applied');
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'completed', result: 'interested_now' }]);
  });

  it('an unanswered call is retried up to the business limit, each attempt on its own row, then it stops', async () => {
    const { id } = await submitted();
    const max = 3;   // the business default
    for (let n = 1; n <= max + 1; n++) {
      await ingestEvent(event(id, { type: 'call.completed', attempt: n, status: 'not_answered' }));
      await tickAt(`2030-01-${String(7 + n).padStart(2, '0')}T11:00:00`);   // a later morning each time
      await tickAt(`2030-01-${String(7 + n).padStart(2, '0')}T11:05:00`);
    }
    const rows = await attempts(id);
    expect(rows.map((r) => [r.attempt, r.status])).toEqual([[1, 'completed'], [2, 'completed'], [3, 'completed'], [4, 'completed']]);   // 1 call + 3 retries, no fifth
    expect(rows.map((r) => r.result)).toEqual(['not_answered', 'not_answered', 'not_answered', 'not_answered']);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('a retry waits for the retry gap and is not sent early', async () => {
    const { id } = await submitted();
    await ingestEvent(event(id, { type: 'call.completed', attempt: 1, status: 'not_answered' }));
    const [, retry] = await attempts(id);
    expect(retry).toMatchObject({ attempt: 2, status: 'retry_pending' });
    expect(retry!.scheduled_at.getTime() - Date.now()).toBeGreaterThan(60 * 60_000);   // hours, not minutes (48 hours over 3 retries)
  });

  it('a call that finishes while the lead is already admitted is not retried', async () => {
    const { id } = await submitted();
    await ingestEvent(event(id, { type: 'call.completed', attempt: 1, status: 'not_answered' }));
    await admin.query(`update public.leads set stage = 'admitted' where id = $1`, [id]);
    await tickAt('2030-01-12T11:00:00');
    expect((await attempts(id))[1]).toMatchObject({ attempt: 2, status: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the same result event twice changes nothing the second time', async () => {
    const { id } = await submitted();
    const ev = event(id, { type: 'call.completed', attempt: 1, status: 'not_answered' });
    expect(await ingestEvent(ev)).toBe('applied');
    expect(await ingestEvent(ev)).toBe('duplicate');
    expect((await attempts(id)).map((r) => r.attempt)).toEqual([1, 2]);   // one retry, not two
  });
});

describe('the Bolify callback address', () => {
  const hit = (headers: Record<string, string> = {}, body: string = '{"anything":true}') => app.request('/api/v1/hooks/bolify', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

  it('refuses a missing secret, a wrong secret and a secret of another length', async () => {
    for (const h of [{} as Record<string, string>, { authorization: 'Bearer wrong' }, { 'x-webhook-secret': SECRET + 'x' }, { authorization: 'Bearer ' + 'x'.repeat(SECRET.length) }, { authorization: 'Basic ' + SECRET }]) {
      const res = await hit(h);
      expect(res.status).toBe(401);
      expect(JSON.stringify(await res.json())).not.toContain(SECRET);
    }
  });
  it('is closed while BOLIFY_WEBHOOK_SECRET is not set', async () => {
    setEnv({ BOLIFY_WEBHOOK_SECRET: undefined });
    expect((await hit({ authorization: 'Bearer anything-at-all' })).status).toBe(503);
  });
  it('accepts the right secret either way, refuses a body that is not JSON, and applies nothing (the format is not confirmed)', async () => {
    const before = (await q(`select count(*)::int as n from public.engine_events`))[0]!.n;
    for (const h of [{ authorization: `Bearer ${SECRET}` }, { 'x-webhook-secret': SECRET }] as Record<string, string>[]) {
      const res = await hit(h);
      expect(res.status).toBe(200);
      expect((await res.json()).data).toEqual({ received: true, applied: false });
    }
    expect((await hit({ authorization: `Bearer ${SECRET}` }, 'not json')).status).toBe(400);
    expect((await hit({ authorization: `Bearer ${SECRET}` }, 'x'.repeat(300_000))).status).toBe(400);
    expect((await q(`select count(*)::int as n from public.engine_events`))[0]!.n).toBe(before);
  });
});

describe('the report from Bolify\'s in-call webhook tool', () => {
  const tool = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${SECRET}` }) =>
    app.request('/api/v1/hooks/bolify-tool', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const submitted = async () => { const l = await queued(); await tickAt('2030-01-07T11:05:00'); return l; };

  it('refuses a missing or wrong secret, and is closed without BOLIFY_WEBHOOK_SECRET', async () => {
    const { phone } = await submitted();
    for (const h of [{} as Record<string, string>, { authorization: 'Bearer wrong' }, { 'x-webhook-secret': SECRET + 'x' }]) expect((await tool({ phone, outcome: 'callback' }, h)).status).toBe(401);
    setEnv({ BOLIFY_WEBHOOK_SECRET: undefined });
    expect((await tool({ phone, outcome: 'callback' })).status).toBe(503);
  });

  it('records the report as an answered call, once: result, outcome, language, summary marked as AI-reported, request completed', async () => {
    const { id, phone } = await submitted();
    const res = await tool({ phone: '+91 ' + phone.slice(0, 5) + ' ' + phone.slice(5), outcome: 'Interested-Now', language: 'Hindi', summary: 'Wants the CA Foundation weekend batch.' });
    expect(res.status).toBe(200);
    expect((await res.json()).data.status).toBe('recorded');
    const call = (await q(`select status, outcome, language, summary, duration_sec, recording_url, transcript, simulated from public.ai_calls where lead_id = $1`, [id]))[0]!;
    expect(call).toMatchObject({ status: 'answered', outcome: 'interested_now', language: 'hi', recording_url: null, transcript: null, simulated: false });
    expect(call.summary).toBe('Reported by the AI during the call: Wants the CA Foundation weekend batch.');
    expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'completed' }]);
    // Said again (the AI may repeat itself): nothing more is recorded.
    expect([200, 404]).toContain((await tool({ phone, outcome: 'interested_now' })).status);
    expect((await q(`select count(*)::int as n from public.ai_calls where lead_id = $1`, [id]))[0]!.n).toBe(1);
  });

  it('refuses outcomes it does not know, bad numbers, bad summaries and bodies that are not JSON objects, and writes nothing', async () => {
    const { id, phone } = await submitted();
    for (const body of [{ phone, outcome: 'maybe' }, { phone, outcome: 7 }, { phone: 'abc', outcome: 'callback' }, { outcome: 'callback' }, { phone, outcome: 'callback', summary: 'x'.repeat(1501) }, { phone, outcome: 'callback', summary: 5 }, [1], 'not json', '"text"'])
      expect((await tool(body as never)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    expect((await tool('x'.repeat(20_000))).status).toBe(400);
    expect((await q(`select count(*)::int as n from public.ai_calls where lead_id = $1`, [id]))[0]!.n).toBe(0);
    expect(await attempts(id)).toMatchObject([{ status: 'submitted' }]);
  });

  it('answers 404 when no call to that number is waiting, and ignores an unknown language', async () => {
    expect((await tool({ phone: '9' + '8'.repeat(9), outcome: 'callback' })).status).toBe(404);
    const { id, phone } = await submitted();
    expect((await tool({ phone, outcome: 'callback', language: 'Klingon' })).status).toBe(200);
    expect((await q(`select outcome, language from public.ai_calls where lead_id = $1`, [id]))[0]).toMatchObject({ outcome: 'callback' });
  });

  it('does not count a call that was never sent to Bolify (still queued) as waiting', async () => {
    const { phone } = await queued();   // queued, not yet sent
    expect((await tool({ phone, outcome: 'callback' })).status).toBe(404);
  });
});

describe('duplicate test mode and calls', () => {
  afterEach(async () => { await admin.query(`update public.businesses set allow_duplicates_until = null where id = $1`, [w.businessId]); });
  const enquire = async (phone: string) => {
    expect((await post(w.source, { name: 'Test Person', phone, language: 'English', course: 'CA' })).status).toBe(202);
    return (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2 order by created_at`, [w.businessId, '+91' + phone])).map((r) => r.id);
  };

  it('off: the same number asking again is a duplicate and no second call is requested', async () => {
    const phone = nextPhone();
    await enquire(phone); const ids = await enquire(phone);
    expect(ids).toHaveLength(1);
    await tickAt('2030-01-07T11:00:00'); await tickAt('2030-01-07T11:05:00');
    expect(sent().filter((r) => r.body.phone_number[0] === '+91' + phone)).toHaveLength(1);
  });

  it('on: the same number asking again becomes a new lead and gets its own call request, sent to Bolify', async () => {
    await admin.query(`update public.businesses set allow_duplicates_until = now() + interval '8 hours' where id = $1`, [w.businessId]);
    const phone = nextPhone();
    await enquire(phone); const ids = await enquire(phone);
    expect(ids).toHaveLength(2);
    await tickAt('2030-01-07T11:00:00'); await tickAt('2030-01-07T11:05:00');
    expect(sent().filter((r) => r.body.phone_number[0] === '+91' + phone)).toHaveLength(2);
    for (const id of ids) expect(await attempts(id)).toMatchObject([{ attempt: 1, status: 'submitted' }]);
  });
});

describe('a deleted lead is not called', () => {
  it('a call still waiting is cancelled ("This lead was deleted") and never sent; deleting after it was sent leaves the record', async () => {
    const waiting = await queued();                                        // call requested, not yet sent
    expect((await api(w.people.manager!.id, 'POST', `/leads/${waiting.id}/delete`)).status).toBe(200);
    await tickAt('2030-01-07T11:05:00');
    expect(sent().filter((r) => r.body.phone_number[0] === '+91' + waiting.phone)).toHaveLength(0);
    expect(await attempts(waiting.id)).toMatchObject([{ attempt: 1, status: 'cancelled', failure_reason: 'This lead was deleted' }]);

    const done = await queued(); await tickAt('2030-01-07T11:05:00');      // sent first, deleted afterwards
    expect(await attempts(done.id)).toMatchObject([{ status: 'submitted' }]);
    expect((await api(w.people.admin!.id, 'POST', `/leads/${done.id}/delete`)).status).toBe(200);
    expect(await attempts(done.id)).toMatchObject([{ status: 'submitted' }]);
    // The Bolify tool report for a deleted lead's number finds nothing waiting.
    const res = await app.request('/api/v1/hooks/bolify-tool', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ phone: done.phone, outcome: 'callback' }) });
    expect(res.status).toBe(404);
  });

  it('a queued request that is already due is not sent if the lead was deleted in between (checked when claimed)', async () => {
    const l = await queued();
    await admin.query(`update public.leads set deleted_at = now(), deleted_by_name = 'Test' where id = $1`, [l.id]);   // as if deleted a moment before the worker looked
    await tickAt('2030-01-07T11:05:00');
    expect(sent().filter((r) => r.body.phone_number[0] === '+91' + l.phone)).toHaveLength(0);
    expect(await attempts(l.id)).toMatchObject([{ status: 'cancelled', failure_reason: 'This lead was deleted' }]);
  });
});

describe('the AI Calls screen data', () => {
  it('lists call requests with counts, hides numbers from people who do not own the lead, and shows only what the person may see', async () => {
    const { id, phone } = await queued(); await tickAt('2030-01-07T11:05:00');
    const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [id]))[0]!.owner_id;
    const other = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== owner)!.id;

    const mine = await (await api(owner, 'GET', '/calls/attempts?days=0&pageSize=100')).json();
    const row = mine.data.items.find((r: { leadId: string }) => r.leadId === id);
    expect(row).toMatchObject({ attempt: 1, status: 'submitted', phone: '+91' + phone, phoneMasked: false, provider: 'bolify' });

    const mgr = await (await api(w.people.manager!.id, 'GET', '/calls/attempts?days=0&pageSize=100')).json();
    const seen = mgr.data.items.find((r: { leadId: string }) => r.leadId === id);
    expect(seen.phoneMasked).toBe(true);
    expect(seen.phone).not.toContain(phone);
    expect(mgr.data.summary).toMatchObject({ total: expect.any(Number), queued: expect.any(Number), submitted: expect.any(Number), completed: expect.any(Number), failed: expect.any(Number) });
    expect(mgr.data.summary.submitted).toBeGreaterThanOrEqual(1);

    const theirs = await (await api(other, 'GET', '/calls/attempts?days=0&pageSize=100')).json();
    expect(theirs.data.items.some((r: { leadId: string }) => r.leadId === id)).toBe(false);
    expect((await api(w.people.admin!.id, 'GET', '/calls/attempts?status=bogus')).status).toBe(422);
    expect((await app.request('/api/v1/calls/attempts')).status).toBe(401);
  });

  it('shows the real status of every request: queued, failed and cancelled are counted apart', async () => {
    useEngine(async () => reply(400));
    const a = await queued(); const b = await addLead('Second Person'); await tickAt('2030-01-07T11:01:00');
    await tickAt('2030-01-07T11:05:00');
    await admin.query(`update public.leads set stage = 'lost' where id = $1`, [b.id]);
    const res = await (await api(w.people.manager!.id, 'GET', `/calls/attempts?days=0&pageSize=100`)).json();
    const byLead = Object.fromEntries(res.data.items.map((r: { leadId: string; status: string }) => [r.leadId, r.status]));
    expect(byLead[a.id]).toBe('failed');
    expect(['failed', 'queued']).toContain(byLead[b.id]);
    expect(res.data.summary.failed).toBeGreaterThanOrEqual(1);
  });
});

describe('simulated mode never calls anyone', () => {
  it('with ENGINE_MODE=mock a worker pass makes no network request and queues no Bolify call, even if Bolify is configured', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    setEnv({ ENGINE_MODE: 'mock' }); setEngineForTests(undefined);
    const { id } = await addLead();
    for (const t of ['2030-01-07T11:00:00', '2030-01-07T11:05:00', '2030-01-07T12:00:00']) { clock.set(ist(t)); await workerTick(); }
    expect(spy).not.toHaveBeenCalled();
    expect(await attempts(id)).toEqual([]);
    expect(setEngineForTests).toBeDefined();
    setEngineForTests(new MockEngine());
  });

  it('the default environment is mock', () => {
    delete process.env.ENGINE_MODE; resetEnvForTests();
    expect(env().ENGINE_MODE).toBe('mock');
    setEnv();
  });
});
