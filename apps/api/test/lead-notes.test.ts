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

const notesOf = (id: string) => q<{ body: string; author_name: string; is_sample: boolean; author_id: string }>(`select body, author_name, is_sample, author_id from public.lead_notes where lead_id = $1 order by created_at, id`, [id]);
const add = (id: string, who: string, text: unknown) => call('POST', `/leads/${id}/notes`, who, { body: text });
const as = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('who can write a note', () => {
  it('lets a manager or admin write on any lead, and a counsellor on their own', async () => {
    const l = await lead(C(1));
    for (const [who, name] of [[A(), 'Sample admin'], [M(), 'Sample manager'], [C(1), 'Sample c1']] as const) {
      const r = await add(l.id, who, `Note from ${name}`); expect(r.status, name).toBe(200); expect(r.json.data.id).toMatch(/^[0-9a-f-]{36}$/);
    }
    expect((await notesOf(l.id)).map((n) => [n.author_name, n.body])).toEqual([['Sample admin', 'Note from Sample admin'], ['Sample manager', 'Note from Sample manager'], ['Sample c1', 'Note from Sample c1']]);
    expect((await notesOf(l.id)).every((n) => n.author_id !== null)).toBe(true);
  });
  it('refuses a counsellor on someone else\'s lead, on an unowned lead, and on another business, and writes nothing', async () => {
    const theirs = await lead(C(2)); const free = await lead(null); const foreign = await lead(other.people.c1!.id, other);
    expect((await add(theirs.id, C(1), 'x')).status).toBe(403);                       // cannot even see it
    const f = await add(free.id, C(1), 'x'); expect(f.status).toBe(403); expect(f.json.error.message).toContain('your own');   // visible, not theirs
    expect((await add(foreign.id, A(), 'x')).status).toBe(403);
    expect((await add(foreign.id, C(1), 'x')).status).toBe(403);
    for (const l of [theirs, free, foreign]) expect(await notesOf(l.id)).toEqual([]);
    expect((await add('not-an-id', A(), 'x')).status).toBe(404);
    expect((await call('POST', `/leads/${theirs.id}/notes`, null, { body: 'x' })).status).toBe(401);
  });
  it('lets a counsellor write on a lead after taking it from the pool', async () => {
    const free = await lead(null);
    expect((await call('POST', `/leads/${free.id}/owner`, C(1), { ownerId: C(1) })).status).toBe(200);
    expect((await add(free.id, C(1), 'Now mine')).status).toBe(200);
  });
});

describe('what a note holds', () => {
  it('trims, keeps line breaks inside, and turns Windows line breaks into plain ones', async () => {
    const l = await lead(C(1));
    await add(l.id, A(), '  \n\n Line one\r\nLine two\r\n\r\n  Line four \n\n ');
    expect((await notesOf(l.id))[0]!.body).toBe('Line one\nLine two\n\n  Line four');
  });
  it('accepts exactly 1000 characters and refuses 1001, empty, spaces-only and breaks-only', async () => {
    const l = await lead(C(1));
    expect((await add(l.id, A(), 'x'.repeat(1000))).status).toBe(200);
    expect((await add(l.id, A(), 'x'.repeat(1001))).status).toBe(422);
    for (const t of ['', '   ', '\n\n', ' \r\n \t ', null, 5, undefined]) { const r = await add(l.id, A(), t); expect(r.status, JSON.stringify(t)).toBe(422); }
    expect(await notesOf(l.id)).toHaveLength(1);
    expect((await add(l.id, A(), '')).json.error.message).toBe('Write something first');
  });
  it('is checked by the database too: blank, too long, control characters, and the 200-per-lead limit', async () => {
    const l = await lead(C(1));
    const fn = (text: string) => asCaller(as(A()), (tx) => tx.query(`select public.add_lead_note($1, $2)`, [l.id, text]));
    await expect(fn('\n \n')).rejects.toMatchObject({ code: '22023' });
    await expect(fn('x'.repeat(1001))).rejects.toMatchObject({ code: '22023' });
    await expect(fn('bad \u0007 bell')).rejects.toMatchObject({ code: '22023' });
    await admin.query(`insert into public.lead_notes (business_id, lead_id, author_name, body) select $1, $2, 'Bulk', 'n' from generate_series(1, 200)`, [w.businessId, l.id]);
    const r = await add(l.id, A(), 'one too many'); expect(r.status).toBe(422); expect(r.json.error.message).toContain('200 notes');
    expect(await notesOf(l.id)).toHaveLength(200);
  });
});

describe('the table guards itself', () => {
  it('refuses an empty or over-long note even from the service role, and a switched-off person cannot write', async () => {
    const l = await lead(C(1));
    for (const body of ['', 'x'.repeat(1001)]) await expect(admin.query(`insert into public.lead_notes (business_id, lead_id, author_name, body) values ($1, $2, 'x', $3)`, [w.businessId, l.id, body])).rejects.toMatchObject({ code: '23514' });
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(1)]);
    try { expect((await add(l.id, C(1), 'x')).status).toBe(403); expect((await add(l.id, A(), 'x')).status).toBe(200); } finally { await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(1)]); }
    expect((await notesOf(l.id)).map((n) => n.author_name)).toEqual(['Sample admin']);
  });
});

describe('what a note leaves behind', () => {
  it('adds one "Added a note" history line and one audit line, and neither holds the text; nothing else about the lead changes', async () => {
    const l = await lead(C(1)); const before = (await q<any>(`select stage, owner_id, last_activity_at, next_step from public.leads where id = $1`, [l.id]))[0];
    const text = 'Parent said call after 6 pm, private details SECRETWORD';
    await add(l.id, M(), text);
    const t = await q<any>(`select title, body, actor_name, kind from public.timeline_events where lead_id = $1 and kind = 'note'`, [l.id]);
    expect(t).toEqual([{ title: 'Added a note', body: null, actor_name: 'Sample manager', kind: 'note' }]);
    const au = await q<any>(`select action, target from public.audit_events where business_id = $1 and action = 'Added a note' and target = $2`, [w.businessId, l.name]);
    expect(au).toHaveLength(1);
    expect(JSON.stringify(await q(`select * from public.audit_events where business_id = $1`, [w.businessId]))).not.toContain('SECRETWORD');
    expect(JSON.stringify(await q(`select * from public.timeline_events where lead_id = $1`, [l.id]))).not.toContain('SECRETWORD');
    expect((await q<any>(`select stage, owner_id, last_activity_at, next_step from public.leads where id = $1`, [l.id]))[0]).toEqual(before);
    expect((await q(`select 1 from public.notifications where lead_id = $1`, [l.id]))).toEqual([]);
  });
  it('marks a note on a sample lead as sample', async () => {
    const l = await lead(C(1)); await admin.query(`update public.leads set is_sample = true where id = $1`, [l.id]);
    await add(l.id, A(), 'sample'); const l2 = await lead(C(1)); await admin.query(`update public.leads set is_sample = false where id = $1`, [l2.id]); await add(l2.id, A(), 'real');
    expect((await notesOf(l.id))[0]!.is_sample).toBe(true); expect((await notesOf(l2.id))[0]!.is_sample).toBe(false);
  });
});

describe('reading notes', () => {
  it('returns notes newest first with the author, to whoever can see the lead, and follows the lead when it is reassigned', async () => {
    const l = await lead(C(1));
    await add(l.id, A(), 'first'); await sleep(15); await add(l.id, C(1), 'second'); await sleep(15); await add(l.id, M(), 'third');
    const asAdmin = (await call('GET', `/leads/${l.id}`, A())).json.data.notes;
    expect(asAdmin.map((n: any) => [n.body, n.authorName])).toEqual([['third', 'Sample manager'], ['second', 'Sample c1'], ['first', 'Sample admin']]);
    expect(Object.keys(asAdmin[0]).sort()).toEqual(['at', 'authorName', 'body', 'id', 'isSample']);
    expect((await call('GET', `/leads/${l.id}`, C(1))).json.data.notes).toHaveLength(3);
    expect((await call('GET', `/leads/${l.id}`, C(2))).status).toBe(404);   // another counsellor sees neither the lead nor its notes
    await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: C(2) });
    expect((await call('GET', `/leads/${l.id}`, C(2))).json.data.notes).toHaveLength(3);   // the new owner sees the earlier notes
    expect((await call('GET', `/leads/${l.id}`, C(1))).status).toBe(404);                // the old owner no longer does
  });
  it('cannot be read through the table for a lead you cannot see', async () => {
    const l = await lead(C(2)); await add(l.id, A(), 'private');
    const rows = await asCaller(as(C(1)), (tx) => tx.query(`select * from public.lead_notes where lead_id = $1`, [l.id]));
    expect(rows.rows).toEqual([]);
    const own = await asCaller(as(C(2)), (tx) => tx.query(`select * from public.lead_notes where lead_id = $1`, [l.id])); expect(own.rows).toHaveLength(1);
  });
});

describe('notes are never written straight into the table', () => {
  it('refuses insert, update and delete for the app\'s users, and the function for signed-out callers', async () => {
    const l = await lead(C(1)); await add(l.id, A(), 'keep me');
    for (const who of [A(), C(1)]) {
      await expect(asCaller(as(who), (tx) => tx.query(`insert into public.lead_notes (business_id, lead_id, author_name, body) values ($1, $2, 'x', 'y')`, [w.businessId, l.id]))).rejects.toThrow(/permission denied/);
      await expect(asCaller(as(who), (tx) => tx.query(`update public.lead_notes set body = 'changed' where lead_id = $1`, [l.id]))).rejects.toThrow(/permission denied/);
      await expect(asCaller(as(who), (tx) => tx.query(`delete from public.lead_notes where lead_id = $1`, [l.id]))).rejects.toThrow(/permission denied/);
    }
    const c = await admin.connect();
    try { await c.query('begin'); await c.query('set local role anon'); await expect(c.query(`select public.add_lead_note($1, 'x')`, [l.id])).rejects.toThrow(/permission denied/); }
    finally { await c.query('rollback'); c.release(); }
    expect((await notesOf(l.id)).map((n) => n.body)).toEqual(['keep me']);
  });
});
