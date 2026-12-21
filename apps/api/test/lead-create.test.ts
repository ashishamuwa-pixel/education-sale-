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

const ph = () => '98' + String(Math.floor(Math.random() * 1e8)).padStart(8, '0');
const base = (over: object = {}) => ({ name: 'Walk In Person', phone: ph(), email: 'walk@example.test', language: 'hi', courseId: null as string | null, message: 'Came to the centre asking about fees', ownerId: null as string | null, confirmed: true, ...over });
const create = (who: string, over: object = {}) => call('POST', '/leads', who, base(over));
const byPhone = (phone: string) => q<any>(`select * from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, phone]);
const as = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });
const counts = async () => (await q<{ n: number }>(`select count(*)::int as n from public.leads where business_id = $1`, [w.businessId]))[0]!.n;

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('adding a lead by hand', () => {
  it('lets a manager, an admin and a counsellor add one; it is a manual lead with a cleaned phone and a clear history', async () => {
    for (const [who, name] of [[A(), 'Sample admin'], [M(), 'Sample manager'], [C(1), 'Sample c1']] as const) {
      const p = ph(); const r = await create(who, { phone: `0${p.slice(0, 5)} ${p.slice(5)}`, name: `By ${name}` });
      expect(r.status, name).toBe(201); expect(r.json.data.created).toBe(true);
      const [l] = await byPhone('+91' + p); expect(l).toBeTruthy();
      expect(l).toMatchObject({ source: 'manual', source_id: null, customer_name: `By ${name}`, email: 'walk@example.test', language: 'hi', stage: 'new_lead' });
      expect(l.enquiry).toEqual({ message: 'Came to the centre asking about fees' });
      const t = await q<any>(`select kind, title, actor_name from public.timeline_events where lead_id = $1 order by at, id`, [l.id]);
      expect(t).toEqual([{ kind: 'created', title: 'Added by hand. The person confirmed they asked to be contacted', actor_name: name }]);
    }
  });
  it('writes an audit line with the name only, and queues the same automatic hand-off as any lead', async () => {
    const p = ph(); const r = await create(A(), { phone: p, name: 'Audit Check', email: 'audit.secret@example.test' });
    const id = r.json.data.id;
    const au = await q<any>(`select action, target from public.audit_events where business_id = $1 and action = 'Created lead' and target = 'Audit Check'`, [w.businessId]); expect(au).toHaveLength(1);
    expect(JSON.stringify(await q(`select * from public.audit_events where business_id = $1`, [w.businessId]))).not.toMatch(/audit\.secret|98\d{8}/);
    expect(await q(`select reason, control, status from public.engine_handoffs where lead_id = $1`, [id])).toEqual([{ reason: 'created', control: 'automation', status: 'pending' }]);
  });
  it('cleans the phone the same way capture does', async () => {
    const r1 = await create(A(), { phone: '+44 20 7946 0958' }); expect(r1.status).toBe(201);
    expect((await q<any>(`select phone_e164 from public.leads where id = $1`, [r1.json.data.id]))[0].phone_e164).toBe('+442079460958');
    const p = ph(); expect((await create(A(), { phone: `+91-${p.slice(0, 5)}-${p.slice(5)}` })).status).toBe(201); expect(await byPhone('+91' + p)).toHaveLength(1);
  });
  it('trims the question and keeps the optional fields optional', async () => {
    const r = await call('POST', '/leads', A(), { name: 'Only Basics', phone: ph(), confirmed: true });
    expect(r.status).toBe(201);
    expect((await q<any>(`select email, language, course_id, enquiry from public.leads where id = $1`, [r.json.data.id]))[0]).toEqual({ email: null, language: null, course_id: null, enquiry: {} });
    const r2 = await create(A(), { message: '  \n  hello  \n ' }); expect((await q<any>(`select enquiry from public.leads where id = $1`, [r2.json.data.id]))[0].enquiry).toEqual({ message: 'hello' });
    const r3 = await create(A(), { message: '   ' }); expect((await q<any>(`select enquiry from public.leads where id = $1`, [r3.json.data.id]))[0].enquiry).toEqual({});
  });
  it('lets a course be chosen, and refuses another business\'s course or a switched-off one', async () => {
    expect((await create(A(), { courseId: w.courses.CLAT })).status).toBe(201);
    await admin.query(`update public.courses set active = false where id = $1`, [w.courses.ACCA]);
    const before = await counts();
    for (const courseId of [other.courses.CA, w.courses.ACCA, randomUUID()]) expect((await create(A(), { courseId })).status, String(courseId)).toBe(422);
    await admin.query(`update public.courses set active = true where id = $1`, [w.courses.ACCA]);
    expect(await counts()).toBe(before);
  });
});

describe('who owns it', () => {
  it('gives a counsellor their own lead, and refuses them picking someone else', async () => {
    const r = await create(C(1), { ownerId: C(1) }); expect(r.status).toBe(201);
    expect((await q<any>(`select owner_id from public.leads where id = $1`, [r.json.data.id]))[0].owner_id).toBe(C(1));
    const r0 = await create(C(1)); expect((await q<any>(`select owner_id from public.leads where id = $1`, [r0.json.data.id]))[0].owner_id).toBe(C(1));
    const before = await counts(); expect((await create(C(1), { ownerId: C(2) })).status).toBe(403); expect(await counts()).toBe(before);
    expect((await call('GET', `/leads/${r.json.data.id}`, C(1))).json.data.lead.phoneMasked).toBe(false);
  });
  it('lets a manager or admin leave it to the normal rotation (counsellors only) or choose a person, who is told', async () => {
    const r = await create(A()); const o = (await q<any>(`select owner_id from public.leads where id = $1`, [r.json.data.id]))[0].owner_id;
    expect([C(1), C(2)]).toContain(o);
    const r2 = await create(A(), { ownerId: M() }); expect((await q<any>(`select owner_id from public.leads where id = $1`, [r2.json.data.id]))[0].owner_id).toBe(M());
    expect((await q<any>(`select title, body from public.notifications where user_id = $1 and lead_id = $2 and kind = 'lead_assigned'`, [M(), r2.json.data.id]))).toEqual([{ title: 'Lead assigned to you: Walk In Person', body: 'Added by Sample admin' }]);
    const r3 = await create(A(), { ownerId: A() }); expect((await q(`select 1 from public.notifications where lead_id = $1`, [r3.json.data.id]))).toEqual([]);
    expect((await call('GET', `/leads/${r2.json.data.id}`, M())).json.data.lead.phoneMasked).toBe(false);
  });
  it('refuses a switched-off person, another business\'s person and a stranger, and creates nothing', async () => {
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(2)]);
    const before = await counts();
    for (const ownerId of [C(2), other.people.c1!.id, randomUUID()]) expect((await create(A(), { ownerId })).status, ownerId).toBe(422);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(2)]);
    expect(await counts()).toBe(before);
  });
  it('leaves it unassigned, and says so, when nobody can take it', async () => {
    await admin.query(`update public.profiles set status = 'suspended' where business_id = $1 and role = 'counsellor'`, [w.businessId]);
    try {
      const r = await create(A()); expect(r.status).toBe(201);
      expect((await q<any>(`select owner_id from public.leads where id = $1`, [r.json.data.id]))[0].owner_id).toBeNull();
      expect((await q<any>(`select title from public.timeline_events where lead_id = $1 and kind = 'assignment'`, [r.json.data.id]))).toEqual([{ title: 'Left unassigned' }]);
    } finally { await admin.query(`update public.profiles set status = 'active' where business_id = $1 and role = 'counsellor'`, [w.businessId]); }
  });
});

describe('what is refused, in words', () => {
  it('needs the consent tick, a proper name, a real phone, a proper email, a known language and a short question', async () => {
    const before = await counts();
    const cases: [object, RegExp][] = [
      [{ confirmed: false }, /asked to be contacted/], [{ confirmed: undefined }, /asked to be contacted/], [{ confirmed: 'yes' }, /asked to be contacted/],
      [{ name: 'A' }, /name/i], [{ name: 'x'.repeat(81) }, /name/i], [{ name: '   ' }, /name/i],
      [{ phone: '12345' }, /phone/i], [{ phone: '' }, /phone/i], [{ phone: '+91 12345 67890' }, /phone/i], [{ phone: 'call me' }, /phone/i], [{ phone: 'x'.repeat(41) }, /phone/i],
      [{ email: 'nope' }, /email/i], [{ email: 'a'.repeat(201) }, /email/i], [{ language: 'fr' }, /English|language/i], [{ message: 'x'.repeat(1101) }, /1000/], [{ courseId: 'nope' }, /course/i],
    ];
    for (const [over, re] of cases) { const r = await create(A(), over); expect(r.status, JSON.stringify(over)).toBe(422); expect(r.json.error.message, JSON.stringify(over)).toMatch(re); }
    expect((await call('POST', '/leads', A(), {})).status).toBe(422);
    expect(await counts()).toBe(before);
  });
  it('is checked by the database too, whatever the API checks first', async () => {
    const fn = (args: unknown[]) => asCaller(as(A()), (tx) => tx.query(`select public.add_lead_by_hand($1, $2, $3, $4, $5, $6, $7, $8)`, args));
    const ok: unknown[] = ['Db Check', ph(), null, null, null, null, null, true];
    const bad = (i: number, v: unknown) => { const a = [...ok]; a[i] = v; return fn(a); };
    await expect(bad(7, false)).rejects.toMatchObject({ code: '22023' }); await expect(bad(7, null)).rejects.toMatchObject({ code: '22023' });
    await expect(bad(0, 'A')).rejects.toMatchObject({ code: '22023' }); await expect(bad(1, '123')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(2, 'not an email')).rejects.toMatchObject({ code: '22023' }); await expect(bad(2, 'a'.repeat(195) + '@example.test')).rejects.toMatchObject({ code: '22023' });
    await expect(bad(3, 'fr')).rejects.toMatchObject({ code: '22023' }); await expect(bad(4, other.courses.CA)).rejects.toMatchObject({ code: '22023' });
    await expect(bad(5, 'x'.repeat(1001))).rejects.toMatchObject({ code: '22023' });
    await expect(asCaller(as(C(1)), (tx) => tx.query(`select public.add_lead_by_hand($1, $2, null, null, null, null, $3, true)`, ['Db Owner', ph(), C(2)]))).rejects.toMatchObject({ code: '42501' });
  });
});

describe('duplicates', () => {
  it('refuses the same phone and course, tells a person who can see it which lead, and changes nothing', async () => {
    const p = ph(); const first = await create(A(), { phone: p, courseId: w.courses.CA, ownerId: C(1) }); const id = first.json.data.id;
    const snap = JSON.stringify(await q(`select * from public.leads where id = $1`, [id])); const tlBefore = await q(`select count(*)::int as n from public.timeline_events where lead_id = $1`, [id]);
    const r = await create(M(), { phone: p, courseId: w.courses.CA }); expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ created: false, duplicate: { visible: true, leadId: id } });
    expect(await byPhone('+91' + p)).toHaveLength(1); expect(JSON.stringify(await q(`select * from public.leads where id = $1`, [id]))).toBe(snap);
    expect(await q(`select count(*)::int as n from public.timeline_events where lead_id = $1`, [id])).toEqual(tlBefore);
    // the owning counsellor sees it; another counsellor is not told which lead it is
    expect((await create(C(1), { phone: p, courseId: w.courses.CA })).json.data).toEqual({ created: false, duplicate: { visible: true, leadId: id } });
    expect((await create(C(2), { phone: p, courseId: w.courses.CA })).json.data).toEqual({ created: false, duplicate: { visible: false, leadId: null } });
  });
  it('treats another course as a new lead, and "no course" as a duplicate of any earlier lead with that phone', async () => {
    const p = ph(); await create(A(), { phone: p, courseId: w.courses.CA });
    expect((await create(A(), { phone: p, courseId: w.courses.CLAT })).json.data.created).toBe(true);
    expect((await create(A(), { phone: p })).json.data.created).toBe(false);
    expect(await byPhone('+91' + p)).toHaveLength(2);
  });
  it('sees leads that arrived through capture, and another business\'s numbers do not count', async () => {
    const p = ph(); await post(w.source, { name: 'Captured One', phone: p, course: 'CA' });
    expect((await create(A(), { phone: p })).json.data.created).toBe(false);
    const q2 = ph(); await post(other.source, { name: 'Elsewhere', phone: q2 }); expect((await create(A(), { phone: q2 })).json.data.created).toBe(true);
  });
  it('lets only one of two simultaneous adds of the same number through', async () => {
    const p = ph(); const rs = await Promise.all([create(A(), { phone: p }), create(M(), { phone: p }), create(C(1), { phone: p })]);
    expect(rs.filter((r) => r.json.data.created)).toHaveLength(1); expect(await byPhone('+91' + p)).toHaveLength(1);
  });
});

describe('the phone lock', () => {
  it('waits for anyone already working on the same number, then sees what they saved', async () => {
    const p = ph(); const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select pg_advisory_xact_lock(hashtext($1::text || $2))`, [w.businessId, '+91' + p]);
      await c.query(`insert into public.leads (business_id, customer_name, phone_e164, source) values ($1, 'Held Open', $2, 'manual')`, [w.businessId, '+91' + p]);
      let done = false; const pending = create(A(), { phone: p }).then((r) => { done = true; return r; });
      await sleep(400); expect(done).toBe(false);   // still waiting on the lock
      await c.query('commit');
      const r = await pending; expect(r.json.data.created).toBe(false); expect(await byPhone('+91' + p)).toHaveLength(1);
    } finally { c.release(); }
  });
});

describe('limits and doors', () => {
  it('allows 60 leads an hour per person, and the next is refused with a 429 while others are unaffected', async () => {
    await admin.query(`insert into public.audit_events (business_id, actor_id, action, target) select $1, $2, 'Created lead', 'x' from generate_series(1, 60)`, [w.businessId, C(2)]);
    const before = await counts(); const r = await create(C(2)); expect(r.status).toBe(429); expect(await counts()).toBe(before);
    expect((await create(C(1))).status).toBe(201);
    await admin.query(`update public.audit_events set at = now() - interval '2 hours' where actor_id = $1 and action = 'Created lead' and target = 'x'`, [C(2)]);
    expect((await create(C(2))).status).toBe(201);
  });
  it('is closed to signed-out callers, direct inserts, and people who are switched off', async () => {
    expect((await call('POST', '/leads', null, base())).status).toBe(401);
    await expect(asCaller(as(A()), (tx) => tx.query(`insert into public.leads (business_id, customer_name, phone_e164, source) values ($1, 'Direct', '+919800000001', 'manual')`, [w.businessId]))).rejects.toThrow(/permission denied/);
    const c = await admin.connect();
    try { await c.query('begin'); await c.query('set local role anon'); await expect(c.query(`select public.add_lead_by_hand('Anon Try', '9800000002', null, null, null, null, null, true)`)).rejects.toThrow(/permission denied/); }
    finally { await c.query('rollback'); c.release(); }
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(1)]);
    try { expect((await create(C(1))).status).toBe(403); } finally { await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(1)]); }
  });
});
