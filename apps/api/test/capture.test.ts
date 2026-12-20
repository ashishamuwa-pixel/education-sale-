import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { admin, addSource, leadsOf, makeWorld, post, type World } from './support/helpers';
import { closePool } from '../src/db';

let w: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 3 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('capture endpoint', () => {
  it('saves a lead with a clean phone, a matched course and a language', async () => {
    const res = await post(w.source, { name: '  Riya Mehta ', phone: '98765 43210', email: 'riya@example.test', course: 'CLAT', language: 'Marathi', message: 'Fees?', junk: 'dropped' });
    expect(res.status).toBe(202);
    const [lead] = await leadsOf(w.businessId);
    expect(lead).toMatchObject({ customer_name: 'Riya Mehta', phone_e164: '+919876543210', language: 'mr', course_id: w.courses.CLAT, source: 'website_form', stage: 'new_lead' });
    expect(lead.enquiry).toEqual({ message: 'Fees?' });
    const tl = await admin.query(`select kind, title, actor_name from public.timeline_events where lead_id = $1 and kind = 'created'`, [lead.id]);
    expect(tl.rows[0]).toMatchObject({ title: 'Received from Website form', actor_name: 'Lead capture' });
    const ev = await admin.query(`select payload, result from public.capture_events where lead_id = $1`, [lead.id]);
    expect(ev.rows[0].result).toBe('created');
    expect(ev.rows[0].payload).not.toHaveProperty('junk');
  });

  it('treats the same phone and course as one person, and answers the same way', async () => {
    const a = await post(w.source, { name: 'Dup One', phone: '9000000001', course: 'CA' });
    const b = await post(w.source, { name: 'Dup One again', phone: '+91 90000 00001', course: 'chartered accountancy' });
    expect(a.status).toBe(202); expect(b.status).toBe(202);
    expect(await b.json()).toEqual(await a.json());
    const rows = (await leadsOf(w.businessId)).filter((l) => l.phone_e164 === '+919000000001');
    expect(rows).toHaveLength(1);
    const note = await admin.query(`select title from public.timeline_events where lead_id = $1 and title like 'Enquired again%'`, [rows[0].id]);
    expect(note.rows).toHaveLength(1);
  });

  it('makes a new lead when a known number asks about another course, and attaches to it when no course is named', async () => {
    await post(w.source, { name: 'Two Courses', phone: '9000000002', course: 'CA' });
    await post(w.source, { name: 'Two Courses', phone: '9000000002', course: 'ACCA' });
    await post(w.source, { name: 'Two Courses', phone: '9000000002' });
    const rows = (await leadsOf(w.businessId)).filter((l) => l.phone_e164 === '+919000000002');
    expect(rows).toHaveLength(2);
  });

  it('keeps a lead whose course it does not recognise, and records what was typed', async () => {
    await post(w.source, { name: 'Odd Course', phone: '9000000003', course: 'Basket weaving' });
    const l = (await leadsOf(w.businessId)).find((x) => x.phone_e164 === '+919000000003');
    expect(l.course_id).toBeNull();
    expect(l.enquiry.course_text).toBe('Basket weaving');
  });

  it('uses the source default course when none is named', async () => {
    const src = await addSource(w, 'google_business_profile', 'Google Business Profile');
    await admin.query(`update public.lead_sources set course_id = $1 where id = $2`, [w.courses.ACCA, src.id]);
    await post(src, { name: 'Default Course', phone: '9000000004' });
    const l = (await leadsOf(w.businessId)).find((x) => x.phone_e164 === '+919000000004');
    expect(l.course_id).toBe(w.courses.ACCA);
  });

  it('accepts a phone-only lead (WhatsApp click-to-chat) with a placeholder name', async () => {
    const src = await addSource(w, 'whatsapp_click_to_chat', 'WhatsApp click-to-chat');
    expect((await post(src, { phone: '9000000005' })).status).toBe(202);
    const l = (await leadsOf(w.businessId)).find((x) => x.phone_e164 === '+919000000005');
    expect(l.customer_name).toBe('Lead 0005');
    expect(l.source).toBe('whatsapp_click_to_chat');
  });

  it('accepts an international number with its country code', async () => {
    expect((await post(w.source, { name: 'Dubai Parent', phone: '+971 50 123 4567' })).status).toBe(202);
    expect((await leadsOf(w.businessId)).some((l) => l.phone_e164 === '+971501234567')).toBe(true);
  });

  it('refuses a bad phone with 422 and saves no lead', async () => {
    const before = (await leadsOf(w.businessId)).length;
    const res = await post(w.source, { name: 'No Phone', phone: '12345' });
    expect(res.status).toBe(422);
    expect((await res.json()).error.field).toBe('phone');
    expect((await post(w.source, { name: 'Nothing' })).status).toBe(422);
    expect((await leadsOf(w.businessId)).length).toBe(before);
    const ev = await admin.query(`select count(*)::int n from public.capture_events where source_id = $1 and result = 'invalid'`, [w.source.id]);
    expect(ev.rows[0].n).toBeGreaterThanOrEqual(2);
  });

  it('refuses a wrong secret, a missing secret, an unknown source and a turned-off source; counts the refusal and stores nothing', async () => {
    const before = (await leadsOf(w.businessId)).length;
    const wrong = await post(w.source, { name: 'Intruder', phone: '9111111111' }, 'not-the-secret');
    expect(wrong.status).toBe(401);
    expect((await app401(`/api/v1/capture/${w.source.id}`)).status).toBe(401);
    expect((await post({ id: '00000000-0000-4000-8000-000000000000', secret: 'x' }, { phone: '9111111111' })).status).toBe(401);
    const off = await addSource(w, 'meta_lead_ads', 'Meta Lead Ads');
    await admin.query(`update public.lead_sources set active = false where id = $1`, [off.id]);
    expect((await post(off, { name: 'Off', phone: '9111111112' })).status).toBe(401);
    expect((await leadsOf(w.businessId)).length).toBe(before);
    const ev = await admin.query(`select payload from public.capture_events where source_id = $1 and result = 'refused'`, [w.source.id]);
    expect(ev.rows.length).toBeGreaterThanOrEqual(1);
    expect(ev.rows[0].payload).toEqual({});
  });

  it('has no posting address for the CSV import source', async () => {
    const csv = await addSource(w, 'csv_import', 'CSV import');
    expect((await post(csv, { name: 'Csv', phone: '9111111113' })).status).toBe(401);
  });

  it('creates exactly one lead when the same enquiry arrives ten times at once', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => post(w.source, { name: 'Racer', phone: '9222222222', course: 'CA' })));
    expect(results.every((r) => r.status === 202)).toBe(true);
    expect((await leadsOf(w.businessId)).filter((l) => l.phone_e164 === '+919222222222')).toHaveLength(1);
  });

  // Deterministic: transaction A has captured the phone but not committed. B (same phone) must wait for A, then see its lead.
  it('makes a second capture of the same phone wait for the first to commit, then report a duplicate', async () => {
    const run = async (c: import('pg').PoolClient) => (await c.query(`select * from public.capture_lead($1, '{"name":"Held","phone":"9333333333"}'::jsonb)`, [w.source.id])).rows[0];
    const a = await admin.connect(); const b = await admin.connect();
    try {
      for (const c of [a, b]) { await c.query('begin'); await c.query('set local role service_role'); }
      expect((await run(a)).result).toBe('created');
      let bDone = false;
      const bResult = run(b).then((r) => { bDone = true; return r; });
      await new Promise((r) => setTimeout(r, 400));
      expect(bDone).toBe(false);          // still waiting on A's lock
      await a.query('commit');
      expect((await bResult).result).toBe('duplicate');
      await b.query('commit');
    } finally { a.release(); b.release(); }
    expect((await leadsOf(w.businessId)).filter((l) => l.phone_e164 === '+919333333333')).toHaveLength(1);
  });
});

const app401 = async (path: string) => (await import('./support/helpers')).app.request(path, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });

describe('owner assignment', () => {
  it('shares new leads in turns between counsellors', async () => {
    const world = await makeWorld({ counsellors: 3 });
    for (let i = 0; i < 6; i++) await post(world.source, { name: `Turn ${i}`, phone: `93000000${10 + i}` });
    const owners = (await leadsOf(world.businessId)).map((l) => l.owner_id);
    const counts = new Map<string, number>();
    owners.forEach((o) => counts.set(o, (counts.get(o) ?? 0) + 1));
    expect([...counts.values()]).toEqual([2, 2, 2]);
    for (const o of counts.keys()) expect(['c1', 'c2', 'c3'].map((k) => world.people[k]!.id)).toContain(o);
  });

  it('never gives a lead to an admin or manager, a suspended counsellor, or someone at the open-lead limit', async () => {
    const world = await makeWorld({ counsellors: 2, maxOpen: 5 });
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [world.people.c2!.id]);
    for (let i = 0; i < 6; i++) await post(world.source, { name: `Limit ${i}`, phone: `93100000${10 + i}` });
    const leads = await leadsOf(world.businessId);
    expect(leads.filter((l) => l.owner_id === world.people.c1!.id)).toHaveLength(5);
    const unassigned = leads.filter((l) => l.owner_id === null);
    expect(unassigned).toHaveLength(1);
    const note = await admin.query(`select title from public.timeline_events where lead_id = $1 and kind = 'assignment'`, [unassigned[0].id]);
    expect(note.rows[0].title).toBe('Left unassigned');
  });

  it('leaves leads unassigned when the rule is manual', async () => {
    const world = await makeWorld({ counsellors: 2, rule: 'manual' });
    await post(world.source, { name: 'Manual', phone: '9320000001' });
    expect((await leadsOf(world.businessId))[0].owner_id).toBeNull();
  });

  it('does not count admitted or lost leads against the limit', async () => {
    const world = await makeWorld({ counsellors: 1, maxOpen: 5 });
    for (let i = 0; i < 5; i++) await post(world.source, { name: `Closing ${i}`, phone: `93300000${10 + i}` });
    await admin.query(`update public.leads set stage = 'lost' where business_id = $1`, [world.businessId]);
    await post(world.source, { name: 'Fresh', phone: '9330000099' });
    const fresh = (await leadsOf(world.businessId)).find((l) => l.customer_name === 'Fresh');
    expect(fresh.owner_id).toBe(world.people.c1!.id);
  });
});
