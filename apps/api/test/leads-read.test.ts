import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { resetEnvForTests } from '../src/env';
import { setEngineForTests } from '../src/engine';
import { admin, api, app, leadRow, makeWorld, post, q, startJourney, token, type World } from './support/helpers';

let w: World; let other: World;
const get = async (uid: string, path: string) => { const r = await api(uid, 'GET', path); return { status: r.status, body: await r.json() }; };
beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 });
  other = await makeWorld({ counsellors: 1 });
  const rows: [string, string, string][] = [['Aarav Shah', '9400000001', 'CA'], ['Bina 100%_Rao', '9400000002', 'CLAT'], ['Chirag Mehta', '9400000003', 'CA'], ['Dia Kulkarni', '9400000004', 'ACCA']];
  for (const [name, phone, course] of rows) await post(w.source, { name, phone, course, language: 'English' });
  await admin.query(`update public.leads set owner_id = null where business_id = $1 and customer_name = 'Dia Kulkarni'`, [w.businessId]);
  await admin.query(`update public.leads set stage = 'qualified', temperature = 'hot' where business_id = $1 and customer_name = 'Aarav Shah'`, [w.businessId]);
  await post(other.source, { name: 'Other Business', phone: '9499999998' });
});
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('GET /leads', () => {
  it('needs a sign-in', async () => {
    expect((await app.request('/api/v1/leads')).status).toBe(401);
    expect((await app.request('/api/v1/leads/filters')).status).toBe(401);
    expect((await app.request('/api/v1/me')).status).toBe(401);
  });

  it('a manager sees every lead of the business and none of another, newest activity first', async () => {
    const { body } = await get(w.people.manager!.id, '/leads');
    expect(body.data.total).toBe(4);
    expect(body.data.items.map((i: any) => i.name).sort()).toEqual(['Aarav Shah', 'Bina 100%_Rao', 'Chirag Mehta', 'Dia Kulkarni']);
    const times = body.data.items.map((i: any) => Date.parse(i.lastActivityAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
  });

  it('a counsellor sees their own leads and the unassigned pool, and the number is whole only on their own', async () => {
    const c1 = w.people.c1!.id;
    const { body } = await get(c1, '/leads');
    for (const i of body.data.items) expect([c1, null]).toContain(i.ownerId);
    const own = body.data.items.filter((i: any) => i.ownerId === c1); const rest = body.data.items.filter((i: any) => i.ownerId !== c1);
    expect(own.length).toBeGreaterThan(0);
    for (const i of own) { expect(i.phoneMasked).toBe(false); expect(i.phone).toMatch(/^\+91\d{10}$/); }
    for (const i of rest) { expect(i.phoneMasked).toBe(true); expect(i.phone).not.toMatch(/\d{10}/); }
  });

  it('never returns the raw phone for anyone else, anywhere in the payload', async () => {
    const mgr = await api(w.people.manager!.id, 'GET', '/leads');
    const text = await mgr.text();
    for (const n of ['9400000001', '9400000002', '9400000003', '9400000004']) expect(text).not.toContain(n);
  });

  it('filters by stage, temperature, course, owner and source, and counts per stage ignore the stage filter', async () => {
    const m = w.people.manager!.id;
    expect((await get(m, '/leads?stage=qualified')).body.data.items.map((i: any) => i.name)).toEqual(['Aarav Shah']);
    expect((await get(m, '/leads?temperature=hot')).body.data.total).toBe(1);
    const ca = (await get(m, `/leads?courseId=${w.courses.CA}`)).body.data;
    expect(ca.items.map((i: any) => i.name).sort()).toEqual(['Aarav Shah', 'Chirag Mehta']);
    expect((await get(m, '/leads?owner=unassigned')).body.data.items.map((i: any) => i.name)).toEqual(['Dia Kulkarni']);
    expect((await get(m, '/leads?source=website_form')).body.data.total).toBe(4);
    expect((await get(m, '/leads?source=meta_lead_ads')).body.data.total).toBe(0);
    const staged = (await get(m, '/leads?stage=qualified')).body.data;
    expect(staged.stageCounts).toMatchObject({ qualified: 1, new_lead: 3, lost: 0 });
    expect((await get(w.people.c1!.id, '/leads?owner=me')).body.data.items.every((i: any) => i.ownerId === w.people.c1!.id)).toBe(true);
  });

  it('searches by name as plain text: % and _ are not wildcards', async () => {
    const m = w.people.manager!.id;
    expect((await get(m, '/leads?q=chirag')).body.data.items.map((i: any) => i.name)).toEqual(['Chirag Mehta']);
    expect((await get(m, '/leads?q=100%25_')).body.data.items.map((i: any) => i.name)).toEqual(['Bina 100%_Rao']);
    expect((await get(m, '/leads?q=%25')).body.data.items.map((i: any) => i.name)).toEqual(['Bina 100%_Rao']);
    expect((await get(m, `/leads?q=${encodeURIComponent("x'; drop table leads;--")}`)).body.data.total).toBe(0);
    expect((await q(`select count(*)::int as n from public.leads`))[0].n).toBeGreaterThan(0);
  });

  it('pages, and refuses nonsense with 422', async () => {
    const m = w.people.manager!.id;
    const p1 = (await get(m, '/leads?pageSize=3&page=1')).body.data; const p2 = (await get(m, '/leads?pageSize=3&page=2')).body.data;
    expect(p1.items).toHaveLength(3); expect(p2.items).toHaveLength(1); expect(p1.total).toBe(4);
    expect(new Set([...p1.items, ...p2.items].map((i: any) => i.id)).size).toBe(4);
    for (const bad of ['stage=nope', 'temperature=lukewarm', 'courseId=abc', 'pageSize=500', 'page=0', 'owner=somebody']) expect((await get(m, '/leads?' + bad)).status, bad).toBe(422);
  });

  it('a suspended person sees nothing', async () => {
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [w.people.c2!.id]);
    expect((await get(w.people.c2!.id, '/leads')).body.data.total).toBe(0);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [w.people.c2!.id]);
  });
});

describe('GET /leads/:id', () => {
  it('returns the whole story of a lead after its journey, with everything simulated marked so', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T13:00:00'));
    const lead = await leadRow(j.leadId);
    const { status, body } = await get(lead.owner_id, `/leads/${j.leadId}`);
    expect(status).toBe(200);
    const d = body.data;
    expect(d.lead).toMatchObject({ id: j.leadId, stage: 'counselling_booked', temperature: 'hot', phoneMasked: false, courseName: 'CA', lastCallOutcome: 'interested_now' });
    expect(d.calls).toHaveLength(1);
    expect(d.calls[0]).toMatchObject({ attempt: 1, status: 'answered', outcome: 'interested_now', simulated: true });
    expect(d.calls[0].transcript).toContain('AI:');
    expect(d.messages.map((m: any) => m.template ?? 'reply')).toEqual(['thank_you_brochure', 'slot_offer', 'reply', 'slot_confirmed']);
    expect(d.messages.every((m: any) => m.simulated)).toBe(true);
    expect(d.sessions).toHaveLength(1);
    expect(d.sessions[0]).toMatchObject({ status: 'confirmed', kind: 'counselling', simulated: true, bookedVia: 'whatsapp_reply' });
    expect(d.timeline.length).toBeGreaterThan(3);
    expect(d.cycle).toMatchObject({ closeReason: 'booked' });
  });

  it('the same lead looks masked to a manager, and is not found by another counsellor, another business, or a bad id', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    const lead = await leadRow(j.leadId);
    const mgr = await get(w.people.manager!.id, `/leads/${j.leadId}`);
    expect(mgr.body.data.lead.phoneMasked).toBe(true);
    expect(JSON.stringify(mgr.body)).not.toContain(lead.phone_e164.slice(-10));
    const stranger = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== lead.owner_id)!;
    expect((await get(stranger.id, `/leads/${j.leadId}`)).status).toBe(404);
    expect((await get(other.people.admin!.id, `/leads/${j.leadId}`)).status).toBe(404);
    expect((await get(w.people.admin!.id, '/leads/not-a-uuid')).status).toBe(404);
    expect((await get(w.people.admin!.id, '/leads/00000000-0000-4000-8000-000000000000')).status).toBe(404);
  });
});

describe('POST /leads/:id/reveal-phone', () => {
  it('gives the owner their number without a log entry, a manager the number with a log entry, and anyone else a refusal', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    const lead = await leadRow(j.leadId);
    const audits = () => q(`select count(*)::int as n from public.audit_events where business_id = $1 and action = 'Showed phone number'`, [w.businessId]).then((r) => r[0].n);
    const before = await audits();
    const mine = await api(lead.owner_id, 'POST', `/leads/${j.leadId}/reveal-phone`);
    expect(mine.status).toBe(200); expect((await mine.json()).data.phone).toBe(lead.phone_e164);
    expect(await audits()).toBe(before);
    const mgr = await api(w.people.manager!.id, 'POST', `/leads/${j.leadId}/reveal-phone`);
    expect(mgr.status).toBe(200); expect((await mgr.json()).data.phone).toBe(lead.phone_e164);
    expect(await audits()).toBe(before + 1);
    const stranger = Object.values(w.people).find((p) => p.role === 'counsellor' && p.id !== lead.owner_id)!;
    expect((await api(stranger.id, 'POST', `/leads/${j.leadId}/reveal-phone`)).status).toBe(403);
    expect((await api(other.people.admin!.id, 'POST', `/leads/${j.leadId}/reveal-phone`)).status).toBe(403);
    expect(await audits()).toBe(before + 1);
  });
});

describe('sample data stays marked', () => {
  it('a lead captured into a sample business is itself marked sample, and the API says so', async () => {
    const { body } = await get(w.people.manager!.id, '/leads');
    expect(body.data.items.length).toBeGreaterThan(0);
    expect(body.data.items.every((i: any) => i.isSample === true)).toBe(true);
  });
  it('a lead captured into a real business is not', async () => {
    const real = await makeWorld({ counsellors: 1 });
    await admin.query(`update public.businesses set is_sample = false where id = $1`, [real.businessId]);
    await admin.query(`update public.lead_sources set is_sample = false where business_id = $1`, [real.businessId]);   // a real business has real sources (a sample source marks its leads as sample)
    await post(real.source, { name: 'Real Parent', phone: '9488888881' });
    expect((await q(`select is_sample from public.leads where business_id = $1`, [real.businessId]))[0].is_sample).toBe(false);
  });
});

describe('GET /leads/filters and /me', () => {
  it('lists the courses and people of the caller\'s own business only', async () => {
    const { body } = await get(w.people.c1!.id, '/leads/filters');
    expect(body.data.courses.map((c: any) => c.code).sort()).toEqual(['ACCA', 'CA', 'CLAT']);
    expect(body.data.people.map((p: any) => p.id)).toContain(w.people.manager!.id);
    expect(body.data.people.map((p: any) => p.id)).not.toContain(other.people.admin!.id);
  });
  it('says who is signed in, with the footer line from the business, or the default when it is blank', async () => {
    const m = await get(w.people.manager!.id, '/me');
    expect(m.body.data).toMatchObject({ role: 'manager', business: { footerText: 'Powered by AI Studio by Amuwa Corporation', isSample: true } });
    await admin.query(`update public.businesses set footer_text = 'Custom footer for tests' where id = $1`, [w.businessId]);
    expect((await get(w.people.manager!.id, '/me')).body.data.business.footerText).toBe('Custom footer for tests');
    await admin.query(`update public.businesses set footer_text = '  ' where id = $1`, [w.businessId]);
    expect((await get(w.people.manager!.id, '/me')).body.data.business.footerText).toBe('Powered by AI Studio by Amuwa Corporation');
  });
});

describe('development sign-in', () => {
  const people = () => app.request('/api/v1/dev/people');
  const mint = (userId: string) => app.request('/api/v1/dev/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId }) });
  const withFlag = async (v: string | undefined, fn: () => Promise<void>, nodeEnv?: string) => {
    const f = process.env.DEV_LOGIN, n = process.env.NODE_ENV;
    if (v === undefined) delete process.env.DEV_LOGIN; else process.env.DEV_LOGIN = v;
    if (nodeEnv) process.env.NODE_ENV = nodeEnv; resetEnvForTests();
    try { await fn(); } finally { if (f === undefined) delete process.env.DEV_LOGIN; else process.env.DEV_LOGIN = f; process.env.NODE_ENV = n; resetEnvForTests(); }
  };
  it('does not exist unless DEV_LOGIN is on, and never in production', async () => {
    await withFlag(undefined, async () => { expect((await people()).status).toBe(404); expect((await mint(w.people.admin!.id)).status).toBe(404); });
    await withFlag('0', async () => expect((await people()).status).toBe(404));
    await withFlag('1', async () => { expect((await people()).status).toBe(404); expect((await mint(w.people.admin!.id)).status).toBe(404); }, 'production');
  });
  it('when on, lists sample people only and gives a token that works; a real (non-sample) person cannot be reached', async () => {
    await withFlag('1', async () => {
      const list = (await (await people()).json()).data as { id: string }[];
      expect(list.map((p) => p.id)).toContain(w.people.manager!.id);
      const real = (await admin.query<{ id: string }>(`insert into auth.users (id, email) values (gen_random_uuid(), 'real@example.test') returning id`)).rows[0]!.id;
      await admin.query(`insert into public.profiles (id, business_id, full_name, role, is_sample) values ($1, $2, 'Real Person', 'admin', false)`, [real, w.businessId]);
      expect((await (await people()).json()).data.map((p: any) => p.id)).not.toContain(real);
      expect((await mint(real)).status).toBe(404);
      const t = (await (await mint(w.people.manager!.id)).json()).data.token as string;
      const r = await app.request('/api/v1/me', { headers: { Authorization: `Bearer ${t}` } });
      expect(r.status).toBe(200); expect((await r.json()).data.id).toBe(w.people.manager!.id);
      expect((await mint('nope')).status).toBe(422);
    });
  });
});
