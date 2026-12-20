import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { followUpPlan } from '@crm/shared';
import { closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { admin, api, app, makeWorld, post, q, startJourney, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const idOf = (world: World, name: string) => q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, name]).then((r) => r[0]!.id);
const WINDOW = { start: '09:00', end: '20:00' };
/** A cycle written directly, as the engine's events would leave it. `startedAgo` and `closedAgo` are Postgres intervals. */
const cycle = async (world: World, name: string, o: { startedAgo: string; lastDay?: number; closedAgo?: string; reason?: string }) => {
  const id = await idOf(world, name);
  await admin.query(
    `insert into public.follow_up_cycles (business_id, lead_id, started_at, last_day_sent, last_sent_at, closed_at, close_reason, simulated)
     values ($1, $2, now() - $3::interval, $4, case when $4 > 0 then now() - $3::interval + interval '1 hour' end, case when $5::text is not null then now() - $5::interval end, $6, true)`,
    [world.businessId, id, o.startedAgo, o.lastDay ?? 0, o.closedAgo ?? null, o.reason ?? null]);
  return id;
};
const names = (b: any) => b.data.items.map((i: any) => i.name).sort();

beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 });
  other = await makeWorld({ counsellors: 1 });
  for (const [name, phone, course] of [['Fu Running', '9500000001', 'CA'], ['Fu Replied', '9500000002', 'CLAT'], ['Fu Booked', '9500000003', 'CA'], ['Fu Silent', '9500000004', 'ACCA'],
    ['Fu TakenOver', '9500000005', 'CA'], ['Fu Moved', '9500000006', 'CA'], ['Fu Old', '9500000007', 'CA'], ['Fu Pool', '9500000008', 'CA'], ['Fu 100%', '9500000009', 'CA'], ['Fu LastDay', '9500000010', 'CA']] as const)
    await post(w.source, { name, phone, course, language: 'English' });
  await admin.query(`update public.leads set owner_id = null where business_id = $1 and customer_name = 'Fu Pool'`, [w.businessId]);
  await post(other.source, { name: 'Fu Foreign', phone: '9599999999' });
  await cycle(w, 'Fu Running', { startedAgo: '2 days', lastDay: 1 });
  await cycle(w, 'Fu Replied', { startedAgo: '4 days', lastDay: 3, closedAgo: '1 day', reason: 'replied' });
  await cycle(w, 'Fu Booked', { startedAgo: '3 days', lastDay: 1, closedAgo: '2 days', reason: 'booked' });
  await cycle(w, 'Fu Silent', { startedAgo: '26 days', lastDay: 21, closedAgo: '1 day', reason: 'silent' });
  await cycle(w, 'Fu TakenOver', { startedAgo: '2 days', lastDay: 1, closedAgo: '1 day', reason: 'taken_over' });
  await cycle(w, 'Fu Moved', { startedAgo: '2 days', lastDay: 1, closedAgo: '1 day', reason: 'stage_changed' });
  await cycle(w, 'Fu Old', { startedAgo: '100 days', lastDay: 21, closedAgo: '75 days', reason: 'silent' });
  await cycle(w, 'Fu Pool', { startedAgo: '1 day', lastDay: 1 });
  await cycle(w, 'Fu 100%', { startedAgo: '1 day', lastDay: 0 });
  await cycle(w, 'Fu LastDay', { startedAgo: '23 days', lastDay: 21 });
  await cycle(other, 'Fu Foreign', { startedAgo: '1 day', lastDay: 1 });
});
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('GET /follow-ups', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/follow-ups')).status).toBe(401); });

  it('sorts every cycle into Running, Replied, Booked, No reply or Stopped, and counts them', async () => {
    const { status, body } = await call(w.people.manager!.id, 'GET', '/follow-ups?days=90');
    expect(status).toBe(200);
    const state = (n: string) => body.data.items.find((i: any) => i.name === n).state;
    expect(['Fu Running', 'Fu Pool', 'Fu 100%', 'Fu LastDay'].map(state)).toEqual(['running', 'running', 'running', 'running']);
    expect(state('Fu Replied')).toBe('replied'); expect(state('Fu Booked')).toBe('booked'); expect(state('Fu Silent')).toBe('no_reply');
    expect(state('Fu TakenOver')).toBe('stopped'); expect(state('Fu Moved')).toBe('stopped');   // a person took over, or a person moved the lead
    expect(body.data.counts).toEqual({ all: 9, running: 4, replied: 1, booked: 1, no_reply: 1, stopped: 2 });   // Fu Old is older than 90 days
  });

  it('shows one tab at a time while the counts still describe all of them', async () => {
    const m = w.people.manager!.id;
    const stopped = (await call(m, 'GET', '/follow-ups?tab=stopped&days=90')).body;
    expect(names(stopped)).toEqual(['Fu Moved', 'Fu TakenOver']); expect(stopped.data.total).toBe(2);
    expect(stopped.data.counts.running).toBe(4);
    expect(names((await call(m, 'GET', '/follow-ups?tab=running&days=90')).body)).toEqual(['Fu 100%', 'Fu LastDay', 'Fu Pool', 'Fu Running']);
    expect(names((await call(m, 'GET', '/follow-ups?tab=no_reply&days=90')).body)).toEqual(['Fu Silent']);
  });

  it('never gives a raw number, never another business, and shows a counsellor only their own leads and the pool', async () => {
    const m = await call(w.people.manager!.id, 'GET', '/follow-ups?days=0');
    expect(JSON.stringify(m.body)).not.toMatch(/9500000\d{3}|phone/i);
    expect(names(m.body)).not.toContain('Fu Foreign');
    const c1 = w.people.c1!.id;
    const mine = (await call(c1, 'GET', '/follow-ups?days=0')).body.data.items;
    expect(mine.length).toBeGreaterThan(0);
    const owners = await q<{ customer_name: string; owner_id: string | null }>(`select customer_name, owner_id from public.leads where business_id = $1`, [w.businessId]);
    for (const i of mine) expect([c1, null]).toContain(owners.find((o) => o.customer_name === i.name)!.owner_id);
    expect(mine.some((i: any) => i.name === 'Fu Pool')).toBe(true);
  });

  it('keeps counts to cycles only: nothing is split by person', async () => {
    const { body } = await call(w.people.manager!.id, 'GET', '/follow-ups');
    expect(Object.keys(body.data.counts).sort()).toEqual(['all', 'booked', 'no_reply', 'replied', 'running', 'stopped']);
    expect(Object.keys(body.data).sort()).toEqual(['counts', 'days', 'demoSpeed', 'items', 'page', 'pageSize', 'total']);
  });

  it('limits by period but always shows a cycle that is still running', async () => {
    const m = w.people.manager!.id;
    expect(names((await call(m, 'GET', '/follow-ups?days=30')).body)).not.toContain('Fu Old');
    expect(names((await call(m, 'GET', '/follow-ups?days=0')).body)).toContain('Fu Old');
    expect(names((await call(m, 'GET', '/follow-ups?days=7')).body)).not.toContain('Fu Silent');   // started 26 days ago and closed
    expect(names((await call(m, 'GET', '/follow-ups?days=7')).body)).toContain('Fu LastDay');      // started 23 days ago but still running
    expect((await call(m, 'GET', '/follow-ups?days=7')).body.data.days).toBe(7);                      // the answer says which period it covers
    expect((await call(m, 'GET', '/follow-ups')).body.data.days).toBe(30);
  });

  it('searches by name (treating % and _ as plain characters), filters by course, pages, and refuses nonsense', async () => {
    const m = w.people.manager!.id;
    expect(names((await call(m, 'GET', '/follow-ups?q=fu%20r&days=0')).body)).toEqual(['Fu Replied', 'Fu Running']);
    expect(names((await call(m, 'GET', '/follow-ups?q=%25&days=0')).body)).toEqual(['Fu 100%']);
    expect((await call(m, 'GET', '/follow-ups?q=_&days=0')).body.data.items).toEqual([]);
    expect(names((await call(m, 'GET', `/follow-ups?courseId=${w.courses.CLAT}&days=0`)).body)).toEqual(['Fu Replied']);
    const page = (await call(m, 'GET', '/follow-ups?days=90&pageSize=4&page=2')).body.data;
    expect(page.items).toHaveLength(4); expect(page.total).toBe(9);
    for (const bad of ['tab=archived', 'days=5', 'courseId=nope', 'pageSize=500', 'page=0']) expect((await call(m, 'GET', `/follow-ups?${bad}`)).status).toBe(422);
  });

  it('works out when the next message is expected from the standard schedule, and says so only for running cycles', async () => {
    const { body } = await call(w.people.manager!.id, 'GET', '/follow-ups?days=90');
    const item = (n: string) => body.data.items.find((i: any) => i.name === n);
    const started = new Date(item('Fu Running').startedAt);
    expect(item('Fu Running').next).toEqual({ kind: 'day', day: 3, at: followUpPlan(started, 'normal', WINDOW).days[1]!.at.toISOString() });
    expect(item('Fu 100%').next).toMatchObject({ kind: 'day', day: 1 });
    const last = item('Fu LastDay');   // all five sent (day 21): only the close is left
    expect(last.next).toEqual({ kind: 'close', at: followUpPlan(new Date(last.startedAt), 'normal', WINDOW).closeAt.toISOString() });
    expect(item('Fu Replied').next).toBeNull(); expect(item('Fu Silent').next).toBeNull();
  });

  it('uses the speed the cycle started at: demo speed makes the whole cycle about a minute', async () => {
    const world = await makeWorld({ counsellors: 1 });
    await admin.query(`update public.businesses set demo_speed = true where id = $1`, [world.businessId]);
    await post(world.source, { name: 'Fast One', phone: '9511111111', course: 'CA' });
    await cycle(world, 'Fast One', { startedAgo: '1 second', lastDay: 0 });
    expect((await q(`select demo_speed from public.follow_up_cycles where business_id = $1`, [world.businessId]))[0]).toEqual({ demo_speed: true });   // set when the cycle began
    const item = (await call(world.people.manager!.id, 'GET', '/follow-ups')).body.data.items[0];
    expect(item.demoSpeed).toBe(true);
    expect(new Date(item.next.at).getTime() - new Date(item.startedAt).getTime()).toBeLessThan(60_000);
    // Turning demo speed off later does not rewrite a cycle already running.
    await admin.query(`update public.businesses set demo_speed = false where id = $1`, [world.businessId]);
    expect((await call(world.people.manager!.id, 'GET', '/follow-ups')).body.data.items[0].demoSpeed).toBe(true);
  });
});

describe('the engine\'s own results end up on the right tab', () => {
  it('a silent lead closes with no reply, and a lead a person takes over is Stopped', async () => {
    const world = await makeWorld({ counsellors: 1 });
    const silent = await startJourney(world, 'silent_to_close', '2026-12-22 10:00', { name: 'Journey Silent' });
    await silent.run(silent.at('2026-12-22 11:00'));
    const running = (await call(world.people.manager!.id, 'GET', '/follow-ups?tab=running')).body.data.items.find((i: any) => i.leadId === silent.leadId);
    expect(running).toMatchObject({ state: 'running', simulated: true });
    expect(running.next).toMatchObject({ kind: 'day', day: 1 });
    await silent.run(silent.at('2027-01-30 10:00'));
    const closed = (await call(world.people.manager!.id, 'GET', '/follow-ups?tab=no_reply&days=0')).body.data.items.find((i: any) => i.leadId === silent.leadId);
    expect(closed).toMatchObject({ state: 'no_reply', closeReason: 'silent', lastDaySent: 21 });

    const taken = await startJourney(world, 'silent_to_close', '2026-12-22 10:00', { name: 'Journey Taken' });
    await taken.run(taken.at('2026-12-22 11:00'));
    const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [taken.leadId]))[0]!.owner_id;
    expect((await call(owner, 'POST', `/leads/${taken.leadId}/takeover`)).status).toBe(200);
    const stopped = (await call(world.people.manager!.id, 'GET', '/follow-ups?tab=stopped&days=0')).body.data.items.find((i: any) => i.leadId === taken.leadId);
    expect(stopped).toMatchObject({ state: 'stopped', closeReason: 'taken_over', next: null });
  });
});

describe('PUT /settings/demo-speed', () => {
  it('needs a sign-in, and is closed to counsellors', async () => {
    const world = await makeWorld({ counsellors: 1 });
    expect((await app.request('/api/v1/settings/demo-speed', { method: 'PUT' })).status).toBe(401);
    const r = await call(world.people.c1!.id, 'PUT', '/settings/demo-speed', { on: true });
    expect(r.status).toBe(403);
    expect((await q(`select demo_speed from public.businesses where id = $1`, [world.businessId]))[0]).toEqual({ demo_speed: false });
  });

  it('lets a manager or admin switch it, only for their own business, and logs each real change once', async () => {
    const world = await makeWorld({ counsellors: 1 });
    const flag = (id: string) => q(`select demo_speed from public.businesses where id = $1`, [id]).then((r) => r[0]!.demo_speed);
    const audit = () => q(`select action from public.audit_events where business_id = $1 and action like 'Turned demo speed%' order by at`, [world.businessId]);
    expect((await call(world.people.manager!.id, 'PUT', '/settings/demo-speed', { on: true })).body.data).toEqual({ demoSpeed: true });
    expect(await flag(world.businessId)).toBe(true);
    expect(await flag(other.businessId)).toBe(false);
    await call(world.people.manager!.id, 'PUT', '/settings/demo-speed', { on: true });   // already on: nothing changes, nothing is logged
    expect(await audit()).toEqual([{ action: 'Turned demo speed on' }]);
    expect((await call(world.people.admin!.id, 'GET', '/follow-ups')).body.data.demoSpeed).toBe(true);
    expect((await call(world.people.admin!.id, 'PUT', '/settings/demo-speed', { on: false })).status).toBe(200);
    expect(await flag(world.businessId)).toBe(false);
    expect(await audit()).toEqual([{ action: 'Turned demo speed on' }, { action: 'Turned demo speed off' }]);
  });

  it('refuses anything but true or false', async () => {
    const m = w.people.manager!.id;
    for (const body of [{}, { on: 'yes' }, { on: null }, { on: 1 }]) expect((await call(m, 'PUT', '/settings/demo-speed', body)).status).toBe(422);
  });
});
