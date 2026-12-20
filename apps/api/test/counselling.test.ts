import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { admin, api, app, makeWorld, nextPhone, post, q, startJourney, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const hours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();
const MGR = () => w.people.manager!.id;
const C1 = () => w.people.c1!.id;
const C2 = () => w.people.c2!.id;

/** A lead made through the real capture endpoint, then given to `owner` (null = the unassigned pool). */
async function lead(world: World, name: string, owner: string | null, stage = 'qualified') {
  const phone = nextPhone();
  expect((await post(world.source, { name, phone, course: 'CA', language: 'English' })).status).toBe(202);
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [world.businessId, '+91' + phone]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, stage = $3 where id = $1`, [id, owner, stage]);
  return id;
}
/** A session written straight into the table (the API refuses past times, but sessions do end up in the past). */
async function session(world: World, leadId: string, o: { at: string; status?: string; kind?: string; counsellor?: string | null; min?: number; course?: string; simulated?: boolean; note?: string }) {
  const r = await admin.query<{ id: string }>(
    `insert into public.counselling_sessions (business_id, lead_id, course_id, kind, starts_at, duration_min, status, booked_via, counsellor_id, note, simulated)
     values ($1, $2, $3, $4, ${o.at}, $5, $6, 'counsellor', $7, $8, $9) returning id`,
    [world.businessId, leadId, o.course ?? world.courses.CA, o.kind ?? 'counselling', o.min ?? 30, o.status ?? 'confirmed', o.counsellor === undefined ? null : o.counsellor, o.note ?? null, o.simulated ?? false]);
  return r.rows[0]!.id;
}
const sessions = (leadId: string) => q(`select * from public.counselling_sessions where lead_id = $1 order by created_at`, [leadId]);
const leadOf = (id: string) => q(`select stage, next_step from public.leads where id = $1`, [id]).then((r) => r[0]);
const tl = (id: string) => q<{ title: string; actor_name: string; body: string }>(`select title, actor_name, body from public.timeline_events where lead_id = $1 and kind = 'counselling' order by at, id`, [id]);
const audits = (world: World, like: string) => q<{ action: string; target: string }>(`select action, target from public.audit_events where business_id = $1 and action like $2 order by at, id`, [world.businessId, like]);
const names = (b: any) => b.data.items.map((i: any) => i.name).sort();

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('POST /counselling (booking)', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/counselling', { method: 'POST' })).status).toBe(401); });

  it('a manager books a counselling session: confirmed, with the lead\'s owner, the lead moves to Counselling booked and automation stops', async () => {
    const id = await lead(w, 'Book One', C1());
    await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at, last_day_sent, simulated) values ($1, $2, now(), 1, true)`, [w.businessId, id]);
    const at = hours(48);
    const r = await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: at, durationMin: 45, note: 'Bring marksheets' });
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({ moved: false, clash: false });
    const [s] = await sessions(id);
    expect(s).toMatchObject({ kind: 'counselling', status: 'confirmed', booked_via: 'counsellor', counsellor_id: C1(), duration_min: 45, note: 'Bring marksheets', simulated: false });
    expect(s.starts_at.toISOString()).toBe(at);
    expect(await leadOf(id)).toEqual({ stage: 'counselling_booked', next_step: 'Counselling session booked' });
    const [cy] = await q(`select close_reason from public.follow_up_cycles where lead_id = $1`, [id]);
    expect(cy.close_reason).toBe('stage_changed');
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped' and control = 'human'`, [id])).toHaveLength(1);
    expect((await tl(id)).map((t) => t.title)).toEqual(['Booked a counselling session']);
    expect((await tl(id))[0]).toMatchObject({ actor_name: 'Sample manager' });
    expect(await audits(w, 'Booked a counselling%')).toContainEqual({ action: 'Booked a counselling session', target: 'Book One' });
    const [n] = await q(`select title from public.notifications where user_id = $1 and lead_id = $2`, [C1(), id]);
    expect(n.title).toContain('Book One');
  });

  it('a demo lecture is booked without changing the stage, and booking again moves the same session instead of adding a second', async () => {
    const id = await lead(w, 'Book Demo', C1());
    const first = await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'demo_lecture', startsAt: hours(30) });
    expect(first.status).toBe(201);
    expect(await leadOf(id)).toEqual({ stage: 'qualified', next_step: 'Demo lecture booked' });
    const second = await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'demo_lecture', startsAt: hours(60), durationMin: 60 });
    expect(second.body.data).toMatchObject({ id: first.body.data.id, moved: true });
    const rows = await sessions(id);
    expect(rows).toHaveLength(1); expect(rows[0]).toMatchObject({ duration_min: 60, note: null });
    expect((await tl(id)).map((t) => t.title)).toEqual(['Booked a demo lecture', 'Moved the demo lecture']);
    // A counselling session is a separate kind: the lead may have one of each open at once.
    expect((await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(72) })).status).toBe(201);
    expect(await sessions(id)).toHaveLength(2);
  });

  it('keeps an admitted lead admitted, and keeps the note when moving without a new one', async () => {
    const id = await lead(w, 'Book Admitted', C1(), 'admitted');
    await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24), note: 'First note' });
    await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(26) });
    expect((await leadOf(id)).stage).toBe('admitted');
    expect((await sessions(id))[0].note).toBe('First note');
  });

  it('refuses nonsense with a clear message, and books nothing', async () => {
    const id = await lead(w, 'Book Bad', C1());
    const good = { leadId: id, kind: 'counselling', startsAt: hours(24) };
    const cases: [string, object][] = [
      ['past time', { ...good, startsAt: hours(-1) }], ['too far ahead', { ...good, startsAt: hours(24 * 400) }], ['not a time', { ...good, startsAt: 'tomorrow' }],
      ['too short', { ...good, durationMin: 5 }], ['too long', { ...good, durationMin: 500 }], ['bad kind', { ...good, kind: 'party' }], ['no lead', { kind: 'counselling', startsAt: hours(5) }],
      ['bad lead id', { ...good, leadId: 'nope' }], ['long note', { ...good, note: 'x'.repeat(501) }], ['bad person', { ...good, counsellorId: 'nope' }], ['empty', {}],
    ];
    for (const [name, body] of cases) expect((await call(MGR(), 'POST', '/counselling', body)).status, name).toBe(422);
    expect(await sessions(id)).toHaveLength(0);
    expect((await leadOf(id)).stage).toBe('qualified');
  });

  it('only accepts someone active from the same business as the counsellor', async () => {
    const id = await lead(w, 'Book Who', C1());
    expect((await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24), counsellorId: other.people.c1!.id })).status).toBe(422);
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C2()]);
    expect((await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24), counsellorId: C2() })).status).toBe(422);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [C2()]);
    expect((await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24), counsellorId: C2() })).status).toBe(201);
    expect((await sessions(id))[0].counsellor_id).toBe(C2());
  });

  it('a lead with nobody to take it needs a counsellor to be named', async () => {
    const id = await lead(w, 'Book Pool', null);
    const r = await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24) });
    expect(r.status).toBe(422); expect(r.body.error.message).toBe('Choose a counsellor');
    expect((await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24), counsellorId: C1() })).status).toBe(201);
  });

  it('a counsellor books for their own lead and themselves, but not for others\' leads, the pool, or another counsellor', async () => {
    const mine = await lead(w, 'Own Lead', C1());
    const theirs = await lead(w, 'Their Lead', C2());
    const pool = await lead(w, 'Pool Lead', null);
    const r = await call(C1(), 'POST', '/counselling', { leadId: mine, kind: 'counselling', startsAt: hours(24) });
    expect(r.status).toBe(201);
    expect((await sessions(mine))[0].counsellor_id).toBe(C1());
    expect(await q(`select 1 from public.notifications where user_id = $1 and lead_id = $2`, [C1(), mine])).toHaveLength(0);   // no notice for what you did yourself
    expect((await call(C1(), 'POST', '/counselling', { leadId: theirs, kind: 'counselling', startsAt: hours(24) })).status).toBe(403);
    expect((await call(C1(), 'POST', '/counselling', { leadId: pool, kind: 'counselling', startsAt: hours(24) })).status).toBe(403);
    expect((await call(C1(), 'POST', '/counselling', { leadId: pool, kind: 'demo_lecture', startsAt: hours(24) })).status).toBe(403);   // no stage move to fall back on
    expect((await call(C1(), 'POST', '/counselling', { leadId: mine, kind: 'demo_lecture', startsAt: hours(24), counsellorId: C2() })).status).toBe(403);
    expect(await sessions(theirs)).toHaveLength(0); expect(await sessions(pool)).toHaveLength(0);
  });

  it('cannot reach a lead of another business', async () => {
    const foreign = await lead(other, 'Foreign Lead', other.people.c1!.id);
    expect((await call(MGR(), 'POST', '/counselling', { leadId: foreign, kind: 'counselling', startsAt: hours(24) })).status).toBe(403);
    expect(await sessions(foreign)).toHaveLength(0);
  });

  it('reports overlapping sessions for one counsellor as a warning, still books, and does not count a lead\'s own session against itself', async () => {
    const a = await lead(w, 'Clash A', C2()); const b = await lead(w, 'Clash B', C2()); const c = await lead(w, 'Clash C', C2());
    const base = Date.now() + 200 * 3_600_000;
    const at = (min: number) => new Date(base + min * 60_000).toISOString();
    const r1 = await call(MGR(), 'POST', '/counselling', { leadId: a, kind: 'counselling', startsAt: at(0), durationMin: 30 });
    expect(r1.body.data.clash).toBe(false);
    const r2 = await call(MGR(), 'POST', '/counselling', { leadId: b, kind: 'counselling', startsAt: at(15), durationMin: 30 });
    expect(r2.status).toBe(201); expect(r2.body.data.clash).toBe(true);
    const r3 = await call(MGR(), 'POST', '/counselling', { leadId: c, kind: 'counselling', startsAt: at(30), durationMin: 30 });   // starts exactly when A ends, overlaps B's second half
    expect(r3.body.data.clash).toBe(true);
    const r4 = await call(MGR(), 'POST', '/counselling', { leadId: a, kind: 'counselling', startsAt: at(5), durationMin: 30 });   // A moves onto itself
    expect(r4.body.data).toMatchObject({ moved: true });
    const d = await lead(w, 'Clash D', C1());   // C1 has nothing else then: moving D by five minutes must not count D's own old slot
    const d1 = await call(MGR(), 'POST', '/counselling', { leadId: d, kind: 'counselling', startsAt: at(900), durationMin: 30 });
    const d2 = await call(MGR(), 'POST', '/counselling', { leadId: d, kind: 'counselling', startsAt: at(905), durationMin: 30 });
    expect(d1.body.data.clash).toBe(false); expect(d2.body.data).toMatchObject({ moved: true, clash: false });
    const d3 = await call(MGR(), 'POST', `/counselling/${d2.body.data.id}/reschedule`, { startsAt: at(910) });
    expect(d3.body.data.clash).toBe(false);
    const q1 = await call(MGR(), 'GET', `/counselling/clashes?counsellorId=${C2()}&startsAt=${encodeURIComponent(at(0))}&durationMin=30`);
    expect(q1.body.data.clashes).toBe(2);
    const q2 = await call(MGR(), 'GET', `/counselling/clashes?counsellorId=${C2()}&startsAt=${encodeURIComponent(at(0))}&durationMin=30&excludeId=${r1.body.data.id}`);
    expect(q2.body.data.clashes).toBe(1);
    const q3 = await call(MGR(), 'GET', `/counselling/clashes?counsellorId=${C2()}&startsAt=${encodeURIComponent(at(600))}&durationMin=30`);
    expect(q3.body.data.clashes).toBe(0);
    expect((await call(MGR(), 'GET', '/counselling/clashes?counsellorId=nope&startsAt=x')).status).toBe(422);
  });

  it('a session the automation booked is moved, not duplicated, when a person books the same lead', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-23T12:00:00'));
    const before = await sessions(j.leadId);
    expect(before).toHaveLength(1); expect(before[0]).toMatchObject({ simulated: true, booked_via: 'whatsapp_reply', kind: 'counselling' });
    const list = (await call(MGR(), 'GET', '/counselling?tab=all&days=0&q=Journey')).body.data.items;
    expect(list.find((i: any) => i.id === before[0].id)).toMatchObject({ simulated: true, bookedVia: 'whatsapp_reply' });
    const r = await call(MGR(), 'POST', '/counselling', { leadId: j.leadId, kind: 'counselling', startsAt: hours(100) });
    expect(r.body.data).toMatchObject({ id: before[0].id, moved: true });
    expect(await sessions(j.leadId)).toHaveLength(1);
  });
});

describe('POST /counselling/:id/reschedule', () => {
  it('moves an open session, audits it, and refuses past times, closed sessions and bad ids', async () => {
    const id = await lead(w, 'Move One', C1());
    const sid = (await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24) })).body.data.id;
    const at = hours(50);
    const r = await call(MGR(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: at, durationMin: 20 });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ id: sid, clash: false });
    const [s] = await sessions(id);
    expect(s.starts_at.toISOString()).toBe(at); expect(s.duration_min).toBe(20); expect(s.counsellor_id).toBe(C1());
    expect((await tl(id)).map((t) => t.title)).toEqual(['Booked a counselling session', 'Rescheduled the counselling session']);
    expect(await audits(w, 'Rescheduled%')).toContainEqual({ action: 'Rescheduled a counselling session', target: 'Move One' });
    expect((await call(MGR(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(-2) })).status).toBe(422);
    expect((await call(MGR(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: 'soon' })).status).toBe(422);
    expect((await call(MGR(), 'POST', `/counselling/nope/reschedule`, { startsAt: hours(5) })).status).toBe(404);
    expect((await call(MGR(), 'POST', `/counselling/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}/reschedule`, { startsAt: hours(5) })).status).toBe(403);
    await admin.query(`update public.counselling_sessions set status = 'cancelled' where id = $1`, [sid]);
    const closed = await call(MGR(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(60) });
    expect(closed.status).toBe(422); expect(closed.body.error.message).toBe('This session is already closed');
  });

  it('a manager can hand it to someone else (they are told); a counsellor can move their own but not hand it on, nor touch others\'', async () => {
    const id = await lead(w, 'Move Hand', C1());
    const sid = (await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24) })).body.data.id;
    expect((await call(C1(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(30), counsellorId: C2() })).status).toBe(403);
    expect((await call(C1(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(30) })).status).toBe(200);
    expect((await call(C2(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(31) })).status).toBe(403);
    expect((await call(MGR(), 'POST', `/counselling/${sid}/reschedule`, { startsAt: hours(32), counsellorId: C2() })).status).toBe(200);
    expect((await sessions(id))[0].counsellor_id).toBe(C2());
    expect((await q(`select title from public.notifications where user_id = $1 and lead_id = $2`, [C2(), id]))[0].title).toContain('handed to you');
  });
});

describe('POST /counselling/:id/status', () => {
  it('Completed and No show wait for the session to start; Cancelled works any time; all three are final and leave the lead\'s stage alone', async () => {
    const id = await lead(w, 'Close One', C1());
    const future = (await call(MGR(), 'POST', '/counselling', { leadId: id, kind: 'counselling', startsAt: hours(24) })).body.data.id;
    for (const st of ['completed', 'no_show']) {
      const r = await call(MGR(), 'POST', `/counselling/${future}/status`, { status: st });
      expect(r.status, st).toBe(422); expect(r.body.error.message).toBe('You can record how it went once the session has started');
    }
    expect((await call(MGR(), 'POST', `/counselling/${future}/status`, { status: 'cancelled' })).status).toBe(200);
    expect((await sessions(id))[0].status).toBe('cancelled');
    expect((await leadOf(id)).stage).toBe('counselling_booked');   // a person decides what happens to the lead next
    const again = await call(MGR(), 'POST', `/counselling/${future}/status`, { status: 'completed' });
    expect(again.status).toBe(422); expect(again.body.error.message).toBe('This session is already closed');

    const done = await session(w, id, { at: `now() - interval '2 hours'`, counsellor: C1() });
    expect((await call(MGR(), 'POST', `/counselling/${done}/status`, { status: 'completed' })).status).toBe(200);
    const missed = await lead(w, 'Close Missed', C1(), 'counselling_booked');
    const ms = await session(w, missed, { at: `now() - interval '3 hours'`, counsellor: C1() });
    expect((await call(C1(), 'POST', `/counselling/${ms}/status`, { status: 'no_show' })).status).toBe(200);
    expect((await q(`select status from public.counselling_sessions where id = $1`, [ms]))[0].status).toBe('no_show');
    expect((await leadOf(missed)).stage).toBe('counselling_booked');
    expect((await tl(missed)).map((t) => t.title)).toEqual(['Marked the counselling session as a no-show']);
    expect((await audits(w, '%no-show%')).length).toBeGreaterThan(0);
    expect((await audits(w, 'Completed a%'))).toContainEqual({ action: 'Completed a counselling session', target: 'Close One' });
    for (const bad of [{}, { status: 'open' }, { status: 'scheduled' }, { status: null }]) expect((await call(MGR(), 'POST', `/counselling/${done}/status`, bad)).status).toBe(422);
  });

  it('a counsellor can close their own sessions but not someone else\'s', async () => {
    const theirs = await lead(w, 'Close Theirs', C2());
    const s = await session(w, theirs, { at: `now() - interval '2 hours'`, counsellor: C2() });
    expect((await call(C1(), 'POST', `/counselling/${s}/status`, { status: 'completed' })).status).toBe(403);
    expect((await q(`select status from public.counselling_sessions where id = $1`, [s]))[0].status).toBe('confirmed');
    // A session on a counsellor's own lead is theirs to close even if a manager named someone else.
    const mine = await lead(w, 'Close Mine', C1());
    const s2 = await session(w, mine, { at: `now() - interval '2 hours'`, counsellor: C2() });
    expect((await call(C1(), 'POST', `/counselling/${s2}/status`, { status: 'cancelled' })).status).toBe(200);
    expect((await call(other.people.manager!.id, 'POST', `/counselling/${s}/status`, { status: 'completed' })).status).toBe(403);   // another business
    // An unassigned lead is visible to every counsellor, but a session on it with someone else is not theirs to change.
    const pool = await lead(w, 'Close Pool', null);
    const s3 = await session(w, pool, { at: `now() - interval '2 hours'`, counsellor: C2() });
    for (const [method, path, body] of [['POST', `/counselling/${s3}/status`, { status: 'completed' }], ['POST', `/counselling/${s3}/reschedule`, { startsAt: hours(30) }], ['PUT', `/counselling/${s3}/note`, { note: 'hi' }]] as const)
      expect((await call(C1(), method, path, body)).status, path).toBe(403);
    expect((await q(`select status, note from public.counselling_sessions where id = $1`, [s3]))[0]).toEqual({ status: 'confirmed', note: null });
    expect((await call(C2(), 'POST', `/counselling/${s3}/status`, { status: 'completed' })).status).toBe(200);   // their own
  });
});

describe('PUT /counselling/:id/note', () => {
  it('saves, edits and clears a note on any status, and the audit log never holds its text', async () => {
    const id = await lead(w, 'Note One', C1());
    const s = await session(w, id, { at: `now() - interval '1 day'`, status: 'completed', counsellor: C1() });
    expect((await call(C1(), 'PUT', `/counselling/${s}/note`, { note: '  Wants the evening batch  ' })).status).toBe(200);
    expect((await sessions(id))[0].note).toBe('Wants the evening batch');
    expect((await call(MGR(), 'PUT', `/counselling/${s}/note`, { note: null })).status).toBe(200);
    expect((await sessions(id))[0].note).toBeNull();
    expect((await call(MGR(), 'PUT', `/counselling/${s}/note`, { note: '   ' })).status).toBe(200);
    expect((await call(MGR(), 'PUT', `/counselling/${s}/note`, { note: 'x'.repeat(501) })).status).toBe(422);
    expect((await call(MGR(), 'PUT', `/counselling/${s}/note`, {})).status).toBe(422);
    await call(MGR(), 'PUT', `/counselling/${s}/note`, { note: 'secret evening batch text' });
    const all = JSON.stringify(await q(`select * from public.audit_events where business_id = $1`, [w.businessId]));
    expect(all).not.toContain('evening batch'); expect(all).toContain('Edited a session note');
    const others = await lead(w, 'Note Theirs', C2());
    const s2 = await session(w, others, { at: `now() + interval '1 day'`, counsellor: C2() });
    expect((await call(C1(), 'PUT', `/counselling/${s2}/note`, { note: 'hello' })).status).toBe(403);
  });
});

describe('GET /counselling', () => {
  let lw: World; let lm: string; let lc1: string; let lc2: string;
  const L = (path: string, uid = () => lm) => call(uid(), 'GET', '/counselling' + path);

  beforeAll(async () => {
    lw = await makeWorld({ counsellors: 2 }); lm = lw.people.manager!.id; lc1 = lw.people.c1!.id; lc2 = lw.people.c2!.id;
    const mk = (n: string, o: string | null) => lead(lw, n, o);
    const [up, ended, done, miss, canc, old, today, demo, pool, clat, stale] = await Promise.all([
      mk('Ls Upcoming', lc1), mk('Ls Ended', lc1), mk('Ls Done', lc2), mk('Ls Missed', lc2), mk('Ls Cancelled', lc1), mk('Ls Old', lc1), mk('Ls Today', lc2), mk('Ls Demo', lc1), mk('Ls Pool', null), mk('Ls 100%', lc1), mk('Ls Stale', lc1)]);
    await session(lw, up, { at: `now() + interval '2 days'`, counsellor: lc1 });
    await session(lw, ended, { at: `now() - interval '26 hours'`, counsellor: lc1 });                         // open, over (and never today): needs an outcome
    await session(lw, done, { at: `now() - interval '2 days'`, status: 'completed', counsellor: lc2, note: 'Went well' });
    await session(lw, miss, { at: `now() - interval '1 day'`, status: 'no_show', counsellor: lc2 });
    await session(lw, canc, { at: `now() + interval '5 days'`, status: 'cancelled', counsellor: lc1 });
    await session(lw, old, { at: `now() - interval '100 days'`, status: 'completed', counsellor: lc1 });      // outside the default period
    await session(lw, today, { at: `(date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') + interval '23 hours 50 minutes'`, min: 10, counsellor: lc2 });   // today, and not over until midnight
    await session(lw, demo, { at: `now() + interval '3 days'`, kind: 'demo_lecture', counsellor: lc1, course: lw.courses.CLAT, simulated: true });
    await session(lw, pool, { at: `now() + interval '4 days'`, counsellor: lc1 });
    await session(lw, clat, { at: `now() + interval '6 days'`, counsellor: lc1 });
    await session(lw, stale, { at: `now() - interval '40 days'`, counsellor: lc1 });                          // open and long over: still shown, however far back
  });

  it('needs a sign-in', async () => { expect((await app.request('/api/v1/counselling')).status).toBe(401); });

  it('sorts sessions into Upcoming, Needs an outcome, Completed, No show and Cancelled, with counts that agree with the tabs', async () => {
    const all = (await L('?tab=all')).body.data;       // default period is 30 days: the 100-day-old one is out
    expect(all.counts).toMatchObject({ all: 10, upcoming: 5, needs_outcome: 2, completed: 1, no_show: 1, cancelled: 1 });
    expect(all.counts.upcoming + all.counts.needs_outcome + all.counts.completed + all.counts.no_show + all.counts.cancelled).toBe(all.counts.all);
    expect(names((await L('?tab=upcoming')).body)).toEqual(['Ls 100%', 'Ls Demo', 'Ls Pool', 'Ls Today', 'Ls Upcoming']);
    expect(names((await L('?tab=needs_outcome')).body)).toEqual(['Ls Ended', 'Ls Stale']);   // Ls Stale is 40 days old: open sessions ignore the period
    expect(names((await L('?tab=completed')).body)).toEqual(['Ls Done']);
    expect(names((await L('?tab=no_show')).body)).toEqual(['Ls Missed']);
    expect(names((await L('?tab=cancelled')).body)).toEqual(['Ls Cancelled']);
    expect(names((await L('?tab=today')).body)).toEqual(['Ls Today']); expect(all.counts.today).toBe(1);
    const states = Object.fromEntries(all.items.map((i: any) => [i.name, i.state]));
    expect(states).toMatchObject({ 'Ls Done': 'completed', 'Ls Missed': 'no_show', 'Ls Cancelled': 'cancelled', 'Ls Ended': 'needs_outcome', 'Ls Upcoming': 'upcoming' });
  });

  it('counts follow the filters but not the tab, and the period spares open sessions', async () => {
    const t = (await L('?tab=completed')).body.data;
    expect(t.total).toBe(1); expect(t.counts.all).toBe(10);
    expect((await L('?tab=all&days=0')).body.data.counts.all).toBe(11);
    expect(names((await L('?tab=completed&days=0')).body)).toEqual(['Ls Done', 'Ls Old']);
    expect(names((await L('?tab=completed&days=7')).body)).toEqual(['Ls Done']);
    expect((await L('?days=7')).body.data.days).toBe(7);
    expect((await L('?kind=demo_lecture&tab=all')).body.data.counts.all).toBe(1);
  });

  it('shows the soonest first for what is coming, and the latest first for what is over', async () => {
    const up = (await L('?tab=upcoming')).body.data.items.map((i: any) => i.startsAt);
    expect(up).toEqual([...up].sort());
    const done = (await L('?tab=all&days=0')).body.data.items.filter((i: any) => i.state === 'completed').map((i: any) => i.startsAt);
    expect(done).toEqual([...done].sort().reverse());
  });

  it('searches by name (% is a plain character), and filters by course, kind and counsellor', async () => {
    expect(names((await L('?tab=all&q=ls%20d')).body)).toEqual(['Ls Demo', 'Ls Done']);
    expect(names((await L('?tab=all&q=%25')).body)).toEqual(['Ls 100%']);
    expect((await L('?tab=all&q=_')).body.data.items).toEqual([]);
    expect(names((await L(`?tab=all&courseId=${lw.courses.CLAT}`)).body)).toEqual(['Ls Demo']);
    expect(names((await L('?tab=all&kind=demo_lecture')).body)).toEqual(['Ls Demo']);
    const byC2 = names((await L(`?tab=all&counsellorId=${lc2}`)).body);
    expect(byC2).toEqual(['Ls Done', 'Ls Missed', 'Ls Today']);
  });

  it('pages, and refuses nonsense', async () => {
    const p = (await L('?tab=all&pageSize=4&page=3')).body.data;
    expect(p.items).toHaveLength(2); expect(p.total).toBe(10);
    for (const bad of ['tab=archived', 'days=5', 'courseId=nope', 'counsellorId=nope', 'kind=party', 'pageSize=500', 'page=0']) expect((await L('?' + bad)).status, bad).toBe(422);
  });

  it('shows a counsellor only sessions on their own leads and the pool, never another business, and no phone numbers', async () => {
    const mine = (await L('?tab=all&days=0', () => lc1)).body;
    const owners = await q<{ customer_name: string; owner_id: string | null }>(`select customer_name, owner_id from public.leads where business_id = $1`, [lw.businessId]);
    for (const i of mine.data.items) expect([lc1, null]).toContain(owners.find((o) => o.customer_name === i.name)!.owner_id);
    expect(names(mine)).toContain('Ls Pool'); expect(names(mine)).not.toContain('Ls Done');
    expect(mine.data.counts.all).toBe(mine.data.total);
    const manager = JSON.stringify((await L('?tab=all&days=0')).body);
    expect(manager).not.toMatch(/\+91|phone/i);
    expect(names((await call(w.people.manager!.id, 'GET', '/counselling?tab=all&days=0')).body)).not.toContain('Ls Done');
  });

  it('keeps counts to sessions only: nothing is split by person', async () => {
    const d = (await L('')).body.data;
    expect(Object.keys(d.counts).sort()).toEqual(['all', 'cancelled', 'completed', 'needs_outcome', 'no_show', 'today', 'upcoming']);
    expect(Object.keys(d).sort()).toEqual(['counts', 'days', 'items', 'page', 'pageSize', 'total']);
  });
});
