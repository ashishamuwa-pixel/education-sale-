import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asCaller, asService, closePool } from '../src/db';
import { admin, app, makeWorld, post, q, token, type World } from './support/helpers';

let w: World, other: World; let n = 0;
async function call(method: string, path: string, who: string | null, body?: unknown) {
  const h: Record<string, string> = { 'Content-Type': 'application/json' }; if (who) h.Authorization = `Bearer ${await token(who)}`;
  const r = await app.request('/api/v1' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, json: await r.json() as any };
}
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C = (i: number) => w.people[`c${i}`]!.id;
const phoneNo = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead(owner: string | null, o: { world?: World; name?: string; phone?: string; course?: string; sample?: boolean } = {}) {
  const world = o.world ?? w; const nm = o.name ?? `Merge Lead ${++n} Person`;
  await post(world.source, { name: nm, phone: o.phone ?? phoneNo(), course: o.course ?? 'CA', email: 'orig@example.test', language: 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = $3 where id = $1`, [id, owner, o.sample ?? true]);
  await admin.query(`delete from public.timeline_events where lead_id = $1 and kind = 'assignment'`, [id]);
  await admin.query(`delete from public.notifications where lead_id = $1`, [id]);
  return { id, name: nm };
}
const merge = (who: string, keep: string, drop: string) => call('POST', '/leads/merge', who, { keepId: keep, mergeId: drop });
const row = async (id: string) => (await q<any>(`select merged_into, merged_at, merged_by, merged_by_name, owner_id, stage, customer_name, taken_over_by from public.leads where id = $1`, [id]))[0];
const as = (id: string) => ({ sub: id, role: 'authenticated', aud: 'authenticated' });
const todo = (id: string, status = 'open') => admin.query(`insert into public.lead_todos (business_id, lead_id, kind, body, due_at, status, created_by_name, closed_at) values ($1, $2, 'call', 'x', now() + interval '1 day', $3, 'Seeder', case when $3 = 'open' then null else now() end)`, [w.businessId, id, status]);

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('who can merge, and what is refused', () => {
  it('lets a manager or admin merge, and refuses a counsellor even on their own leads', async () => {
    const a = await lead(C(1)); const b = await lead(C(1)); const c = await lead(C(2)); const d = await lead(C(2));
    const r = await merge(C(1), a.id, b.id); expect(r.status).toBe(403); expect(r.json.error.message).toContain('managers and admins');
    expect((await row(b.id)).merged_into).toBeNull();
    expect((await call('GET', `/leads/${a.id}/merge-candidates?q=ab`, C(1))).status).toBe(403);
    expect((await call('POST', `/leads/${b.id}/unmerge`, C(1))).status).toBe(403);
    expect((await merge(M(), a.id, b.id)).status).toBe(200); expect((await merge(A(), c.id, d.id)).status).toBe(200);
    expect((await merge(A(), a.id, b.id)).status).toBe(422);   // now already merged
    expect((await call('POST', '/leads/merge', null, { keepId: a.id, mergeId: c.id })).status).toBe(401);
  });
  it('reads the request properly and refuses the same lead, bad ids and leads of another business', async () => {
    const a = await lead(C(1)); const f = await lead(C(1), { world: other });
    for (const body of [{}, { keepId: a.id }, { keepId: 'x', mergeId: a.id }, { keepId: a.id, mergeId: 5 }]) expect((await call('POST', '/leads/merge', A(), body)).status, JSON.stringify(body)).toBe(422);
    const same = await merge(A(), a.id, a.id); expect(same.status).toBe(422); expect(same.json.error.message).toBe('Pick two different leads');
    expect((await merge(A(), a.id, f.id)).status).toBe(403); expect((await merge(A(), f.id, a.id)).status).toBe(403);
    expect((await merge(A(), a.id, '00000000-0000-4000-8000-000000000000')).status).toBe(403);
    expect((await row(a.id)).merged_into).toBeNull(); expect((await row(f.id)).merged_into).toBeNull();
  });
  it('refuses sample with real, in words', async () => {
    const real = await lead(C(1), { sample: false }); const sample = await lead(C(1), { sample: true });
    for (const [k, d] of [[real, sample], [sample, real]] as const) { const r = await merge(A(), k.id, d.id); expect(r.status).toBe(422); expect(r.json.error.message).toContain('sample lead cannot be merged'); }
  });
  it('refuses when the lead to hide has a booked session, an open to-do or a message still being sent, and names which', async () => {
    const keep = await lead(C(1)); const d1 = await lead(C(1)); const d2 = await lead(C(1)); const d3 = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() + interval '2 days', 'scheduled', 'counsellor', false)`, [w.businessId, d1.id]);
    let r = await merge(A(), keep.id, d1.id); expect(r.status).toBe(422); expect(r.json.error.message).toContain('session');
    await todo(d2.id); r = await merge(A(), keep.id, d2.id); expect(r.status).toBe(422); expect(r.json.error.message).toContain('open to-do');
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status) values ($1, $2, 'out', 'hello', 'human', 'queued')`, [w.businessId, d3.id]);
    r = await merge(A(), keep.id, d3.id); expect(r.status).toBe(422); expect(r.json.error.message).toContain('still being sent');
    for (const d of [d1, d2, d3]) expect((await row(d.id)).merged_into).toBeNull();
    // finished or cancelled to-dos and past sessions do not stop it
    const d4 = await lead(C(1)); await todo(d4.id, 'done'); await todo(d4.id, 'cancelled');
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() - interval '2 days', 'completed', 'counsellor', false)`, [w.businessId, d4.id]);
    expect((await merge(A(), keep.id, d4.id)).status).toBe(200);
  });
  it('refuses a merge into or of a lead that is already merged, and a lead that already has 20 merged into it', async () => {
    const keep = await lead(C(1)); const gone = await lead(C(1)); const x = await lead(C(1));
    await merge(A(), keep.id, gone.id);
    expect((await merge(A(), gone.id, x.id)).status).toBe(422); expect((await merge(A(), x.id, gone.id)).status).toBe(422);
    const big = await lead(C(1));
    await admin.query(`insert into public.leads (business_id, customer_name, phone_e164, source, owner_id, is_sample, merged_into, merged_at) select $1, 'Old Merged ' || g, '+9199' || lpad(g::text, 8, '0'), 'manual', null, true, $2, now() from generate_series(1, 20) g`, [w.businessId, big.id]);
    const y = await lead(C(1)); const r = await merge(A(), big.id, y.id); expect(r.status).toBe(422); expect(r.json.error.message).toContain('20 merged');
  });
  it('holds a limit of 30 merges an hour per person', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;   // its own business, so the seeded merges do not limit the other tests
    try {
      const keep = await lead(null, { world: wl }); const d = await lead(null, { world: wl });
      await admin.query(`insert into public.audit_events (business_id, actor_id, action, target) select $1, $2, 'Merged leads', 'x' from generate_series(1, 30)`, [wl.businessId, other.people.admin!.id]);
      expect((await merge(A(), keep.id, d.id)).status).toBe(200);   // another person's merges do not count
      const e = await lead(null, { world: wl }); const f = await lead(null, { world: wl });
      await admin.query(`insert into public.audit_events (business_id, actor_id, action, target) select $1, $2, 'Merged leads', 'x' from generate_series(1, 30)`, [wl.businessId, M()]);
      const r = await merge(M(), e.id, f.id); expect(r.status).toBe(429); expect((await row(f.id)).merged_into).toBeNull();
    } finally { w = saveW; }
  });
});

describe('what a merge does', () => {
  it('hides the lead, leaves the one that stays unchanged, and moves and copies nothing', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(2)); const before = await row(keep.id);
    await admin.query(`insert into public.lead_notes (business_id, lead_id, author_name, body) values ($1, $2, 'x', 'a note')`, [w.businessId, drop.id]);
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender) values ($1, $2, 'in', 'hi', 'lead')`, [w.businessId, drop.id]);
    const counts = async (id: string) => (await q<any>(`select (select count(*) from public.lead_notes where lead_id = $1)::int notes, (select count(*) from public.messages where lead_id = $1)::int msgs, (select count(*) from public.ai_calls where lead_id = $1)::int calls`, [id]))[0];
    const [kc, dc] = [await counts(keep.id), await counts(drop.id)];
    const r = await merge(A(), keep.id, drop.id); expect(r.status).toBe(200); expect(r.json.data).toEqual({ keepId: keep.id, mergedId: drop.id });
    const d = await row(drop.id); expect([d.merged_into, d.merged_by, d.merged_by_name]).toEqual([keep.id, A(), 'Sample admin']); expect(d.merged_at).toBeTruthy();
    expect(await row(keep.id)).toEqual({ ...before, merged_at: null });   // same owner, stage and name; only the column list differs
    expect(await counts(keep.id)).toEqual(kc); expect(await counts(drop.id)).toEqual(dc);
    expect(d.owner_id).toBe(C(2));   // the hidden lead keeps its own owner too
  });
  it('removes the lead from lists, the pipeline, search, the inbox and the counts, for everyone', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const keep = await lead(C(1), { world: wl, name: 'Zed Keeper Person' }); const drop = await lead(C(1), { world: wl, name: 'Zed Hidden Person' });
      const names = async (who: string, path: string) => JSON.stringify((await call('GET', path, who)).json);
      for (const who of [A(), C(1)]) { expect(await names(who, '/leads?q=Zed')).toContain('Zed Hidden Person'); }
      const homeBefore = (await call('GET', '/home', A())).json.data.tiles.newToday;
      await merge(A(), keep.id, drop.id);
      for (const who of [A(), M(), C(1)]) {
        expect(await names(who, '/leads?q=Zed')).toContain('Zed Keeper Person'); expect(await names(who, '/leads?q=Zed')).not.toContain('Zed Hidden Person');
        expect(await names(who, '/pipeline')).not.toContain('Zed Hidden Person'); expect(await names(who, '/inbox')).not.toContain('Zed Hidden Person');
      }
      expect((await call('GET', '/home', A())).json.data.tiles.newToday).toBe(homeBefore - 1);
      expect((await call('GET', `/leads/${drop.id}`, C(1))).status).toBe(404);   // an owner cannot open it any more
      const tbl = await asCaller(as(C(1)), (tx) => tx.query(`select id from public.leads where id = $1`, [drop.id])); expect(tbl.rows).toEqual([]);
      expect((await asCaller(as(A()), (tx) => tx.query(`select id from public.lead_list where id = $1`, [drop.id]))).rows).toEqual([]);
    } finally { w = saveW; }
  });
  it('stops automation: the open cycle closes as merged and one "stopped" hand-off is queued, but none when a person had already taken over', async () => {
    const a = await lead(C(1)); const b = await lead(C(1)); const t = await lead(C(1)); const k = await lead(C(1));
    for (const id of [a.id, t.id]) await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at) values ($1, $2, now())`, [w.businessId, id]);
    await call('POST', `/leads/${t.id}/take-over`, C(1)).catch(() => undefined);
    await admin.query(`update public.leads set taken_over_by = $2, taken_over_at = now() where id = $1`, [t.id, C(1)]);
    await merge(A(), k.id, a.id); await merge(A(), k.id, t.id); await merge(A(), k.id, b.id);
    expect((await q<any>(`select close_reason from public.follow_up_cycles where lead_id = $1`, [a.id])).map((r) => r.close_reason)).toEqual(['merged']);
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped' and control = 'human'`, [a.id])).toHaveLength(1);
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [t.id])).toHaveLength(0);   // taken over already: the engine was told then
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped'`, [b.id])).toHaveLength(1);   // no cycle, still told
  });
  it('writes a history line on each lead and one audit line, without phone or email, and tells the hidden lead\'s owner', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(2));
    await admin.query(`insert into public.notifications (business_id, user_id, lead_id, kind, title) values ($1, $2, $3, 'hot_lead', 'Hot')`, [w.businessId, C(2), drop.id]);
    await merge(M(), keep.id, drop.id);
    expect(await q<any>(`select title, actor_name from public.timeline_events where lead_id = $1 and kind = 'merge'`, [drop.id])).toEqual([{ title: `Merged into ${keep.name}`, actor_name: 'Sample manager' }]);
    expect(await q<any>(`select title from public.timeline_events where lead_id = $1 and kind = 'merge'`, [keep.id])).toEqual([{ title: `Merged in ${drop.name}` }]);
    const au = await q<any>(`select target, actor_id from public.audit_events where business_id = $1 and action = 'Merged leads'`, [w.businessId]);
    expect(au.filter((a: any) => a.target === `${drop.name} into ${keep.name}`)).toHaveLength(1);
    const all = JSON.stringify(await q(`select title, body from public.timeline_events where lead_id in ($1, $2)`, [keep.id, drop.id])) + JSON.stringify(au);
    expect(all).not.toMatch(/\+91|orig@example|9[0-9]{9}/);
    const notes = await q<any>(`select kind, title, lead_id, read_at from public.notifications where user_id = $1 and (kind = 'lead_merged' or lead_id = $2)`, [C(2), drop.id]);
    expect(notes.find((x: any) => x.title === `Lead merged: ${drop.name}`)).toMatchObject({ kind: 'lead_merged', lead_id: null });
    expect(JSON.stringify(await q(`select title, body from public.notifications where user_id = $1 and kind = 'lead_merged'`, [C(2)]))).not.toMatch(/\+91|9[0-9]{9}|orig@/);
    expect(notes.find((x: any) => x.kind === 'hot_lead').read_at).toBeTruthy();   // the old hot-lead notice no longer asks for attention
    // a person merging their own lead is not told about it
    const k2 = await lead(C(1)); const d2 = await lead(M()); await merge(M(), k2.id, d2.id);
    expect(await q(`select 1 from public.notifications where user_id = $1 and kind = 'lead_merged'`, [M()])).toEqual([]);
  });
  it('follows chains: merging a lead that has others merged into it points them all at the new lead', async () => {
    const a = await lead(C(1)); const b = await lead(C(1)); const c = await lead(C(1));
    await merge(A(), b.id, a.id); await merge(A(), c.id, b.id);
    expect([(await row(a.id)).merged_into, (await row(b.id)).merged_into, (await row(c.id)).merged_into]).toEqual([c.id, c.id, null]);
    expect((await call('GET', `/leads/${c.id}`, A())).json.data.mergedLeads.map((m: any) => m.id).sort()).toEqual([a.id, b.id].sort());
  });
  it('is serialised: two merges of the same pair, in either direction, at once leave exactly one winner', async () => {
    const a = await lead(C(1)); const b = await lead(C(1));
    const rs = await Promise.all([merge(A(), a.id, b.id), merge(M(), b.id, a.id), merge(A(), a.id, b.id)]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1); expect(rs.filter((r) => r.status === 422)).toHaveLength(2);
    expect([(await row(a.id)).merged_into, (await row(b.id)).merged_into].filter(Boolean)).toHaveLength(1);
    expect(await q(`select 1 from public.timeline_events where lead_id in ($1, $2) and kind = 'merge'`, [a.id, b.id])).toHaveLength(2);
  });
  it('waits for a lead that is being changed by someone else instead of racing past', async () => {
    const a = await lead(C(1)); const b = await lead(C(1));
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select 1 from public.leads where id = $1 for update`, [b.id]);
      let done = false; const p = merge(A(), a.id, b.id).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 700)); const waited = !done;
      await c.query('commit'); expect((await p).status).toBe(200); expect(waited).toBe(true);
    } finally { c.release(); }
  });
});

describe('a merged lead cannot be written to', () => {
  it('refuses every change a person can make through the app, and shows nothing changed', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(1)); await merge(A(), keep.id, drop.id);
    const attempts: [string, string, unknown][] = [
      ['POST', `/leads/${drop.id}/owner`, { ownerId: C(2) }], ['PUT', `/leads/${drop.id}`, { name: 'New Name Here', email: '', language: 'en', courseId: null }],
      ['POST', `/leads/${drop.id}/notes`, { body: 'hello' }], ['POST', `/leads/${drop.id}/todos`, { kind: 'call', body: 'x', dueAt: new Date(Date.now() + 3_600_000).toISOString() }],
      ['POST', `/leads/${drop.id}/take-over`, {}], ['PUT', `/leads/${drop.id}/stage`, { stage: 'lost' }], ['POST', `/leads/${drop.id}/reveal-phone`, {}],
    ];
    for (const who of [A(), M(), C(1)]) for (const [m, p, b] of attempts) { const r = await call(m, p, who, b); expect([r.status, p].join(' '), `${who} ${m} ${p}`).toMatch(/^(403|404) /); }
    const d = await row(drop.id); expect([d.owner_id, d.customer_name, d.stage, d.taken_over_by]).toEqual([C(1), drop.name, 'new_lead', null]);
    expect(await q(`select 1 from public.lead_notes where lead_id = $1`, [drop.id])).toEqual([]); expect(await q(`select 1 from public.lead_todos where lead_id = $1`, [drop.id])).toEqual([]);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and kind <> 'merge' and kind <> 'created' and kind <> 'assignment'`, [drop.id])).toEqual([]);
  });
  it('refuses a person\'s direct writes to every table of a merged lead, but not the service role\'s own plumbing', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(1)); await merge(A(), keep.id, drop.id);
    const msg = (await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status) values ($1, $2, 'out', 'old', 'human', 'sent') returning id`, [w.businessId, drop.id])).rows[0].id;
    const asPerson = async (sql: string, args: unknown[]) => { const c = await admin.connect(); try { await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(as(A()))]); await c.query(sql, args); } finally { await c.query('rollback'); c.release(); } };
    const ins = (t: string, cols: string, vals: string) => `insert into public.${t} (business_id, lead_id, ${cols}) values ($1, $2, ${vals})`;
    const bl = [w.businessId, drop.id];
    const tries: [string, unknown[], string][] = [
      [ins('timeline_events', 'kind, actor_name, title', `'note', 'x', 'y'`), bl, 'timeline'], [ins('lead_notes', 'author_name, body', `'x', 'y'`), bl, 'notes'],
      [ins('ai_calls', 'attempt, status', `1, 'in_progress'`), bl, 'calls'], [ins('messages', 'direction, body, sender', `'out', 'x', 'human'`), bl, 'messages'],
      [ins('follow_up_cycles', 'started_at', `now()`), bl, 'cycles'], [ins('counselling_sessions', 'kind, starts_at, status, booked_via', `'counselling', now() + interval '1 day', 'scheduled', 'counsellor'`), bl, 'sessions'],
      [ins('lead_todos', 'kind, body, due_at, created_by_name', `'call', 'x', now() + interval '1 day', 'x'`), bl, 'todos'],
      [`update public.leads set next_step = 'x' where id = $1`, [drop.id], 'lead'], [`update public.messages set status = 'failed' where id = $1`, [msg], 'message update'],
    ];
    for (const [sql, args, label] of tries) await expect(asPerson(sql, args).catch((e) => { throw new Error(label + ': ' + e.message.split('\n')[0]); }), label).rejects.toThrow(/Lead not found/);
    // the service role (sending queued messages and the like) is not a person
    const c = await admin.connect(); try { await c.query('begin'); await c.query(`update public.messages set status = 'failed' where id = $1`, [msg]); await c.query('commit'); } finally { c.release(); }
    expect((await q<any>(`select status from public.messages where id = $1`, [msg]))[0].status).toBe('failed');
  });
  it('keeps the engine\'s results for a merged lead but does not apply them', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(1)); await merge(A(), keep.id, drop.id);
    const payload = { type: 'call.started', lead_id: drop.id, attempt: 1, occurred_at: new Date().toISOString() };
    const ev = await asService((tx) => tx.query<{ id: string }>(`select id from public.record_engine_event($1, $2, $3::jsonb)`, [`evt-merged-${drop.id}`, drop.id, JSON.stringify(payload)])).then((r) => r.rows[0]!.id);
    expect(await asService((tx) => tx.query<{ r: string }>(`select public.apply_engine_event($1, '{}'::jsonb) as r`, [ev])).then((r) => r.rows[0]!.r)).toBe('ignored');
    expect((await q<any>(`select result from public.engine_events where id = $1`, [ev]))[0].result).toBe('ignored');
    expect(await q(`select 1 from public.ai_calls where lead_id = $1`, [drop.id])).toEqual([]);
    // and an ordinary lead is still applied
    const ok = await lead(C(1)); const p2 = { ...payload, lead_id: ok.id };
    const ev2 = await asService((tx) => tx.query<{ id: string }>(`select id from public.record_engine_event($1, $2, $3::jsonb)`, [`evt-ok-${ok.id}`, ok.id, JSON.stringify(p2)])).then((r) => r.rows[0]!.id);
    expect(await asService((tx) => tx.query<{ r: string }>(`select public.apply_engine_event($1, '{}'::jsonb) as r`, [ev2])).then((r) => r.rows[0]!.r)).toBe('applied');
  });
  it('is not callable by signed-out callers or the app\'s users for the private pieces', async () => {
    const l = await lead(C(1));
    for (const sql of [`select public.merge_leads('${l.id}', '${l.id}')`, `select public.unmerge_lead('${l.id}')`, `select public.merge_candidates('${l.id}', 'ab')`, `select public.merged_leads_of('${l.id}')`, `select public.merged_lead_head('${l.id}')`, `select public.apply_engine_event('${l.id}', '{}')`]) {
      const c = await admin.connect(); try { await c.query('begin'); await c.query('set local role anon'); await expect(c.query(sql), sql).rejects.toThrow(/permission denied/); } finally { await c.query('rollback'); c.release(); }
    }
    for (const sql of [`select public.apply_engine_event('${l.id}', '{}')`, `select private.apply_engine_event_inner('${l.id}', '{}')`, `select private.guard_merged_lead()`]) await expect(asCaller(as(A()), (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    await expect(asCaller(as(A()), (tx) => tx.query(`update public.leads set merged_into = null where id = $1`, [l.id]))).rejects.toThrow(/permission denied/);
  });
});

describe('capture and add-by-hand after a merge', () => {
  it('treats an enquiry on a merged lead\'s number as an enquiry on the lead that stayed, creating nothing', async () => {
    const ph = phoneNo(); const keep = await lead(C(1), { phone: phoneNo() }); const drop = await lead(C(1), { phone: ph });
    await merge(A(), keep.id, drop.id);
    const before = (await q<any>(`select count(*)::int n from public.leads where business_id = $1`, [w.businessId]))[0].n;
    const r = await post(w.source, { name: 'Again Person', phone: ph, course: 'CA', message: 'Hello again' }); expect(r.status).toBe(202);
    expect((await q<any>(`select count(*)::int n from public.leads where business_id = $1`, [w.businessId]))[0].n).toBe(before);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title like 'Enquired again via %'`, [keep.id])).toHaveLength(1);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title like 'Enquired again via %'`, [drop.id])).toHaveLength(0);
    const hand = await call('POST', '/leads', A(), { name: 'Typed Again', phone: ph, courseId: w.courses['CA'], confirmed: true });
    expect(hand.status).toBe(200); expect(hand.json.data).toMatchObject({ created: false, duplicate: { visible: true, leadId: keep.id } });
  });
  it('does not count a merged lead towards a counsellor\'s open-lead limit, the Team count or the lead source counts', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const c1 = wl.people.c1!.id; await admin.query(`update public.businesses set max_open_leads = 5 where id = $1`, [wl.businessId]);
      const ls = []; for (let i = 0; i < 5; i++) ls.push(await lead(c1, { world: wl }));
      const people = async () => (await call('GET', '/leads/assignees', wl.people.admin!.id)).json.data.people.find((p: any) => p.id === c1);
      expect((await people()).atLimit).toBe(true);
      const keep = await lead(null, { world: wl }); await merge(wl.people.admin!.id, keep.id, ls[0]!.id);
      expect((await people()).atLimit).toBe(false);
      expect((await asCaller(as(wl.people.admin!.id), (tx) => tx.query(`select public.team_open_leads($1) as n`, [c1]))).rows[0].n).toBe(4);   // five owned, one merged
      const src = await asCaller(as(wl.people.admin!.id), (tx) => tx.query(`select leads_30d from public.lead_source_overview() where source_id = $1`, [wl.source.id]));
      expect(src.rows[0].leads_30d).toBe(5);   // six arrived, one merged
    } finally { w = saveW; }
  });
});

describe('reading a merged lead', () => {
  it('lets a manager or admin read it read-only with the number masked, and nobody else', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(2), { phone: '9811122233' }); await merge(M(), keep.id, drop.id);
    await admin.query(`insert into public.lead_notes (business_id, lead_id, author_name, body) values ($1, $2, 'x', 'an old note')`, [w.businessId, drop.id]);
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender) values ($1, $2, 'in', 'old chat', 'lead')`, [w.businessId, drop.id]);
    for (const who of [A(), M()]) {
      const r = await call('GET', `/leads/${drop.id}`, who); expect(r.status).toBe(200);
      expect(r.json.data.merged).toMatchObject({ intoId: keep.id, intoName: keep.name, mergedByName: 'Sample manager' });
      expect(r.json.data.lead.phoneMasked).toBe(true); expect(r.json.data.lead.phone).not.toContain('9811122233'); expect(r.json.data.lead.phone).toMatch(/•/);
      expect(r.json.data.notes.map((x: any) => x.body)).toEqual(['an old note']); expect(r.json.data.messages.map((x: any) => x.body)).toEqual(['old chat']);
      expect(r.json.data.timeline.length).toBeGreaterThan(0); expect(r.json.data.mergedLeads).toEqual([]);
    }
    expect((await call('GET', `/leads/${drop.id}`, C(2))).status).toBe(404); expect((await call('GET', `/leads/${drop.id}`, C(1))).status).toBe(404);
    expect((await call('GET', `/leads/${drop.id}`, other.people.admin!.id)).status).toBe(404); expect((await call('GET', `/leads/${drop.id}`, null)).status).toBe(401);
    expect((await call('GET', `/leads/${keep.id}`, A())).json.data.merged).toBeNull();
  });
  it('shows what was merged into a lead to everyone who can see that lead, and nothing sensitive', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(2), { course: 'ACCA' }); await merge(A(), keep.id, drop.id);
    for (const who of [A(), C(1)]) {
      const m = (await call('GET', `/leads/${keep.id}`, who)).json.data.mergedLeads; expect(m).toHaveLength(1);
      expect(m[0]).toMatchObject({ id: drop.id, name: drop.name, courseName: 'ACCA', stage: 'new_lead', mergedByName: 'Sample admin' }); expect(Object.keys(m[0]).sort()).toEqual(['courseName', 'id', 'isSample', 'mergedAt', 'mergedByName', 'name', 'stage']);
    }
    expect((await call('GET', `/leads/${keep.id}`, C(2))).status).toBe(404);   // the other counsellor still cannot see the lead that stayed
  });
});

describe('finding the other lead', () => {
  it('puts the same phone first, searches by name with a percent sign as plain text, and leaves out itself, merged, other-business and sample/real mixes', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const adm = wl.people.admin!.id; const ph = phoneNo();
      const me = await lead(null, { world: wl, name: 'Pri Needle Person', phone: ph });
      const same = await lead(null, { world: wl, name: 'Totally Different Person', phone: ph, course: 'CLAT' });
      const byName = await lead(null, { world: wl, name: 'Another Needle Person' }); const hidden = await lead(null, { world: wl, name: 'Hidden Needle Person' });
      await lead(null, { world: wl, name: 'Percent 100%% Person' }); await lead(null, { world: wl, name: 'Under__score Person' });
      await lead(null, { world: wl, name: 'Real Needle Person', sample: false }); await lead(null, { world: other, name: 'Foreign Needle Person' });
      await merge(adm, byName.id, hidden.id);
      const find = async (qs: string) => (await call('GET', `/leads/${me.id}/merge-candidates${qs}`, adm)).json.data.candidates as any[];
      expect((await find('')).map((c) => c.id)).toEqual([same.id]);
      const r = await find('?q=needle'); expect(r.map((c) => c.id)).toEqual([same.id, byName.id]);   // (the percent and underscore leads do not contain "needle") expect(r[0].samePhone).toBe(true); expect(r[1].samePhone).toBe(false);
      expect(Object.keys(r[0]).sort()).toEqual(['courseName', 'createdAt', 'id', 'isSample', 'name', 'ownerName', 'phone', 'samePhone', 'stage']); expect(r[0].phone).toMatch(/•/); expect(JSON.stringify(r)).not.toContain(ph);
      expect(await find('?q=%25')).toHaveLength(1); expect(await find('?q=x')).toHaveLength(1);
      expect((await find('?q=%25%25')).map((c) => c.name)).toEqual(['Totally Different Person', 'Percent 100%% Person']);   // two percent signs match only a name that has them
      expect((await find('?q=__')).map((c) => c.name)).toEqual(['Totally Different Person', 'Under__score Person']);   // and two underscores likewise, not any two letters   // a percent sign matches nothing extra; one letter is too short
      expect((await call('GET', `/leads/${hidden.id}/merge-candidates`, adm)).status).toBe(403);   // not for a merged lead
      expect((await call('GET', `/leads/not-an-id/merge-candidates`, adm)).status).toBe(404);
      expect((await call('GET', `/leads/${me.id}/merge-candidates?q=${'x'.repeat(100)}`, adm)).status).toBe(422);
    } finally { w = saveW; }
  });
  it('shows at most 8', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try { const me = await lead(null, { world: wl, name: 'Cap Me Person' }); for (let i = 0; i < 10; i++) await lead(null, { world: wl, name: `Cap Many Person ${i}` });
      const samePh = await lead(null, { world: wl, name: 'Zed Unrelated', phone: (await q<any>(`select phone_e164 from public.leads where id = $1`, [me.id]))[0].phone_e164.replace('+91', ''), course: 'CLAT' });   // newest of all
      const got = (await call('GET', `/leads/${me.id}/merge-candidates?q=cap`, wl.people.admin!.id)).json.data.candidates;
      expect(got).toHaveLength(8); expect(got[0].id).toBe(samePh.id);   // the same number is kept and first even when it is the newest and there are more than eight
    } finally { w = saveW; }
  });
});

describe('undoing a merge', () => {
  it('brings the lead back unchanged, keeps its automation stopped, and writes history and audit lines', async () => {
    const keep = await lead(C(1)); const drop = await lead(C(2)); await admin.query(`insert into public.follow_up_cycles (business_id, lead_id, started_at) values ($1, $2, now())`, [w.businessId, drop.id]);
    await merge(A(), keep.id, drop.id); const before = await row(drop.id);
    const r = await call('POST', `/leads/${drop.id}/unmerge`, M()); expect(r.status).toBe(200); expect(r.json.data.changed).toBe(true);
    const d = await row(drop.id); expect([d.merged_into, d.merged_at, d.merged_by, d.merged_by_name]).toEqual([null, null, null, null]); expect([d.owner_id, d.stage, d.customer_name]).toEqual([before.owner_id, before.stage, before.customer_name]);
    expect((await call('GET', `/leads/${drop.id}`, C(2))).status).toBe(200); expect((await call('GET', `/leads/${keep.id}`, A())).json.data.mergedLeads).toEqual([]);
    expect((await q<any>(`select close_reason, closed_at is not null as closed from public.follow_up_cycles where lead_id = $1`, [drop.id]))).toEqual([{ close_reason: 'merged', closed: true }]);   // not restarted
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title = 'Merge undone' and body like '%stay stopped%'`, [drop.id])).toHaveLength(1);
    expect(await q(`select 1 from public.timeline_events where lead_id = $1 and title = $2`, [keep.id, `Merge undone for ${drop.name}`])).toHaveLength(1);
    expect(await q(`select 1 from public.audit_events where business_id = $1 and action = 'Undid a merge' and target = $2`, [w.businessId, drop.name])).toHaveLength(1);
    expect((await call('POST', `/leads/${drop.id}/unmerge`, M())).json.data.changed).toBe(false);   // not merged any more: a quiet no-op
    expect((await merge(A(), keep.id, drop.id)).status).toBe(200);   // and it can be merged again
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1 and reason = 'stopped' and control = 'human'`, [drop.id])).toHaveLength(1);   // without a second "stop" being queued
  });
  it('refuses a counsellor, another business and a bad id, and re-points nothing wrongly after a chain', async () => {
    const keep = await lead(C(1)); const d = await lead(C(1)); await merge(A(), keep.id, d.id);
    expect((await call('POST', `/leads/${d.id}/unmerge`, C(1))).status).toBe(403); expect((await call('POST', `/leads/${d.id}/unmerge`, other.people.admin!.id)).status).toBe(403);
    expect((await call('POST', `/leads/x/unmerge`, A())).status).toBe(404); expect((await row(d.id)).merged_into).toBe(keep.id);
    const a = await lead(C(1)); const b = await lead(C(1)); const c = await lead(C(1)); await merge(A(), b.id, a.id); await merge(A(), c.id, b.id);
    await call('POST', `/leads/${b.id}/unmerge`, A());   // b returns; a stays merged, now into c (where it was re-pointed)
    expect([(await row(a.id)).merged_into, (await row(b.id)).merged_into]).toEqual([c.id, null]);
  });
});

describe('edges found by deliberate breaks', () => {
  it('refuses a suspended manager, and does not tell a suspended owner', async () => {
    const wl = await makeWorld({ counsellors: 2 }); const saveW = w; w = wl;
    try {
      const keep = await lead(null, { world: wl }); const drop = await lead(wl.people.c2!.id, { world: wl });
      await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [wl.people.manager!.id]);
      expect((await merge(wl.people.manager!.id, keep.id, drop.id)).status).toBe(403);
      expect((await row(drop.id)).merged_into).toBeNull();
      await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [wl.people.c2!.id]);
      expect((await merge(wl.people.admin!.id, keep.id, drop.id)).status).toBe(200);
      expect(await q(`select 1 from public.notifications where user_id = $1 and kind = 'lead_merged'`, [wl.people.c2!.id])).toEqual([]);
    } finally { w = saveW; }
  });
  it('counts only merges in the last hour towards the limit of 30', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const mg = wl.people.manager!.id;
      await admin.query(`insert into public.audit_events (business_id, actor_id, action, target, at) select $1, $2, 'Merged leads', 'x into y', now() - interval '2 hours' from generate_series(1, 30)`, [wl.businessId, mg]);
      await admin.query(`insert into public.audit_events (business_id, actor_id, action, target, at) select $1, $2, 'Added a to-do', 'x', now() from generate_series(1, 30)`, [wl.businessId, mg]);
      const a = await lead(null, { world: wl }); const b = await lead(null, { world: wl });
      expect((await merge(mg, a.id, b.id)).status).toBe(200);   // old merges and other actions do not count
    } finally { w = saveW; }
  });
  it('refuses while a confirmed session or a message being sent is on the lead to hide', async () => {
    const keep = await lead(C(1)); const d1 = await lead(C(1)); const d2 = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() + interval '2 days', 'confirmed', 'counsellor', false)`, [w.businessId, d1.id]);
    expect((await merge(A(), keep.id, d1.id)).status).toBe(422);
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status) values ($1, $2, 'out', 'hello', 'human', 'sending')`, [w.businessId, d2.id]);
    expect((await merge(A(), keep.id, d2.id)).status).toBe(422);
    // finished sessions and sent messages do not stop a merge
    const d3 = await lead(C(1));
    await admin.query(`insert into public.counselling_sessions (business_id, lead_id, kind, starts_at, status, booked_via, simulated) values ($1, $2, 'counselling', now() - interval '2 days', 'completed', 'counsellor', false)`, [w.businessId, d3.id]);
    await admin.query(`insert into public.messages (business_id, lead_id, direction, body, sender, status) values ($1, $2, 'out', 'hello', 'human', 'sent')`, [w.businessId, d3.id]);
    expect((await merge(A(), keep.id, d3.id)).status).toBe(200);
  });
  it('waits when the lead that stays is the one being changed, and does not deadlock when two people merge the same pair in opposite directions', async () => {
    const saveW = w; w = await makeWorld({ counsellors: 2 });   // its own people, so the 30-an-hour limit of the shared ones is not touched
    try {
    const a = await lead(C(1)); const b = await lead(C(1));
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select 1 from public.leads where id = $1 for update`, [a.id]);
      let done = false; const p = merge(A(), a.id, b.id).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 700)); const waited = !done;
      await c.query('commit'); expect((await p).status).toBe(200); expect(waited).toBe(true);
    } finally { c.release(); }
    // Locks are taken lowest id first whichever way round the merge is asked, so two opposite merges cannot deadlock.
    for (const keepIsLow of [true, false]) {
      const p1 = await lead(C(1)); const p2 = await lead(C(1)); const [lo, hi] = p1.id < p2.id ? [p1, p2] : [p2, p1];
      const holder = await admin.connect(); const probe = await admin.connect();
      try {
        await holder.query('begin'); await holder.query(`select 1 from public.leads where id = $1 for update`, [hi.id]);
        const pm = keepIsLow ? merge(A(), lo.id, hi.id) : merge(A(), hi.id, lo.id);
        await new Promise((r) => setTimeout(r, 600));
        await probe.query('begin');
        await expect(probe.query(`select 1 from public.leads where id = $1 for update nowait`, [lo.id])).rejects.toThrow(/could not obtain lock/);   // already held by the merge, waiting for the higher one
        await probe.query('rollback');
        await holder.query('commit'); expect((await pm).status).toBe(200);
      } finally { holder.release(); probe.release(); }
    }
    for (let i = 0; i < 6; i++) {
      const x = await lead(C(1)); const y = await lead(C(1));
      const rs = await Promise.all([merge(A(), x.id, y.id), merge(M(), y.id, x.id)]);
      expect(rs.map((r) => r.status).sort(), 'round ' + i).toEqual([200, 422]);
    }
    } finally { w = saveW; }
  });
  it('lets the round-robin and the open-lead limit ignore a merged lead', async () => {
    const wl = await makeWorld({ counsellors: 1 }); const saveW = w; w = wl;
    try {
      const c1 = wl.people.c1!.id; await admin.query(`update public.businesses set max_open_leads = 5 where id = $1`, [wl.businessId]);
      const owned = []; for (let i = 0; i < 5; i++) owned.push(await lead(c1, { world: wl })); const a = owned[0]!; const keep = await lead(null, { world: wl });
      await post(wl.source, { name: 'Full Person', phone: phoneNo(), course: 'CA' });
      expect((await q<any>(`select owner_id from public.leads where customer_name = 'Full Person'`))[0].owner_id).toBeNull();   // c1 is at the limit
      await merge(wl.people.admin!.id, keep.id, a.id);
      await post(wl.source, { name: 'Free Person', phone: phoneNo(), course: 'CA' });
      expect((await q<any>(`select owner_id from public.leads where customer_name = 'Free Person'`))[0].owner_id).toBe(c1);   // not any more
      const stats = await asCaller(as(wl.people.admin!.id), (tx) => tx.query(`select leads_30d from public.lead_source_stats() where source_id = $1`, [wl.source.id]));
      expect(stats.rows[0].leads_30d).toBe(7);   // eight arrived, one merged
    } finally { w = saveW; }
  });
  it('shows what was merged into a lead only to people who can see that lead, even straight from the database', async () => {
    const saveW = w; w = await makeWorld({ counsellors: 2 });   // its own people, so the 30-an-hour limit of the shared ones is not touched
    try {
    const keep = await lead(C(1)); const drop = await lead(C(1)); await merge(A(), keep.id, drop.id);
    await expect(asCaller(as(C(2)), (tx) => tx.query(`select public.merged_leads_of($1)`, [keep.id]))).rejects.toThrow(/Lead not found/);
    expect((await asCaller(as(C(1)), (tx) => tx.query(`select public.merged_leads_of($1) as r`, [keep.id]))).rows[0].r).toHaveLength(1);
    await expect(asService((tx) => tx.query(`select private.apply_engine_event_inner('${keep.id}', '{}')`))).rejects.toThrow(/permission denied/);
    } finally { w = saveW; }
  });
});
