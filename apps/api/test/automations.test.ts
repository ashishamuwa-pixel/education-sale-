import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkAutomationRules, type AutomationRules } from '@crm/shared';
import { asCaller, closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { setWhatsAppForTests } from '../src/whatsapp';
import { admin, api, app, makeWorld, q, startJourney, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const ADM = () => w.people.admin!.id; const MGR = () => w.people.manager!.id; const C1 = () => w.people.c1!.id;
const rules = (o: Partial<{ start: string; end: string; delay: number; max: number; span: number }> = {}): AutomationRules => ({
  callWindow: { start: o.start ?? '09:00', end: o.end ?? '20:00' }, firstCallDelayMinutes: o.delay ?? 2, retries: { max: o.max ?? 3, spanHours: o.span ?? 48 } });
const row = (id: string) => q(`select to_char(call_window_start,'HH24:MI') as s, to_char(call_window_end,'HH24:MI') as e, first_call_delay_minutes as d, call_retry_max as m, call_retry_span_hours as h from public.businesses where id = $1`, [id]).then((r) => r[0]);
const audit = (id: string) => q(`select action, target from public.audit_events where business_id = $1 and action = 'Changed the automation rules' order by at, id`, [id]);

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
beforeEach(() => { setEngineForTests(undefined); setWhatsAppForTests(undefined); });
afterAll(async () => { setEngineForTests(undefined); setWhatsAppForTests(undefined); await closePool(); await admin.end(); });

describe('GET /automations', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/automations')).status).toBe(401); });

  it('shows the rules as they are stored, the fixed rules, and the limits', async () => {
    const { status, body } = await call(ADM(), 'GET', '/automations');
    expect(status).toBe(200);
    expect(body.data.settings).toEqual({ callWindow: { start: '09:00', end: '20:00' }, firstCallDelayMinutes: 2, retries: { max: 3, spanHours: 48 }, demoSpeed: false });
    expect(body.data.fixed).toEqual({ followUpDays: [1, 3, 7, 15, 21], silenceCloseDays: 3, languages: ['English', 'Hindi', 'Marathi'] });
    expect(body.data.limits).toMatchObject({ windowEarliest: '09:00', windowLatest: '21:00', retries: { min: 1, max: 5 }, spanHours: { min: 1, max: 168 }, delayMinutes: { min: 0, max: 30 } });
  });

  it('tells each role what it may do, and shows the engine card to managers and admins only', async () => {
    const a = (await call(ADM(), 'GET', '/automations')).body.data;
    const m = (await call(MGR(), 'GET', '/automations')).body.data;
    const c = (await call(C1(), 'GET', '/automations')).body.data;
    expect([a.canEdit, a.canChangeSpeed]).toEqual([true, true]);
    expect([m.canEdit, m.canChangeSpeed]).toEqual([false, true]);
    expect([c.canEdit, c.canChangeSpeed]).toEqual([false, false]);
    expect(a.engine).toMatchObject({ engine: 'simulated', whatsapp: 'simulated' });
    expect(m.engine).not.toBeNull();
    expect(c.engine).toBeNull();
    expect(c.settings.callWindow).toEqual({ start: '09:00', end: '20:00' });   // a counsellor can read the rules
  });

  it('says "live" when the engine or WhatsApp is the real one', async () => {
    setEngineForTests({} as never);
    expect((await call(ADM(), 'GET', '/automations')).body.data.engine).toMatchObject({ engine: 'live', whatsapp: 'simulated' });
    setEngineForTests(undefined); setWhatsAppForTests({} as never);
    expect((await call(ADM(), 'GET', '/automations')).body.data.engine).toMatchObject({ engine: 'simulated', whatsapp: 'live' });
  });

  it('counts hand-overs waiting and failed, for this business only', async () => {
    const b = await makeWorld({ counsellors: 1 });
    const lead = async (world: World, status: string, n: number) => {
      for (let i = 0; i < n; i++) {
        const id = (await admin.query<{ id: string }>(`insert into public.leads (business_id, customer_name, phone_e164, source) values ($1, 'Hand over', $2, 'website_form') returning id`, [world.businessId, '+9199' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0')])).rows[0]!.id;
        await admin.query(`update public.engine_handoffs set status = $1 where lead_id = $2`, [status, id]);
      }
    };
    await lead(b, 'pending', 2); await lead(b, 'sending', 1); await lead(b, 'sent', 4); await lead(b, 'failed', 3);
    await lead(other, 'failed', 5);
    expect((await call(b.people.manager!.id, 'GET', '/automations')).body.data.engine.handoffs).toEqual({ waiting: 3, failed: 3 });
  });
});

describe('PUT /automations', () => {
  it('needs a sign-in, and is closed to managers and counsellors', async () => {
    expect((await app.request('/api/v1/automations', { method: 'PUT' })).status).toBe(401);
    for (const uid of [MGR(), C1()]) {
      const r = await call(uid, 'PUT', '/automations', rules({ start: '10:00' }));
      expect(r.status).toBe(403);
    }
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
    expect(await audit(w.businessId)).toEqual([]);
  });

  it('lets an admin save, shows the result, and writes one audit line with what changed', async () => {
    const r = await call(ADM(), 'PUT', '/automations', rules({ start: '10:00', end: '19:30', delay: 5, max: 4, span: 72 }));
    expect(r.status).toBe(200);
    expect(r.body.data.changed).toBe(true);
    expect(r.body.data.settings).toMatchObject({ callWindow: { start: '10:00', end: '19:30' }, firstCallDelayMinutes: 5, retries: { max: 4, spanHours: 72 } });
    expect(await row(w.businessId)).toEqual({ s: '10:00', e: '19:30', d: 5, m: 4, h: 72 });
    expect((await call(C1(), 'GET', '/automations')).body.data.settings.callWindow).toEqual({ start: '10:00', end: '19:30' });
    const lines = await audit(w.businessId);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.target).toBe('Calling hours 09:00-20:00 to 10:00-19:30; First call after 2 to 5 minutes; Retries 3 to 4; Retries spread over 48 to 72 hours');
  });

  it('logs only the parts that changed, and nothing when nothing did', async () => {
    const before = (await audit(w.businessId)).length;
    expect((await call(ADM(), 'PUT', '/automations', rules({ start: '10:00', end: '19:30', delay: 5, max: 4, span: 72 }))).body.data.changed).toBe(false);
    expect((await audit(w.businessId)).length).toBe(before);
    const r = await call(ADM(), 'PUT', '/automations', rules({ start: '10:00', end: '19:30', delay: 5, max: 4, span: 96 }));
    expect(r.body.data.changed).toBe(true);
    expect((await audit(w.businessId)).at(-1)!.target).toBe('Retries spread over 72 to 96 hours');
    await call(ADM(), 'PUT', '/automations', rules());   // back to the defaults for the other tests
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
  });

  it('logs a change to only the end of the calling hours, or only the start', async () => {
    await call(ADM(), 'PUT', '/automations', rules({ end: '20:30' }));
    expect((await audit(w.businessId)).at(-1)!.target).toBe('Calling hours 09:00-20:00 to 09:00-20:30');
    await call(ADM(), 'PUT', '/automations', rules({ start: '09:30', end: '20:30' }));
    expect((await audit(w.businessId)).at(-1)!.target).toBe('Calling hours 09:00-20:30 to 09:30-20:30');
    await call(ADM(), 'PUT', '/automations', rules());
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
  });

  it('gives the hand-over counts to managers and admins only, even if asked straight through the database', async () => {
    const health = (uid: string) => asCaller({ sub: uid, role: 'authenticated' }, (tx) => tx.query('select public.handoff_health() as h')).then((r) => r.rows[0]!.h);
    expect(await health(C1())).toBeNull();
    expect(await health(MGR())).toMatchObject({ waiting: expect.any(Number), failed: expect.any(Number) });
    expect(await health(ADM())).not.toBeNull();
  });

  it('accepts the edges: 9 AM to 9 PM, exactly one hour, 0 and 30 minutes, 1 and 5 retries, 1 and 168 hours', async () => {
    for (const o of [{ start: '09:00', end: '21:00' }, { start: '12:00', end: '13:00' }, { delay: 0 }, { delay: 30 }, { max: 1, span: 1 }, { max: 5, span: 168 }]) {
      expect((await call(ADM(), 'PUT', '/automations', rules(o))).status, JSON.stringify(o)).toBe(200);
    }
    await call(ADM(), 'PUT', '/automations', rules());
  });

  it('refuses every value outside the rules, in words, and saves nothing', async () => {
    const logged = (await audit(w.businessId)).length;
    const cases: [Partial<Parameters<typeof rules>[0]>, string][] = [
      [{ start: '08:59' }, 'Calls cannot start before 9:00 AM'],
      [{ end: '21:01' }, 'Calls cannot go on after 9:00 PM'],
      [{ start: '12:00', end: '12:59' }, 'The calling hours must be at least one hour long'],
      [{ start: '15:00', end: '10:00' }, 'The calling hours must be at least one hour long'],
      [{ start: '9am' }, 'Give the start and the end as hours and minutes, like 09:00'],
      [{ end: '25:00' }, 'Give the start and the end as hours and minutes, like 09:00'],
      [{ delay: 31 }, 'The first call can wait 0 to 30 minutes'], [{ delay: -1 }, 'The first call can wait 0 to 30 minutes'], [{ delay: 1.5 }, 'The first call can wait 0 to 30 minutes'],
      [{ max: 0 }, 'Retries must be between 1 and 5'], [{ max: 6 }, 'Retries must be between 1 and 5'],
      [{ span: 0 }, 'Spread the retries over 1 to 168 hours'], [{ span: 169 }, 'Spread the retries over 1 to 168 hours'],
    ];
    for (const [o, message] of cases) {
      const r = await call(ADM(), 'PUT', '/automations', rules(o));
      expect(r.status, JSON.stringify(o)).toBe(422);
      expect(r.body.error.message, JSON.stringify(o)).toBe(message);
    }
    for (const body of [{}, { callWindow: { start: '09:00' } }, { ...rules(), firstCallDelayMinutes: '2' }, { ...rules(), retries: { max: null, spanHours: 48 } }, { ...rules(), retries: 3 }]) {
      expect((await call(ADM(), 'PUT', '/automations', body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
    expect(await audit(w.businessId)).toHaveLength(logged);   // a refusal leaves no audit line
  });

  it('the database refuses the same values even without the API, for a counsellor, a manager and a bad value', async () => {
    const save = (uid: string, a: unknown[]) => asCaller({ sub: uid, role: 'authenticated' }, (tx) => tx.query('select public.save_automation_settings($1, $2, $3, $4, $5)', a));
    await expect(save(C1(), ['10:00', '19:00', 2, 3, 48])).rejects.toMatchObject({ code: '42501' });
    await expect(save(MGR(), ['10:00', '19:00', 2, 3, 48])).rejects.toMatchObject({ code: '42501' });
    for (const a of [['08:00', '19:00', 2, 3, 48], ['10:00', '22:00', 2, 3, 48], ['10:00', '10:30', 2, 3, 48], [null, '19:00', 2, 3, 48], ['10:00', '19:00', null, 3, 48], ['10:00', '19:00', 2, 9, 48], ['10:00', '19:00', 2, 3, 500]]) {
      await expect(save(ADM(), a), JSON.stringify(a)).rejects.toMatchObject({ code: '22023' });
    }
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
  });

  it('only changes the caller\'s own business', async () => {
    await call(ADM(), 'PUT', '/automations', rules({ start: '11:00' }));
    expect((await row(other.businessId))!.s).toBe('09:00');
    await call(ADM(), 'PUT', '/automations', rules());
  });

  it('cannot be got around: nobody, not even an admin, can write the rule columns or demo speed straight into the table', async () => {
    const adm = { sub: ADM(), role: 'authenticated' };
    for (const col of ["call_window_start = '10:00'", 'first_call_delay_minutes = 9', 'call_retry_max = 5', 'call_retry_span_hours = 5', 'demo_speed = true']) {
      await expect(asCaller(adm, (tx) => tx.query(`update public.businesses set ${col}`)), col).rejects.toMatchObject({ code: '42501' });
    }
    await expect(asCaller(adm, (tx) => tx.query(`update public.businesses set call_window_end = '20:30'`))).rejects.toMatchObject({ code: '42501' });
    expect(await row(w.businessId)).toEqual({ s: '09:00', e: '20:00', d: 2, m: 3, h: 48 });
    expect((await q(`select demo_speed from public.businesses where id = $1`, [w.businessId]))[0]).toEqual({ demo_speed: false });
  });

  it('keeps demo speed on its own route, which still works and is still logged', async () => {
    expect((await call(MGR(), 'PUT', '/settings/demo-speed', { on: true })).body.data).toEqual({ demoSpeed: true });
    expect((await call(C1(), 'GET', '/automations')).body.data.settings.demoSpeed).toBe(true);
    await call(MGR(), 'PUT', '/settings/demo-speed', { on: false });
    expect((await call(MGR(), 'GET', '/automations')).body.data.settings.demoSpeed).toBe(false);
  });
});

describe('who the new rules reach', () => {
  it('a lead handed to the engine after a change carries the new rules; one already there keeps its own', async () => {
    const b = await makeWorld({ counsellors: 1 });
    const policy = (leadId: string) => q(`select policy from mock_engine.leads where lead_id = $1`, [leadId]).then((r) => r[0]!.policy);
    const first = await startJourney(b, 'hot_confirms', '2026-12-21T11:00:00');
    expect((await call(b.people.admin!.id, 'PUT', '/automations', rules({ start: '10:00', end: '18:00', delay: 7, max: 2, span: 24 }))).status).toBe(200);
    const second = await startJourney(b, 'hot_confirms', '2026-12-21T11:00:00');
    expect(await policy(first.leadId)).toMatchObject({ callWindow: { start: '09:00', end: '20:00' }, firstCallDelayMinutes: 2, retries: { max: 3, spanHours: 48 } });
    expect(await policy(second.leadId)).toMatchObject({ callWindow: { start: '10:00', end: '18:00' }, firstCallDelayMinutes: 7, retries: { max: 2, spanHours: 24 } });
    // The new first call is 7 minutes after the lead arrived, not 2.
    const firstCall = (await q(`select (state->'attemptTimes'->>0) as t from mock_engine.leads where lead_id = $1`, [second.leadId]))[0]!.t;
    expect(new Date(firstCall).getTime() - second.at('2026-12-21T11:00:00').getTime()).toBe(7 * 60_000);
  });
});

describe('the API check and the database check agree', () => {
  it('accepts and refuses exactly the same values', async () => {
    const times = ['08:59', '09:00', '09:30', '12:00', '12:59', '13:00', '20:00', '21:00', '21:01', '24:00', '9:00', ''];
    const save = (r: AutomationRules) => asCaller({ sub: ADM(), role: 'authenticated' }, async (tx) => {
      await tx.query('savepoint s');
      try { await tx.query('select public.save_automation_settings($1, $2, $3, $4, $5)', [r.callWindow.start, r.callWindow.end, r.firstCallDelayMinutes, r.retries.max, r.retries.spanHours]); return true; }
      catch { return false; } finally { await tx.query('rollback to savepoint s'); }
    });
    const grid: AutomationRules[] = [];
    for (const s of times) for (const e of times) grid.push(rules({ start: s, end: e }));
    for (const delay of [-1, 0, 30, 31]) grid.push(rules({ delay }));
    for (const max of [0, 1, 5, 6]) grid.push(rules({ max }));
    for (const span of [0, 1, 168, 169]) grid.push(rules({ span }));
    let accepted = 0;
    for (const r of grid) {
      const mine = checkAutomationRules(r) === null;
      expect(await save(r), JSON.stringify(r)).toBe(mine);
      if (mine) accepted++;
    }
    expect(accepted).toBeGreaterThan(10);
  });
});
