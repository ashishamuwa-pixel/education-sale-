import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { ingestEvent } from '../src/engine/results';
import { runFlow } from '../src/flow/controller';
import { admin, api, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake numbers and invented replies. Nothing here sends a message or starts a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id, C2 = () => w.people.c2!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const phoneNo = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead(owner: string | null = null, stage?: string) {
  const nm = `Reply Lead ${++n} Person`;
  await post(w.source, { name: nm, phone: phoneNo(), course: 'CA', email: `reply${n}@example.test`, language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = true where id = $1`, [id, owner]);
  if (stage) await admin.query(`update public.leads set stage = $2 where id = $1`, [id, stage]);
  await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at, simulated) values ($1, $2, now() - interval '1 hour', true)`, [w.businessId, id]);
  return id;
}
const reply = (id: string, text: string, message_id = 'm-' + randomUUID()) =>
  ingestEvent({ type: 'message.received', event_id: 'ev-' + randomUUID(), lead_id: id, occurred_at: new Date().toISOString(), message_id, text, simulated: true } as any);
const row = async (id: string) => (await q<any>(`select stage, opted_out_at, next_step, taken_over_by from public.leads where id = $1`, [id]))[0];
const cycle = async (id: string) => (await q<any>(`select closed_at, close_reason from public.follow_up_cycles where lead_id = $1`, [id]))[0];
const kinds = (id: string) => q<any>(`select meta ->> 'kind' as kind, body from public.messages where lead_id = $1 and direction = 'in' order by at, created_at`, [id]);
const titles = async (id: string) => (await q<{ title: string }>(`select title from public.timeline_events where lead_id = $1 order by at, id`, [id])).map((r) => r.title);
const handoffs = (id: string) => q<any>(`select reason, control from public.engine_handoffs where lead_id = $1 order by created_at`, [id]);
const notes = (id: string) => q<any>(`select kind, title from public.notifications where lead_id = $1`, [id]);
async function tick(): Promise<Record<string, number>> {
  for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); }
  throw new Error('the flow pass never got its turn');
}

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { await admin.query(`update public.businesses set flow_enabled_at = null where id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('a "yes" reply', () => {
  it('moves an early lead to Interested, stops the follow-ups, tells the owner and writes it down', async () => {
    const id = await lead(C1());
    expect(await reply(id, 'Yes, send me details')).toBe('applied');
    expect((await row(id)).stage).toBe('qualified');
    expect(await cycle(id)).toMatchObject({ close_reason: 'replied' });
    expect((await kinds(id)).map((k) => k.kind)).toEqual(['yes']);
    expect(await titles(id)).toContain('Said yes: moved to Interested');
    expect((await notes(id)).map((x) => x.kind)).toContain('lead_replied');
    expect((await row(id)).opted_out_at).toBeNull();
  });
  it('leaves a lead a person already booked or admitted where it is', async () => {
    const id = await lead(C1(), 'counselling_booked');
    await reply(id, 'yes');
    expect((await row(id)).stage).toBe('counselling_booked');
    expect(await titles(id)).toContain('Said yes');
  });
});

describe('a "no" reply', () => {
  it('moves the lead to Nurture and stops the follow-ups', async () => {
    const id = await lead(C1());
    await reply(id, 'Not interested, thanks');
    expect((await row(id)).stage).toBe('nurture');
    expect(await cycle(id)).toMatchObject({ close_reason: 'replied' });
    expect((await kinds(id)).map((k) => k.kind)).toEqual(['no']);
    expect(await titles(id)).toContain('Said no: moved to Nurture');
  });
  it('also moves a lead that was Interested, but never one that is booked, admitted or with a person', async () => {
    const a = await lead(C1(), 'qualified'); await reply(a, 'nahi'); expect((await row(a)).stage).toBe('nurture');
    const b = await lead(C1(), 'admitted'); await reply(b, 'no'); expect((await row(b)).stage).toBe('admitted');
    const c = await lead(C1()); await admin.query(`update public.leads set taken_over_by = $2 where id = $1`, [c, C1()]); await reply(c, 'no');
    expect((await row(c)).stage).not.toBe('nurture');
  });
});

describe('a "stop" reply', () => {
  it('marks the lead do not contact, moves it to Lost and stops every message and call', async () => {
    const id = await lead(C1());
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status, next_try_at) values ($1, $2, 'out', 'queued for later', 'human', 'queued', now())`, [w.businessId, id]);
    await reply(id, 'STOP');
    const r = await row(id);
    expect(r.opted_out_at).not.toBeNull(); expect(r.stage).toBe('lost'); expect(r.next_step).toMatch(/do not contact/i);
    expect(await cycle(id)).toMatchObject({ close_reason: 'opted_out' });
    expect((await handoffs(id)).some((h) => h.reason === 'stopped' && h.control === 'human')).toBe(true);
    expect((await q<any>(`select status, last_error from public.messages where lead_id = $1 and direction = 'out'`, [id]))[0]).toMatchObject({ status: 'failed', last_error: 'The lead asked to stop' });
    expect((await kinds(id)).map((k) => k.kind)).toEqual(['stop']);
    expect(await titles(id)).toContain('Asked to stop');
  });
  it('is honoured even when the lead is booked or admitted: the flag is set, the stage is a person\'s call', async () => {
    const id = await lead(C1(), 'admitted'); await reply(id, 'please stop messaging me');
    const r = await row(id); expect(r.opted_out_at).not.toBeNull(); expect(r.stage).toBe('admitted');
  });
  it('is honoured for a lead a person has taken over', async () => {
    const id = await lead(C1()); await admin.query(`update public.leads set taken_over_by = $2 where id = $1`, [id, C1()]);
    await reply(id, 'unsubscribe'); expect((await row(id)).opted_out_at).not.toBeNull();
  });
  it('stops the Timeline: nothing is planned or run for the lead afterwards', async () => {
    await admin.query(`update public.businesses set flow_enabled_at = now() - interval '1 second' where id = $1`, [w.businessId]);
    const id = await lead(C1());
    await tick();
    expect((await q<any>(`select 1 from public.lead_flow_steps where lead_id = $1 and status = 'waiting'`, [id])).length).toBeGreaterThan(0);
    await reply(id, 'stop');
    await tick();
    expect(await q<any>(`select 1 from public.lead_flow_steps where lead_id = $1 and status in ('waiting', 'held')`, [id])).toHaveLength(0);
    expect((await q<any>(`select note from public.lead_flow_steps where lead_id = $1 and status = 'cancelled' limit 1`, [id]))[0].note).toBe('The lead asked not to be contacted');
    // Moving it back to an early stage by hand does not restart anything while the flag is set.
    await admin.query(`update public.leads set stage = 'new_lead' where id = $1`, [id]);
    await tick();
    expect(await q<any>(`select 1 from public.lead_flow_steps where lead_id = $1 and status in ('waiting', 'held')`, [id])).toHaveLength(0);
    await admin.query(`update public.businesses set flow_enabled_at = null where id = $1`, [w.businessId]);
  });
  it('blocks a person from sending a WhatsApp message to the lead, and the sender never claims a queued one', async () => {
    const id = await lead(C1()); await admin.query(`update public.leads set taken_over_by = $2 where id = $1`, [id, C1()]);
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, at) values ($1, $2, 'in', 'hello', 'lead', now())`, [w.businessId, id]);
    expect((await call(C1(), 'POST', `/inbox/${id}/messages`, { body: 'hi', clientKey: randomUUID() })).status).toBeLessThan(300);   // fine before the stop
    await reply(id, 'stop');
    const blocked = await call(C1(), 'POST', `/inbox/${id}/messages`, { body: 'hello again', clientKey: randomUUID() });
    expect(blocked.status).toBe(422); expect(blocked.body.error.message).toMatch(/asked not to be contacted/);
    // A queued message that somehow exists is not handed to the sender. Rolled back so no other test is affected.
    const c = await admin.connect();
    try {
      await c.query('begin');
      await c.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status, next_try_at) values ($1, $2, 'out', 'late', 'human', 'queued', now())`, [w.businessId, id]);
      const claimed = await c.query(`select lead_id from public.claim_messages(500) where lead_id = $1`, [id]);
      expect(claimed.rows).toHaveLength(0);
    } finally { await c.query('rollback'); c.release(); }
  });
});

describe('an automatic reply and an unclear one', () => {
  it('keeps an automatic "thanks for contacting us" in the chat but changes nothing', async () => {
    const id = await lead(C1());
    expect(await reply(id, 'Thank you for contacting us. We will get back to you shortly.')).toBe('applied');
    const r = await row(id); expect(r.stage).toBe('new_lead');
    expect(await cycle(id)).toMatchObject({ closed_at: null });
    expect((await kinds(id)).map((k) => k.kind)).toEqual(['automated']);
    expect(await notes(id)).toHaveLength(0);
    expect(await titles(id)).toContain('Automatic reply, ignored');
  });
  it('keeps the existing rule for anything unclear: follow-ups stop, a person reads it', async () => {
    const id = await lead(C1()); await reply(id, 'Who are you and why did you message?');
    expect((await row(id)).stage).toBe('qualified');
    expect(await cycle(id)).toMatchObject({ close_reason: 'replied' });
    expect((await kinds(id)).map((k) => k.kind)).toEqual(['unclear']);
    expect((await row(id)).opted_out_at).toBeNull();
  });
  it('applies a repeated message once: the same message id again changes nothing more', async () => {
    const id = await lead(C1()); const mid = 'dup-' + randomUUID();
    await reply(id, 'no', mid); await admin.query(`update public.leads set stage = 'qualified' where id = $1`, [id]);
    await reply(id, 'no', mid);
    expect((await row(id)).stage).toBe('qualified'); expect(await kinds(id)).toHaveLength(1);
  });
  it('still reads 1 and 2 as answers to a slot offer (the rules that were there first)', async () => {
    const id = await lead(C1());
    await reply(id, '1'); expect((await kinds(id))[0]!.kind).toBeNull();   // a digit is a slot answer, not a Yes / No / Stop
  });
});

describe('a person marking a lead do not contact, and allowing it again', () => {
  it('lets a counsellor mark their own lead only; the stage stays theirs to decide', async () => {
    const mine = await lead(C1()); const theirs = await lead(C2());
    expect((await call(C1(), 'POST', `/leads/${theirs}/opt-out`, { out: true })).status).toBe(403);
    expect((await call(C1(), 'POST', `/leads/${mine}/opt-out`, { out: true })).status).toBe(200);
    const r = await row(mine); expect(r.opted_out_at).not.toBeNull(); expect(r.stage).toBe('new_lead');
    expect(await cycle(mine)).toMatchObject({ close_reason: 'opted_out' });
    expect((await handoffs(mine)).some((h) => h.reason === 'stopped')).toBe(true);
    expect(await titles(mine)).toContain('Marked do not contact');
  });
  it('lets only a manager or an admin allow contact again, and the audit line names the lead, never a message', async () => {
    const id = await lead(C1()); await call(C1(), 'POST', `/leads/${id}/opt-out`, { out: true });
    expect((await call(C1(), 'POST', `/leads/${id}/opt-out`, { out: false })).status).toBe(403);
    expect((await call(M(), 'POST', `/leads/${id}/opt-out`, { out: false })).status).toBe(200);
    expect((await row(id)).opted_out_at).toBeNull();
    expect(await titles(id)).toContain('Contact allowed again');
    const audit = await q<any>(`select action, target from public.audit_events where business_id = $1 and action in ('Marked a lead do not contact', 'Allowed contact with a lead again')`, [w.businessId]);
    expect(audit.map((a) => a.action).sort()).toEqual(expect.arrayContaining(['Allowed contact with a lead again', 'Marked a lead do not contact']));
    expect(JSON.stringify(audit)).not.toMatch(/hello|stop/i);
  });
  it('is harmless to repeat, and refuses bad input and strangers', async () => {
    const id = await lead(C1());
    expect((await call(A(), 'POST', `/leads/${id}/opt-out`, { out: true })).status).toBe(200);
    expect((await call(A(), 'POST', `/leads/${id}/opt-out`, { out: true })).status).toBe(200);
    expect((await q<any>(`select 1 from public.audit_events where target = (select customer_name from public.leads where id = $1) and action = 'Marked a lead do not contact'`, [id]))).toHaveLength(1);
    expect((await call(A(), 'POST', `/leads/${id}/opt-out`, { out: 'yes' })).status).toBe(422);
    expect((await call(A(), 'POST', `/leads/not-an-id/opt-out`, { out: true })).status).toBe(404);
    expect((await call(A(), 'POST', `/leads/${randomUUID()}/opt-out`, { out: true })).status).toBe(403);
    const anon = await (await import('./support/helpers')).app.request(`/api/v1/leads/${id}/opt-out`, { method: 'POST', body: '{"out":true}' });
    expect(anon.status).toBe(401);
    const other = await makeWorld({ counsellors: 1 });
    expect((await call(other.people.admin!.id, 'POST', `/leads/${id}/opt-out`, { out: false })).status).toBe(403);
  });
  it('shows the flag on the lead, so the screens can say so', async () => {
    const id = await lead(C1()); await call(C1(), 'POST', `/leads/${id}/opt-out`, { out: true });
    expect((await call(C1(), 'GET', `/leads/${id}`)).body.data.lead.optedOutAt).toEqual(expect.any(String));
    const other = await lead(C1());
    expect((await call(C1(), 'GET', `/leads/${other}`)).body.data.lead.optedOutAt).toBeNull();
  });
});
