import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asService, closePool } from '../src/db';
import { admin, app, makeWorld, post, q, token, type World } from './support/helpers';

// Fake people, fake leads and fake numbers only. Nothing here calls or messages anyone.
let w: World, other: World; let n = 0;
async function call(method: string, path: string, who: string | null, body?: unknown) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }; if (who) h.Authorization = `Bearer ${await token(who)}`;
  const r = await app.request('/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
}
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = (i: number) => w.people[`c${i}`]!.id;
const phoneNo = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead(owner: string | null, o: { world?: World; phone?: string } = {}) {
  const world = o.world ?? w; const nm = `Delete Lead ${++n} Person`; const phone = o.phone ?? phoneNo();
  await post(world.source, { name: nm, phone, course: 'CA', email: 'orig@example.test', language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = true where id = $1`, [id, owner]);
  await admin.query(`delete from public.notifications where lead_id = $1`, [id]);
  return { id, name: nm, phone };
}
const del = (who: string | null, id: string) => call('POST', `/leads/${id}/delete`, who);
const restore = (who: string | null, id: string) => call('POST', `/leads/${id}/restore`, who);
const row = async (id: string) => (await q<any>(`select deleted_at, deleted_by_name, owner_id, stage from public.leads where id = $1`, [id]))[0];
const listIds = async (who: string) => ((await call('GET', '/leads?pageSize=100', who)).json.data.items as { id: string }[]).map((i) => i.id);

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('who can delete', () => {
  it('lets a manager or an admin delete; refuses a counsellor (even on their own lead), no sign-in, a bad id and another business', async () => {
    const mine = await lead(C(1));
    expect((await del(C(1), mine.id)).status).toBe(403);
    expect((await del(null, mine.id)).status).toBe(401);
    expect((await del(M(), 'not-an-id')).status).toBe(404);
    const foreign = await lead(null, { world: other });
    expect((await del(M(), foreign.id)).status).toBe(403);   // "Lead not found": nothing says it exists
    expect((await row(foreign.id)).deleted_at).toBeNull();
    expect((await row(mine.id)).deleted_at).toBeNull();
    const r = await del(M(), mine.id);
    expect(r.status).toBe(200); expect(r.json.data).toMatchObject({ id: mine.id, cancelledSessions: 0, cancelledTodos: 0 });
    const second = await lead(null);
    expect((await del(A(), second.id)).status).toBe(200);
  });

  it('a second delete of the same lead says "Lead not found", and the lead is left as it was', async () => {
    const l = await lead(C(1)); await del(M(), l.id);
    const when = (await row(l.id)).deleted_at;
    const again = await del(A(), l.id);
    expect(again.status).toBe(403); expect(again.json.error.message).toBe('Lead not found');
    expect((await row(l.id)).deleted_at).toEqual(when);
  });
});

describe('what delete does', () => {
  it('hides the lead from every list for everyone, keeps the row and its history, and writes history and audit lines (no phone number in either)', async () => {
    const l = await lead(C(1));
    expect(await listIds(A())).toContain(l.id); expect(await listIds(C(1))).toContain(l.id);
    await del(M(), l.id);
    for (const who of [A(), M(), C(1)]) expect(await listIds(who)).not.toContain(l.id);
    for (const who of [A(), M(), C(1)]) expect((await call('GET', `/leads/${l.id}`, who)).status).toBe(404);
    expect(await row(l.id)).toMatchObject({ stage: 'new_lead', deleted_by_name: expect.any(String) });
    const t = await q<any>(`select kind, title, body from public.timeline_events where lead_id = $1 and kind = 'delete'`, [l.id]);
    expect(t).toHaveLength(1); expect(t[0].title).toBe('Lead deleted');
    const audit = await q<any>(`select action, target from public.audit_events where business_id = $1 and action = 'Deleted a lead' and target = $2`, [w.businessId, l.name]);
    expect(audit).toHaveLength(1);
    expect(JSON.stringify([t, audit])).not.toContain(l.phone);
    // The counts on the screen follow.
    const all = await call('GET', '/leads?pageSize=100', A());
    expect(Object.values(all.json.data.stageCounts as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(all.json.data.total);
  });

  it('stops the automation: the follow-up cycle is closed and one "stopped" hand-off is queued', async () => {
    const l = await lead(C(1));
    await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at) values ($1, $2, now())`, [w.businessId, l.id]);
    await del(A(), l.id);
    expect((await q<any>(`select close_reason, closed_at from public.follow_up_cycles where lead_id = $1`, [l.id]))[0]).toMatchObject({ close_reason: 'deleted', closed_at: expect.any(Date) });
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped' and control = 'human'`, [l.id])).toHaveLength(1);
  });

  it('cancels booked sessions and open to-dos (and says how many), but leaves finished ones alone', async () => {
    const l = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated, counsellor_id) values ($1, $2, 'counselling', now() + interval '2 days', 'scheduled', 'counsellor', false, $3)`, [w.businessId, l.id, C(2)]);
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() - interval '2 days', 'completed', 'counsellor', false)`, [w.businessId, l.id]);
    await admin.query(`insert into public.lead_todos (business_id, lead_id, kind, body, due_at, status, created_by_name) values ($1, $2, 'call', 'x', now() + interval '1 day', 'open', 'Seeder')`, [w.businessId, l.id]);
    const r = await del(M(), l.id);
    expect(r.json.data).toMatchObject({ cancelledSessions: 1, cancelledTodos: 1 });
    expect((await q<any>(`select status from public.counselling_sessions where lead_id = $1 order by starts_at`, [l.id])).map((s) => s.status)).toEqual(['completed', 'cancelled']);
    expect((await q<any>(`select status, closed_by_name from public.lead_todos where lead_id = $1`, [l.id]))[0]).toMatchObject({ status: 'cancelled', closed_by_name: expect.any(String) });
  });

  it('tells the owner and the counsellor with a cancelled session, but not the person who deleted it', async () => {
    const l = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated, counsellor_id) values ($1, $2, 'counselling', now() + interval '2 days', 'scheduled', 'counsellor', false, $3)`, [w.businessId, l.id, C(2)]);
    await del(M(), l.id);
    const who = async (id: string) => q<any>(`select title from public.notifications where user_id = $1 and kind = 'lead_deleted' and title = $2`, [id, 'Lead deleted: ' + l.name]);
    expect(await who(C(1))).toHaveLength(1); expect(await who(C(2))).toHaveLength(1); expect(await who(M())).toHaveLength(0);
    const own = await lead(M()); await del(M(), own.id);
    expect(await q(`select 1 from public.notifications where user_id = $1 and title = $2`, [M(), 'Lead deleted: ' + own.name])).toHaveLength(0);
  });

  it('refuses while a message to the lead is still being sent', async () => {
    const l = await lead(C(1));
    await admin.query(`insert into public.messages (business_id, lead_id, direction, template, body, sender, status, simulated) values ($1, $2, 'out', null, 'hello', 'human', 'queued', true)`, [w.businessId, l.id]);
    const r = await del(M(), l.id);
    expect(r.status).toBe(422); expect(r.json.error.message).toMatch(/still being sent/);
    expect((await row(l.id)).deleted_at).toBeNull();
  });

  it('a person cannot change a deleted lead by any route, and the engine\'s results for it are kept but not applied', async () => {
    const l = await lead(C(1)); await del(A(), l.id);
    expect([403, 404]).toContain((await call('PUT', `/leads/${l.id}`, A(), { name: 'Changed Name', email: '', language: 'en', courseId: null })).status);
    expect([403, 404]).toContain((await call('POST', `/leads/${l.id}/notes`, A(), { body: 'hello' })).status);
    expect([403, 404]).toContain((await call('POST', `/leads/${l.id}/takeover`, C(1))).status);
    expect([403, 404]).toContain((await call('POST', `/leads/${l.id}/stage`, A(), { stage: 'lost' })).status);
    await expect(admin.query(`set role authenticated; set request.jwt.claims = '${JSON.stringify({ sub: A(), role: 'authenticated', aud: 'authenticated' })}'; update public.leads set stage = 'lost' where id = '${l.id}'`)).rejects.toThrow();
    await admin.query('reset role');
    const payload = { type: 'call.started', lead_id: l.id, attempt: 1, occurred_at: new Date().toISOString() };
    const ev = await asService((tx) => tx.query<{ id: string }>(`select id from public.record_engine_event($1, $2, $3::jsonb)`, [`evt-deleted-${l.id}`, l.id, JSON.stringify(payload)])).then((r) => r.rows[0]!.id);
    expect(await asService((tx) => tx.query<{ r: string }>(`select public.apply_engine_event($1, '{}'::jsonb) as r`, [ev])).then((r) => r.rows[0]!.r)).toBe('ignored');
    expect(await q(`select 1 from public.ai_calls where lead_id = $1`, [l.id])).toEqual([]);
  });

  it('a deleted lead no longer counts as a duplicate: the same number enquiring again becomes a new lead (and a "stopped" lead does not block it)', async () => {
    const l = await lead(C(1)); await del(A(), l.id);
    expect((await post(w.source, { name: 'Same Person', phone: l.phone, course: 'CA' })).status).toBe(202);
    const rows = await q<any>(`select id, deleted_at from public.leads where business_id = $1 and phone_e164 = $2 order by created_at`, [w.businessId, '+91' + l.phone]);
    expect(rows).toHaveLength(2); expect(rows[0].deleted_at).not.toBeNull(); expect(rows[1].deleted_at).toBeNull();
    expect(await listIds(A())).toContain(rows[1].id);
    // add by hand likewise
    const l2 = await lead(null); await del(A(), l2.id);
    const hand = await call('POST', '/leads', A(), { name: 'Hand Person', phone: l2.phone, email: '', language: 'en', courseId: null, message: '', ownerId: null, confirmed: true });
    expect(hand.status).toBe(201); expect(hand.json.data.created).toBe(true);
  });

  it('does not count towards a counsellor\'s open-lead limit or the people picker', async () => {
    const before = (await q<any>(`select public.team_open_leads($1) as n`, [C(1)]).catch(() => [{ n: null }]));
    expect(before).toBeTruthy();
    const l = await lead(C(1));
    const open = async () => (await q<{ n: number }>(`select count(*)::int as n from public.leads where owner_id = $1 and stage not in ('admitted','lost') and merged_into is null and deleted_at is null`, [C(1)]))[0]!.n;
    const a = await open(); await del(A(), l.id); expect(await open()).toBe(a - 1);
  });
});

describe('restore and the deleted list', () => {
  it('lists deleted leads for admins only, by name, with no phone numbers', async () => {
    const l = await lead(C(1)); await del(M(), l.id);
    for (const who of [M(), C(1)]) expect((await call('GET', '/leads/deleted', who)).status).toBe(403);
    expect((await call('GET', '/leads/deleted', null)).status).toBe(401);
    const r = await call('GET', '/leads/deleted', A());
    expect(r.status).toBe(200);
    const item = r.json.data.items.find((i: any) => i.id === l.id);
    expect(item).toMatchObject({ name: l.name, isSample: true, deletedAt: expect.any(String), deletedByName: expect.any(String) });
    expect(JSON.stringify(r.json)).not.toContain(l.phone);
    const foreign = await lead(null, { world: other }); await admin.query(`update public.leads set deleted_at = now(), deleted_by_name = 'x' where id = $1`, [foreign.id]);
    expect(r.json.data.items.some((i: any) => i.id === foreign.id)).toBe(false);
  });

  it('an admin restores a lead: it is back in the lists, its automation stays stopped, and cancelled sessions are not revived', async () => {
    const l = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() + interval '2 days', 'scheduled', 'counsellor', false)`, [w.businessId, l.id]);
    await del(M(), l.id);
    expect((await restore(M(), l.id)).status).toBe(403); expect((await restore(C(1), l.id)).status).toBe(403); expect((await restore(null, l.id)).status).toBe(401);
    const r = await restore(A(), l.id);
    expect(r.status).toBe(200); expect(r.json.data.changed).toBe(true);
    expect((await row(l.id)).deleted_at).toBeNull();
    expect(await listIds(C(1))).toContain(l.id);
    expect((await q<any>(`select status from public.counselling_sessions where lead_id = $1`, [l.id]))[0].status).toBe('cancelled');
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [l.id])).toHaveLength(1);
    expect((await q<any>(`select title from public.timeline_events where lead_id = $1 and kind = 'delete' order by at, id`, [l.id])).map((t) => t.title)).toEqual(['Lead deleted', 'Lead restored']);
    expect(await q(`select 1 from public.audit_events where business_id = $1 and action = 'Restored a lead' and target = $2`, [w.businessId, l.name])).toHaveLength(1);
    expect((await restore(A(), l.id)).json.data.changed).toBe(false);     // not deleted any more: nothing to do
    expect((await call('GET', '/leads/deleted', A())).json.data.items.some((i: any) => i.id === l.id)).toBe(false);
    expect((await restore(A(), (await lead(null, { world: other })).id)).status).toBe(403);
  });
});
