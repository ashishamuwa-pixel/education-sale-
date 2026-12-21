import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asCaller, closePool } from '../src/db';
import { admin, app, makeWorld, post, q, token, type World } from './support/helpers';

let w: World, other: World; let n = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function call(method: string, path: string, who: string | null, body?: unknown) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }; if (who) h.Authorization = `Bearer ${await token(who)}`;
  const r = await app.request('/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
}
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = (i: number) => w.people[`c${i}`]!.id;
/** A new lead in world `world`, owned by `owner` (or nobody). History written by setting the owner here is cleared so each test starts clean. */
async function lead(owner: string | null, world: World = w, name?: string) {
  const nm = name ?? `Lead ${++n} Person`; const phone = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`.replace(/^9([0-5])/, '98');
  await post(world.source, { name: nm, phone, course: 'CA', email: 'orig@example.test', language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2 where id = $1`, [id, owner]);
  await admin.query(`delete from public.timeline_events where lead_id = $1 and kind = 'assignment'`, [id]);
  await admin.query(`delete from public.notifications where lead_id = $1`, [id]);
  return { id, name: nm };
}
const row = async (id: string) => (await q(`select owner_id, taken_over_by, next_step, customer_name, email, language, course_id, phone_e164 from public.leads where id = $1`, [id]))[0];
const tl = (id: string, kind: string) => q<{ title: string; actor_name: string }>(`select title, actor_name from public.timeline_events where lead_id = $1 and kind = $2 order by at, id`, [id, kind]);
const notes = (user: string, kind = 'lead_assigned') => q<{ title: string; body: string; lead_id: string | null }>(`select title, body, lead_id from public.notifications where user_id = $1 and kind = $2 order by created_at`, [user, kind]);
const handoffs = async (id: string) => (await q(`select count(*)::int as n from public.engine_handoffs where lead_id = $1`, [id]))[0].n;

beforeAll(async () => { w = await makeWorld({ counsellors: 3 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('assigning one lead', () => {
  it('lets a manager or admin give a lead to someone: history, audit line, notification, and the new owner sees the whole number', async () => {
    for (const who of [A(), M()]) {
      const l = await lead(C(1));
      const before = (await call('GET', `/leads/${l.id}`, C(2)));
      expect(before.status).toBe(404);   // not theirs yet
      const r = await call('POST', `/leads/${l.id}/owner`, who, { ownerId: C(2) });
      expect(r.status).toBe(200); expect(r.json.data.changed).toBe(true);
      expect((await row(l.id)).owner_id).toBe(C(2));
      expect(await tl(l.id, 'assignment')).toEqual([{ title: 'Assigned to Sample c2', actor_name: who === A() ? 'Sample admin' : 'Sample manager' }]);
      expect((await q(`select target from public.audit_events where business_id = $1 and action = 'Assigned a lead' and target like $2`, [w.businessId, `${l.name} to%`]))).toEqual([{ target: `${l.name} to Sample c2` }]);
      expect(await notes(C(2))).toEqual(expect.arrayContaining([expect.objectContaining({ title: `Lead assigned to you: ${l.name}`, lead_id: l.id })]));
      const mine = await call('GET', `/leads/${l.id}`, C(2)); expect(mine.status).toBe(200); expect(mine.json.data.lead.phoneMasked).toBe(false);
      expect((await call('GET', `/leads/${l.id}`, C(1))).status).toBe(404);   // the old owner no longer sees it
    }
  });
  it('does nothing, and writes nothing, when the owner is already that person', async () => {
    const l = await lead(C(1));
    const r = await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: C(1) });
    expect(r.json.data.changed).toBe(false); expect(await tl(l.id, 'assignment')).toEqual([]); expect(await notes(C(1))).not.toEqual(expect.arrayContaining([expect.objectContaining({ lead_id: l.id })]));
  });
  it('can give a lead to a manager or an admin too, and tells nobody when you give it to yourself', async () => {
    const l = await lead(null);
    expect((await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: M() })).json.data.changed).toBe(true);
    expect((await notes(M())).some((x) => x.lead_id === l.id)).toBe(true);
    const l2 = await lead(null);
    expect((await call('POST', `/leads/${l2.id}/owner`, A(), { ownerId: A() })).json.data.changed).toBe(true);
    expect((await notes(A())).some((x) => x.lead_id === l2.id)).toBe(false);
  });
  it('puts a lead back in the unassigned pool, where counsellors can see it', async () => {
    const l = await lead(C(1));
    expect((await call('POST', `/leads/${l.id}/owner`, M(), { ownerId: null })).json.data.changed).toBe(true);
    expect((await row(l.id)).owner_id).toBeNull();
    expect(await tl(l.id, 'assignment')).toEqual([{ title: 'Moved to the unassigned pool', actor_name: 'Sample manager' }]);
    expect((await call('GET', `/leads/${l.id}`, C(2))).status).toBe(200);
  });
  it('refuses a switched-off person, someone from another business, a stranger and a bad id, and changes nothing', async () => {
    const l = await lead(C(1));
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(3)]);
    for (const o of [C(3), other.people.c1!.id, randomUUID()]) { const r = await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: o }); expect(r.status, o).toBe(422); }
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(3)]);
    expect((await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: 'nope' })).status).toBe(422);
    expect((await call('POST', `/leads/not-an-id/owner`, A(), { ownerId: C(2) })).status).toBe(404);
    expect((await call('POST', `/leads/${l.id}/owner`, A(), {})).status).toBe(422);
    expect((await row(l.id)).owner_id).toBe(C(1)); expect(await tl(l.id, 'assignment')).toEqual([]);
  });
  it('never reaches a lead in another business', async () => {
    const o = await lead(other.people.c1!.id, other);
    const r = await call('POST', `/leads/${o.id}/owner`, A(), { ownerId: C(1) });
    expect(r.status).toBe(403); expect((await row(o.id)).owner_id).toBe(other.people.c1!.id);
  });
});

describe('counsellors', () => {
  it('can take an unassigned lead for themselves (no notification), and nothing else', async () => {
    const l = await lead(null);
    expect((await call('POST', `/leads/${l.id}/owner`, C(1), { ownerId: C(1) })).json.data.changed).toBe(true);
    expect((await row(l.id)).owner_id).toBe(C(1)); expect((await notes(C(1))).some((x) => x.lead_id === l.id)).toBe(false);
    expect((await call('POST', `/leads/${l.id}/owner`, C(1), { ownerId: C(1) })).json.data.changed).toBe(false);   // already theirs
    const free = await lead(null);
    expect((await call('POST', `/leads/${free.id}/owner`, C(1), { ownerId: C(2) })).status).toBe(403);   // not to someone else
    expect((await call('POST', `/leads/${l.id}/owner`, C(1), { ownerId: null })).status).toBe(403);       // not back to the pool
    expect((await row(free.id)).owner_id).toBeNull(); expect((await row(l.id)).owner_id).toBe(C(1));
  });
  it('cannot take a lead somebody else owns, cannot see it, and cannot assign in bulk or list people', async () => {
    const l = await lead(C(2));
    expect((await call('POST', `/leads/${l.id}/owner`, C(1), { ownerId: C(1) })).status).toBe(403);
    expect((await row(l.id)).owner_id).toBe(C(2));
    expect((await call('POST', '/leads/assign', C(1), { leadIds: [l.id], ownerId: C(1) })).status).toBe(403);
    expect((await call('GET', '/leads/assignees', C(1))).status).toBe(403);
    expect((await call('GET', '/leads/assignees', null)).status).toBe(401);
  });
  it('cannot write the owner straight into the table', async () => {
    const l = await lead(C(1));
    await expect(asCaller({ sub: A(), role: 'authenticated', aud: 'authenticated' }, (tx) => tx.query(`update public.leads set owner_id = $2 where id = $1`, [l.id, C(2)]))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('a chat a person has taken over', () => {
  it('passes with the lead, keeps automation stopped, and cannot go to the pool', async () => {
    const l = await lead(C(1));
    expect((await call('POST', `/leads/${l.id}/takeover`, C(1))).status).toBe(200);
    const hand = await handoffs(l.id);
    expect((await row(l.id)).taken_over_by).toBe(C(1));
    const pool = await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: null });
    expect(pool.status).toBe(422); expect(pool.json.error.message).toContain('taken over');
    expect((await row(l.id)).owner_id).toBe(C(1));
    expect((await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: C(2) })).json.data.changed).toBe(true);
    expect(await row(l.id)).toMatchObject({ owner_id: C(2), taken_over_by: C(2), next_step: 'With Sample c2' });
    expect(await handoffs(l.id)).toBe(hand);   // the engine is not told again
  });
});

describe('assigning many leads', () => {
  it('moves up to 100 at once with one audit line and one notification, and counts what it could not move', async () => {
    const ls: { id: string; name: string }[] = []; for (let i = 0; i < 5; i++) ls.push(await lead(C(1)));
    const same = await lead(C(3)); const gone = await lead(other.people.c1!.id, other);
    const taken = await lead(C(1)); await call('POST', `/leads/${taken.id}/takeover`, C(1));
    const r = await call('POST', '/leads/assign', M(), { leadIds: [...ls.map((x) => x.id), ls[0]!.id, same.id, gone.id, randomUUID()], ownerId: C(3) });
    expect(r.status).toBe(200); expect(r.json.data).toEqual({ changed: 5, unchanged: 1, blocked: 2 });
    for (const x of ls) expect((await row(x.id)).owner_id).toBe(C(3));
    expect((await row(gone.id)).owner_id).toBe(other.people.c1!.id);
    expect((await q(`select target from public.audit_events where business_id = $1 and action = 'Assigned leads'`, [w.businessId])).at(-1)).toEqual({ target: '5 leads to Sample c3' });
    const bulkNotes = (await notes(C(3))).filter((x) => x.lead_id === null); expect(bulkNotes).toHaveLength(1); expect(bulkNotes[0]).toMatchObject({ title: '5 leads assigned to you', body: 'Assigned by Sample manager' });
    expect((await notes(C(3))).filter((x) => ls.some((l) => l.id === x.lead_id))).toEqual([]);   // no per-lead notifications from a bulk move
    for (const x of ls) expect((await tl(x.id, 'assignment')).map((t) => t.title)).toEqual(['Assigned to Sample c3']);
    const toPool = await call('POST', '/leads/assign', A(), { leadIds: [taken.id, ls[1]!.id], ownerId: null });   // the taken-over chat cannot go to the pool; the other can
    expect(toPool.json.data).toEqual({ changed: 1, unchanged: 0, blocked: 1 });
    expect((await row(taken.id)).owner_id).toBe(C(1)); expect((await row(ls[1]!.id)).owner_id).toBeNull();
  });
  it('refuses nothing picked, too many, a bad person and a bad id', async () => {
    const l = await lead(C(1));
    expect((await call('POST', '/leads/assign', A(), { leadIds: [], ownerId: C(2) })).status).toBe(422);
    expect((await call('POST', '/leads/assign', A(), { leadIds: Array.from({ length: 101 }, () => randomUUID()), ownerId: C(2) })).status).toBe(422);
    expect((await call('POST', '/leads/assign', A(), { leadIds: ['x'], ownerId: C(2) })).status).toBe(422);
    expect((await call('POST', '/leads/assign', A(), { leadIds: [l.id], ownerId: other.people.c1!.id })).status).toBe(422);
    expect((await row(l.id)).owner_id).toBe(C(1));
  });
});

describe('who can be chosen', () => {
  it('lists active people alphabetically with only a yes or no for "already at the open-lead limit"', async () => {
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(3)]);
    for (let i = 0; i < 5; i++) await lead(C(1));
    for (let i = 0; i < 5; i++) await lead(C(2));
    await admin.query(`update public.businesses set max_open_leads = 5 where id = $1`, [w.businessId]);
    await admin.query(`update public.leads set stage = 'admitted' where business_id = $1 and owner_id = $2`, [w.businessId, C(2)]);   // closed leads do not count
    const r = await call('GET', '/leads/assignees', M()); expect(r.status).toBe(200);
    const people = r.json.data.people; const names = people.map((p: any) => p.name);
    expect(names).not.toContain('Sample c3'); expect(names).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())));
    expect(people.every((p: any) => Object.keys(p).sort().join() === 'atLimit,id,isSample,name,role')).toBe(true);
    expect(people.find((p: any) => p.id === C(1)).atLimit).toBe(true);    // c1 holds open leads
    expect(people.find((p: any) => p.id === C(2)).atLimit).toBe(false);   // c2's are all closed
    expect(people.some((p: any) => p.id === other.people.c1!.id)).toBe(false);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(3)]);
    await admin.query(`update public.businesses set max_open_leads = 50 where id = $1`, [w.businessId]);
  });
});

describe('editing a lead', () => {
  const full = (over: object = {}) => ({ name: 'Edited Name', email: 'new@example.test', language: 'hi', courseId: null, ...over });
  it('changes name, email, language and course, and says what changed in the history without the email address', async () => {
    const l = await lead(C(1));
    const r = await call('PUT', `/leads/${l.id}`, A(), full({ courseId: w.courses.CLAT }));
    expect(r.status).toBe(200); expect(r.json.data.changed).toBe(true);
    expect(await row(l.id)).toMatchObject({ customer_name: 'Edited Name', email: 'new@example.test', language: 'hi', course_id: w.courses.CLAT });
    const t = await tl(l.id, 'edit'); expect(t).toHaveLength(1);
    expect(t[0]!.title).toBe(`Name changed from ${l.name} to Edited Name. Email updated. Language changed to Hindi. Course changed from CA to CLAT and AILET`);
    expect(t[0]!.actor_name).toBe('Sample admin'); expect(JSON.stringify(t)).not.toContain('example.test');
  });
  it('clears an email and a language, and a course, when they are left empty', async () => {
    const l = await lead(C(1));
    expect((await call('PUT', `/leads/${l.id}`, M(), { name: l.name, email: '  ', language: null, courseId: null })).json.data.changed).toBe(true);
    expect(await row(l.id)).toMatchObject({ email: null, language: null, course_id: null });
    expect((await tl(l.id, 'edit'))[0]!.title).toBe('Email updated. Language cleared. Course changed from CA to none');
  });
  it('does nothing, and writes nothing, when nothing changed', async () => {
    const l = await lead(C(1)); const cur = await row(l.id);
    const r = await call('PUT', `/leads/${l.id}`, A(), { name: ` ${l.name} `, email: cur.email, language: cur.language, courseId: cur.course_id });
    expect(r.json.data.changed).toBe(false); expect(await tl(l.id, 'edit')).toEqual([]);
  });
  it('lets a counsellor edit their own leads only', async () => {
    const mine = await lead(C(1)); const theirs = await lead(C(2)); const free = await lead(null);
    expect((await call('PUT', `/leads/${mine.id}`, C(1), full())).status).toBe(200);
    expect((await call('PUT', `/leads/${theirs.id}`, C(1), full())).status).toBe(403);   // cannot even see it
    const f = await call('PUT', `/leads/${free.id}`, C(1), full()); expect(f.status).toBe(403); expect(f.json.error.message).toContain('your own');   // visible, not theirs
    expect((await row(theirs.id)).customer_name).toBe(theirs.name); expect((await row(free.id)).customer_name).toBe(free.name);
  });
  it('refuses a bad name, email, language and course in words, and changes nothing', async () => {
    const l = await lead(C(1)); const before = await row(l.id);
    await admin.query(`update public.courses set active = false where id = $1`, [w.courses.ACCA]);
    const cases: [object, string][] = [[{ name: 'A' }, 'name'], [{ name: 'x'.repeat(81) }, 'name'], [{ email: 'nope' }, 'email'], [{ email: 'a'.repeat(201) }, 'email'], [{ language: 'fr' }, 'language'],
      [{ courseId: 'nope' }, 'courseId'], [{ courseId: other.courses.CA }, 'courseId'], [{ courseId: w.courses.ACCA }, 'courseId'], [{ courseId: randomUUID() }, 'courseId']];
    for (const [over, field] of cases) { const r = await call('PUT', `/leads/${l.id}`, A(), full(over)); expect(r.status, JSON.stringify(over)).toBe(422); if (r.json.error.field) expect(r.json.error.field).toBe(field); }
    expect((await call('PUT', `/leads/${l.id}`, A(), {})).status).toBe(422);
    expect(await row(l.id)).toEqual(before);
    await admin.query(`update public.courses set active = true where id = $1`, [w.courses.ACCA]);
  });
  it('lets a lead keep a course that has since been switched off while its other details change', async () => {
    const l = await lead(C(1)); await admin.query(`update public.courses set active = false where id = $1`, [w.courses.CA]);
    const cur = await row(l.id);
    expect((await call('PUT', `/leads/${l.id}`, A(), { name: 'Still Fine', email: cur.email, language: cur.language, courseId: cur.course_id })).json.data.changed).toBe(true);
    await admin.query(`update public.courses set active = true where id = $1`, [w.courses.CA]);
  });
  it('can never change the phone number, and never reaches another business or the table directly', async () => {
    const l = await lead(C(1)); const phone = (await row(l.id)).phone_e164;
    expect((await call('PUT', `/leads/${l.id}`, A(), { ...full(), phone: '+919999999999', phone_e164: '+919999999999' })).status).toBe(200);
    expect((await row(l.id)).phone_e164).toBe(phone);
    const o = await lead(other.people.c1!.id, other); expect((await call('PUT', `/leads/${o.id}`, A(), full())).status).toBe(403);
    await expect(asCaller({ sub: A(), role: 'authenticated', aud: 'authenticated' }, (tx) => tx.query(`update public.leads set customer_name = 'Direct' where id = $1`, [l.id]))).rejects.toMatchObject({ code: '42501' });
    expect((await call('PUT', `/leads/not-an-id`, A(), full())).status).toBe(404);
  });
});

describe('the database enforces its own rules, whatever the API checks first', () => {
  const as = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });
  const fn = (who: string, sqlText: string, params: unknown[]) => asCaller(as(who), (tx) => tx.query(sqlText, params));
  it('refuses an empty or oversized bulk list itself', async () => {
    await expect(fn(A(), `select public.assign_leads($1::uuid[], $2)`, [[], C(1)])).rejects.toMatchObject({ code: '22023' });
    await expect(fn(A(), `select public.assign_leads($1::uuid[], $2)`, [Array.from({ length: 101 }, () => randomUUID()), C(1)])).rejects.toMatchObject({ code: '22023' });
    await expect(fn(C(1), `select public.assign_leads($1::uuid[], $2)`, [[randomUUID()], C(1)])).rejects.toMatchObject({ code: '42501' });
  });
  it('checks name, email, language and course itself', async () => {
    const l = await lead(C(1)); const ok: (string | null)[] = [l.name, 'a@example.test', 'en', null];
    const bad = (i: number, v: string | null) => { const a = [...ok]; a[i] = v; return fn(A(), `select public.update_lead_details($1, $2, $3, $4, $5)`, [l.id, ...a]); };
    await expect(bad(0, 'A')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(0, 'x'.repeat(81))).rejects.toMatchObject({ code: '22023' });
    await expect(bad(1, 'not an email')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(1, 'a'.repeat(195) + '@example.test')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(2, 'fr')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(3, other.courses.CA!)).rejects.toMatchObject({ code: '22023' });
    expect((await row(l.id)).customer_name).toBe(l.name);
  });
  it('is closed to people who are not signed in', async () => {
    const l = await lead(C(1));
    const calls: [string, unknown[]][] = [['assign_lead_owner', [l.id, C(2)]], ['assign_leads', [[l.id], C(2)]], ['update_lead_details', [l.id, 'Hacker', null, null, null]], ['assignable_people', []]];
    for (const [f, args] of calls) {
      const marks = args.map((_, i) => `$${i + 1}`).join(', ');
      const c = await admin.connect();
      try { await c.query('begin'); await c.query('set local role anon'); await expect(c.query(`select public.${f}(${marks})`, args)).rejects.toThrow(/permission denied/); }
      finally { await c.query('rollback'); c.release(); }
    }
  });
});
