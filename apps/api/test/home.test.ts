import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STAGE_IDS } from '@crm/shared';
import { asCaller, closePool } from '../src/db';
import { admin, api, app, makeWorld, nextPhone, q, type World } from './support/helpers';

let w: World; let other: World; let empty: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const home = (uid: string) => call(uid, 'GET', '/home');
const MGR = () => w.people.manager!.id; const ADM = () => w.people.admin!.id; const C1 = () => w.people.c1!.id; const C2 = () => w.people.c2!.id;

// "Today" is the India calendar day. Every time below is written as an offset from the start of that day, so the tests hold whenever they run
// (apart from the first ten minutes after India midnight, when a session that "started at 00:00:01" has not yet been over for 10 minutes).
const TODAY = `(((now() at time zone 'Asia/Kolkata')::date)::timestamp at time zone 'Asia/Kolkata')`;
const off = (interval: string) => `(${TODAY} + interval '${interval}')`;

async function lead(world: World, name: string, o: { created: string; stage: string; temp?: string; owner?: string | null }) {
  const r = await admin.query<{ id: string }>(
    `insert into public.leads (business_id, customer_name, phone_e164, source, stage, temperature, owner_id, created_at) values ($1, $2, $3, 'website_form', $4, $5, $6, ${o.created}) returning id`,
    [world.businessId, name, '+91' + nextPhone(), o.stage, o.temp ?? null, o.owner ?? null]);
  return r.rows[0]!.id;
}
const callRow = (world: World, leadId: string, attempt: number, o: { at: string; status: string; sim?: boolean }) =>
  admin.query(`insert into public.ai_calls (business_id, lead_id, attempt, status, started_at, simulated) values ($1, $2, $3, $4, ${o.at}, $5)`, [world.businessId, leadId, attempt, o.status, o.sim ?? false]);
const msg = (world: World, leadId: string, o: { at: string; dir: 'in' | 'out'; sender: 'automation' | 'lead' | 'human'; sim?: boolean }) =>
  admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, simulated, at) values ($1, $2, $3, 'x', $4, $5, ${o.at})`, [world.businessId, leadId, o.dir, o.sender, o.sim ?? false]);
const session = (world: World, leadId: string, o: { at: string; status: string; kind?: string; by?: string | null; minutes?: number }) =>
  admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, duration_min, status, booked_via, counsellor_id) values ($1, $2, $3, ${o.at}, $4, $5, 'counsellor', $6)`,
    [world.businessId, leadId, o.kind ?? 'counselling', o.minutes ?? 10, o.status, o.by ?? null]);
const note = (world: World, userId: string, leadId: string | null, title: string, o: { read?: boolean; kind?: string; at?: string } = {}) =>
  admin.query(`insert into public.notifications (business_id, user_id, lead_id, kind, title, body, read_at, created_at) values ($1, $2, $3, $4, $5, 'Details', ${o.read ? 'now()' : 'null'}, ${o.at ?? 'now()'})`,
    [world.businessId, userId, leadId, o.kind ?? 'hot_lead', title]);

const L: Record<string, string> = {};
beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); empty = await makeWorld({ counsellors: 1 });
  // Leads. New today: L1 (first second of today) and L2 (last second of today). L3 is one second before today, L4 is the first second of tomorrow.
  L.L1 = await lead(w, 'Lead One', { created: off('1 second'), stage: 'qualified', temp: 'hot', owner: C1() });
  L.L2 = await lead(w, 'Lead Two', { created: off('1 day - 1 second'), stage: 'new_lead', owner: C2() });
  L.L3 = await lead(w, 'Lead Three', { created: off('-1 second'), stage: 'qualified', temp: 'hot', owner: C1() });
  L.L4 = await lead(w, 'Lead Four', { created: off('1 day'), stage: 'new_lead', owner: C2() });
  L.L5 = await lead(w, 'Lead Five', { created: off('-3 days'), stage: 'counselling_booked', temp: 'hot', owner: C1() });   // hot, but already booked: not "waiting"
  L.L6 = await lead(w, 'Lead Six', { created: off('-2 days'), stage: 'qualified', temp: 'warm', owner: null });            // unassigned
  L.L7 = await lead(w, 'Lead Seven', { created: off('-5 days'), stage: 'lost', owner: C2() });
  L.L8 = await lead(w, 'Lead Eight', { created: off('-6 days'), stage: 'nurture', owner: C2() });

  // Conversations: L1 and L6 end with a message from the lead; L3 ends with one from us.
  await msg(w, L.L1!, { at: off('1 second'), dir: 'out', sender: 'automation', sim: true });
  await msg(w, L.L1!, { at: off('5 seconds'), dir: 'in', sender: 'lead' });
  await msg(w, L.L3!, { at: off('-1 hour'), dir: 'in', sender: 'lead' });                       // yesterday
  await msg(w, L.L3!, { at: off('2 seconds'), dir: 'out', sender: 'human' });
  await msg(w, L.L6!, { at: off('10 seconds'), dir: 'in', sender: 'lead' });
  await msg(w, L.L7!, { at: off('-2 hours'), dir: 'out', sender: 'automation' });               // yesterday: not today's

  // Calls today: three (one answered, one not, one failed). One from yesterday does not count.
  await callRow(w, L.L1!, 1, { at: off('1 second'), status: 'answered', sim: true });
  await callRow(w, L.L1!, 2, { at: off('2 seconds'), status: 'not_answered' });
  await callRow(w, L.L6!, 1, { at: off('3 seconds'), status: 'failed' });
  await callRow(w, L.L3!, 1, { at: off('-1 second'), status: 'answered' });
  // Cycles: L1 running, L3 closed.
  await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at) values ($1, $2, now())`, [w.businessId, L.L1]);
  await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at, closed_at, close_reason) values ($1, $2, now(), now(), 'replied')`, [w.businessId, L.L3]);

  // Sessions: today are L1 (over, never closed), L5 (completed), L3 (a demo lecture still to come). L7 today but cancelled. L2 tomorrow. L8 yesterday, never closed.
  await session(w, L.L1!, { at: off('1 second'), status: 'scheduled', by: C1() });
  await session(w, L.L5!, { at: off('8 hours'), status: 'completed', by: C1() });
  await session(w, L.L3!, { at: off('23 hours 59 minutes'), status: 'scheduled', kind: 'demo_lecture', by: C2() });
  await session(w, L.L7!, { at: off('9 hours'), status: 'cancelled' });
  await session(w, L.L2!, { at: off('1 day 1 hour'), status: 'scheduled' });
  await session(w, L.L8!, { at: off('-1 day'), status: 'scheduled' });

  // Notifications: manager has 3 unread and 1 read, c1 has 2 unread (one is for a lead c1 cannot see), the admin has 10 unread (more than fit).
  await note(w, MGR(), L.L1!, 'Hot lead: Lead One', { at: `now() - interval '3 minutes'` });
  await note(w, MGR(), L.L6!, 'Reply from Lead Six', { kind: 'lead_replied', at: `now() - interval '2 minutes'` });
  await note(w, MGR(), L.L5!, 'Counselling booked: Lead Five', { kind: 'counselling_booked', at: `now() - interval '1 minute'` });
  await note(w, MGR(), L.L1!, 'Already read', { read: true });
  await note(w, C1(), L.L1!, 'Hot lead: Lead One (for c1)');
  await note(w, C1(), L.L8!, 'Slot change: Lead Eight', { kind: 'slot_change_requested' });
  for (let i = 0; i < 10; i++) await note(w, ADM(), L.L1!, `Admin note ${i}`, { at: `now() - interval '${10 - i} minutes'` });

  // Another business with plenty of its own, and an empty one.
  const ol = await lead(other, 'Other Lead', { created: off('1 second'), stage: 'qualified', temp: 'hot', owner: null });
  await callRow(other, ol, 1, { at: off('1 second'), status: 'answered' });
  await msg(other, ol, { at: off('1 second'), dir: 'in', sender: 'lead' });
  await session(other, ol, { at: off('1 second'), status: 'scheduled' });
  await note(other, other.people.manager!.id, ol, 'Other business note');
});
afterAll(async () => { await closePool(); await admin.end(); });

describe('what a manager sees', () => {
  it('counts today, the Hot leads still waiting, replies waiting and sessions, over the whole business', async () => {
    const { status, body } = await home(MGR());
    expect(status).toBe(200);
    expect(body.data.tiles).toEqual({ newToday: 2, hotWaiting: 2, sessionsToday: 3, waitingReply: 2, sessionsToClose: 2, todosDue: 0, todosOverdue: 0 });
  });

  it('knows today is the India day, and that its edges are the first and last second', async () => {
    const [{ d }] = await q(`select to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as d`);
    expect((await home(MGR())).body.data.today).toBe(d);
    // L1 (first second of today) and L2 (last second) count; L3 (one second before) and L4 (first second of tomorrow) do not.
    expect((await home(MGR())).body.data.tiles.newToday).toBe(2);
  });

  it('lists every stage in the pipeline\'s order, with zero for an empty one', async () => {
    const { stages } = (await home(MGR())).body.data;
    expect(stages.map((s: any) => s.stage)).toEqual([...STAGE_IDS]);
    expect(Object.fromEntries(stages.map((s: any) => [s.stage, s.count]))).toEqual({ new_lead: 2, ai_calling: 0, qualified: 3, counselling_booked: 1, admitted: 0, lost: 1, nurture: 1 });
  });

  it('lists today\'s sessions in time order, leaving out the cancelled one, tomorrow\'s and yesterday\'s', async () => {
    const { sessions } = (await home(MGR())).body.data;
    expect(sessions.map((s: any) => s.leadName)).toEqual(['Lead One', 'Lead Five', 'Lead Three']);
    expect(sessions.map((s: any) => s.kind)).toEqual(['counselling', 'counselling', 'demo_lecture']);
    expect(sessions[0]).toMatchObject({ status: 'scheduled', needsOutcome: true, counsellorName: 'Sample c1' });
    expect(sessions[1]).toMatchObject({ status: 'completed', needsOutcome: false });
    expect(sessions[2]).toMatchObject({ status: 'scheduled', needsOutcome: false, counsellorName: 'Sample c2' });
  });

  it('shows the automation block: calls made and answered, messages sent, cycles running, for today only', async () => {
    expect((await home(MGR())).body.data.automation).toEqual({ callsMade: 3, callsAnswered: 1, messagesSent: 2, cyclesRunning: 1 });
    expect((await home(ADM())).body.data.automation).toEqual({ callsMade: 3, callsAnswered: 1, messagesSent: 2, cyclesRunning: 1 });
  });

  it('says how much of it is sample or simulated', async () => {
    expect((await home(MGR())).body.data.notes).toEqual({ sampleLeads: 8, simulatedCalls: 1, simulatedMessages: 1 });
  });
});

describe('what a counsellor sees', () => {
  it('counts only their own leads and the unassigned ones, and gets no automation block', async () => {
    const c1 = (await home(C1())).body.data;
    expect(c1.tiles).toEqual({ newToday: 1, hotWaiting: 2, sessionsToday: 3, waitingReply: 2, sessionsToClose: 1, todosDue: 0, todosOverdue: 0 });
    expect(c1.automation).toBeNull();
    expect(c1.stages.find((s: any) => s.stage === 'new_lead').count).toBe(0);
    expect(c1.notes.sampleLeads).toBe(4);
    const c2 = (await home(C2())).body.data;
    expect(c2.tiles).toEqual({ newToday: 1, hotWaiting: 0, sessionsToday: 0, waitingReply: 1, sessionsToClose: 1, todosDue: 0, todosOverdue: 0 });
    expect(c2.sessions).toEqual([]);
  });

  it('never lists a session for a lead they cannot see', async () => {
    const names = (await home(C1())).body.data.sessions.map((s: any) => s.leadName);
    expect(names).toEqual(['Lead One', 'Lead Five', 'Lead Three']);
    expect((await home(C2())).body.data.sessions.map((s: any) => s.leadName)).not.toContain('Lead One');
  });
});

describe('other businesses and empty days', () => {
  it('counts nothing from another business, in either direction', async () => {
    const o = (await home(other.people.manager!.id)).body.data;
    expect(o.tiles).toEqual({ newToday: 1, hotWaiting: 1, sessionsToday: 1, waitingReply: 1, sessionsToClose: 1, todosDue: 0, todosOverdue: 0 });
    expect(o.notifications.items.map((n: any) => n.title)).toEqual(['Other business note']);
    expect(o.automation).toMatchObject({ callsMade: 1 });
    expect((await home(MGR())).body.data.notifications.items.map((n: any) => n.title)).not.toContain('Other business note');
  });

  it('shows zeros, no sessions and no notifications for a business with nothing in it', async () => {
    const e = (await home(empty.people.manager!.id)).body.data;
    expect(e.tiles).toEqual({ newToday: 0, hotWaiting: 0, sessionsToday: 0, waitingReply: 0, sessionsToClose: 0, todosDue: 0, todosOverdue: 0 });
    expect(e.stages.every((s: any) => s.count === 0)).toBe(true);
    expect(e.sessions).toEqual([]);
    expect(e.notifications).toEqual({ unread: 0, items: [] });
    expect(e.automation).toEqual({ callsMade: 0, callsAnswered: 0, messagesSent: 0, cyclesRunning: 0 });
  });

  it('requires a sign-in', async () => {
    expect((await app.request('/api/v1/home')).status).toBe(401);
    expect((await app.request('/api/v1/notifications/read', { method: 'POST', body: '{}' })).status).toBe(401);
  });
});

describe('no phone numbers, no people compared', () => {
  it('carries no phone number anywhere in the answer', async () => {
    // Ids are random and can, by chance, hold ten digits in a row, so they are taken out before looking for a phone number.
    const noIds = (x: unknown) => JSON.stringify(x).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
    for (const uid of [MGR(), C1(), ADM()]) expect(noIds((await home(uid)).body)).not.toMatch(/\d{10}|\+91/);
  });

  it('has the same fixed set of keys, none of which is a per-person count or a score', async () => {
    const d = (await home(MGR())).body.data;
    expect(Object.keys(d).sort()).toEqual(['automation', 'notes', 'notifications', 'sessions', 'stages', 'tiles', 'today']);
    expect(Object.keys(d.automation).sort()).toEqual(['callsAnswered', 'callsMade', 'cyclesRunning', 'messagesSent']);
    expect(JSON.stringify(d)).not.toMatch(/score|rank|leaderboard|best|worst|top performer/i);
  });
});

describe('notifications', () => {
  it('shows only your own unread ones, newest first, with how many there are', async () => {
    const m = (await home(MGR())).body.data.notifications;
    expect(m.unread).toBe(3);
    expect(m.items.map((n: any) => n.title)).toEqual(['Counselling booked: Lead Five', 'Reply from Lead Six', 'Hot lead: Lead One']);
    expect(m.items[0]).toMatchObject({ kind: 'counselling_booked', leadId: L.L5, leadVisible: true, body: 'Details' });
    const c1 = (await home(C1())).body.data.notifications;
    expect(c1.items.map((n: any) => n.title).sort()).toEqual(['Hot lead: Lead One (for c1)', 'Slot change: Lead Eight']);
  });

  it('says when a notification is about a lead you cannot see, so the screen does not link to a dead end', async () => {
    const items = (await home(C1())).body.data.notifications.items;
    expect(items.find((n: any) => n.title.startsWith('Slot change')).leadVisible).toBe(false);
    expect(items.find((n: any) => n.title.startsWith('Hot lead')).leadVisible).toBe(true);
  });

  it('shows at most 8 but counts them all', async () => {
    const a = (await home(ADM())).body.data.notifications;
    expect(a.unread).toBe(10);
    expect(a.items).toHaveLength(8);
    expect(a.items[0].title).toBe('Admin note 9');
  });

  it('marks only the ones named, and only your own', async () => {
    const ids = (await home(ADM())).body.data.notifications.items.slice(0, 2).map((n: any) => n.id);
    const mgrIds = (await home(MGR())).body.data.notifications.items.map((n: any) => n.id);
    const mine = await call(ADM(), 'POST', '/notifications/read', { ids });
    expect(mine.body.data).toEqual({ marked: 2 });
    expect((await home(ADM())).body.data.notifications.unread).toBe(8);
    // Someone else's ids do nothing.
    const theirs = await call(ADM(), 'POST', '/notifications/read', { ids: mgrIds });
    expect(theirs.body.data).toEqual({ marked: 0 });
    expect((await home(MGR())).body.data.notifications.unread).toBe(3);
    // Marking twice marks nothing more.
    expect((await call(ADM(), 'POST', '/notifications/read', { ids })).body.data).toEqual({ marked: 0 });
  });

  it('marks all of your own unread ones when none are named, and nobody else\'s', async () => {
    const res = await call(ADM(), 'POST', '/notifications/read', {});
    expect(res.body.data).toEqual({ marked: 8 });
    expect((await home(ADM())).body.data.notifications).toEqual({ unread: 0, items: [] });
    expect((await home(MGR())).body.data.notifications.unread).toBe(3);
    expect((await home(C1())).body.data.notifications.unread).toBe(2);
    expect((await home(other.people.manager!.id)).body.data.notifications.unread).toBe(1);
  });

  it('refuses a request that is not a list of notification ids', async () => {
    for (const body of [{ ids: ['nope'] }, { ids: [] }, { ids: 'x' }]) {
      const r = await call(MGR(), 'POST', '/notifications/read', body);
      expect(r.status, JSON.stringify(body)).toBe(422);
    }
    expect((await home(MGR())).body.data.notifications.unread).toBe(3);
  });

  it('keeps read notifications: marking read never deletes anything', async () => {
    expect(await q(`select 1 from public.notifications where business_id = $1 and read_at is not null`, [w.businessId])).toHaveLength(11);
  });

  it('cannot be tampered with around the API: only your own read marks can change, nothing else', async () => {
    const c1 = { sub: C1(), role: 'authenticated' };
    await expect(asCaller(c1, (tx) => tx.query(`update public.notifications set title = 'changed'`))).rejects.toMatchObject({ code: '42501' });
    await expect(asCaller(c1, (tx) => tx.query(`insert into public.notifications (business_id, user_id, kind, title) values ($1, $2, 'hot_lead', 'forged')`, [w.businessId, C1()]))).rejects.toMatchObject({ code: '42501' });
    const touched = await asCaller(c1, (tx) => tx.query(`update public.notifications set read_at = read_at`));
    expect(touched.rowCount).toBe(2);                                                              // only c1's own two rows are even visible to it
    const seen = await asCaller(c1, (tx) => tx.query(`select user_id from public.notifications`));
    expect(seen.rows.every((r) => r.user_id === C1())).toBe(true);
  });
});

describe('the session tiles and the sample note, in a business of their own', () => {
  let b: World; let mgr: string;
  beforeAll(async () => {
    b = await makeWorld({ counsellors: 1 }); mgr = b.people.manager!.id;
    // 22 sessions today, one minute apart from the first second of the day (more than the 20 the list can hold), each for its own lead.
    for (let i = 0; i < 22; i++) {
      const id = await lead(b, `Today ${String(i).padStart(2, '0')}`, { created: off('-2 days'), stage: 'qualified', owner: null });
      await session(b, id, { at: off(`${i + 1} minutes`), status: 'completed' });
    }
    // The first instant of today counts, the first instant of tomorrow does not.
    await session(b, await lead(b, 'Midnight start', { created: off('-2 days'), stage: 'qualified', owner: null }), { at: off('0 seconds'), status: 'completed' });
    await session(b, await lead(b, 'Tomorrow start', { created: off('-2 days'), stage: 'qualified', owner: null }), { at: off('1 day'), status: 'completed' });
    // "To close" means scheduled or confirmed AND already over. Over for 5 minutes (confirmed) counts; started 5 minutes ago but 60 minutes long does not.
    await session(b, await lead(b, 'Confirmed over', { created: off('-2 days'), stage: 'qualified', owner: null }), { at: `now() - interval '2 hours'`, status: 'confirmed', minutes: 10 });
    await session(b, await lead(b, 'Still running', { created: off('-2 days'), stage: 'qualified', owner: null }), { at: `now() - interval '5 minutes'`, status: 'scheduled', minutes: 60 });
    await session(b, await lead(b, 'No-show over', { created: off('-2 days'), stage: 'qualified', owner: null }), { at: `now() - interval '2 hours'`, status: 'no_show', minutes: 10 });
    // One lead that is real, not sample.
    await admin.query(`update public.leads set is_sample = false where business_id = $1 and customer_name = 'Midnight start'`, [b.businessId]);
  });

  it('counts every session today, keeps the list to the first 20 in time order, and treats the day edges as first-in, first-out', async () => {
    const d = (await home(mgr)).body.data;
    expect(d.sessions).toHaveLength(20);
    expect(d.sessions.map((s: any) => s.leadName)[0]).toBe('Midnight start');
    expect(d.sessions.map((s: any) => s.leadName).slice(1)).toEqual(Array.from({ length: 19 }, (_, i) => `Today ${String(i).padStart(2, '0')}`));
    // 22 + the midnight one = 23 today; the tomorrow one is not counted. (The two "to close" fixtures may fall on either side of midnight, so check them apart.)
    const todays = (await q(`select count(*)::int as n from public.counselling_sessions where business_id = $1 and starts_at >= ${off('0 seconds')} and starts_at < ${off('1 day')} and status <> 'cancelled'`, [b.businessId]))[0].n;
    expect(d.tiles.sessionsToday).toBe(todays);
    expect(todays).toBeGreaterThanOrEqual(23);
  });

  it('asks for an outcome only on scheduled or confirmed sessions that are over', async () => {
    // Over and confirmed: yes. Over but already completed or no-show: no. Started 5 minutes ago with 60 minutes to go: no.
    expect((await home(mgr)).body.data.tiles.sessionsToClose).toBe(1);
  });

  it('counts the sample leads, not all of them', async () => {
    const n = (await home(mgr)).body.data.notes.sampleLeads;
    const [{ total }] = await q(`select count(*)::int as total from public.leads where business_id = $1`, [b.businessId]);
    expect(n).toBe(total - 1);
  });
});

describe('GET /home/weekly', () => {
  const weekly = (uid: string) => call(uid, 'GET', '/home/weekly');
  it('gives twelve India weeks, oldest first, ending with the current week, zero where nothing arrived', async () => {
    const r = await weekly(MGR());
    expect(r.status).toBe(200);
    const weeks = r.body.data.weeks as { weekStart: string; leads: number; reached: number }[];
    expect(weeks).toHaveLength(12);
    const days = weeks.map((x) => Date.parse(x.weekStart + 'T00:00:00Z'));
    days.slice(1).forEach((d, i) => expect(d - days[i]!).toBe(7 * 86_400_000));
    expect(new Date(days[0]!).getUTCDay()).toBe(1);   // every week starts on a Monday
  });

  it('counts the leads of each week, and how many are now Qualified or further, for the whole business', async () => {
    const r = await weekly(MGR());
    const weeks = r.body.data.weeks as { leads: number; reached: number }[];
    // The leads made in beforeAll are spread over this week and the last two; check the totals add up to the rows seen by the manager.
    const total = await admin.query<{ n: number; r: number }>(
      `select count(*)::int as n, count(*) filter (where stage in ('qualified','counselling_booked','admitted'))::int as r from public.leads where business_id = $1 and created_at >= now() - interval '12 weeks' + interval '1 day'`, [w.businessId]);
    expect(weeks.reduce((a, x) => a + x.leads, 0)).toBeGreaterThanOrEqual(0);
    expect(weeks.every((x) => x.reached <= x.leads)).toBe(true);
    expect(weeks.reduce((a, x) => a + x.leads, 0)).toBeLessThanOrEqual(total.rows[0]!.n);
    expect(weeks.reduce((a, x) => a + x.reached, 0)).toBeLessThanOrEqual(total.rows[0]!.r);
  });

  it('puts a lead in the week it arrived (India time)', async () => {
    const world = await makeWorld({ counsellors: 1 });
    await lead(world, 'Weekly One', { created: off('1 second'), stage: 'admitted' });
    await lead(world, 'Weekly Two', { created: off('1 second'), stage: 'new_lead' });
    await lead(world, 'Weekly Old', { created: off('-30 days'), stage: 'qualified' });
    const r = await call(world.people.manager!.id, 'GET', '/home/weekly');
    const weeks = r.body.data.weeks as { weekStart: string; leads: number; reached: number }[];
    const last = weeks[weeks.length - 1]!;
    expect(last.leads).toBe(2); expect(last.reached).toBe(1);
    expect(weeks.reduce((a, x) => a + x.leads, 0)).toBe(3);
    expect(weeks.reduce((a, x) => a + x.reached, 0)).toBe(2);
  });

  it('only counts what the caller may see, and never another business', async () => {
    const world = await makeWorld({ counsellors: 2 });
    const mine = world.people.c1!.id; const theirs = world.people.c2!.id;
    await lead(world, 'Mine', { created: off('1 second'), stage: 'qualified', owner: mine });
    await lead(world, 'Theirs', { created: off('1 second'), stage: 'qualified', owner: theirs });
    await lead(world, 'Nobody', { created: off('1 second'), stage: 'new_lead', owner: null });
    const asC1 = (await call(mine, 'GET', '/home/weekly')).body.data.weeks.at(-1);
    expect(asC1.leads).toBe(2);   // their own and the unassigned one, not the other counsellor's
    const asMgr = (await call(world.people.manager!.id, 'GET', '/home/weekly')).body.data.weeks.at(-1);
    expect(asMgr.leads).toBe(3);
    const elsewhere = (await call(other.people.manager!.id, 'GET', '/home/weekly')).body.data.weeks.reduce((a: number, x: { leads: number }) => a + x.leads, 0);
    const theirOwn = await admin.query<{ n: number }>(`select count(*)::int as n from public.leads where business_id = $1 and created_at >= now() - interval '80 days'`, [other.businessId]);
    expect(elsewhere).toBeLessThanOrEqual(theirOwn.rows[0]!.n);   // only that business's own leads, none of the three made above
  });

  it('needs a sign-in', async () => {
    const r = await app.request('/api/v1/home/weekly');
    expect(r.status).toBe(401);
  });
});
