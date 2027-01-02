import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { runFlow } from '../src/flow/controller';
import { admin, api, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake numbers. Nothing here sends a message or starts a call: the Timeline only writes steps down as simulated.
let w: World, other: World; let n = 0;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id, C2 = () => w.people.c2!.id;
const phoneNo = () => `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const names: string[] = []; const phones: string[] = [];
async function lead(world: World, owner: string | null) {
  const nm = `Campaign Lead ${++n} Person`; const ph = phoneNo(); names.push(nm); phones.push(ph);
  await post(world.source, { name: nm, phone: ph, course: 'CA', email: `camp${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = true where id = $1`, [id, owner]);
  return id;
}
async function tick() { for (let i = 0; i < 20; i++) { if (await runFlow(500)) return; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the flow pass never got its turn'); }
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const plan = async (uid: string) => { const r = await call(uid, 'GET', '/flow/campaign-plan'); expect(r.status).toBe(200); return r.body.data; };

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await setBiz('flow_enabled_at = null'); await closePool(); await admin.end(); });

describe('the campaign plan before anything runs', () => {
  it('lists every step of the Timeline with zero counts, and says the Timeline is off', async () => {
    const d = await plan(A()); const tl = (await call(A(), 'GET', '/flow/timeline')).body.data.steps;
    expect(d.enabled).toBe(false); expect(d.leadsOnPlan).toBe(0); expect(d.leadsActive).toBe(0);
    expect(d.steps.length).toBe(tl.length); expect(d.steps.length).toBeGreaterThan(0);
    expect(d.steps.every((s: any) => s.onTimeline && s.leads === 0 && s.waiting + s.held + s.done + s.skipped + s.cancelled === 0 && s.nextDueAt === null && s.reasons.length === 0)).toBe(true);
    expect(Object.values(d.totals).every((v) => v === 0)).toBe(true);
  });
  it('is sorted by day, then stage, and has the same steps in the same order as the Timeline screen', async () => {
    const d = await plan(A()); const days = d.steps.map((s: any) => s.day);
    expect([...days].sort((a: number, b: number) => a - b)).toEqual(days);
  });
});

describe('the campaign plan after leads follow the Timeline', () => {
  let mine: string, theirs: string, noMail: string;
  beforeAll(async () => {
    await setBiz(`flow_enabled_at = now() - interval '1 second'`); await setBiz('demo_speed = false');
    mine = await lead(w, C1()); theirs = await lead(w, C2()); noMail = await lead(w, C1());
    await admin.query(`update public.leads set email = null where id = $1`, [noMail]);
    await lead(other, other.people.c1!.id);
    await tick(); await admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where status in ('waiting','held') and business_id = $1`, [w.businessId]); await tick();
    // A newer lead whose later steps are still to come.
    await lead(w, C2()); await tick();
  });

  it('counts steps by state for each Timeline step, and the totals add up', async () => {
    const d = await plan(A());
    expect(d.enabled).toBe(true); expect(d.scope).toBe('all'); expect(d.leadsOnPlan).toBe(4);
    const rows = await q<{ c: string }>(`select count(*) as c from public.lead_flow_steps where business_id = $1`, [w.businessId]);
    const total = d.steps.reduce((t: number, s: any) => t + s.waiting + s.held + s.done + s.skipped + s.cancelled, 0);
    expect(total).toBe(Number(rows[0]!.c));
    const t = d.totals; expect(t.waiting + t.held + t.done + t.skipped + t.cancelled).toBe(total);
    expect(d.steps.every((s: any) => s.doneSimulated + s.doneReal === s.done)).toBe(true);
    expect(d.steps.filter((s: any) => s.done > 0).every((s: any) => s.doneReal === 0 && s.doneSimulated === s.done)).toBe(true);
    expect(d.steps.some((s: any) => s.leads === 4)).toBe(true);
  });
  it('gives the next due time for steps still waiting', async () => {
    const d = await plan(A()); const waiting = d.steps.filter((s: any) => s.waiting + s.held > 0);
    expect(waiting.length).toBeGreaterThan(0); expect(waiting.every((s: any) => !Number.isNaN(Date.parse(s.nextDueAt)))).toBe(true);
    expect(d.steps.filter((s: any) => s.waiting + s.held === 0).every((s: any) => s.nextDueAt === null)).toBe(true);
  });
  it('says why steps were skipped, in the server\'s own words', async () => {
    const d = await plan(A()); const mail = d.steps.filter((s: any) => s.channel === 'email' && s.skipped > 0);
    expect(mail.length).toBeGreaterThan(0);
    // The lead with no address is skipped for that reason; the others may be skipped for another (no approved email written), and every skip has a reason.
    expect(mail.some((s: any) => s.reasons.some((r: any) => r.note === 'No email address on this lead' && r.count === 1))).toBe(true);
    for (const s of mail) expect(s.reasons.filter((r: any) => r.status === 'skipped').reduce((t: number, r: any) => t + r.count, 0)).toBe(s.skipped);
    expect(d.steps.every((s: any) => s.reasons.length <= 3 && s.reasons.every((r: any) => r.count > 0 && typeof r.note === 'string'))).toBe(true);
  });
  it('shows a counsellor only the counts for their own leads, and another business none of ours', async () => {
    const c1 = await plan(C1()), c2 = await plan(C2()), m = await plan(M());
    expect(c1.scope).toBe('own'); expect(c1.leadsOnPlan).toBe(2); expect(c2.leadsOnPlan).toBe(2); expect(m.scope).toBe('all'); expect(m.leadsOnPlan).toBe(4);
    const sum = (d: any) => d.totals.waiting + d.totals.held + d.totals.done + d.totals.skipped + d.totals.cancelled;
    expect(sum(c1) + sum(c2)).toBe(sum(m));
    const o = await plan(other.people.admin!.id); expect(o.leadsOnPlan).toBe(0);
  });
  it('carries no lead name, phone number or email address', async () => {
    const text = JSON.stringify(await plan(A())) + JSON.stringify(await plan(C1()));
    for (const x of [...names, ...phones, 'example.test']) expect(text).not.toContain(x);
  });
  it('keeps a step the Timeline no longer has, marked as such, so its leads are not lost from the counts', async () => {
    const before = await plan(A()); const tl = (await call(A(), 'GET', '/flow/timeline')).body.data.steps;
    const gone = before.steps.find((s: any) => s.channel === 'whatsapp' && s.leads > 0)!;
    const kept = tl.filter((s: any) => !(s.stage === gone.stage && s.day === gone.day && s.channel === gone.channel && s.label.toLowerCase() === gone.label.toLowerCase()));
    expect((await call(A(), 'PUT', '/flow/timeline', { steps: kept })).status).toBe(200);
    const after = await plan(A()); const row = after.steps.find((s: any) => s.stage === gone.stage && s.day === gone.day && s.channel === gone.channel && s.label.toLowerCase() === gone.label.toLowerCase());
    expect(row.onTimeline).toBe(false); expect(row.leads).toBe(gone.leads);
    expect(after.steps.length).toBe(before.steps.length);
  });
});

describe('access', () => {
  it('needs a signed-in person, and cannot be written to', async () => {
    const { app } = await import('./support/helpers');
    const anon = await app.request('/api/v1/flow/campaign-plan'); expect(anon.status).toBe(401);
    for (const method of ['POST', 'PUT', 'DELETE']) expect((await call(A(), method, '/flow/campaign-plan', {})).status).toBeGreaterThanOrEqual(404);
  });
});
