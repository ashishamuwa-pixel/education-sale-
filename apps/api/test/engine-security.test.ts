import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asCaller, closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { dispatchHandoffs } from '../src/engine/dispatcher';
import { LiveEngine } from '../src/engine/live';
import { setEngineForTests } from '../src/engine';
import { sign } from '../src/engine/signature';
import { MockEngine } from '../src/engine/mock/engine';
import { admin, api, app, FakeClock, leadRow, makeWorld, msgs, post, q, startJourney, timeline, ist, nextPhone, type World } from './support/helpers';

const SECRET = process.env.ENGINE_WEBHOOK_SECRET!;
let w: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

const hook = (body: unknown, o: { secret?: string; ts?: number; sig?: string | null; raw?: string } = {}) => {
  const raw = o.raw ?? JSON.stringify(body);
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-engine-timestamp': ts };
  if (o.sig !== null) headers['x-engine-signature'] = o.sig ?? sign(o.secret ?? SECRET, ts, raw);
  return app.request('/api/v1/hooks/engine', { method: 'POST', headers, body: raw });
};
const newLead = async () => {
  setEngineForTests(new MockEngine(new FakeClock(ist('2026-12-21T11:00:00'))));
  const phone = nextPhone();
  await post(w.source, { name: 'Hook Lead', phone, language: 'English' });
  return (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
};
const at = '2026-12-21T11:05:00+05:30';

describe('the result webhook', () => {
  it('rejects a wrong signature, a missing signature, a stale timestamp and a body that was changed after signing', async () => {
    const id = await newLead();
    const ev = { type: 'message.received', event_id: 'sec-' + randomUUID(), lead_id: id, occurred_at: at, message_id: 'm1', text: 'hello' };
    expect((await hook(ev, { secret: 'x'.repeat(40) })).status).toBe(401);
    expect((await hook(ev, { sig: null })).status).toBe(401);
    expect((await hook(ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    const ts = String(Math.floor(Date.now() / 1000));
    const signed = sign(SECRET, ts, JSON.stringify(ev));
    expect((await hook(ev, { sig: signed, ts: Number(ts), raw: JSON.stringify({ ...ev, text: 'tampered' }) })).status).toBe(401);
    expect(await msgs(id)).toHaveLength(0);
    expect(await q(`select 1 from public.engine_events where payload->>'lead_id' = $1`, [id])).toHaveLength(0);   // nothing stored for a refused call
  });

  it('refuses with 503 while no secret is configured, and applies nothing', async () => {
    const id = await newLead();
    const saved = process.env.ENGINE_WEBHOOK_SECRET; delete process.env.ENGINE_WEBHOOK_SECRET; resetEnvForTests();
    try {
      const ev = { type: 'message.received', event_id: 'ns-' + randomUUID(), lead_id: id, occurred_at: at, message_id: 'm', text: '1' };
      expect((await hook(ev, { secret: 'whatever-whatever-whatever-whatever' })).status).toBe(503);
    } finally { process.env.ENGINE_WEBHOOK_SECRET = saved; resetEnvForTests(); }
    expect(await msgs(id)).toHaveLength(0);
  });

  it('applies a signed event once, and the same event id sent again changes nothing', async () => {
    const id = await newLead();
    const ev = { type: 'message.received', event_id: 'dup-' + randomUUID(), lead_id: id, occurred_at: at, message_id: 'in-1', text: 'Tell me about fees' };
    const first = await hook(ev); expect(first.status).toBe(200);
    expect((await first.json()).data).toMatchObject({ applied: 1, duplicate: 0 });
    const second = await hook(ev); expect(second.status).toBe(200);
    expect((await second.json()).data).toMatchObject({ applied: 0, duplicate: 1 });
    expect(await msgs(id)).toHaveLength(1);
    expect(await q(`select 1 from public.notifications where lead_id = $1 and kind = 'lead_replied'`, [id])).toHaveLength(1);
  });

  it('keeps an event for a lead it does not know as unmatched, and answers 200 so the engine stops retrying', async () => {
    const ev = { type: 'message.received', event_id: 'um-' + randomUUID(), lead_id: randomUUID(), occurred_at: at, message_id: 'x', text: 'hi' };
    const r = await hook(ev);
    expect(r.status).toBe(200); expect((await r.json()).data).toMatchObject({ unmatched: 1 });
    expect((await q(`select result from public.engine_events where event_id = $1`, [ev.event_id]))[0].result).toBe('unmatched');
  });

  it('ignores event types it does not know and refuses a known type with bad fields', async () => {
    const id = await newLead();
    const r = await hook({ type: 'lead.exploded', event_id: 'u-' + randomUUID(), lead_id: id, occurred_at: at });
    expect(r.status).toBe(200); expect((await r.json()).data).toMatchObject({ ignored: 1, applied: 0 });
    const bad = await hook({ type: 'call.completed', event_id: 'b-' + randomUUID(), lead_id: id, occurred_at: at, attempt: 1, status: 'exploded' });
    expect(bad.status).toBe(400);
    expect((await hook({}, { raw: 'not json' })).status).toBe(400);
    expect((await hook({ events: [] })).status).toBe(400);
  });

  it('a result cannot reach into another business: the lead id decides, and a call result never overwrites a person who took over the stage', async () => {
    const id = await newLead();
    const owner = (await leadRow(id)).owner_id;
    expect((await api(owner, 'POST', `/leads/${id}/takeover`)).status).toBe(200);
    const ev = { type: 'call.completed', event_id: 'to-' + randomUUID(), lead_id: id, occurred_at: at, attempt: 1, status: 'answered', outcome: 'interested_now', duration_sec: 90, transcript: 'AI: hello' };
    expect((await hook(ev)).status).toBe(200);
    const lead = await leadRow(id);
    expect(lead.stage).toBe('new_lead');          // automation no longer moves it
    expect(lead.last_call_outcome).toBe('interested_now');   // the call itself is still recorded
  });
});

describe('a person takes over', () => {
  it('stops the automation: the engine is told, calls and messages stop, the timeline says who', async () => {
    const j = await startJourney(w, 'silent_to_close', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T12:00:00'));
    const before = (await msgs(j.leadId)).length;
    const lead = await leadRow(j.leadId);
    expect((await api(lead.owner_id, 'POST', `/leads/${j.leadId}/takeover`)).status).toBe(200);
    await j.run(j.at('2027-02-01T00:00:00'));
    expect((await msgs(j.leadId)).length).toBe(before);
    const hs = await q(`select reason, control, status from public.engine_handoffs where lead_id = $1 order by seq`, [j.leadId]);
    expect(hs).toEqual([{ reason: 'created', control: 'automation', status: 'sent' }, { reason: 'taken_over', control: 'human', status: 'sent' }]);
    expect((await q(`select id from mock_engine.tasks where lead_id = $1 and cancelled = false and done_at is null`, [j.leadId]))).toHaveLength(0);
    const after = await leadRow(j.leadId);
    expect(after).toMatchObject({ taken_over_by: lead.owner_id, stage: 'nurture' });   // stays where the call left it: never closed to Lost
    expect((await timeline(j.leadId)).some((t) => t.title.startsWith('Taken over by'))).toBe(true);
    expect((await q(`select close_reason from public.follow_up_cycles where lead_id = $1`, [j.leadId]))[0].close_reason).toBe('taken_over');
  });

  it('a counsellor can take over only their own lead; a manager can take over any; nobody takes over twice or another business\'s lead', async () => {
    const a = await newLead(); const lead = await leadRow(a);
    const other = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== lead.owner_id)!;
    expect((await api(other.id, 'POST', `/leads/${a}/takeover`)).status).toBe(403);
    expect((await leadRow(a)).taken_over_by).toBeNull();
    expect((await api(w.people.manager!.id, 'POST', `/leads/${a}/takeover`)).status).toBe(200);
    expect((await api(w.people.manager!.id, 'POST', `/leads/${a}/takeover`)).status).toBe(422);
    // A lead nobody owns yet is visible to every counsellor, but taking it over is not theirs to do.
    const pool = await newLead(); await admin.query(`update public.leads set owner_id = null where id = $1`, [pool]);
    expect((await api(other.id, 'POST', `/leads/${pool}/takeover`)).status).toBe(403);
    expect((await leadRow(pool)).taken_over_by).toBeNull();
    const foreign = await makeWorld({ counsellors: 1 });
    expect((await api(foreign.people.admin!.id, 'POST', `/leads/${a}/takeover`)).status).toBe(403);
    expect((await api(foreign.people.admin!.id, 'POST', `/leads/not-a-uuid/takeover`)).status).toBe(404);
    const res = await app.request(`/api/v1/leads/${a}/takeover`, { method: 'POST' });
    expect(res.status).toBe(401);
  });
});

describe('hand-off retries', () => {
  // The worker claims from the whole table, so park every hand-off other tests left waiting.
  beforeAll(async () => { await admin.query(`update public.engine_handoffs set status = 'sent', sent_at = now() where status in ('pending', 'sending')`); });
  const failing = (calls: { n: number }) => ({
    captureLead: async () => { calls.n++; throw new Error('engine said 500 for +919812345678 with Bearer abc123secret'); },
    handleResultWebhook: async () => ({ status: 200, body: {} }),
  });
  it('waits 30s, 2m, 10m, 1h, 6h between tries, then marks it failed, tells the admins and keeps no number or token in the error', async () => {
    const phone = nextPhone();
    await post(w.source, { name: 'Retry Lead', phone });
    const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
    const c = { n: 0 }; const eng = failing(c) as any;
    const waits = ['30 seconds', '2 minutes', '10 minutes', '1 hour', '6 hours'];
    for (let i = 0; i < 5; i++) {
      await admin.query(`update public.engine_handoffs set next_try_at = now() where lead_id = $1`, [id]);
      expect(await dispatchHandoffs(eng)).toMatchObject({ failed: 1 });
      const [h] = await q(`select status, attempts, last_error, next_try_at - now() as wait from public.engine_handoffs where lead_id = $1`, [id]);
      expect(h.attempts).toBe(i + 1);
      expect(h.last_error).not.toMatch(/9812345678|abc123secret/);
      if (i < 4) {
        expect(h.status).toBe('pending');
        const mins = (await q(`select extract(epoch from (select next_try_at - now() from public.engine_handoffs where lead_id = $1)) as s, extract(epoch from $2::interval) as e`, [id, waits[i]]))[0];
        expect(Math.abs(mins.s - mins.e)).toBeLessThan(5);
      } else expect(h.status).toBe('failed');
    }
    expect(c.n).toBe(5);
    await admin.query(`update public.engine_handoffs set next_try_at = now() where lead_id = $1`, [id]);
    expect(await dispatchHandoffs(eng)).toEqual({ sent: 0, failed: 0 });   // a failed hand-off is not tried again
    const n = await q(`select user_id from public.notifications where lead_id = $1 and kind = 'handoff_failed'`, [id]);
    expect(n.map((r) => r.user_id).sort()).toEqual([w.people.admin!.id, w.people.manager!.id].sort());
  });

  it('a hand-off that is not yet due is left alone, and two workers racing send it exactly once', async () => {
    const phone = nextPhone();
    await post(w.source, { name: 'Race Lead', phone });
    const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
    await admin.query(`update public.engine_handoffs set next_try_at = now() + interval '1 hour' where lead_id = $1`, [id]);
    let sends = 0;
    const eng = { captureLead: async (h: any) => { sends++; await new Promise((r) => setTimeout(r, 30)); return { engineRef: 'ref-' + h.idempotencyKey }; }, handleResultWebhook: async () => ({ status: 200, body: {} }) } as any;
    expect(await dispatchHandoffs(eng)).toMatchObject({ sent: expect.any(Number) });
    expect(sends).toBe(0);
    await admin.query(`update public.engine_handoffs set next_try_at = now() where lead_id = $1`, [id]);
    await Promise.all([dispatchHandoffs(eng), dispatchHandoffs(eng), dispatchHandoffs(eng)]);
    expect(sends).toBe(1);
    expect((await q(`select status, attempts from public.engine_handoffs where lead_id = $1`, [id]))[0]).toEqual({ status: 'sent', attempts: 1 });
  });
});

describe('the live engine', () => {
  const h: any = { idempotencyKey: randomUUID(), reason: 'created', control: 'automation', lead: { name: 'Test Lead', phone: '+919000000001' }, policy: {} };
  const withFetch = async (impl: (url: URL, init: any) => Promise<Response>, run: (calls: { url: URL; init: any }[]) => Promise<void>, base = 'https://engine.example/leads') => {
    const orig = globalThis.fetch; const calls: { url: URL; init: any }[] = [];
    globalThis.fetch = (async (url: URL, init: any) => { calls.push({ url, init }); return impl(url, init); }) as any;
    process.env.ENGINE_BASE_URL = base; process.env.ENGINE_API_KEY = 'k'.repeat(20); resetEnvForTests();
    try { await run(calls); } finally { globalThis.fetch = orig; delete process.env.ENGINE_BASE_URL; delete process.env.ENGINE_API_KEY; resetEnvForTests(); }
  };

  it('refuses to send, and makes no network call, until both settings are present', async () => {
    const orig = globalThis.fetch; let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('network used'); }) as any;
    try { await expect(new LiveEngine().captureLead(h)).rejects.toThrow(/not configured/); }
    finally { globalThis.fetch = orig; }
    expect(calls).toBe(0);
  });

  it('posts the hand-off as JSON with the bearer key and the idempotency key, and returns the engine reference', async () => {
    await withFetch(async () => new Response(JSON.stringify({ engineRef: 'eng-42' }), { status: 201 }), async (calls) => {
      expect(await new LiveEngine().captureLead(h)).toEqual({ engineRef: 'eng-42' });
      expect(calls).toHaveLength(1);
      expect(calls[0]!.url.href).toBe('https://engine.example/leads');
      expect(calls[0]!.init.method).toBe('POST');
      expect(calls[0]!.init.headers).toMatchObject({ authorization: 'Bearer ' + 'k'.repeat(20), 'idempotency-key': h.idempotencyKey, 'content-type': 'application/json' });
      expect(JSON.parse(calls[0]!.init.body)).toEqual(h);
    });
  });

  it('uses the idempotency key as the reference when the engine sends none, and treats an empty 2xx as received', async () => {
    await withFetch(async () => new Response(null, { status: 204 }), async () => {
      expect(await new LiveEngine().captureLead(h)).toEqual({ engineRef: h.idempotencyKey });
    });
  });

  it('throws on a non-2xx answer without putting the reply body in the error', async () => {
    await withFetch(async () => new Response('Aarav 98200 11111 is not valid', { status: 422 }), async () => {
      await expect(new LiveEngine().captureLead(h)).rejects.toThrow(/^The engine refused the hand-off \(HTTP 422\)$/);
    });
  });

  it('refuses a plain http address except for localhost, and never calls the network for it', async () => {
    await withFetch(async () => new Response(null, { status: 200 }), async (calls) => {
      await expect(new LiveEngine().captureLead(h)).rejects.toThrow(/https/);
      expect(calls).toHaveLength(0);
    }, 'http://engine.example/leads');
    await withFetch(async () => new Response(null, { status: 200 }), async (calls) => {
      await new LiveEngine().captureLead(h);
      expect(calls).toHaveLength(1);
    }, 'http://localhost:9000/leads');
  });
});

describe('who can read what the automation produced', () => {
  it('a counsellor sees the calls, messages and notifications of their own leads only; the engine tables are closed to signed-in people', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T13:00:00'));
    const owner = (await leadRow(j.leadId)).owner_id as string;
    const stranger = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== owner)!.id;
    const read = (uid: string, sql: string) => asCaller({ sub: uid, role: 'authenticated' }, (tx) => tx.query(sql, [j.leadId])).then((r) => r.rows);
    for (const t of ['ai_calls', 'messages', 'follow_up_cycles', 'counselling_sessions']) {
      expect((await read(owner, `select 1 from public.${t} where lead_id = $1`)).length, t).toBeGreaterThan(0);
      expect(await read(stranger, `select 1 from public.${t} where lead_id = $1`), t).toHaveLength(0);
    }
    expect((await read(owner, `select 1 from public.notifications where lead_id = $1`)).length).toBeGreaterThan(0);
    expect(await read(stranger, `select 1 from public.notifications where lead_id = $1`)).toHaveLength(0);
    expect((await read(w.people.manager!.id, `select 1 from public.messages where lead_id = $1`)).length).toBeGreaterThan(0);
    for (const t of ['engine_events', 'engine_handoffs']) {
      for (const uid of [owner, w.people.admin!.id]) {
        await expect(read(uid, `select 1 from public.${t} where $1::text is not null`), `${t} for ${uid}`).rejects.toThrow(/permission denied/);
      }
    }
    await expect(read(owner, `insert into public.messages (business_id, lead_id, direction, body) select business_id, id, 'out', 'x' from public.leads where id = $1`)).rejects.toThrow(/permission denied/);
    await expect(read(owner, `select public.apply_engine_event(gen_random_uuid(), '{}'::jsonb) where $1::text is not null`)).rejects.toThrow(/permission denied/);
  });
});
