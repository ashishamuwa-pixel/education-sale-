import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { admin, api, app, makeWorld, nextPhone, q, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const ADM = () => w.people.admin!.id;
const MGR = () => w.people.manager!.id;
const C1 = () => w.people.c1!.id;
const C2 = () => w.people.c2!.id;
const report = async (uid: string, qs: string) => call(uid, 'GET', '/reports' + qs);
const P = 'from=2026-03-01&to=2026-03-31';          // the period every fixture below is built around (India days)
const at = (s: string) => `'${s}+05:30'::timestamptz`;

type Hist = [stage: string, when: string, by?: string | null];
async function lead(world: World, name: string, o: { created: string; stage?: string; course?: string | null; source?: string; owner?: string | null; sample?: boolean; hist?: Hist[] }) {
  const r = await admin.query<{ id: string }>(
    `insert into public.leads (business_id, course_id, customer_name, phone_e164, source, stage, owner_id, created_at, is_sample)
     values ($1, $2, $3, $4, $5, $6, $7, ${at(o.created)}, $8) returning id`,
    [world.businessId, o.course === undefined ? null : o.course, name, '+91' + nextPhone(), o.source ?? 'website_form', o.stage ?? 'new_lead', o.owner ?? null, o.sample ?? false]);
  const id = r.rows[0]!.id;
  for (const [stage, when, by] of o.hist ?? []) {
    await admin.query(`insert into public.timeline_events (business_id, lead_id, kind, actor_id, actor_name, title, meta, at) values ($1, $2, 'stage', $3, 'Someone', 'Moved', $4, ${at(when)})`,
      [world.businessId, id, by ?? null, JSON.stringify({ to: stage })]);
  }
  return id;
}
const callRow = (world: World, leadId: string, attempt: number, o: { at: string; status: string; outcome?: string; temp?: string; sec?: number; sim?: boolean }) =>
  admin.query(`insert into public.ai_calls (business_id, lead_id, attempt, status, outcome, temperature, duration_sec, started_at, simulated) values ($1, $2, $3, $4, $5, $6, $7, ${at(o.at)}, $8)`,
    [world.businessId, leadId, attempt, o.status, o.outcome ?? null, o.temp ?? null, o.sec ?? null, o.sim ?? false]);
const msg = (world: World, leadId: string, o: { at: string; dir: 'in' | 'out'; sender: 'automation' | 'lead' | 'human'; by?: string | null; sim?: boolean }) =>
  admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, sent_by, simulated, at) values ($1, $2, $3, 'x', $4, $5, $6, ${at(o.at)})`,
    [world.businessId, leadId, o.dir, o.sender, o.by ?? null, o.sim ?? false]);
const cycle = (world: World, leadId: string, o: { at: string; reason?: string }) =>
  admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at, closed_at, close_reason) values ($1, $2, ${at(o.at)}, ${o.reason ? 'now()' : 'null'}, $3)`, [world.businessId, leadId, o.reason ?? null]);
const session = (world: World, leadId: string, o: { at: string; status: string; kind?: string; by?: string | null }) =>
  admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, counsellor_id) values ($1, $2, $3, ${at(o.at)}, $4, 'counsellor', $5)`,
    [world.businessId, leadId, o.kind ?? 'counselling', o.status, o.by ?? null]);

let ids: Record<string, string> = {};
beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 });
  const CA = w.courses.CA!, CLAT = w.courses.CLAT!;
  // Inside the period: the first minute of 1 March and the last minute of 31 March (India time) both count.
  ids.L1 = await lead(w, 'Lead One', { created: '2026-03-01T00:00:00', stage: 'admitted', course: CA, source: 'website_form', owner: C1(), sample: true,
    hist: [['ai_calling', '2026-03-01T00:02:00'], ['qualified', '2026-03-02T10:00:00', MGR()], ['counselling_booked', '2026-03-10T10:00:00', MGR()], ['admitted', '2026-03-20T10:00:00', MGR()]] });
  ids.L2 = await lead(w, 'Lead Two', { created: '2026-03-31T23:59:00', stage: 'lost', course: CA, source: 'meta_lead_ads', owner: C2(), hist: [['qualified', '2026-04-02T10:00:00']] });
  ids.L5 = await lead(w, 'Lead Five', { created: '2026-03-10T12:00:00', stage: 'counselling_booked', course: null, source: 'whatsapp_click_to_chat', owner: null });   // no history at all
  ids.L6 = await lead(w, 'Lead Six', { created: '2026-03-15T09:55:00', stage: 'nurture', course: CA, source: 'website_form', owner: C1() });
  ids.L7 = await lead(w, 'Lead Seven', { created: '2026-03-16T12:00:00', stage: 'qualified', course: CA, source: 'website_form', owner: C2(), hist: [['counselling_booked', '2026-03-17T10:00:00']] });   // got ahead, then went back
  // Just outside: one second before 1 March, and the first second of 1 April.
  ids.L3 = await lead(w, 'Lead Three', { created: '2026-02-28T23:59:59', stage: 'admitted', course: CLAT, source: 'website_form', owner: C1(), hist: [['admitted', '2026-03-05T10:00:00', MGR()]] });
  ids.L4 = await lead(w, 'Lead Four', { created: '2026-04-01T00:00:00', stage: 'qualified', course: CLAT, source: 'website_form', owner: C1(), hist: [['admitted', '2026-04-05T10:00:00', MGR()]] });   // admitted after the period

  await callRow(w, ids.L1!, 1, { at: '2026-03-01T00:02:00', status: 'answered', outcome: 'interested_now', temp: 'hot', sec: 120, sim: true });
  await callRow(w, ids.L1!, 2, { at: '2026-03-01T10:00:00', status: 'not_answered' });
  await callRow(w, ids.L1!, 3, { at: '2026-04-02T10:00:00', status: 'answered', outcome: 'callback', temp: 'cool', sec: 999 });   // after the period
  await callRow(w, ids.L2!, 1, { at: '2026-03-31T23:59:30', status: 'answered', outcome: 'interested_later', temp: 'warm', sec: 60 });
  await callRow(w, ids.L6!, 1, { at: '2026-03-15T10:00:00', status: 'not_answered', sec: 30 });   // rang for 30 seconds: not part of the average of answered calls
  await callRow(w, ids.L3!, 1, { at: '2026-03-02T10:00:00', status: 'failed' });                                              // a lead from before the period, call inside it
  await callRow(w, ids.L4!, 1, { at: '2026-04-01T00:10:00', status: 'answered', sec: 10 });

  await msg(w, ids.L1!, { at: '2026-03-01T00:03:00', dir: 'out', sender: 'automation', sim: true });
  await msg(w, ids.L1!, { at: '2026-03-02T09:00:00', dir: 'out', sender: 'automation' });
  await msg(w, ids.L1!, { at: '2026-03-03T09:00:00', dir: 'out', sender: 'human', by: MGR() });
  await msg(w, ids.L1!, { at: '2026-03-03T09:30:00', dir: 'in', sender: 'lead' });
  await msg(w, ids.L1!, { at: '2026-04-02T09:00:00', dir: 'out', sender: 'automation' });                                    // after the period
  await msg(w, ids.L5!, { at: '2026-03-11T09:00:00', dir: 'out', sender: 'human', by: C1() });
  await msg(w, ids.L5!, { at: '2026-03-11T09:05:00', dir: 'out', sender: 'human', by: C1() });

  await cycle(w, ids.L1!, { at: '2026-03-02T10:00:00', reason: 'booked' });
  await cycle(w, ids.L6!, { at: '2026-03-16T10:00:00', reason: 'silent' });
  await cycle(w, ids.L7!, { at: '2026-03-17T10:00:00' });
  await cycle(w, ids.L3!, { at: '2026-03-03T10:00:00', reason: 'replied' });
  await cycle(w, ids.L4!, { at: '2026-04-02T10:00:00' });

  await session(w, ids.L1!, { at: '2026-03-18T10:00:00', status: 'completed', by: C1() });
  await session(w, ids.L5!, { at: '2026-03-25T10:00:00', status: 'scheduled', by: C1() });
  await session(w, ids.L2!, { at: '2026-03-12T10:00:00', status: 'cancelled', by: C2() });
  await session(w, ids.L1!, { at: '2026-03-19T10:00:00', status: 'no_show', kind: 'demo_lecture', by: C1() });
  await session(w, ids.L7!, { at: '2026-04-02T10:00:00', status: 'confirmed', kind: 'demo_lecture', by: C2() });
});
afterAll(async () => { await closePool(); await admin.end(); });

describe('GET /reports', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/reports')).status).toBe(401); });

  it('with no dates shows the last 30 India days', async () => {
    const r = await report(MGR(), '');
    expect(r.status).toBe(200);
    const today = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date());
    const from = new Date(Date.parse(today + 'T00:00:00Z') - 29 * 86_400_000).toISOString().slice(0, 10);
    expect(r.body.data.range).toEqual({ from, to: today });
    expect((await report(MGR(), '?to=2026-03-31')).body.data.range).toEqual({ from: '2026-03-02', to: '2026-03-31' });
  });

  it('counts the funnel of the leads that arrived in the period, by what they ever reached', async () => {
    const d = (await report(MGR(), '?' + P)).body.data;
    // Arrived: One (first minute), Two (last minute), Five, Six, Seven. Not: Three (1 second early), Four (1 second late).
    expect(d.funnel).toEqual({ arrived: 5, aiCalling: 4, qualified: 4, counsellingBooked: 3, admitted: 1, lost: 1, nurture: 1 });
    expect(d.tiles).toMatchObject({ newLeads: 5, admissions: 2 });   // admissions are moves in the period: One and Three
  });

  it('breaks leads down by source and by course in a fixed order, with a row for no course and zero rows kept', async () => {
    const d = (await report(MGR(), '?' + P)).body.data;
    expect(d.bySource.map((s: any) => s.source)).toEqual(['meta_lead_ads', 'website_form', 'whatsapp_click_to_chat', 'google_business_profile', 'csv_import', 'manual']);
    const by = Object.fromEntries(d.bySource.map((s: any) => [s.source, [s.leads, s.qualified, s.booked, s.admitted]]));
    expect(by).toEqual({ meta_lead_ads: [1, 1, 0, 0], website_form: [3, 2, 2, 1], whatsapp_click_to_chat: [1, 1, 1, 0], google_business_profile: [0, 0, 0, 0], csv_import: [0, 0, 0, 0], manual: [0, 0, 0, 0] });
    expect(d.byCourse.map((c: any) => [c.code, c.leads, c.qualified, c.booked, c.admitted])).toEqual([['ACCA', 0, 0, 0, 0], ['CA', 4, 3, 2, 1], ['CLAT', 0, 0, 0, 0]]);   // the test courses share an order number, so names decide
    expect(d.noCourse).toEqual({ leads: 1, qualified: 1, booked: 1, admitted: 0 });
  });

  it('counts AI calls made in the period, with results, temperatures, length and the time to the first call', async () => {
    const c = (await report(MGR(), '?' + P)).body.data.calls;
    expect(c).toMatchObject({ total: 5, answered: 2, notAnswered: 2, failed: 1, inProgress: 0, avgAnsweredSec: 90 });
    expect(c.outcomes).toEqual({ interested_now: 1, interested_later: 1 });
    expect(c.temperatures).toEqual({ hot: 1, warm: 1 });
    // First calls for the five arrivals: One after 2 min, Two after 0.5, Six after 5. Median 2. Five and Seven have none.
    expect(c.firstCall).toEqual({ leads: 3, withoutCall: 2, medianMinutes: 2 });
  });

  it('counts WhatsApp messages, replies, follow-up cycles and sessions in the period', async () => {
    const d = (await report(MGR(), '?' + P)).body.data;
    expect(d.messages).toEqual({ byAutomation: 2, byPerson: 3, replies: 1 });
    expect(d.cycles).toEqual({ started: 4, stillOpen: 1, replied: 1, booked: 1, silent: 1, takenOver: 0, stageChanged: 0 });
    expect(d.sessions).toEqual({ counselling: { notClosed: 1, completed: 1, noShow: 0, cancelled: 1 }, demo_lecture: { notClosed: 0, completed: 0, noShow: 1, cancelled: 0 } });
    expect(d.tiles).toMatchObject({ callsMade: 5, callsAnswered: 2, sessionsCompleted: 1 });
  });

  it('says how much of it is sample or simulated', async () => {
    expect((await report(MGR(), '?' + P)).body.data.notes).toEqual({ sampleLeads: 5, simulatedCalls: 1, simulatedMessages: 1 });   // every lead of a sample business is a sample lead
    expect((await report(MGR(), '?from=2025-01-01&to=2025-01-31')).body.data.notes).toEqual({ sampleLeads: 0, simulatedCalls: 0, simulatedMessages: 0 });
  });

  it('shows zeros, not errors, for a period with nothing in it', async () => {
    const d = (await report(MGR(), '?from=2025-01-01&to=2025-01-31')).body.data;
    expect(d.funnel).toEqual({ arrived: 0, aiCalling: 0, qualified: 0, counsellingBooked: 0, admitted: 0, lost: 0, nurture: 0 });
    expect(d.calls).toMatchObject({ total: 0, avgAnsweredSec: null, firstCall: { leads: 0, withoutCall: 0, medianMinutes: null } });
    expect(d.sessions).toEqual({ counselling: { notClosed: 0, completed: 0, noShow: 0, cancelled: 0 }, demo_lecture: { notClosed: 0, completed: 0, noShow: 0, cancelled: 0 } });
  });

  it('narrows every section to one course or one source', async () => {
    const ca = (await report(MGR(), `?${P}&courseId=${w.courses.CA}`)).body.data;
    expect(ca.funnel).toMatchObject({ arrived: 4, qualified: 3, counsellingBooked: 2, admitted: 1 });
    expect(ca.byCourse.map((c: any) => c.code)).toEqual(['CA']);
    expect(ca.noCourse).toBeNull();
    expect(ca.messages).toEqual({ byAutomation: 2, byPerson: 1, replies: 1 });          // Lead Five's two messages are not a CA lead's
    const meta = (await report(MGR(), `?${P}&source=meta_lead_ads`)).body.data;
    expect(meta.funnel).toMatchObject({ arrived: 1, lost: 1 });
    expect(meta.bySource.map((s: any) => s.source)).toEqual(['meta_lead_ads']);
    expect(meta.calls.total).toBe(1);
  });

  it('refuses bad dates, a period over 366 days, an end before the start, and a course or source that is not valid', async () => {
    for (const qs of ['?from=2026-13-45&to=2026-03-31', '?from=nope&to=2026-03-31', '?from=2026-03-31&to=2026-03-01', '?from=2026-01-01&to=2027-01-02',
      `?${P}&courseId=nope`, `?${P}&courseId=${other.courses.CA}`, `?${P}&source=facebook`]) {
      expect((await report(MGR(), qs)).status, qs).toBe(422);
    }
    expect((await report(MGR(), '?from=2026-01-01&to=2027-01-01')).status).toBe(200);   // exactly 366 days
  });

  it('never shows another business\'s leads, people or courses', async () => {
    await lead(other, 'Other Lead', { created: '2026-03-05T10:00:00', course: other.courses.CA, owner: other.people.c1!.id });
    const mine = (await report(MGR(), '?' + P)).body.data;
    expect(mine.funnel.arrived).toBe(5);
    const theirs = (await report(other.people.manager!.id, '?' + P)).body.data;
    expect(theirs.funnel.arrived).toBe(1);
    expect(JSON.stringify(theirs)).not.toContain('Sample c2');
  });

  it('has no phone numbers in it', async () => {
    const text = JSON.stringify((await report(MGR(), '?' + P)).body.data);
    expect(text).not.toMatch(/\+91|\b[6-9]\d{9}\b/);
  });
});

describe('GET /reports for a counsellor', () => {
  it('covers only the leads a counsellor can see: their own and the unassigned ones', async () => {
    // Counsellor 1 owns One and Six, nobody owns Five; Two and Seven are counsellor 2's.
    const d = (await report(C1(), '?' + P)).body.data;
    expect(d.funnel).toMatchObject({ arrived: 3, admitted: 1, nurture: 1 });
    expect(d.byCourse.find((c: any) => c.code === 'CA')).toMatchObject({ leads: 2 });
    expect(d.noCourse).toMatchObject({ leads: 1 });
    expect((await report(C2(), '?' + P)).body.data.funnel.arrived).toBe(3);   // Two, Seven and the unassigned Five
  });

  it('shows a counsellor only their own row in what each person did', async () => {
    const t = (await report(C1(), '?' + P)).body.data.team;
    expect(t).toHaveLength(1);
    expect(t[0]).toMatchObject({ id: C1(), name: 'Sample c1', messagesSent: 2 });
    expect(JSON.stringify(t)).not.toContain('Sample manager');
  });
});

describe('What each person did', () => {
  it('lists everyone alphabetically with plain counts, whatever the counts are', async () => {
    const t = (await report(MGR(), '?' + P)).body.data.team;
    expect(t.map((p: any) => p.name)).toEqual(['Sample admin', 'Sample c1', 'Sample c2', 'Sample manager']);
    const mgr = t.find((p: any) => p.id === MGR());
    expect(mgr).toMatchObject({ messagesSent: 1, stageMoves: 4, takeOvers: 0, sessionsBooked: 0, sessionsCompleted: 0, noShows: 0, openLeads: 0 });
    expect(t.find((p: any) => p.id === C1())).toMatchObject({ messagesSent: 2, openLeads: 2 });   // Three is Admitted, One is Admitted: Six and Four are open
  });

  it('keeps the same order when the counts change, and holds nothing like a score or a rank', async () => {
    const before = (await report(MGR(), '?' + P)).body.data.team.map((p: any) => p.id);
    for (let i = 0; i < 5; i++) await msg(w, ids.L6!, { at: '2026-03-20T10:00:00', dir: 'out', sender: 'human', by: ADM() });   // the first person alphabetically does the most
    await msg(w, ids.L6!, { at: '2026-03-20T10:01:00', dir: 'out', sender: 'human', by: MGR() });
    const after = (await report(MGR(), '?' + P)).body.data.team;
    expect(after.map((p: any) => p.id)).toEqual(before);
    expect(after.find((p: any) => p.id === ADM()).messagesSent).toBe(5);
    expect(Object.keys(after[0]).sort()).toEqual(['id', 'isSample', 'messagesSent', 'name', 'noShows', 'openLeads', 'role', 'sessionsBooked', 'sessionsCompleted', 'stageMoves', 'suspended', 'takeOvers']);
    expect(JSON.stringify(after)).not.toMatch(/rank|score|best|top|leaderboard/i);
    // Other names, other order of counts: still alphabetical.
    await admin.query(`update public.profiles set full_name = 'Zed Last' where id = $1`, [ADM()]);
    await admin.query(`update public.profiles set full_name = 'Amy First' where id = $1`, [C2()]);
    const renamed = (await report(MGR(), '?' + P)).body.data.team.map((p: any) => p.name);
    expect(renamed).toEqual([...renamed].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    expect(renamed[0]).toBe('Amy First'); expect(renamed.at(-1)).toBe('Zed Last');
  });

  it('counts what people did with the real booking and closing actions, so a change to their wording breaks this test', async () => {
    const mk = async (name: string) => {
      const phone = nextPhone();
      const r = await admin.query<{ id: string }>(`insert into public.leads (business_id, course_id, customer_name, phone_e164, source, stage, owner_id) values ($1, $2, $3, $4, 'website_form', 'qualified', $5) returning id`,
        [w.businessId, w.courses.CA, name, '+91' + phone, C1()]);
      return r.rows[0]!.id;
    };
    const day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date());
    const before = (await report(C1(), `?from=${day}&to=${day}`)).body.data.team[0];
    const a = await mk('Act A'), b = await mk('Act B'), c = await mk('Act C');
    const soon = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
    expect((await call(C1(), 'POST', '/counselling', { leadId: a, kind: 'counselling', startsAt: soon(24) })).status).toBe(201);   // Booked, and moved the lead to Counselling booked
    expect((await call(C1(), 'POST', '/counselling', { leadId: a, kind: 'counselling', startsAt: soon(48) })).body.data.moved).toBe(true);   // Moved
    const bs = (await call(C1(), 'POST', '/counselling', { leadId: b, kind: 'counselling', startsAt: soon(24) })).body.data.id;
    const cs = (await call(C1(), 'POST', '/counselling', { leadId: c, kind: 'counselling', startsAt: soon(24) })).body.data.id;
    await admin.query(`update public.counselling_sessions set starts_at = now() - interval '2 hours' where id = any($1)`, [[bs, cs]]);
    expect((await call(C1(), 'POST', `/counselling/${bs}/status`, { status: 'completed' })).status).toBe(200);
    expect((await call(C1(), 'POST', `/counselling/${cs}/status`, { status: 'no_show' })).status).toBe(200);
    const after = (await report(C1(), `?from=${day}&to=${day}`)).body.data.team[0];
    expect(after.sessionsBooked - before.sessionsBooked).toBe(4);      // three bookings and one move
    expect(after.sessionsCompleted - before.sessionsCompleted).toBe(1);
    expect(after.noShows - before.noShows).toBe(1);
    expect(after.stageMoves - before.stageMoves).toBe(3);              // each lead moved to Counselling booked once
    // A manager sees the same counts on that person's row.
    expect((await report(MGR(), `?from=${day}&to=${day}`)).body.data.team.find((p: any) => p.id === C1())).toMatchObject({ sessionsBooked: after.sessionsBooked, noShows: after.noShows });
  });

  it('counts a take-over by the person who did it', async () => {
    const day = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Asia/Kolkata' }).format(new Date());
    const phone = nextPhone();
    const id = (await admin.query<{ id: string }>(`insert into public.leads (business_id, course_id, customer_name, phone_e164, source, stage, owner_id) values ($1, $2, 'Take Me', $3, 'website_form', 'qualified', $4) returning id`,
      [w.businessId, w.courses.CA, '+91' + phone, C2()])).rows[0]!.id;
    const before = (await report(MGR(), `?from=${day}&to=${day}`)).body.data.team.find((p: any) => p.id === C2()).takeOvers;
    expect((await call(C2(), 'POST', `/leads/${id}/takeover`)).status).toBe(200);
    expect((await report(MGR(), `?from=${day}&to=${day}`)).body.data.team.find((p: any) => p.id === C2()).takeOvers).toBe(before + 1);
  });

  it('hides a suspended person with nothing to show, and keeps one who did something', async () => {
    const mkPerson = async (name: string) => {
      const { randomUUID } = await import('node:crypto');
      const id = randomUUID();
      await admin.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${id.slice(0, 6)}@example.test`]);
      await admin.query(`insert into public.profiles (id, business_id, full_name, role, status) values ($1, $2, $3, 'counsellor', 'suspended')`, [id, w.businessId, name]);
      return id;
    };
    const idle = await mkPerson('Idle Suspended'); const busy = await mkPerson('Busy Suspended');
    await msg(w, ids.L6!, { at: '2026-03-21T10:00:00', dir: 'out', sender: 'human', by: busy });
    const t = (await report(MGR(), '?' + P)).body.data.team;
    expect(t.find((p: any) => p.id === idle)).toBeUndefined();
    expect(t.find((p: any) => p.id === busy)).toMatchObject({ suspended: true, messagesSent: 1 });
  });
});
