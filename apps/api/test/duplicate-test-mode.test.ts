import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { admin, api, app, makeWorld, nextPhone, post, q, type World } from './support/helpers';

// Fake people and fake numbers only. Nothing here calls anyone.
let w: World;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = () => w.people.c1!.id;
const setMode = (who: string, on: boolean) => api(who, 'PUT', '/settings/duplicate-test-mode', { on });
const leadsOf = (phone: string) => q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2 order by created_at`, [w.businessId, '+91' + phone]);
const byHand = (who: string, phone: string) => api(who, 'POST', '/leads', { name: 'Test Person', phone, email: '', language: 'en', courseId: null, message: '', ownerId: null, confirmed: true });
const capture = (phone: string) => post(w.source, { name: 'Test Person', phone, course: 'CA' });

beforeAll(async () => { w = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await admin.query(`update public.businesses set allow_duplicates_until = null where id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('duplicate test mode', () => {
  it('is off by default: a repeat enquiry is a duplicate and a repeat add by hand is refused', async () => {
    const p = nextPhone();
    expect((await capture(p)).status).toBe(202); expect((await capture(p)).status).toBe(202);
    expect(await leadsOf(p)).toHaveLength(1);
    const q2 = nextPhone();
    expect((await byHand(A(), q2)).status).toBe(201);
    const again = await byHand(A(), q2);
    expect(again.status).toBe(200); expect((await again.json()).data.created).toBe(false);
    expect(await leadsOf(q2)).toHaveLength(1);
    const me = await (await api(A(), 'GET', '/me')).json();
    expect(me.data.business.duplicateTestUntil).toBeNull();
  });

  it('only an admin can turn it on, and nobody can write the switch directly', async () => {
    expect((await setMode(M(), true)).status).toBe(403);
    expect((await setMode(C(), true)).status).toBe(403);
    expect((await app.request('/api/v1/settings/duplicate-test-mode', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"on":true}' })).status).toBe(401);
    expect((await api(A(), 'PUT', '/settings/duplicate-test-mode', { on: 'yes' })).status).toBe(422);
    await expect(admin.query(`set role authenticated; update public.businesses set allow_duplicates_until = now() + interval '1 day' where id = '${w.businessId}'`)).rejects.toThrow();
    await admin.query('reset role');
    expect((await q(`select allow_duplicates_until from public.businesses where id = $1`, [w.businessId]))[0]!.allow_duplicates_until).toBeNull();
  });

  it('on: for 8 hours, written to the audit trail, shown to everyone, and read by the Automations screen', async () => {
    const before = Date.now();
    const res = await setMode(A(), true);
    expect(res.status).toBe(200);
    const until = new Date((await res.json()).data.duplicateTest.until).getTime();
    expect(until - before).toBeGreaterThan(8 * 3600_000 - 60_000); expect(until - before).toBeLessThan(8 * 3600_000 + 60_000);
    const audit = await q<any>(`select action, severity from public.audit_events where business_id = $1 and action like 'Turned duplicate test mode%' order by at desc limit 1`, [w.businessId]);
    expect(audit[0]).toEqual({ action: 'Turned duplicate test mode on', severity: 'warning' });
    for (const who of [A(), M(), C()]) expect((await (await api(who, 'GET', '/me')).json()).data.business.duplicateTestUntil).toBeTruthy();
    const screen = (await (await api(M(), 'GET', '/automations')).json()).data;
    expect(screen.duplicateTest.until).toBeTruthy(); expect(screen.canSetTestMode).toBe(false);
    expect((await (await api(A(), 'GET', '/automations')).json()).data.canSetTestMode).toBe(true);
  });

  it('on: a repeat capture and a repeat add by hand each become a new lead, and say so in their history', async () => {
    const p = nextPhone();
    for (let i = 0; i < 3; i++) expect((await capture(p)).status).toBe(202);
    const rows = await leadsOf(p); expect(rows).toHaveLength(3);
    const notes = await q(`select title from public.timeline_events where lead_id = any($1) and title = 'Test mode: duplicate allowed'`, [rows.map((r) => r.id)]);
    expect(notes).toHaveLength(2);   // the first one was not a duplicate
    const h = nextPhone();
    expect((await byHand(A(), h)).status).toBe(201);
    const second = await byHand(C(), h);
    expect(second.status).toBe(201); expect((await second.json()).data.created).toBe(true);
    const hand = await leadsOf(h); expect(hand).toHaveLength(2);
    expect((await q(`select title from public.timeline_events where lead_id = $1 and title = 'Test mode: duplicate allowed'`, [hand[1]!.id]))).toHaveLength(1);
    // Each new lead is handed to the engine on its own.
    expect((await q<{ n: number }>(`select count(*)::int as n from public.engine_handoffs where lead_id = any($1)`, [[...rows, ...hand].map((r) => r.id)]))[0]!.n).toBeGreaterThanOrEqual(5);
  });

  it('switches itself off after the time is up', async () => {
    await admin.query(`update public.businesses set allow_duplicates_until = now() - interval '1 minute' where id = $1`, [w.businessId]);
    const p = nextPhone();
    expect((await capture(p)).status).toBe(202); expect((await capture(p)).status).toBe(202);
    expect(await leadsOf(p)).toHaveLength(1);
    const h = nextPhone(); await byHand(A(), h);
    expect((await (await byHand(A(), h)).json()).data.created).toBe(false);
    expect((await (await api(A(), 'GET', '/me')).json()).data.business.duplicateTestUntil).toBeNull();
    expect((await (await api(A(), 'GET', '/automations')).json()).data.duplicateTest.until).toBeNull();
  });

  it('turning it off is audited and brings the duplicate rule back at once', async () => {
    await setMode(A(), true);
    const off = await setMode(A(), false);
    expect(off.status).toBe(200); expect((await off.json()).data.duplicateTest.until).toBeNull();
    expect((await q<any>(`select action from public.audit_events where business_id = $1 order by at desc limit 1`, [w.businessId]))[0]!.action).toBe('Turned duplicate test mode off');
    const p = nextPhone(); await capture(p); await capture(p);
    expect(await leadsOf(p)).toHaveLength(1);
  });

  it('another business is not affected', async () => {
    const other = await makeWorld({ counsellors: 0 });
    await setMode(A(), true);
    const p = nextPhone();
    expect((await post(other.source, { name: 'Test Person', phone: p, course: 'CA' })).status).toBe(202);
    expect((await post(other.source, { name: 'Test Person', phone: p, course: 'CA' })).status).toBe(202);
    expect((await q<{ n: number }>(`select count(*)::int as n from public.leads where business_id = $1 and phone_e164 = $2`, [other.businessId, '+91' + p]))[0]!.n).toBe(1);
    await setMode(A(), false);
  });
});
