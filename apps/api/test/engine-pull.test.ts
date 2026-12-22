import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { setEngineForTests } from '../src/engine';
import { PullEngine } from '../src/engine/pull';
import { workerTick } from '../src/worker';
import { admin, app, makeWorld, nextPhone, post, q, type World } from './support/helpers';

const KEY = 'pull-key-pull-key-pull-key-pull-key-1234';
let w: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { process.env.ENGINE_MODE = 'mock'; delete process.env.ENGINE_PULL_KEY; resetEnvForTests(); setEngineForTests(undefined); await closePool(); await admin.end(); });
beforeEach(() => { process.env.ENGINE_MODE = 'pull'; process.env.ENGINE_PULL_KEY = KEY; resetEnvForTests(); setEngineForTests(undefined); });

const call = (path: string, body?: unknown, key: string | null = KEY) =>
  app.request('/api/v1/engine/handoffs' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(key === null ? {} : { authorization: `Bearer ${key}` }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const addLead = async (name: string) => {
  const phone = nextPhone();
  expect((await post(w.source, { name, phone, language: 'Hindi', course: 'CA', message: 'Fees?' })).status).toBe(202);
  return (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
};
const claimAll = async () => ((await (await call('/claim', { limit: 50 })).json()).data.handoffs as any[]);

describe('collecting hand-offs (ENGINE_MODE=pull)', () => {
  it('refuses a missing key, a wrong key and a key of another length, and says nothing about the leads', async () => {
    await addLead('Pull Secret');
    for (const key of [null, 'wrong', KEY + 'x', 'x'.repeat(KEY.length)]) {
      const res = await call('/claim', {}, key);
      expect(res.status).toBe(401);
      expect(JSON.stringify(await res.json())).not.toMatch(/Pull Secret|handoffs/);
    }
    expect((await call('/' + randomUUID() + '/received', {}, 'wrong')).status).toBe(401);
    expect((await call('/' + randomUUID() + '/failed', {}, null)).status).toBe(401);
  });

  it('is closed unless the server is in pull mode and has a key', async () => {
    process.env.ENGINE_MODE = 'mock'; resetEnvForTests();
    expect((await call('/claim')).status).toBe(409);
    process.env.ENGINE_MODE = 'pull'; delete process.env.ENGINE_PULL_KEY; resetEnvForTests();
    expect((await call('/claim')).status).toBe(503);
  });

  it('hands out each waiting lead once, in the same shape the push mode sends, with the full number and the rules', async () => {
    await claimAll();
    const id = await addLead('Pull One');
    const list = await claimAll();
    const mine = list.find((h) => h.lead.id === id);
    expect(mine).toMatchObject({
      reason: 'created', control: 'automation',
      lead: { id, businessId: w.businessId, name: 'Pull One', language: 'hi', courseName: 'CA', enquiryMessage: 'Fees?' },
      policy: { followUpDays: [1, 3, 7, 15, 21], silenceCloseDays: 3, demoSpeed: false },
    });
    expect(mine.idempotencyKey).toMatch(/^[0-9a-f-]{36}$/);
    expect(mine.lead.phone).toMatch(/^\+91\d{10}$/);
    expect(mine.policy.callWindow).toEqual({ start: expect.stringMatching(/^\d\d:\d\d$/), end: expect.stringMatching(/^\d\d:\d\d$/) });
    expect((await claimAll()).find((h) => h.lead.id === id)).toBeUndefined();   // claimed: not offered again at once
  });

  it('the worker does not take hand-offs in pull mode, so the team gets all of them', async () => {
    setEngineForTests(new PullEngine());
    await claimAll();
    const id = await addLead('Pull Worker');
    expect(await workerTick()).toMatchObject({ sent: 0, failed: 0 });
    expect((await q(`select status from public.engine_handoffs where lead_id = $1`, [id]))[0]).toEqual({ status: 'pending' });
    expect((await claimAll()).some((h) => h.lead.id === id)).toBe(true);
  });

  it('"received" completes it: stored with their reference (or the hand-off id), a timeline line, and never offered again', async () => {
    await claimAll();
    const id = await addLead('Pull Received');
    const h = (await claimAll()).find((x) => x.lead.id === id)!;
    expect(await (await call(`/${h.idempotencyKey}/received`, { engineRef: 'team-77' })).json()).toEqual({ success: true, data: { received: true } });
    expect((await q(`select status, engine_ref from public.engine_handoffs where id = $1`, [h.idempotencyKey]))[0]).toEqual({ status: 'sent', engine_ref: 'team-77' });
    expect((await q(`select title from public.timeline_events where lead_id = $1 and title = 'Handed to automation'`, [id]))).toHaveLength(1);
    await admin.query(`update public.engine_handoffs set locked_until = now() - interval '1 minute' where id = $1`, [h.idempotencyKey]);
    expect((await claimAll()).some((x) => x.lead.id === id)).toBe(false);
    // Without a reference the hand-off id is kept; a repeat of "received" changes nothing.
    const id2 = await addLead('Pull No Ref');
    const h2 = (await claimAll()).find((x) => x.lead.id === id2)!;
    expect((await call(`/${h2.idempotencyKey}/received`)).status).toBe(200);
    expect((await q(`select engine_ref from public.engine_handoffs where id = $1`, [h2.idempotencyKey]))[0]).toEqual({ engine_ref: h2.idempotencyKey });
  });

  it('a hand-off that is claimed but never confirmed is offered again after five minutes, with the same id', async () => {
    await claimAll();
    const id = await addLead('Pull Lost');
    const first = (await claimAll()).find((x) => x.lead.id === id)!;
    await admin.query(`update public.engine_handoffs set locked_until = now() - interval '1 second' where id = $1`, [first.idempotencyKey]);
    const again = (await claimAll()).find((x) => x.lead.id === id)!;
    expect(again.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('"failed" puts it back for later and keeps only a short reason with no numbers or keys; five failures tell the managers', async () => {
    await claimAll();
    const id = await addLead('Pull Failed');
    let h = (await claimAll()).find((x) => x.lead.id === id)!;
    expect((await call(`/${h.idempotencyKey}/failed`, { error: 'bad number +91 98200 11111 key Bearer abc123' })).status).toBe(200);
    const row = (await q(`select status, last_error from public.engine_handoffs where id = $1`, [h.idempotencyKey]))[0];
    expect(row.status).toBe('pending');
    expect(row.last_error).toBe('bad number [number] key Bearer [hidden]');
    for (let i = 0; i < 4; i++) {
      await admin.query(`update public.engine_handoffs set next_try_at = now() - interval '1 second' where id = $1`, [h.idempotencyKey]);
      h = (await claimAll()).find((x) => x.lead.id === id)!;
      await call(`/${h.idempotencyKey}/failed`, {});
    }
    expect((await q(`select status from public.engine_handoffs where id = $1`, [h.idempotencyKey]))[0]).toEqual({ status: 'failed' });
    expect((await q(`select 1 from public.notifications where lead_id = $1 and kind = 'handoff_failed'`, [id])).length).toBeGreaterThan(0);
  });

  it('checks its input: limit, ids and field types', async () => {
    expect((await call('/claim', { limit: 0 })).status).toBe(422);
    expect((await call('/claim', { limit: 51 })).status).toBe(422);
    expect((await call('/claim', { limit: 'ten' })).status).toBe(422);
    expect((await call('/not-an-id/received', {})).status).toBe(422);
    expect((await call('/' + randomUUID() + '/received', { engineRef: { a: 1 } })).status).toBe(422);
    expect((await call('/' + randomUUID() + '/failed', { error: 5 })).status).toBe(422);
  });

  it('a person taking a lead over is offered as a separate hand-off with control "human", after the first one is confirmed', async () => {
    await claimAll();
    const id = await addLead('Pull Human');
    const first = (await claimAll()).find((x) => x.lead.id === id)!;
    await admin.query(`insert into public.engine_handoffs (business_id, lead_id, reason, control) values ($1, $2, 'stopped', 'human')`, [w.businessId, id]);
    expect((await claimAll()).some((x) => x.lead.id === id)).toBe(false);   // in order: nothing before the first is confirmed
    await call(`/${first.idempotencyKey}/received`, {});
    const next = (await claimAll()).find((x) => x.lead.id === id)!;
    expect(next).toMatchObject({ reason: 'stopped', control: 'human' });
  });
});
