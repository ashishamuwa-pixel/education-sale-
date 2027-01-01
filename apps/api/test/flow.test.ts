import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool, asService } from '../src/db';
import { runFlow } from '../src/flow/controller';
import { admin, api, app, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake numbers. Nothing here sends a message or starts a call: the timeline only writes steps down as simulated.
let w: World, other: World; let n = 0;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id, C2 = () => w.people.c2!.id;
const phoneNo = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead(world: World = w, owner: string | null = null) {
  const nm = `Flow Lead ${++n} Person`;
  await post(world.source, { name: nm, phone: phoneNo(), course: 'CA', email: `flow${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = true where id = $1`, [id, owner]);
  return id;
}
/** A pass of the worker's flow step. Another test file may hold the lock for a moment: try again. */
async function tick(): Promise<Record<string, number>> {
  for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); }
  throw new Error('the flow pass never got its turn');
}
const steps = (id: string) => q<any>(`select plan_no, stage, day, channel, label, status, note, simulated, due_at, done_at from public.lead_flow_steps where lead_id = $1 order by plan_no, day, channel, label`, [id]);
const makeDue = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const on = () => setBiz(`flow_enabled_at = now() - interval '1 second'`);
const off = () => setBiz('flow_enabled_at = null');
/** A calling window that does not include the present moment (India time): 09:00 to 09:01, or 20:58 to 21:00 if it is that minute now. */
const closedWindow = async () => {
  const t = (await q<{ t: string }>(`select to_char(now() at time zone 'Asia/Kolkata', 'HH24:MI') as t`))[0]!.t;
  return (t >= '09:00' && t < '09:02' ? ['20:58', '21:00'] : ['09:00', '09:01']) as [string, string];
};

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await off(); await closePool(); await admin.end(); });

describe('the schedule every business starts with', () => {
  it('is seeded for a new business, with no first AI call (that one follows the Automations screen)', async () => {
    const rows = await q<any>(`select stage, day, channel, label from public.flow_timeline where business_id = $1`, [w.businessId]);
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.some((r) => r.stage === 'new_lead' && r.day === 0 && r.channel === 'ai_call')).toBe(false);
    expect(new Set(rows.map((r) => r.stage))).toEqual(new Set(['new_lead', 'interested', 'counselling_booked', 'admitted']));
    expect(rows.filter((r) => r.stage === 'new_lead' && r.channel === 'whatsapp').map((r) => r.day).sort((a, b) => a - b)).toEqual([0, 1, 3, 7, 15, 21]);
  });
  it('is switched off until an admin turns it on', async () => {
    expect((await q<any>(`select flow_enabled_at from public.businesses where id = $1`, [w.businessId]))[0].flow_enabled_at).toBeNull();
    const r = await call(A(), 'GET', '/flow/timeline');
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ enabled: false, simulated: true, canEdit: true });
  });
});

describe('reading the timeline', () => {
  it('needs a sign-in, and tells each role whether it may edit', async () => {
    expect((await app.request('/api/v1/flow/timeline')).status).toBe(401);
    expect((await call(M(), 'GET', '/flow/timeline')).body.data.canEdit).toBe(false);
    expect((await call(C1(), 'GET', '/flow/timeline')).body.data.canEdit).toBe(false);
  });
  it('shows only its own business', async () => {
    const mine = (await call(A(), 'GET', '/flow/timeline')).body.data.steps.length;
    await admin.query(`delete from public.flow_timeline where business_id = $1 and day = 21`, [other.businessId]);
    const theirs = (await call(other.people.admin!.id, 'GET', '/flow/timeline')).body.data.steps.length;
    expect(theirs).toBeLessThan(mine);
    expect((await call(A(), 'GET', '/flow/timeline')).body.data.steps.length).toBe(mine);
  });
});

describe('who can change it', () => {
  const list = (over: object[] = []) => ({ steps: [{ stage: 'new_lead', day: 1, channel: 'whatsapp', label: 'Follow-up' }, ...over] });
  it('lets only an admin save or switch it, and says why when refused', async () => {
    for (const who of [M(), C1()]) {
      const s = await call(who, 'PUT', '/flow/timeline', list()); expect(s.status).toBe(403);
      const e = await call(who, 'PUT', '/flow/enabled', { on: true }); expect(e.status).toBe(403);
    }
    expect((await admin.query(`select 1 from public.businesses where id = $1 and flow_enabled_at is not null`, [w.businessId])).rowCount).toBe(0);
    expect((await app.request('/api/v1/flow/enabled', { method: 'PUT' })).status).toBe(401);
  });
  it('checks the list before saving and says which step is wrong', async () => {
    const bad = async (steps: unknown, field: string) => { const r = await call(A(), 'PUT', '/flow/timeline', { steps }); expect(r.status).toBe(422); expect(r.body.error.field).toBe(field); };
    await bad('x', 'steps'); await bad([{ stage: 'lost', day: 1, channel: 'email', label: 'x' }], 'steps.0.stage');
    await bad([{ stage: 'new_lead', day: 99, channel: 'email', label: 'x' }], 'steps.0.day');
    await bad([{ stage: 'new_lead', day: 0, channel: 'ai_call', label: 'x' }], 'steps.0.channel');
    await bad([{ stage: 'new_lead', day: 1, channel: 'email', label: ' ' }], 'steps.0.label');
    expect((await call(A(), 'PUT', '/flow/enabled', { on: 'yes' })).status).toBe(422);
  });
  it('the database refuses a bad list even if the API check is skipped', async () => {
    const asAdmin = async (sql: string, args: unknown[]) => {
      const c = await admin.connect();
      try {
        await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role: 'authenticated' })]); await c.query('set local role authenticated');
        return await c.query(sql, args);
      } finally { await c.query('rollback').catch(() => {}); c.release(); }
    };
    await expect(asAdmin(`select public.save_flow_timeline($1::jsonb)`, [JSON.stringify([{ stage: 'new_lead', day: 0, channel: 'ai_call', label: 'x' }])])).rejects.toThrow(/Automations/);
    await expect(asAdmin(`select public.save_flow_timeline($1::jsonb)`, [JSON.stringify([{ stage: 'new_lead', day: 1.5, channel: 'email', label: 'x' }])])).rejects.toThrow(/whole number/);
    await expect(asAdmin(`select public.save_flow_timeline($1::jsonb)`, [JSON.stringify([{ stage: 'x', day: 1, channel: 'email', label: 'x' }])])).rejects.toThrow(/four stages/);
    await expect(asAdmin(`select public.save_flow_timeline($1::jsonb)`, [JSON.stringify({ a: 1 })])).rejects.toThrow(/list/);
    await expect(asAdmin(`select public.save_flow_timeline($1::jsonb)`, [JSON.stringify([{ stage: 'new_lead', day: 1, channel: 'email', label: 'Mail' }, { stage: 'new_lead', day: 1, channel: 'email', label: ' mail ' }])])).rejects.toThrow(/twice/);
  });
  it('saves a new list, writes one audit line, and does nothing when nothing changed', async () => {
    const before = (await call(A(), 'GET', '/flow/timeline')).body.data.steps;
    const next = [...before, { stage: 'admitted', day: 5, channel: 'email', label: 'Check-in' }];
    const r = await call(A(), 'PUT', '/flow/timeline', { steps: next });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ changed: true, added: 1, removed: 0 }); expect(r.body.data.steps).toHaveLength(next.length);
    const again = await call(A(), 'PUT', '/flow/timeline', { steps: next });
    expect(again.body.data.changed).toBe(false);
    const audit = await q<any>(`select target from public.audit_events where business_id = $1 and action = 'Changed the automation timeline'`, [w.businessId]);
    expect(audit).toHaveLength(1); expect(audit[0].target).toContain('1 step(s) added');
    await call(A(), 'PUT', '/flow/timeline', { steps: before });   // put it back for the tests below
  });
  it('cannot change another business\'s schedule', async () => {
    const theirs = (await q<any>(`select count(*)::int as c from public.flow_timeline where business_id = $1`, [other.businessId]))[0].c;
    await call(A(), 'PUT', '/flow/timeline', { steps: [] });
    expect((await q<any>(`select count(*)::int as c from public.flow_timeline where business_id = $1`, [other.businessId]))[0].c).toBe(theirs);
    const mine = (await call(A(), 'GET', '/flow/timeline')).body.data.steps.length; expect(mine).toBe(0);
    // restore the seeded schedule
    await admin.query(`select private.seed_flow_timeline($1)`, [w.businessId]);
  });
  it('switches on and off with an audit line each time, and only once per change', async () => {
    expect((await call(A(), 'PUT', '/flow/enabled', { on: true })).body.data).toMatchObject({ enabled: true });
    await call(A(), 'PUT', '/flow/enabled', { on: true });
    expect((await call(A(), 'PUT', '/flow/enabled', { on: false })).body.data.enabled).toBe(false);
    const a = await q<any>(`select action from public.audit_events where business_id = $1 and action like 'Turned the automation timeline%' order by at, id`, [w.businessId]);
    expect(a.map((x) => x.action)).toEqual(['Turned the automation timeline on', 'Turned the automation timeline off']);
  });
});

describe('running the timeline (simulated)', () => {
  it('plans nothing while it is off', async () => {
    await off(); const id = await lead(); await tick();
    expect(await steps(id)).toHaveLength(0);
  });

  it('does not touch leads that arrived before it was switched on', async () => {
    await off(); const old = await lead();
    await admin.query(`update public.leads set created_at = now() - interval '1 day' where id = $1`, [old]);
    await on(); await tick();
    expect(await steps(old)).toHaveLength(0);
  });

  it('plans a new lead\'s steps from now, in the calling hours, and writes a step down as simulated when it is due', async () => {
    await on(); await setBiz(`demo_speed = false, call_window_start = '09:00', call_window_end = '21:00'`);
    const id = await lead(); const r = await tick();
    expect(r.planned).toBeGreaterThan(5);
    const s = await steps(id);
    expect(s.every((x) => x.plan_no === 1 && x.simulated && x.stage === 'new_lead')).toBe(true);
    // Day 0 is due at once, so the welcome is already written down as simulated; everything later is still waiting for its day.
    expect(s.find((x) => x.day === 0 && x.channel === 'whatsapp')).toMatchObject({ status: 'done', simulated: true });
    expect(s.filter((x) => x.day > 0).every((x) => x.status === 'waiting')).toBe(true);
    // Running again plans nothing twice.
    expect((await tick()).planned).toBe(0); expect(await steps(id)).toHaveLength(s.length);
    await makeDue(id);
    const done = await tick();
    expect(done.done! + done.held! + done.skipped!).toBeGreaterThan(0);
    const after = await steps(id);
    const finished = after.filter((x) => x.status === 'done');
    expect(finished.length).toBeGreaterThan(0);
    expect(finished.every((x) => x.simulated && /^Simulated:/.test(x.note) && x.done_at)).toBe(true);
    const tl = await q<any>(`select title, actor_name from public.timeline_events where lead_id = $1 and kind = 'automation' and title like 'Simulated%'`, [id]);
    expect(tl.length).toBe(finished.length); expect(tl.every((t) => t.actor_name === 'Automation (simulated)')).toBe(true);
    // Never a real message, call or queued call.
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1 and direction = 'out'`, [id]))[0].c).toBe(0);
    expect((await q<any>(`select count(*)::int as c from public.ai_calls where lead_id = $1`, [id]))[0].c).toBe(0);
  });

  it('holds WhatsApp and call steps outside the calling hours, then runs them when the hours open', async () => {
    const [from, to] = await closedWindow();
    await on(); await setBiz(`demo_speed = false, call_window_start = '${from}', call_window_end = '${to}'`);
    // An email step runs only when an APPROVED email is written for it (step 4), so write one (invented wording).
    await admin.query(`insert into public.message_templates (business_id, channel, stage, name, language, subject, parts, status, is_sample, approved_at) values ($1, 'email', 'new_lead', 'Email', 'en', 'Hello', '["Sample wording"]', 'approved', true, now())`, [w.businessId]);
    const id = await lead(); await tick();
    const planned = await steps(id);
    // Every WhatsApp step is planned for inside the window (tomorrow's or later), never now.
    for (const x of planned.filter((x) => x.channel === 'whatsapp')) {
      const t = (await q<any>(`select to_char($1::timestamptz at time zone 'Asia/Kolkata', 'HH24:MI') as t`, [x.due_at]))[0].t;
      expect(t >= from && t < to).toBe(true);
    }
    await makeDue(id); const r = await tick();
    expect(r.held).toBeGreaterThan(0);
    const after = await steps(id);
    expect(after.filter((x) => x.channel === 'whatsapp').every((x) => x.status === 'held' && x.note === 'Waiting for the calling hours')).toBe(true);
    expect(after.filter((x) => x.status === 'done' && x.channel !== 'email')).toHaveLength(0);
    // Email is not bound by the calling hours.
    expect(after.filter((x) => x.channel === 'email' && x.status === 'done').length).toBeGreaterThan(0);
    await setBiz(`call_window_start = '09:00', call_window_end = '21:00'`);
    await admin.query(`delete from public.message_templates where business_id = $1 and channel = 'email'`, [w.businessId]);
  });

  it('demo speed plans the whole timeline within a few minutes', async () => {
    await on(); await setBiz(`demo_speed = true`);
    const id = await lead(); await tick();
    const last = (await q<any>(`select extract(epoch from (max(due_at) - now()))::int as s from public.lead_flow_steps where lead_id = $1`, [id]))[0].s;
    expect(last).toBeLessThan(400);
    await setBiz(`demo_speed = false`);
  });

  it('skips an email step when the lead has no email address', async () => {
    await on(); await setBiz(`demo_speed = true`);
    const id = await lead(); await admin.query(`update public.leads set email = null where id = $1`, [id]);
    await tick(); await makeDue(id); await tick();
    const mail = (await steps(id)).filter((x) => x.channel === 'email');
    expect(mail.length).toBeGreaterThan(0); expect(mail.every((x) => x.status === 'skipped' && x.note === 'No email address on this lead')).toBe(true);
    await setBiz(`demo_speed = false`);
  });

  it('moves to the next stage\'s plan when the lead moves, and cancels what was still waiting', async () => {
    await on(); const id = await lead(); await tick();
    const first = await steps(id);
    await admin.query(`update public.leads set stage = 'qualified' where id = $1`, [id]);
    const r = await tick(); expect(r.cancelled).toBe(first.filter((x) => x.status === 'waiting' || x.status === 'held').length); expect(r.planned).toBeGreaterThan(0);
    const s = await steps(id);
    expect(s.filter((x) => x.plan_no === 1 && x.status !== 'done').every((x) => x.status === 'cancelled' && x.note === 'The lead moved to another stage')).toBe(true);
    expect(s.filter((x) => x.plan_no === 1 && x.status === 'done').length).toBe(first.filter((x) => x.status === 'done').length);   // what already happened stays
    const fresh = s.filter((x) => x.plan_no === 2);
    expect(fresh.length).toBeGreaterThan(0); expect(fresh.every((x) => x.stage === 'interested')).toBe(true); expect(fresh.filter((x) => x.day > 0).every((x) => x.status === 'waiting')).toBe(true);
    // A move inside the same group (AI calling is still "New lead") changes nothing.
    await admin.query(`update public.leads set stage = 'counselling_booked' where id = $1`, [id]); await tick();
    await admin.query(`update public.leads set stage = 'admitted' where id = $1`, [id]); await tick();
    expect((await steps(id)).filter((x) => x.plan_no === 4).every((x) => x.stage === 'admitted')).toBe(true);
  });

  it('treats "AI calling" as the same group as "New lead"', async () => {
    await on(); const id = await lead(); await tick();
    const a = (await steps(id)).length;
    await admin.query(`update public.leads set stage = 'ai_calling' where id = $1`, [id]); const r = await tick();
    expect(r.planned).toBe(0); expect(r.cancelled).toBe(0); expect(await steps(id)).toHaveLength(a);
  });

  it('plans nothing more for a lead that is lost or in nurture, and a person taking over cancels what is waiting', async () => {
    await on(); const lost = await lead(); await tick();
    await admin.query(`update public.leads set stage = 'lost' where id = $1`, [lost]); await tick();
    expect((await steps(lost)).filter((x) => x.status !== 'done').every((x) => x.status === 'cancelled' && x.note === 'The lead was closed or moved to Nurture')).toBe(true);
    const taken = await lead(w, C1()); await tick();
    await admin.query(`update public.leads set taken_over_by = $2, taken_over_at = now() where id = $1`, [taken, C1()]); await tick();
    const s = (await steps(taken)).filter((x) => x.status !== 'done'); expect(s.length).toBeGreaterThan(0); expect(s.every((x) => x.status === 'cancelled' && x.note === 'A person took over')).toBe(true);
  });

  it('stops a due step whose lead was deleted or merged since it was planned', async () => {
    await on(); const id = await lead(); await tick();
    await admin.query(`update public.leads set deleted_at = now() where id = $1`, [id]); await makeDue(id); await tick();
    const before = (await q<any>(`select count(*)::int as c from public.timeline_events where lead_id = $1 and kind = 'automation' and title like 'Simulated%'`, [id]))[0].c;
    expect((await steps(id)).filter((x) => x.status !== 'done').every((x) => x.status === 'cancelled')).toBe(true);
    expect((await steps(id)).filter((x) => x.status === 'done').length).toBe(before);   // nothing new was written after the lead went
  });

  it('does nothing for a business that is off, even with steps waiting, and never reaches into another business', async () => {
    await on(); const id = await lead(); await tick(); await makeDue(id); await off(); await tick();
    expect((await steps(id)).filter((x) => x.status !== 'done').every((x) => x.status === 'waiting')).toBe(true);
    expect((await steps(id)).filter((x) => x.status === 'done').every((x) => x.day === 0)).toBe(true);
    await admin.query(`update public.businesses set flow_enabled_at = now() - interval '1 second' where id = $1`, [other.businessId]);
    const theirs = await lead(other); await tick();
    expect((await steps(theirs)).length).toBeGreaterThan(0);
    await admin.query(`update public.businesses set flow_enabled_at = null where id = $1`, [other.businessId]);
  });

  it('keeps the numbers it returns to counts only', async () => {
    await on(); const r = await tick();
    expect(Object.keys(r).sort()).toEqual(['cancelled', 'done', 'held', 'planned', 'skipped']);
  });
});

describe('who can see a lead\'s steps', () => {
  it('shows them on the lead page to the lead\'s owner and to managers, not to another counsellor or another business', async () => {
    await on(); await setBiz(`demo_speed = false`);
    const mine = await lead(w, C1()); await tick();
    const own = await call(C1(), 'GET', `/leads/${mine}`);
    expect(own.status).toBe(200); expect(own.body.data.flow.on).toBe(true); expect(own.body.data.flow.steps.length).toBeGreaterThan(0);
    expect(own.body.data.flow.steps.every((s: any) => s.simulated === true && typeof s.id === 'string')).toBe(true);
    expect((await call(M(), 'GET', `/leads/${mine}`)).body.data.flow.steps.length).toBe(own.body.data.flow.steps.length);
    expect((await call(C2(), 'GET', `/leads/${mine}`)).status).toBe(404);
    expect((await call(other.people.admin!.id, 'GET', `/leads/${mine}`)).status).toBe(404);
  });
  it('is read only for app users: nobody can write a step straight into the table', async () => {
    const id = await lead(w, C1());
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role: 'authenticated' })]); await c.query('set local role authenticated');
      await expect(c.query(`insert into public.lead_flow_steps (business_id, lead_id, plan_no, stage, day, channel, label, due_at) values ($1, $2, 1, 'new_lead', 1, 'email', 'x', now())`, [w.businessId, id])).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role authenticated');
      await expect(c.query(`update public.flow_timeline set day = 2 where business_id = $1`, [w.businessId])).rejects.toThrow(/permission denied/);
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
  it('only the server\'s own role may run the pass', async () => {
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query('set local role authenticated');
      await expect(c.query(`select public.flow_tick(10)`)).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role anon');
      await expect(c.query(`select public.flow_tick(10)`)).rejects.toThrow(/permission denied/);
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
    expect(await asService((tx) => tx.query('select 1 as x'))).toBeTruthy();
  });
});
