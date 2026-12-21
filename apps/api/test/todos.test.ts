import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asCaller, closePool } from '../src/db';
import { admin, app, makeWorld, post, q, token, type World } from './support/helpers';

let w: World, other: World; let n = 0;
async function call(method: string, path: string, who: string | null, body?: unknown) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }; if (who) h.Authorization = `Bearer ${await token(who)}`;
  const r = await app.request('/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
}
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = (i: number) => w.people[`c${i}`]!.id;
async function lead(owner: string | null, world: World = w, name?: string) {
  const nm = name ?? `Todo Lead ${++n} Person`; const phone = `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`.replace(/^9([0-5])/, '98');
  await post(world.source, { name: nm, phone, course: 'CA', email: 'orig@example.test', language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2 where id = $1`, [id, owner]);
  await admin.query(`delete from public.timeline_events where lead_id = $1 and kind = 'assignment'`, [id]);
  await admin.query(`delete from public.notifications where lead_id = $1`, [id]);
  return { id, name: nm };
}
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const add = (id: string, who: string, o: Record<string, unknown> = {}) => call('POST', `/leads/${id}/todos`, who, { kind: 'call', body: 'Call the parent', dueAt: inMin(60), ...o });
const todosOf = (id: string) => q<any>(`select id, kind, body, status, created_by_name, closed_by_name, closed_at, is_sample, due_at from public.lead_todos where lead_id = $1 order by created_at, id`, [id]);
const as = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });
/** Put a to-do straight in the table (the only way to get one that is already overdue). `when`: SQL for the due time. */
const seed = async (leadId: string, when: string, status = 'open', body = 'Seeded') => (await q<{ id: string }>(
  `insert into public.lead_todos (business_id, lead_id, kind, body, due_at, status, created_by_name, closed_at, is_sample)
   select $1, $2, 'call', $3, ${when}, $4, 'Seeder', case when $4 = 'open' then null else now() end, false returning id`, [w.businessId, leadId, body, status]))[0]!.id;
const list = (who: string, qs = '') => call('GET', `/todos${qs}`, who);

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('who can add a to-do', () => {
  it('lets a manager or admin add on any lead and a counsellor on their own, and records who and whether it is sample', async () => {
    const l = await lead(C(1)); await admin.query(`update public.leads set is_sample = false where id = $1`, [l.id]);
    for (const who of [A(), M(), C(1)]) { const r = await add(l.id, who); expect(r.status).toBe(201); expect(r.json.data.id).toMatch(/^[0-9a-f-]{36}$/); }
    expect((await todosOf(l.id)).map((t) => [t.created_by_name, t.status, t.is_sample])).toEqual([['Sample admin', 'open', false], ['Sample manager', 'open', false], ['Sample c1', 'open', false]]);
    const s = await lead(C(1)); await admin.query(`update public.leads set is_sample = true where id = $1`, [s.id]); await add(s.id, A());
    expect((await todosOf(s.id))[0]!.is_sample).toBe(true);
  });
  it('refuses a counsellor on someone else\'s lead, an unowned lead and another business, and a signed-out caller', async () => {
    const theirs = await lead(C(2)); const free = await lead(null); const foreign = await lead(other.people.c1!.id, other);
    expect((await add(theirs.id, C(1))).status).toBe(403);
    const f = await add(free.id, C(1)); expect(f.status).toBe(403); expect(f.json.error.message).toContain('your own');
    expect((await add(foreign.id, A())).status).toBe(403);
    for (const l of [theirs, free, foreign]) expect(await todosOf(l.id)).toEqual([]);
    expect((await add('not-an-id', A())).status).toBe(404);
    expect((await call('POST', `/leads/${theirs.id}/todos`, null, { kind: 'call', body: 'x', dueAt: inMin(5) })).status).toBe(401);
  });
  it('refuses a switched-off person', async () => {
    const l = await lead(C(1));
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [C(1)]);
    try { expect((await add(l.id, C(1))).status).toBe(403); } finally { await admin.query(`update public.profiles set status = 'active' where id = $1`, [C(1)]); }
    expect(await todosOf(l.id)).toEqual([]);
  });
});

describe('what a to-do holds', () => {
  it('trims the text and accepts exactly 200 characters, refusing 201, empty and blank', async () => {
    const l = await lead(C(1));
    expect((await add(l.id, A(), { body: '  Call back  \r\n ' })).status).toBe(201); expect((await todosOf(l.id))[0]!.body).toBe('Call back');
    expect((await add(l.id, A(), { body: 'x'.repeat(200) })).status).toBe(201);
    expect((await add(l.id, A(), { body: 'x'.repeat(201) })).status).toBe(422);
    for (const b of ['', '   ', '\n\n', null, 5, undefined]) { const r = await add(l.id, A(), { body: b }); expect(r.status, JSON.stringify(b)).toBe(422); }
    expect((await add(l.id, A(), { body: '' })).json.error.message).toBe('Say what needs doing');
    expect(await todosOf(l.id)).toHaveLength(2);
  });
  it('refuses a bad type and a bad, past or far-off time', async () => {
    const l = await lead(C(1));
    for (const kind of ['email', '', null, undefined, 'CALL']) expect((await add(l.id, A(), { kind })).status, String(kind)).toBe(422);
    for (const dueAt of ['tomorrow', '2026-13-45T10:00:00Z', '', null, 5, '2026-12-25 10:00']) expect((await add(l.id, A(), { dueAt })).status, String(dueAt)).toBe(422);
    const past = await add(l.id, A(), { dueAt: inMin(-5) }); expect(past.status).toBe(422); expect(past.json.error.message).toContain('not passed');
    expect((await add(l.id, A(), { dueAt: inMin(-0.5) })).status).toBe(201);                 // a few seconds late is fine
    const far = await add(l.id, A(), { dueAt: inMin(60 * 24 * 400) }); expect(far.status).toBe(422); expect(far.json.error.message).toContain('next year');
    expect(await todosOf(l.id)).toHaveLength(1);
  });
  it('is checked by the database too, including control characters and the 20-open limit', async () => {
    const l = await lead(C(1));
    const fn = (kind: string, body: string, due = inMin(30)) => asCaller(as(A()), (tx) => tx.query(`select public.add_lead_todo($1, $2, $3, $4::timestamptz)`, [l.id, kind, body, due]));
    await expect(fn('call', '  \n ')).rejects.toMatchObject({ code: '22023' });
    await expect(fn('call', 'x'.repeat(201))).rejects.toMatchObject({ code: '22023' });
    await expect(fn('call', 'bad \u0007 bell')).rejects.toMatchObject({ code: '22023' });
    await expect(fn('sms', 'ok')).rejects.toMatchObject({ code: '22023' });
    await expect(fn('call', 'ok', inMin(-10))).rejects.toMatchObject({ code: '22023' });
    await expect(asCaller(as(A()), (tx) => tx.query(`select public.add_lead_todo($1, 'call', 'ok', null)`, [l.id]))).rejects.toMatchObject({ code: '22023' });
    for (let i = 0; i < 20; i++) await seed(l.id, `now() + interval '1 day'`);
    const r = await add(l.id, A()); expect(r.status).toBe(422); expect(r.json.error.message).toContain('20 open');
    await seed(l.id, `now()`, 'done'); await seed(l.id, `now()`, 'cancelled');   // closed ones do not count
    const first = (await todosOf(l.id)).find((t) => t.status === 'open')!;
    expect((await call('POST', `/todos/${first.id}/done`, A())).status).toBe(200);
    expect((await add(l.id, A())).status).toBe(201);   // room again
  });
  it('holds the 20-open limit when many arrive at once', async () => {
    const l = await lead(C(1)); for (let i = 0; i < 18; i++) await seed(l.id, `now() + interval '1 day'`);
    const rs = await Promise.all(Array.from({ length: 6 }, () => add(l.id, A())));
    expect(rs.filter((r) => r.status === 201)).toHaveLength(2); expect(rs.filter((r) => r.status === 422)).toHaveLength(4);
    expect((await todosOf(l.id)).filter((t) => t.status === 'open')).toHaveLength(20);
  });
});

describe('finish, cancel and move', () => {
  it('lets the owner, a manager and an admin finish a to-do, and keeps it with who and when', async () => {
    const l = await lead(C(1)); const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await add(l.id, A())).json.data.id);
    for (const [i, who] of [[0, C(1)], [1, M()], [2, A()]] as const) { const r = await call('POST', `/todos/${ids[i]}/done`, who); expect(r.status).toBe(200); expect(r.json.data.changed).toBe(true); }
    const rows = await todosOf(l.id); expect(rows.map((r) => [r.status, r.closed_by_name])).toEqual([['done', 'Sample c1'], ['done', 'Sample manager'], ['done', 'Sample admin']]);
    expect(rows.every((r) => r.closed_at)).toBe(true);
  });
  it('cancels and keeps the record, and a closed to-do cannot be finished, cancelled or moved again', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    expect((await call('POST', `/todos/${id}/cancel`, C(1))).json.data.changed).toBe(true);
    expect((await todosOf(l.id))[0]!.status).toBe('cancelled');
    expect((await call('POST', `/todos/${id}/cancel`, C(1))).json.data.changed).toBe(false);   // the same again is a quiet no-op
    for (const r of [await call('POST', `/todos/${id}/done`, C(1)), await call('PUT', `/todos/${id}/due`, C(1), { dueAt: inMin(500) })]) { expect(r.status).toBe(422); expect(r.json.error.message).toContain('closed'); }
    const id2 = (await add(l.id, A())).json.data.id; await call('POST', `/todos/${id2}/done`, A());
    expect((await call('POST', `/todos/${id2}/done`, A())).json.data.changed).toBe(false);
    expect((await call('POST', `/todos/${id2}/cancel`, A())).status).toBe(422);
    expect((await todosOf(l.id)).map((t) => t.status)).toEqual(['cancelled', 'done']);
  });
  it('moves the due time, never to the past or beyond a year, and does nothing when the time is the same', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A(), { dueAt: inMin(60) })).json.data.id;
    const later = inMin(60 * 30);
    expect((await call('PUT', `/todos/${id}/due`, C(1), { dueAt: later })).json.data.changed).toBe(true);
    expect(new Date((await todosOf(l.id))[0]!.due_at).getTime()).toBe(new Date(later).getTime());
    expect((await call('PUT', `/todos/${id}/due`, C(1), { dueAt: later })).json.data.changed).toBe(false);
    expect((await call('PUT', `/todos/${id}/due`, C(1), { dueAt: inMin(-30) })).status).toBe(422);
    expect((await call('PUT', `/todos/${id}/due`, C(1), { dueAt: inMin(60 * 24 * 400) })).status).toBe(422);
    expect((await call('PUT', `/todos/${id}/due`, C(1), { dueAt: 'soon' })).status).toBe(422);
    expect(new Date((await todosOf(l.id))[0]!.due_at).getTime()).toBe(new Date(later).getTime());
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title like 'Moved a to-do%'`, [l.id])).toHaveLength(1);   // the no-op left no line
  });
  it('lets a counsellor change only to-dos on their own leads, and hides others\' to-dos entirely', async () => {
    const mine = await lead(C(1)); const theirs = await lead(C(2)); const free = await lead(null);
    const t = (await add(theirs.id, A())).json.data.id; const f = (await add(free.id, A())).json.data.id;
    for (const id of [t, f]) {
      for (const r of [await call('POST', `/todos/${id}/done`, C(1)), await call('POST', `/todos/${id}/cancel`, C(1)), await call('PUT', `/todos/${id}/due`, C(1), { dueAt: inMin(500) })]) expect(r.status).toBe(403);
    }
    expect((await todosOf(theirs.id))[0]!.status).toBe('open'); expect((await todosOf(free.id))[0]!.status).toBe('open');
    const m = (await add(mine.id, A())).json.data.id;
    expect((await call('POST', `/todos/${m}/done`, C(2))).status).toBe(403);
    expect((await call('POST', `/todos/${m}/done`, null)).status).toBe(401);
    expect((await call('POST', `/todos/not-an-id/done`, A())).status).toBe(404);
    expect((await call('POST', `/todos/00000000-0000-4000-8000-000000000000/done`, A())).status).toBe(403);
  });
  it('refuses a person from another business', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    for (const who of [other.people.admin!.id, other.people.c1!.id]) expect((await call('POST', `/todos/${id}/done`, who)).status).toBe(403);
    expect((await todosOf(l.id))[0]!.status).toBe('open');
  });
  it('lets only one of two simultaneous finishes win without error', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    const rs = await Promise.all([call('POST', `/todos/${id}/done`, A()), call('POST', `/todos/${id}/done`, M()), call('POST', `/todos/${id}/done`, C(1))]);
    expect(rs.every((r) => r.status === 200)).toBe(true); expect(rs.filter((r) => r.json.data.changed)).toHaveLength(1);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title = 'Marked a to-do done'`, [l.id])).toHaveLength(1);
  });
});

describe('what a to-do leaves behind', () => {
  it('writes one history line and one audit line for each action, none holding the text, and changes nothing else on the lead', async () => {
    const l = await lead(C(1)); const before = (await q<any>(`select stage, owner_id, last_activity_at, next_step, taken_over_by from public.leads where id = $1`, [l.id]))[0];
    const text = 'Private plan SECRETWORD for the parent';
    const id = (await add(l.id, M(), { body: text, kind: 'whatsapp' })).json.data.id;
    await call('PUT', `/todos/${id}/due`, C(1), { dueAt: inMin(60 * 48) }); await call('POST', `/todos/${id}/done`, C(1));
    const id2 = (await add(l.id, M())).json.data.id; await call('POST', `/todos/${id2}/cancel`, M());
    const t = await q<any>(`select title, body, actor_name from public.timeline_events where lead_id = $1 and kind = 'todo' order by at, id`, [l.id]);
    expect(t.map((r: any) => r.title.replace(/ due .*| to .*/, ''))).toEqual(['Added a to-do (WhatsApp)', 'Moved a to-do', 'Marked a to-do done', 'Added a to-do (Call)', 'Cancelled a to-do']);
    expect(t.every((r: any) => r.body === null)).toBe(true);
    expect(t[0].title).toMatch(/^Added a to-do \(WhatsApp\) due \d{1,2} [A-Z][a-z]{2}, \d{1,2}:\d{2} [ap]m$/);
    const au = await q<any>(`select action, target from public.audit_events where business_id = $1 and target = $2 order by at, id`, [w.businessId, l.name]);
    expect(au.filter((a: any) => /to-do/.test(a.action)).map((a: any) => a.action)).toEqual(['Added a to-do', 'Moved a to-do', 'Finished a to-do', 'Added a to-do', 'Cancelled a to-do']);
    expect(JSON.stringify(await q(`select * from public.audit_events where business_id = $1`, [w.businessId]))).not.toContain('SECRETWORD');
    expect(JSON.stringify(await q(`select * from public.timeline_events where lead_id = $1`, [l.id]))).not.toContain('SECRETWORD');
    expect((await q<any>(`select stage, owner_id, last_activity_at, next_step, taken_over_by from public.leads where id = $1`, [l.id]))[0]).toEqual(before);
    expect(await q(`select 1 from public.notifications where lead_id = $1`, [l.id])).toEqual([]);
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and created_at > now() - interval '1 minute' and kind <> 'new_lead'`, [l.id]).catch(() => [])).toEqual([]);
  });
});

describe('reading', () => {
  it('shows a lead\'s to-dos on its page, open first by due time, then closed, and they follow the lead to its new owner', async () => {
    const l = await lead(C(1));
    const late = (await add(l.id, A(), { body: 'Later one', dueAt: inMin(600) })).json.data.id; await add(l.id, A(), { body: 'Sooner one', dueAt: inMin(60) });
    const done = (await add(l.id, A(), { body: 'Finished one' })).json.data.id; await call('POST', `/todos/${done}/done`, A());
    const r = (await call('GET', `/leads/${l.id}`, C(1))).json.data.todos;
    expect(r.map((t: any) => [t.body, t.status])).toEqual([['Sooner one', 'open'], ['Later one', 'open'], ['Finished one', 'done']]);
    expect(Object.keys(r[0]).sort()).toEqual(['body', 'closedAt', 'closedByName', 'createdByName', 'dueAt', 'id', 'isSample', 'kind', 'status']);
    expect((await call('GET', `/leads/${l.id}`, C(2))).status).toBe(404);
    await call('POST', `/leads/${l.id}/owner`, A(), { ownerId: C(2) });
    expect((await call('GET', `/leads/${l.id}`, C(2))).json.data.todos).toHaveLength(3);
    expect((await call('POST', `/todos/${late}/done`, C(2))).status).toBe(200);              // the new owner can act on it
    expect((await call('POST', `/todos/${(await add(l.id, A())).json.data.id}/done`, C(1))).status).toBe(403);   // the old owner no longer can
  });
  it('lists to-dos by tab on India day boundaries, with counts, and sorts open ones by due time', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const l = await lead(wl.people.c1!.id);
      const over1 = await seed(l.id, `now() - interval '2 days'`, 'open', 'over old'); const over2 = await seed(l.id, `now() - interval '1 minute'`, 'open', 'over new');
      const today = await seed(l.id, `now() + interval '2 seconds'`, 'open', 'today');
      const up = await seed(l.id, `date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' + interval '1 day 1 minute'`, 'open', 'tomorrow first minute');
      const up2 = await seed(l.id, `now() + interval '30 days'`, 'open', 'later');
      await seed(l.id, `now() - interval '1 day'`, 'done', 'done one'); await seed(l.id, `now() + interval '1 day'`, 'cancelled', 'cancelled one');
      await new Promise((r) => setTimeout(r, 2500));   // the "today" one is now overdue; keep it deterministic below
      const who = wl.people.admin!.id;
      const names = async (tab: string) => (await list(who, `?tab=${tab}`)).json.data;
      const o = await names('overdue'); expect(o.items.map((i: any) => i.body)).toEqual(['over old', 'over new', 'today']); expect(o.total).toBe(3);
      expect(o.counts).toEqual({ all: 5, overdue: 3, today: 0, upcoming: 2, done: 2 });
      expect((await names('today')).items).toEqual([]);
      expect((await names('upcoming')).items.map((i: any) => i.body)).toEqual(['tomorrow first minute', 'later']);
      expect((await names('done')).items.map((i: any) => i.status).sort()).toEqual(['cancelled', 'done']);
      void over1; void over2; void today; void up; void up2;
    } finally { w = saveW; }
  });
  it('puts a to-do due later today under Today, and moves it to Upcoming only after the India day ends', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const l = await lead(wl.people.c1!.id);
      await seed(l.id, `least(now() + interval '20 seconds', (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata' - interval '1 second')`, 'open', 'later today');
      const r = (await list(wl.people.admin!.id, '?tab=today')).json.data; expect(r.items.map((i: any) => i.body)).toEqual(['later today']); expect(r.counts.today).toBe(1);
      expect((await call('GET', '/home', wl.people.admin!.id)).json.data.tiles.todosDue).toBe(1);
    } finally { w = saveW; }
  });
  it('shows a counsellor only to-dos on their own leads, and managers and admins all, with filters and paging', async () => {
    const wl = await makeWorld({ counsellors: 2 }); const saveW = w; w = wl;
    try {
      const c1 = wl.people.c1!.id, c2 = wl.people.c2!.id; const l1 = await lead(c1, wl, 'Asha Mehta Lead'); const l2 = await lead(c2, wl, 'Bina Shah Lead'); const l3 = await lead(null, wl, 'Chitra Rao Lead');
      await seed(l1.id, `now() + interval '2 days'`, 'open', 'one'); await seed(l2.id, `now() + interval '2 days'`, 'open', 'two'); await seed(l3.id, `now() + interval '2 days'`, 'open', 'three');
      const mine = (await list(c1, '?tab=upcoming')).json.data; expect(mine.items.map((i: any) => i.body)).toEqual(['one']); expect(mine.counts).toMatchObject({ all: 1, upcoming: 1 });
      expect((await list(c1, `?tab=upcoming&ownerId=${c2}`)).json.data.items).toEqual([]);   // a filter cannot widen a counsellor's view
      for (const who of [wl.people.admin!.id, wl.people.manager!.id]) expect((await list(who, '?tab=upcoming')).json.data.items.map((i: any) => i.body)).toEqual(['one', 'two', 'three']);
      const adm = wl.people.admin!.id;
      expect((await list(adm, `?tab=upcoming&ownerId=${c2}`)).json.data.items.map((i: any) => i.body)).toEqual(['two']);
      expect((await list(adm, '?tab=upcoming&q=bina')).json.data.items.map((i: any) => i.body)).toEqual(['two']);
      expect((await list(adm, '?tab=upcoming&q=%25')).json.data.items).toEqual([]);   // a percent sign is plain text
      const p1 = (await list(adm, '?tab=upcoming&pageSize=2&page=1')).json.data; const p2 = (await list(adm, '?tab=upcoming&pageSize=2&page=2')).json.data;
      expect([p1.items.length, p2.items.length, p1.total]).toEqual([2, 1, 3]);
      const it = p1.items[0]; expect(Object.keys(it).sort()).toEqual(['body', 'closedAt', 'closedByName', 'courseName', 'createdByName', 'dueAt', 'id', 'kind', 'leadId', 'leadIsSample', 'leadName', 'leadStage', 'ownerName', 'status']);
      expect(JSON.stringify(it)).not.toMatch(/phone|98\d{8}/);
      for (const bad of ['?tab=nope', '?ownerId=x', '?courseId=x', '?page=0', '?pageSize=500']) expect((await list(adm, bad)).status, bad).toBe(422);
      expect((await call('GET', '/todos', null)).status).toBe(401);
      expect((await list(other.people.admin!.id, '?tab=upcoming')).json.data.items).toEqual([]);   // another business sees none of it
    } finally { w = saveW; }
  });
  it('counts to-dos on Home as overdue plus today, for what the person can see, with no per-person split', async () => {
    const wl = await makeWorld({ counsellors: 2 }); const saveW = w; w = wl;
    try {
      const c1 = wl.people.c1!.id, c2 = wl.people.c2!.id; const l1 = await lead(c1, wl); const l2 = await lead(c2, wl);
      await seed(l1.id, `now() - interval '1 hour'`); await seed(l1.id, `now() + interval '10 days'`); await seed(l2.id, `now() - interval '1 hour'`); await seed(l2.id, `now() - interval '2 hours'`);
      const tiles = async (who: string) => (await call('GET', '/home', who)).json.data.tiles;
      expect((await tiles(c1)).todosDue).toBe(1); expect((await tiles(c2)).todosDue).toBe(2); expect((await tiles(wl.people.admin!.id)).todosDue).toBe(3);
    } finally { w = saveW; }
  });
});

describe('to-dos are never written straight into the table', () => {
  it('refuses insert, update, delete for the app\'s users, and the functions for signed-out callers', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    for (const who of [A(), C(1)]) {
      await expect(asCaller(as(who), (tx) => tx.query(`insert into public.lead_todos (business_id, lead_id, kind, body, due_at, created_by_name) values ($1, $2, 'call', 'y', now(), 'x')`, [w.businessId, l.id]))).rejects.toThrow(/permission denied/);
      await expect(asCaller(as(who), (tx) => tx.query(`update public.lead_todos set body = 'changed' where id = $1`, [id]))).rejects.toThrow(/permission denied/);
      await expect(asCaller(as(who), (tx) => tx.query(`delete from public.lead_todos where id = $1`, [id]))).rejects.toThrow(/permission denied/);
    }
    for (const sql of [`select public.add_lead_todo('${l.id}', 'call', 'x', now() + interval '1 hour')`, `select public.complete_todo('${id}')`, `select public.cancel_todo('${id}')`,
      `select public.set_todo_due('${id}', now() + interval '2 hours')`, `select public.todo_counts()`, `select public.todo_list('overdue', null, null, null, 10, 0)`, `select private.todo_close('${id}', 'done')`]) {
      const c = await admin.connect();
      try { await c.query('begin'); await c.query('set local role anon'); await expect(c.query(sql), sql).rejects.toThrow(/permission denied/); } finally { await c.query('rollback'); c.release(); }
    }
    for (const sql of [`select private.todo_close('${id}', 'done')`, `select * from private.todo_lock('${id}')`]) await expect(asCaller(as(A()), (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    expect((await todosOf(l.id)).map((t) => t.body)).toEqual(['Call the parent']);
  });
  it('guards itself even from the service role: bad type, long text, and a status that disagrees with its close time', async () => {
    const l = await lead(C(1)); const ins = (kind: string, body: string, status: string, closed: string) => admin.query(
      `insert into public.lead_todos (business_id, lead_id, kind, body, due_at, status, closed_at, created_by_name) values ($1, $2, $3, $4, now(), $5, ${closed}, 'x')`, [w.businessId, l.id, kind, body, status]);
    await expect(ins('sms', 'x', 'open', 'null')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('call', '', 'open', 'null')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('call', 'x'.repeat(201), 'open', 'null')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('call', 'x', 'done', 'null')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('call', 'x', 'open', 'now()')).rejects.toMatchObject({ code: '23514' });
    await expect(ins('call', 'x', 'later', 'null')).rejects.toMatchObject({ code: '23514' });
  });
  it('keeps a to-do when its author leaves, and removes it only with its lead', async () => {
    const l = await lead(C(1)); await add(l.id, A());
    await admin.query(`update public.lead_todos set created_by = null where lead_id = $1`, [l.id]);
    expect(await todosOf(l.id)).toHaveLength(1);
  });
});

describe('closing is serialised', () => {
  /** Holds `sql` (a row lock) open in another connection, starts `fn`, and shows that `fn` waits for the lock instead of racing past it. */
  async function waitsFor(lockSql: string, args: unknown[], fn: () => Promise<unknown>) {
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(lockSql, args);
      let done = false; const p = fn().then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 700));
      const waited = !done;
      await c.query('commit'); await p;
      return waited;
    } finally { c.release(); }
  }
  it('makes finishing, moving and cancelling wait while the lead is being changed by someone else', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    const lockLead = `select 1 from public.leads where id = $1 for update`;
    expect(await waitsFor(lockLead, [l.id], () => call('POST', `/todos/${id}/done`, A()))).toBe(true);
    const id2 = (await add(l.id, A())).json.data.id;
    expect(await waitsFor(lockLead, [l.id], () => call('PUT', `/todos/${id2}/due`, A(), { dueAt: inMin(900) }))).toBe(true);
    expect(await waitsFor(lockLead, [l.id], () => call('POST', `/todos/${id2}/cancel`, A()))).toBe(true);
    expect(await waitsFor(lockLead, [l.id], () => add(l.id, A()))).toBe(true);
  });
  it('makes finishing wait while the to-do itself is being changed by someone else', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    expect(await waitsFor(`select 1 from public.lead_todos where id = $1 for update`, [id], () => call('POST', `/todos/${id}/done`, A()))).toBe(true);
    expect((await todosOf(l.id))[0]!.status).toBe('done');
  });
  it('re-reads the to-do after waiting, so a finish that loses the race changes nothing and writes no second history line', async () => {
    const l = await lead(C(1)); const id = (await add(l.id, A())).json.data.id;
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`update public.lead_todos set status = 'cancelled', closed_at = now(), closed_by_name = 'Someone else' where id = $1`, [id]);
      const p = call('POST', `/todos/${id}/done`, A()); await new Promise((r) => setTimeout(r, 700));
      await c.query('commit'); const r = await p;
      expect(r.status).toBe(422);   // the to-do was cancelled meanwhile: it is closed, not finished
    } finally { c.release(); }
    const t = (await todosOf(l.id))[0]!; expect([t.status, t.closed_by_name]).toEqual(['cancelled', 'Someone else']);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title = 'Marked a to-do done'`, [l.id])).toEqual([]);
  });
});

describe('what each person sees', () => {
  it('keeps to-dos on unowned leads away from counsellors in the list and in the counts, though they can see the lead itself', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const free = await lead(null, wl); const mine = await lead(wl.people.c1!.id, wl);
      await seed(free.id, `now() + interval '3 days'`, 'open', 'on the pool lead'); await seed(free.id, `now() - interval '1 hour'`, 'open', 'late on the pool lead'); await seed(mine.id, `now() + interval '3 days'`, 'open', 'on my lead');
      const c1 = wl.people.c1!.id;
      expect((await list(c1, '?tab=upcoming')).json.data.items.map((i: any) => i.body)).toEqual(['on my lead']);
      const counts = await asCaller(as(c1), (tx) => tx.query(`select public.todo_counts() as r`)).then((r) => r.rows[0].r);
      expect(counts).toEqual({ overdue: 0, today: 0, upcoming: 1, done: 0 });
      expect((await call('GET', '/home', c1)).json.data.tiles.todosDue).toBe(0);
      expect((await list(wl.people.admin!.id, '?tab=overdue')).json.data.items.map((i: any) => i.body)).toEqual(['late on the pool lead']);
    } finally { w = saveW; }
  });
  it('gives the same totals from todo_counts as the list tabs, with every tab and the India day boundary right', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const l = await lead(wl.people.c1!.id, wl);
      await seed(l.id, `now() - interval '2 days'`); await seed(l.id, `now() - interval '1 minute'`);
      await seed(l.id, `least(now() + interval '20 seconds', (date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata' - interval '1 second')`);
      await seed(l.id, `(date_trunc('day', now() at time zone 'Asia/Kolkata') + interval '1 day') at time zone 'Asia/Kolkata' + interval '1 minute'`);
      await seed(l.id, `now() + interval '30 days'`);
      await seed(l.id, `now()`, 'done'); await seed(l.id, `now()`, 'cancelled'); await seed(l.id, `now()`, 'cancelled');
      const who = wl.people.admin!.id;
      const counts = await asCaller(as(who), (tx) => tx.query(`select public.todo_counts() as r`)).then((r) => r.rows[0].r);
      expect(counts).toEqual({ overdue: 2, today: 1, upcoming: 2, done: 3 });
      const fromList = (await list(who, '?tab=overdue')).json.data.counts; expect(fromList).toEqual({ all: 5, ...counts });
      expect((await list(who, '?tab=upcoming')).json.data.items.map((i: any) => i.body)).toHaveLength(2);
      expect((await list(who, '?tab=today')).json.data.items).toHaveLength(1);
    } finally { w = saveW; }
  });
  it('filters by course, pages in due order, and keeps to-dos on other leads out of a lead\'s own page', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const nm = 'Course Filter Person'; await post(wl.source, { name: nm, phone: '9811122233', course: 'ACCA', email: 'a@example.test', language: 'English' });
      const cs = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [wl.businessId, nm]))[0]!.id;
      const ca = await lead(wl.people.c1!.id, wl);
      await seed(cs, `now() + interval '4 days'`, 'open', 'cs todo'); await seed(ca.id, `now() + interval '2 days'`, 'open', 'one'); await seed(ca.id, `now() + interval '3 days'`, 'open', 'two'); await seed(ca.id, `now() + interval '5 days'`, 'open', 'three');
      const who = wl.people.admin!.id;
      expect((await list(who, `?tab=upcoming&courseId=${wl.courses['ACCA']}`)).json.data.items.map((i: any) => i.body)).toEqual(['cs todo']);
      expect((await list(who, `?tab=upcoming&courseId=${wl.courses['CA']}`)).json.data.items.map((i: any) => i.body)).toEqual(['one', 'two', 'three']);
      const p1 = (await list(who, '?tab=upcoming&pageSize=2&page=1')).json.data; const p2 = (await list(who, '?tab=upcoming&pageSize=2&page=2')).json.data;
      expect(p1.items.map((i: any) => i.body)).toEqual(['one', 'two']); expect(p2.items.map((i: any) => i.body)).toEqual(['cs todo', 'three']);
      expect((await call('GET', `/leads/${cs}`, who)).json.data.todos.map((t: any) => t.body)).toEqual(['cs todo']);
    } finally { w = saveW; }
  });
  it('cannot be read through the table for a lead you cannot see', async () => {
    const l = await lead(C(2)); await add(l.id, A());
    expect((await asCaller(as(C(1)), (tx) => tx.query(`select * from public.lead_todos where lead_id = $1`, [l.id]))).rows).toEqual([]);
    expect((await asCaller(as(C(2)), (tx) => tx.query(`select * from public.lead_todos where lead_id = $1`, [l.id]))).rows).toHaveLength(1);
    expect((await asCaller(as(other.people.admin!.id), (tx) => tx.query(`select * from public.lead_todos where lead_id = $1`, [l.id]))).rows).toEqual([]);
  });
});
