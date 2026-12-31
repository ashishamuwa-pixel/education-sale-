import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { admin, api, app, leadRow, makeWorld, msgs, post, q, startJourney, timeline, type World } from './support/helpers';

let w: World; let other: World;
const get = async (uid: string, path: string) => { const r = await api(uid, 'GET', path); return { status: r.status, body: await r.json() }; };
const move = async (uid: string, leadId: string, stage: unknown) => { const r = await api(uid, 'POST', `/leads/${leadId}/stage`, { stage }); return { status: r.status, body: await r.json() }; };
const idOf = (name: string) => q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, name]).then((r) => r[0]!.id);

beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 });
  other = await makeWorld({ counsellors: 1 });
  for (const [name, phone, course] of [['Pipe One', '9300000001', 'CA'], ['Pipe Two', '9300000002', 'CLAT'], ['Pipe Three', '9300000003', 'CA'], ['Pipe Pool', '9300000004', 'ACCA']] as const)
    await post(w.source, { name, phone, course, language: 'English' });
  await admin.query(`update public.leads set owner_id = null where business_id = $1 and customer_name = 'Pipe Pool'`, [w.businessId]);
  await admin.query(`update public.leads set stage = 'qualified', temperature = 'hot' where business_id = $1 and customer_name = 'Pipe One'`, [w.businessId]);
  await post(other.source, { name: 'Pipe Foreign', phone: '9399999999' });
});
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('GET /pipeline', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/pipeline')).status).toBe(401); });

  it('gives every stage in order, with totals, and only the leads the caller may see', async () => {
    const { body } = await get(w.people.manager!.id, '/pipeline');
    expect(body.data.columns.map((c: any) => c.stage)).toEqual(['new_lead', 'ai_calling', 'qualified', 'counselling_booked', 'admitted', 'lost', 'nurture']);
    const names = body.data.columns.flatMap((c: any) => c.cards.map((k: any) => k.name)).sort();
    expect(names).toEqual(['Pipe One', 'Pipe Pool', 'Pipe Three', 'Pipe Two']);
    expect(body.data.columns.find((c: any) => c.stage === 'qualified').cards.map((k: any) => k.name)).toEqual(['Pipe One']);
    expect(body.data.columns.reduce((n: number, c: any) => n + c.total, 0)).toBe(4);
    expect(JSON.stringify(body)).not.toMatch(/9300000\d{3}/);   // no raw number anywhere

    const c1 = w.people.c1!.id;
    const mine = (await get(c1, '/pipeline')).body.data.columns.flatMap((c: any) => c.cards);
    expect(mine.length).toBeGreaterThan(0);
    for (const k of mine) expect([c1, null]).toContain(k.ownerId);
    expect(mine.some((k: any) => k.name === 'Pipe Foreign')).toBe(false);
  });

  it('applies the same filters as the leads list, and refuses nonsense', async () => {
    const m = w.people.manager!.id;
    const ca = (await get(m, `/pipeline?courseId=${w.courses.CA}`)).body.data;
    expect(ca.columns.flatMap((c: any) => c.cards.map((k: any) => k.name)).sort()).toEqual(['Pipe One', 'Pipe Three']);
    expect((await get(m, '/pipeline?temperature=hot')).body.data.columns.reduce((n: number, c: any) => n + c.total, 0)).toBe(1);
    expect((await get(m, '/pipeline?owner=unassigned')).body.data.columns.flatMap((c: any) => c.cards.map((k: any) => k.name))).toEqual(['Pipe Pool']);
    expect((await get(m, '/pipeline?q=pipe%20t')).body.data.columns.reduce((n: number, c: any) => n + c.total, 0)).toBe(2);
    expect((await get(m, '/pipeline?temperature=lukewarm')).status).toBe(422);
  });

  it('shows at most 30 cards in a column but reports the true total', async () => {
    const big = await makeWorld({ counsellors: 1 });
    for (let i = 0; i < 33; i++) await post(big.source, { name: `Bulk ${i}`, phone: `93111${String(10000 + i)}`.slice(0, 10) });
    const col = (await get(big.people.manager!.id, '/pipeline')).body.data.columns.find((c: any) => c.stage === 'new_lead');
    expect(col.total).toBe(33); expect(col.cards).toHaveLength(30);
  });
});

describe('POST /leads/:id/stage', () => {
  it('lets a manager move any lead and records who moved it', async () => {
    const id = await idOf('Pipe Two');
    expect((await move(w.people.manager!.id, id, 'qualified')).status).toBe(200);
    expect((await leadRow(id)).stage).toBe('qualified');
    const t = (await timeline(id)).find((x) => x.title === 'Moved to Qualified');
    expect(t).toMatchObject({ actor_name: 'Sample manager' });
  });

  it('lets a counsellor move their own lead only, not another counsellor\'s and not one nobody owns', async () => {
    const id = await idOf('Pipe Three'); const lead = await leadRow(id);
    const owner = lead.owner_id as string;
    const stranger = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== owner)!.id;
    expect((await move(stranger, id, 'qualified')).status).toBe(403);
    expect((await leadRow(id)).stage).toBe(lead.stage);
    expect((await move(owner, id, 'nurture')).status).toBe(200);
    expect((await leadRow(id)).stage).toBe('nurture');
    const pool = await idOf('Pipe Pool');
    expect((await move(w.people.c1!.id, pool, 'qualified')).status).toBe(403);
    expect((await leadRow(pool)).stage).toBe('new_lead');
  });

  it('refuses a missing sign-in, a bad stage, a bad id, a stranger\'s business, and treats the same stage as no change', async () => {
    const id = await idOf('Pipe One');
    expect((await app.request(`/api/v1/leads/${id}/stage`, { method: 'POST', body: '{}' })).status).toBe(401);
    for (const bad of ['nope', '', null, 7]) expect((await move(w.people.manager!.id, id, bad)).status, String(bad)).toBe(422);
    expect((await move(w.people.manager!.id, 'not-a-uuid', 'lost')).status).toBe(404);
    expect((await move(other.people.admin!.id, id, 'lost')).status).toBe(403);
    expect((await leadRow(id)).stage).toBe('qualified');
    const before = (await timeline(id)).length;
    expect((await move(w.people.manager!.id, id, 'qualified')).status).toBe(200);
    expect((await timeline(id)).length).toBe(before);
  });

  it('moving a lead to Lost closes its cycle, tells the engine to stop, and no more messages go out', async () => {
    const j = await startJourney(w, 'silent_to_close', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-22T12:00:00'));       // offer sent, Day 1 sent, cycle open
    const sentBefore = (await msgs(j.leadId)).filter((m) => m.direction === 'out').length;
    expect(sentBefore).toBeGreaterThanOrEqual(3);
    expect((await q(`select closed_at from public.follow_up_cycles where lead_id = $1`, [j.leadId]))[0].closed_at).toBeNull();
    const owner = (await leadRow(j.leadId)).owner_id;
    expect((await move(owner, j.leadId, 'lost')).status).toBe(200);
    await j.run(j.at('2027-02-15T00:00:00'));
    expect((await msgs(j.leadId)).filter((m) => m.direction === 'out').length).toBe(sentBefore);
    expect((await q(`select close_reason from public.follow_up_cycles where lead_id = $1`, [j.leadId]))[0].close_reason).toBe('stage_changed');
    expect(await q(`select reason, control, status from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [j.leadId])).toEqual([{ reason: 'stopped', control: 'human', status: 'sent' }]);
    expect((await q(`select id from mock_engine.tasks where lead_id = $1 and done_at is null and not cancelled`, [j.leadId]))).toHaveLength(0);
    expect((await leadRow(j.leadId)).stage).toBe('lost');
    // Moving it to Lost again, or on to Admitted, does not send the engine a second stop.
    await move(owner, j.leadId, 'admitted'); await move(owner, j.leadId, 'lost');
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [j.leadId])).toHaveLength(1);
  });

  it('Admitted and Counselling booked stop automation too, but Qualified and Nurture leave it running', async () => {
    for (const [stage, stops] of [['admitted', true], ['counselling_booked', true], ['nurture', false], ['qualified', false]] as const) {
      const j = await startJourney(w, 'silent_to_close', '2026-12-21T11:00:00');
      await j.run(j.at('2026-12-21T12:00:00'));
      expect((await move(w.people.manager!.id, j.leadId, stage)).status).toBe(200);
      const stopped = await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [j.leadId]);
      const open = await q(`select 1 from public.follow_up_cycles where lead_id = $1 and closed_at is null`, [j.leadId]);
      expect(stopped.length, stage).toBe(stops ? 1 : 0);
      expect(open.length, stage).toBe(stops ? 0 : 1);
    }
  });

  it('a lead a person already took over gets no second stop', async () => {
    const j = await startJourney(w, 'silent_to_close', '2026-12-21T11:00:00');
    const owner = (await leadRow(j.leadId)).owner_id;
    expect((await api(owner, 'POST', `/leads/${j.leadId}/takeover`)).status).toBe(200);
    expect((await move(owner, j.leadId, 'lost')).status).toBe(200);
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and control = 'human'`, [j.leadId])).toHaveLength(1);
  });
});

describe('GET /calls', () => {
  let hot: Awaited<ReturnType<typeof startJourney>>; let cool: Awaited<ReturnType<typeof startJourney>>; let none: Awaited<ReturnType<typeof startJourney>>;
  let cw: World; let cother: World;
  beforeAll(async () => {
    cw = await makeWorld({ counsellors: 2 }); cother = await makeWorld({ counsellors: 1 });
    hot = await startJourney(cw, 'hot_confirms', '2026-12-21T11:00:00', { name: 'Call Hot' });
    cool = await startJourney(cw, 'cool_silent', '2026-12-21T11:00:00', { name: 'Call Cool' });
    none = await startJourney(cw, 'never_answers', '2026-12-21T11:00:00', { name: 'Call None' });
    for (const j of [hot, cool, none]) await j.run(j.at('2026-12-24T00:00:00'));
    const o = await startJourney(cother, 'hot_confirms', '2026-12-21T11:00:00', { name: 'Call Foreign' });
    await o.run(o.at('2026-12-21T12:00:00'));
  });

  it('needs a sign-in, and a manager sees every call of the business and none of another', async () => {
    expect((await app.request('/api/v1/calls')).status).toBe(401);
    const { body } = await get(cw.people.manager!.id, '/calls');
    expect(body.data.items.map((i: any) => i.leadName)).not.toContain('Call Foreign');
    expect(body.data.total).toBe(6);   // 1 hot + 1 cool + 4 tries that were not answered
    expect(body.data.items.every((i: any) => i.simulated === true)).toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/\+?91\d{10}/);
  });

  it('a counsellor sees the calls of their own leads and of unassigned ones only', async () => {
    const owners = await q<{ id: string; owner_id: string }>(`select id, owner_id from public.leads where business_id = $1`, [cw.businessId]);
    const c1 = cw.people.c1!.id;
    const expected = owners.filter((o) => o.owner_id === c1).map((o) => o.id);
    const { body } = await get(c1, '/calls?days=0');
    expect(new Set(body.data.items.map((i: any) => i.leadId))).toEqual(new Set(expected.filter((id) => body.data.items.some((i: any) => i.leadId === id))));
    for (const i of body.data.items) expect(owners.find((o) => o.id === i.leadId)!.owner_id).toBe(c1);
  });

  it('filters by outcome, status, temperature and lead name, and the totals follow the filters', async () => {
    const m = cw.people.manager!.id;
    const hotOnly = (await get(m, '/calls?temperature=hot')).body.data;
    expect(hotOnly.items.map((i: any) => i.leadName)).toEqual(['Call Hot']);
    expect(hotOnly.summary).toMatchObject({ calls: 1, answered: 1, hot: 1, leads: 1, simulated: 1 });
    expect(hotOnly.summary.avgDurationSec).toBeGreaterThan(0);
    const missed = (await get(m, '/calls?status=not_answered')).body.data;
    expect(missed.total).toBe(4); expect(missed.summary).toMatchObject({ calls: 4, answered: 0, avgDurationSec: 0, leads: 1 });
    expect((await get(m, '/calls?outcome=not_interested')).body.data.items.map((i: any) => i.leadName)).toEqual(['Call Cool']);
    expect((await get(m, '/calls?q=call%20hot')).body.data.total).toBe(1);
    expect((await get(m, '/calls?q=%25')).body.data.total).toBe(0);   // % is not a wildcard
    const all = (await get(m, '/calls')).body.data.summary;
    expect(all).toMatchObject({ calls: 6, answered: 2, hot: 1, leads: 3 });
  });

  it('limits by age, pages, and refuses nonsense', async () => {
    const m = cw.people.manager!.id;
    await admin.query(`update public.ai_calls set started_at = now() - interval '100 days' where lead_id = $1`, [none.leadId]);
    expect((await get(m, '/calls?days=30')).body.data.total).toBe(2);
    expect((await get(m, '/calls?days=0')).body.data.total).toBe(6);
    const p1 = (await get(m, '/calls?days=0&pageSize=4&page=1')).body.data; const p2 = (await get(m, '/calls?days=0&pageSize=4&page=2')).body.data;
    expect(p1.items).toHaveLength(4); expect(p2.items).toHaveLength(2); expect(p1.total).toBe(6);
    expect(new Set([...p1.items, ...p2.items].map((i: any) => i.id)).size).toBe(6);
    for (const bad of ['status=nope', 'outcome=nope', 'temperature=lukewarm', 'days=5', 'pageSize=500', 'page=0']) expect((await get(m, '/calls?' + bad)).status, bad).toBe(422);
  });

  it('carries the transcript and summary of an answered call, and nothing of a call nobody answered', async () => {
    const m = cw.people.manager!.id;
    const answered = (await get(m, '/calls?days=0&status=answered&temperature=hot')).body.data.items[0];
    expect(answered.transcript).toContain('AI:'); expect(answered.summary).toBeTruthy();
    const missed = (await get(m, '/calls?days=0&status=not_answered')).body.data.items[0];
    expect(missed.durationSec).toBeFalsy(); expect(missed.transcript).toBeFalsy();
    expect(missed.recordingUrl).toBeNull();
  });

  it('carries the recording link of a call, to whoever may see the lead', async () => {
    const m = cw.people.manager!.id;
    const id = (await get(m, '/calls?days=0&status=answered&temperature=hot')).body.data.items[0].id;
    await admin.query(`update public.ai_calls set recording_url = 'https://recordings.example.test/call-1.mp3' where id = $1`, [id]);
    const row = (await get(m, '/calls?days=0&status=answered&temperature=hot')).body.data.items.find((i: any) => i.id === id);
    expect(row.recordingUrl).toBe('https://recordings.example.test/call-1.mp3');
  });
});
