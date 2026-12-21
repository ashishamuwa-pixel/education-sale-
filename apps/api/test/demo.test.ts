import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DEMO_SCENARIOS } from '@crm/shared';
import { asCaller, closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { dispatchHandoffs } from '../src/engine/dispatcher';
import { MockEngine } from '../src/engine/mock/engine';
import { SCENARIOS } from '../src/engine/mock/scenarios';
import { setWhatsAppForTests } from '../src/whatsapp';
import { MockWhatsApp } from '../src/whatsapp/mock';
import { admin, api, app, FakeClock, ist, leadsOf, makeWorld, post, q, type World } from './support/helpers';

let w: World; let other: World; let heavy: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); heavy = await makeWorld({ counsellors: 1 }); });
beforeEach(() => { setEngineForTests(undefined); setWhatsAppForTests(undefined); });
afterAll(async () => { setEngineForTests(undefined); setWhatsAppForTests(undefined); await closePool(); await admin.end(); });

const start = (who: World, person: string, body: Record<string, unknown> = { scenario: 'hot_confirms' }) => api(who.people[person]!.id, 'POST', '/demo/leads', body);
const demoLeads = (who: World) => leadsOf(who.businessId).then((r) => r.filter((l) => l.phone_e164.startsWith('+9190000')));

describe('what the screen is told', () => {
  it('says the demo can run, who may start one, and lists the nine scenarios', async () => {
    const m = (await (await api(w.people.manager!.id, 'GET', '/demo')).json()).data;
    expect(m).toMatchObject({ available: true, canStart: true, demoSpeed: false, workerRunning: false });
    expect(m.scenarios).toHaveLength(9);
    const c = (await (await api(w.people.c1!.id, 'GET', '/demo')).json()).data;
    expect(c).toMatchObject({ available: true, canStart: false });
  });

  it('keeps the screen\'s scenario list in step with the mock engine\'s', () => {
    expect(DEMO_SCENARIOS.map((s) => s.id).sort()).toEqual(Object.keys(SCENARIOS).sort());
    for (const s of DEMO_SCENARIOS) { expect(s.label.length).toBeGreaterThan(5); expect(s.detail.length).toBeGreaterThan(20); }
  });

  it('is in /me, so the sidebar knows whether to show the screen', async () => {
    expect((await (await api(w.people.manager!.id, 'GET', '/me')).json()).data.demoAvailable).toBe(true);
    setEngineForTests({} as never);
    expect((await (await api(w.people.manager!.id, 'GET', '/me')).json()).data.demoAvailable).toBe(false);
  });

  it('requires a sign-in', async () => {
    expect((await app.request('/api/v1/demo')).status).toBe(401);
    expect((await app.request('/api/v1/demo/leads', { method: 'POST', body: '{}' })).status).toBe(401);
  });
});

describe('starting a demo lead', () => {
  it('makes a sample lead through the capture path, with a made-up number, an owner, and one audit line', async () => {
    const res = await start(w, 'manager', { scenario: 'hot_confirms', name: 'Test Student' });
    expect(res.status).toBe(202);
    const { leadId, outcome } = (await res.json()).data;
    expect(outcome).toBe('created');
    const [l] = await q(`select l.*, s.label as source_label, s.is_sample as source_sample from public.leads l join public.lead_sources s on s.id = l.source_id where l.id = $1`, [leadId]);
    expect(l).toMatchObject({ customer_name: 'Test Student', is_sample: true, source: 'website_form', source_label: 'Live demo (sample)', source_sample: true, business_id: w.businessId });
    expect(l.phone_e164).toMatch(/^\+9190000\d{5}$/);
    expect(l.owner_id).not.toBeNull();                                  // assigned by the normal round-robin
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1`, [leadId])).toHaveLength(1);   // handed to the engine like any lead
    expect(await q(`select 1 from public.audit_events where business_id = $1 and action = 'Started a demo lead' and actor_id = $2`, [w.businessId, w.people.manager!.id])).toHaveLength(1);
  });

  it('uses a made-up name ending in "Demo" when none is given, and the chosen course and language', async () => {
    const { leadId } = (await (await start(w, 'admin', { scenario: 'cool_silent', courseId: w.courses.CLAT, language: 'mr' })).json()).data;
    const [l] = await q(`select customer_name, course_id, language from public.leads where id = $1`, [leadId]);
    expect(l.customer_name).toMatch(/^\w+ Demo$/);
    expect(l).toMatchObject({ course_id: w.courses.CLAT, language: 'mr' });
  });

  it('gives each new demo lead its own number', async () => {
    const ids = [];
    for (let i = 0; i < 4; i++) ids.push((await (await start(w, 'manager')).json()).data.leadId);
    const phones = await q<{ phone_e164: string }>(`select phone_e164 from public.leads where id = any($1)`, [ids]);
    expect(new Set(phones.map((p) => p.phone_e164)).size).toBe(4);
  });

  it('ignores a phone number sent by the caller: the number always comes from the made-up block', async () => {
    const { leadId } = (await (await start(w, 'manager', { scenario: 'hot_confirms', phone: '9820011111', phone_e164: '+919820011111' })).json()).data;
    const [l] = await q(`select phone_e164 from public.leads where id = $1`, [leadId]);
    expect(l.phone_e164).toMatch(/^\+9190000\d{5}$/);
    expect(await q(`select 1 from public.leads where business_id = $1 and phone_e164 = '+919820011111'`, [w.businessId])).toHaveLength(0);
  });

  it('applies the chosen scenario when the lead is handed to the engine', async () => {
    const clock = new FakeClock(ist('2026-12-21T11:00:00'));
    const engine = new MockEngine(clock); setEngineForTests(engine);
    await admin.query(`update public.engine_handoffs set status = 'sent', sent_at = now() where status in ('pending', 'sending')`);
    const ids: Record<string, string> = {};
    for (const s of ['never_answers', 'hot_confirms']) ids[s] = (await (await start(w, 'manager', { scenario: s })).json()).data.leadId;
    await dispatchHandoffs(engine);
    for (const [s, id] of Object.entries(ids)) {
      const [row] = await q(`select scenario from mock_engine.leads where lead_id = $1`, [id]);
      expect(row.scenario).toEqual(SCENARIOS[s as keyof typeof SCENARIOS]);
    }
    clock.set(ist('2026-12-21T11:30:00')); await engine.runDue();
    const calls = await q(`select attempt, status, outcome, temperature, simulated from public.ai_calls where lead_id = $1`, [ids.hot_confirms]);
    expect(calls[0]).toMatchObject({ attempt: 1, status: 'answered', outcome: 'interested_now', temperature: 'hot', simulated: true });
    expect((await q(`select status from public.ai_calls where lead_id = $1 order by attempt`, [ids.never_answers])).map((c) => c.status)[0]).toBe('not_answered');
  });

  it('leaves no scenario waiting afterwards', async () => {
    const engine = new MockEngine(new FakeClock(ist('2026-12-21T11:00:00'))); setEngineForTests(engine);
    await admin.query(`update public.engine_handoffs set status = 'sent', sent_at = now() where status in ('pending', 'sending')`);
    const { leadId } = (await (await start(w, 'manager', { scenario: 'wrong_number' })).json()).data;
    await dispatchHandoffs(engine);
    const [l] = await q(`select phone_e164 from public.leads where id = $1`, [leadId]);
    expect(await q(`select 1 from mock_engine.presets where phone = $1`, [l.phone_e164])).toHaveLength(0);
  });
});

describe('who may start one, and what is refused', () => {
  it('refuses a counsellor, and makes no lead', async () => {
    const before = (await demoLeads(w)).length;
    expect((await start(w, 'c1')).status).toBe(403);
    expect((await demoLeads(w)).length).toBe(before);
  });

  it('refuses while the engine is not the simulated one, and makes no lead and no source', async () => {
    const before = (await leadsOf(other.businessId)).length;
    setEngineForTests({} as never);
    const res = await start(other, 'manager');
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe('DEMO_OFF');
    expect((await leadsOf(other.businessId)).length).toBe(before);
    expect(await q(`select 1 from public.lead_sources where business_id = $1 and label = 'Live demo (sample)'`, [other.businessId])).toHaveLength(0);
    expect(await q(`select 1 from public.audit_events where business_id = $1 and action like '%demo lead%'`, [other.businessId])).toHaveLength(0);
  });

  it('refuses while WhatsApp is not the simulated one', async () => {
    setWhatsAppForTests({} as never);
    expect((await start(other, 'admin')).status).toBe(409);
    expect((await (await api(other.people.admin!.id, 'GET', '/demo')).json()).data).toMatchObject({ available: false, canStart: false });
    expect((await leadsOf(other.businessId)).filter((l) => l.phone_e164.startsWith('+9190000'))).toHaveLength(0);
  });

  it('checks the request: scenario, name, course, language, and a lead to repeat', async () => {
    const bad: [Record<string, unknown>, string][] = [
      [{}, 'scenario'], [{ scenario: 'dance' }, 'scenario'], [{ scenario: 'hot_confirms', name: 'A' }, 'name'], [{ scenario: 'hot_confirms', name: 'x'.repeat(81) }, 'name'],
      [{ scenario: 'hot_confirms', language: 'fr' }, 'language'], [{ scenario: 'hot_confirms', courseId: 'nope' }, 'courseId'],
      [{ scenario: 'hot_confirms', courseId: '00000000-0000-4000-8000-000000000000' }, 'courseId'],
      [{ repeatOf: 'nope' }, 'repeatOf'],
    ];
    for (const [body, field] of bad) {
      const res = await start(w, 'manager', body);
      expect(res.status, JSON.stringify(body)).toBe(422);
      expect((await res.json()).error.field).toBe(field);
    }
  });

  it('refuses a course from another business', async () => {
    expect((await start(w, 'manager', { scenario: 'hot_confirms', courseId: other.courses.CA })).status).toBe(422);
  });

  it('will not repeat a lead the demo did not make, or one from another business', async () => {
    const real = (await post(w.source, { name: 'Real Looking', phone: '9820099999', course: 'CA' }));
    expect(real.status).toBe(202);
    const [r] = await q(`select id from public.leads where business_id = $1 and phone_e164 = '+919820099999'`, [w.businessId]);
    expect((await start(w, 'manager', { repeatOf: r.id })).status).toBe(422);
    // Even a lead whose number is inside the made-up block is refused when it did not come through the demo source.
    expect((await post(w.source, { name: 'Block Lookalike', phone: '9000012345', course: 'CA' })).status).toBe(202);
    const [look] = await q(`select id from public.leads where business_id = $1 and phone_e164 = '+919000012345'`, [w.businessId]);
    expect((await start(w, 'manager', { repeatOf: look.id })).status).toBe(422);
    const mine = (await (await start(other, 'manager')).json()).data.leadId;
    expect((await start(w, 'manager', { repeatOf: mine })).status).toBe(422);
  });
});

describe('sending the same lead again', () => {
  it('shows the duplicate check: the same lead, no second lead, a note on its timeline, and the first scenario left as it was', async () => {
    const first = (await (await start(w, 'manager', { scenario: 'hot_confirms', courseId: w.courses.CA })).json()).data.leadId;
    const [before] = await q(`select count(*)::int as n from public.leads where business_id = $1`, [w.businessId]);
    const res = await start(w, 'manager', { repeatOf: first, courseId: w.courses.CA, scenario: 'wrong_number' });   // a scenario sent along with a repeat is ignored
    expect(res.status).toBe(202);
    expect((await res.json()).data).toEqual({ leadId: first, outcome: 'duplicate' });
    const [{ phone_e164: phone }] = await q(`select phone_e164 from public.leads where id = $1`, [first]);
    // The first send's scenario is still the one waiting for that number: a repeat neither adds nor changes one.
    expect((await q(`select scenario from mock_engine.presets where phone = $1`, [phone])).map((r) => r.scenario)).toEqual([SCENARIOS.hot_confirms]);
    const [after] = await q(`select count(*)::int as n from public.leads where business_id = $1`, [w.businessId]);
    expect(after.n).toBe(before.n);
    expect((await q(`select title from public.timeline_events where lead_id = $1`, [first])).map((t) => t.title)).toContain('Enquired again via Live demo (sample)');
    expect(await q(`select 1 from public.audit_events where business_id = $1 and action = 'Sent a demo lead again'`, [w.businessId])).toHaveLength(1);
  });
});

describe('demo leads stay marked as sample, even in a real business', () => {
  it('flags the demo lead as sample while a real lead from another source is not', async () => {
    await admin.query(`update public.businesses set is_sample = false where id = $1`, [heavy.businessId]);
    await admin.query(`update public.lead_sources set is_sample = false where business_id = $1`, [heavy.businessId]);
    const demoLead = (await (await start(heavy, 'manager')).json()).data.leadId;
    expect((await post(heavy.source, { name: 'Real Enquiry', phone: '9820077777', course: 'CA' })).status).toBe(202);
    const [d] = await q(`select is_sample from public.leads where id = $1`, [demoLead]);
    const [r] = await q(`select is_sample from public.leads where business_id = $1 and phone_e164 = '+919820077777'`, [heavy.businessId]);
    expect(d.is_sample).toBe(true);
    expect(r.is_sample).toBe(false);
    await admin.query(`update public.businesses set is_sample = true where id = $1`, [heavy.businessId]);
  });
});

describe('the demo lead source', () => {
  it('is made once per business, labelled sample, and no secret opens it', async () => {
    for (let i = 0; i < 3; i++) await start(w, 'manager');
    const src = await q(`select id, is_sample, active from public.lead_sources where business_id = $1 and label = 'Live demo (sample)'`, [w.businessId]);
    expect(src).toHaveLength(1);
    expect(src[0]).toMatchObject({ is_sample: true, active: true });
    expect((await post({ id: src[0].id, secret: 'a'.repeat(64) }, { name: 'Intruder', phone: '9820055555' })).status).toBe(401);
    expect((await post({ id: src[0].id, secret: '' }, { name: 'Intruder', phone: '9820055555' })).status).toBe(401);
  });

  it('is switched back on if someone turned it off', async () => {
    await admin.query(`update public.lead_sources set active = false where business_id = $1 and label = 'Live demo (sample)'`, [w.businessId]);
    expect((await start(w, 'admin')).status).toBe(202);
    expect((await q(`select active from public.lead_sources where business_id = $1 and label = 'Live demo (sample)'`, [w.businessId]))[0].active).toBe(true);
  });

  it('is closed to a counsellor even if the API were bypassed: the database function itself refuses', async () => {
    await expect(asCaller({ sub: w.people.c2!.id, role: 'authenticated' }, (tx) => tx.query('select * from public.demo_prepare()'))).rejects.toMatchObject({ code: '42501' });
    await expect(asCaller({ sub: w.people.manager!.id, role: 'authenticated' }, (tx) => tx.query('select * from public.demo_prepare()'))).resolves.toBeTruthy();
  });
});

describe('limits', () => {
  it('allows 30 demo leads a minute for one person, then asks them to wait', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) {
      const res = await api(heavy.people.admin!.id, 'POST', '/demo/leads', { scenario: 'cool_silent' });
      last = res.status;
      if (i < 30) expect(res.status, `request ${i + 1}`).toBe(202);
    }
    expect(last).toBe(429);
  }, 60_000);
});
