import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runCampaigns } from '../src/campaigns/controller';
import { closePool } from '../src/db';
import { admin, api, app, makeWorld, post, q, type World } from './support/helpers';

// Campaigns, part 1 (simulated only): made-up leads on example.test, no provider, no network. Nothing here sends a message, an email or a call:
// a campaign "send" is a note on the lead's timeline, and these tests check that no message or email row is ever written.
let w: World, other: World; let n = 0;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id, C2 = () => w.people.c2!.id;
const digits = () => `97${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
interface L { id: string; name: string; phone: string; email: string }
/** A made-up lead on the given world: English, course CA, stage New lead, its own email address. */
async function lead(o: { owner?: string | null; language?: string; course?: string | null; stage?: string; email?: string | null; world?: World; source?: string; created?: string } = {}): Promise<L> {
  const world = o.world ?? w; const nm = `Campaign Person ${++n} Tester`; const ph = digits(); const email = o.email === undefined ? `camp${n}.${randomUUID().slice(0, 6)}@example.test` : o.email;
  await post(world.source, { name: nm, phone: ph, course: 'CA', ...(email ? { email } : {}), language: o.language ?? 'English' });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set is_sample = true, owner_id = $2, stage = $3, email = $4, course_id = $5, source = $6 ${o.created ? ', created_at = $7' : ''} where id = $1`,
    [id, o.owner === undefined ? null : o.owner, o.stage ?? 'new_lead', email, o.course === undefined ? world.courses.CA! : o.course, o.source ?? 'website_form', ...(o.created ? [o.created] : [])]);
  return { id, name: nm, phone: ph, email: email ?? '' };
}
async function msg(o: { channel?: string; status?: string; language?: string; course?: string | null; image?: string | null; video?: string | null; carousel?: string | null } = {}) {
  const ch = o.channel ?? 'whatsapp';
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, course_id, subject, parts, status, is_sample, approved_at, image_id, video_id, carousel_id)
    values ($1, $2, 'new_lead', $3, $4, $5, $6, $7::jsonb, $8, true, now(), $9, $10, $11) returning id`,
    [w.businessId, ch, `Campaign wording ${++n}`, o.language ?? 'en', o.course ?? null, ch === 'email' ? 'Hello {first_name}' : null, JSON.stringify(['Sample wording about {course} for {first_name}']),
     o.status ?? 'approved', o.image ?? null, o.video ?? null, o.carousel ?? null]))[0]!.id;
}
async function pic(name = `Campaign picture ${++n}`) {
  return (await q<{ id: string }>(`insert into public.media_images (business_id, name, file_name, mime, width, height, size_bytes, sha256, is_sample) values ($1, $2, 'c.png', 'image/png', 800, 800, 1200, $3, true) returning id`,
    [w.businessId, name, 'a'.repeat(64)]))[0]!.id;
}
const preview = (uid: string, t: string, o: Record<string, unknown> = {}) => call(uid, 'POST', '/campaigns/preview', { channel: 'whatsapp', templateId: t, kind: 'filters', filters: {}, ...o });
const create = (uid: string, t: string, o: Record<string, unknown> = {}) => call(uid, 'POST', '/campaigns', { name: `Campaign ${++n}`, channel: 'whatsapp', templateId: t, kind: 'filters', filters: {}, ...o });
const start = (uid: string, id: string, o: Record<string, unknown> = {}) => call(uid, 'POST', `/campaigns/${id}/start`, { pace: 100, ...o });
async function tick() { for (let i = 0; i < 20; i++) { const r = await runCampaigns(500); if (r) return r as Record<string, number>; await new Promise((s) => setTimeout(s, 100)); } throw new Error('the campaign pass never got its turn'); }
const demo = () => setBiz(`demo_speed = true`);
/** One campaign made and started by the admin, from a fresh approved message, with its leads. */
async function running(leads: L[], o: { channel?: string; pace?: number; startAt?: string; msgOpts?: Parameters<typeof msg>[0] } = {}) {
  const t = await msg({ channel: o.channel, ...(o.msgOpts ?? {}) });
  const ids = leads.map((l) => l.phone);
  const c = await create(M(), t, { channel: o.channel ?? 'whatsapp', kind: 'upload', values: o.channel === 'email' ? leads.map((l) => l.email) : ids });
  expect(c.status).toBe(201);
  const s = await start(A(), c.body.data.id, { pace: o.pace ?? 100, ...(o.startAt ? { startAt: o.startAt } : {}) });
  expect(s.status).toBe(200);
  return { id: c.body.data.id as string, t };
}
const recipients = (id: string) => q<any>(`select r.status, r.note, r.done_at, l.customer_name from public.campaign_recipients r join public.leads l on l.id = r.lead_id where r.campaign_id = $1 order by r.id`, [id]);
const byLead = async (id: string, l: L) => (await q<any>(`select status, note from public.campaign_recipients where campaign_id = $1 and lead_id = $2`, [id, l.id]))[0];
const head = async (id: string, uid = A()) => (await call(uid, 'GET', `/campaigns/${id}`)).body.data;
const sentRows = () => q<{ m: string; e: string }>(`select (select count(*) from public.messages where business_id = $1 and direction = 'out' and sender = 'automation')::text as m, (select count(*) from public.lead_emails where business_id = $1)::text as e`, [w.businessId]);

const realNow = Date.now.bind(Date); let skew = 0;
beforeAll(async () => { vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew); w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
beforeEach(async () => {
  skew += 61_000;
  await admin.query(`delete from public.campaigns where business_id = any($1::uuid[])`, [[w.businessId, other.businessId]]);
  await setBiz(`demo_speed = false, flow_enabled_at = null, call_window_start = '09:00', call_window_end = '20:00'`);
});
afterAll(async () => { await admin.query(`delete from public.campaigns where business_id = any($1::uuid[])`, [[w.businessId, other.businessId]]); await closePool(); await admin.end(); });

describe('who can do what', () => {
  it('a counsellor reads but cannot preview, create, pause or cancel; only an admin starts and resumes', async () => {
    const t = await msg(); const l = await lead();
    expect((await preview(C1(), t)).status).toBe(403);
    expect((await create(C1(), t)).status).toBe(403);
    const c = await create(M(), t, { kind: 'upload', values: [l.phone] }); expect(c.status).toBe(201);
    const id = c.body.data.id;
    expect((await start(M(), id)).status).toBe(403);               // a manager cannot start
    expect((await start(C1(), id)).status).toBe(403);
    expect((await start(A(), id)).status).toBe(200);
    expect((await call(C1(), 'POST', `/campaigns/${id}/pause`)).status).toBe(403);
    expect((await call(C1(), 'POST', `/campaigns/${id}/cancel`)).status).toBe(403);
    expect((await call(M(), 'POST', `/campaigns/${id}/pause`)).status).toBe(200);   // a manager may stop it
    expect((await call(M(), 'POST', `/campaigns/${id}/resume`)).status).toBe(403);  // but not resume it
    expect((await call(A(), 'POST', `/campaigns/${id}/resume`)).status).toBe(200);
    const list = await call(C1(), 'GET', '/campaigns'); expect(list.status).toBe(200);
    expect(list.body.data.canCreate).toBe(false); expect(list.body.data.canStart).toBe(false); expect(list.body.data.scope).toBe('own');
    expect((await call(A(), 'GET', '/campaigns')).body.data.canStart).toBe(true);
    expect((await call(M(), 'GET', '/campaigns')).body.data.canStart).toBe(false);
    expect((await call(C1(), 'GET', `/campaigns/${id}`)).status).toBe(200);
  });

  it('needs a sign-in, and another business sees nothing of it', async () => {
    const t = await msg(); const l = await lead();
    const id = (await create(M(), t, { kind: 'upload', values: [l.phone] })).body.data.id;
    expect((await app.request('/api/v1/campaigns')).status).toBe(401);
    const otherAdmin = other.people.admin!.id;
    expect((await call(otherAdmin, 'GET', '/campaigns')).body.data.items).toHaveLength(0);
    expect((await call(otherAdmin, 'GET', `/campaigns/${id}`)).status).toBe(404);
    expect((await call(otherAdmin, 'POST', `/campaigns/${id}/cancel`)).status).toBe(403);
    expect((await call(otherAdmin, 'POST', `/campaigns/${id}/start`, { pace: 10 })).status).toBe(403);
    expect((await call(otherAdmin, 'GET', `/campaigns/${id}/leads`)).status).toBe(404);
    expect((await call(A(), 'GET', `/campaigns/not-an-id`)).status).toBe(404);
  });

  it('the server functions are not open to visitors or signed-in users directly', async () => {
    const r = (await q<any>(`select has_function_privilege('authenticated', 'public.campaign_tick(int)', 'execute') as tick_auth, has_function_privilege('anon', 'public.campaign_tick(int)', 'execute') as tick_anon,
      has_function_privilege('service_role', 'public.campaign_tick(int)', 'execute') as tick_svc, has_function_privilege('anon', 'public.create_campaign(text,text,uuid,text,jsonb,jsonb)', 'execute') as create_anon,
      has_function_privilege('authenticated', 'public.start_campaign(uuid,timestamptz,int)', 'execute') as start_auth,
      has_table_privilege('authenticated', 'public.campaigns', 'insert') as ins_c, has_table_privilege('authenticated', 'public.campaign_recipients', 'update') as upd_r,
      has_table_privilege('anon', 'public.campaigns', 'select') as anon_c`))[0];
    expect(r).toMatchObject({ tick_auth: false, tick_anon: false, tick_svc: true, create_anon: false, start_auth: true, ins_c: false, upd_r: false, anon_c: false });
  });
});

describe('choosing the message', () => {
  it('only an approved message for the right channel can be used', async () => {
    const l = await lead();
    const draft = await msg({ status: 'draft' }); const retired = await msg({ status: 'retired' }); const mail = await msg({ channel: 'email' });
    for (const t of [draft, retired]) expect((await create(M(), t, { kind: 'upload', values: [l.phone] })).status).toBe(422);
    expect((await create(M(), mail, { kind: 'upload', values: [l.phone] })).status).toBe(422);            // an email message on the WhatsApp channel
    expect((await create(M(), randomUUID(), { kind: 'upload', values: [l.phone] })).status).toBe(422);
    expect((await preview(M(), draft)).status).toBe(422);
    expect((await create(M(), mail, { channel: 'email', kind: 'upload', values: [l.email] })).status).toBe(201);
    const bad = await call(M(), 'POST', '/campaigns', { name: 'x', channel: 'sms', templateId: draft, kind: 'filters' }); expect(bad.status).toBe(422);
    expect((await call(M(), 'POST', '/campaigns', { name: '   ', channel: 'whatsapp', templateId: draft, kind: 'filters' })).status).toBe(422);
    expect((await call(M(), 'POST', '/campaigns', { name: 'x'.repeat(61), channel: 'whatsapp', templateId: draft, kind: 'filters' })).status).toBe(422);
  });

  it('a video or carousel that is not approved blocks the message', async () => {
    const l = await lead();
    const vid = (await q<{ id: string }>(`insert into public.media_videos (business_id, name, file_name, size_bytes, sha256, status, is_sample) values ($1, 'Draft video', 'v.mp4', 1000, $2, 'draft', true) returning id`, [w.businessId, 'b'.repeat(64)]))[0]!.id;
    const t = await msg({ video: vid });
    const r = await create(M(), t, { kind: 'upload', values: [l.phone] });
    expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/video on this message is not approved/);
    await admin.query(`update public.message_templates set video_id = null where id = $1`, [t]); await admin.query(`delete from public.media_videos where id = $1`, [vid]);
  });
});

describe('the audience', () => {
  it('filters by stage, course, language, source and the dates a lead came in; only these are allowed', async () => {
    const t = await msg();
    const a = await lead({ stage: 'nurture', course: w.courses.CLAT!, source: 'website_form' }); const b = await lead({ stage: 'qualified', source: 'meta_lead_ads' });
    const c = await lead({ stage: 'new_lead', created: '2020-03-15T10:00:00Z' });
    const only = async (filters: Record<string, unknown>) => { const r = await preview(M(), t, { filters }); expect(r.status).toBe(200); return r.body.data; };
    const ids = async (filters: Record<string, unknown>) => { const id = (await create(M(), t, { filters })).body.data.id; return (await q<{ lead_id: string }>(`select lead_id from public.campaign_recipients where campaign_id = $1 and status = 'waiting'`, [id])).map((x) => x.lead_id); };
    expect(await ids({ stages: ['nurture'], courses: [w.courses.CLAT!] })).toEqual([a.id]);
    expect(await ids({ stages: ['qualified'], sources: ['meta_lead_ads'] })).toEqual([b.id]);
    expect(await ids({ createdFrom: '2020-03-15', createdTo: '2020-03-15' })).toEqual([c.id]);
    expect((await only({ createdFrom: '2020-03-16', createdTo: '2020-03-20' })).total).toBe(0);   // nobody came in on those days
    expect(typeof (await only({ languages: ['hi'] })).willSend).toBe('number');   // the answer is a count
    for (const bad of [{ stages: ['admitted'] }, { stages: ['lost'] }, { stages: 'nurture' }, { colour: ['red'] }, { languages: ['fr'] }, { sources: ['carrier_pigeon'] }, { courses: ['nope'] }, { createdFrom: '15/03/2020' }, { createdTo: '2020-13-45' }, { stages: [1] }]) {
      const r = await preview(M(), t, { filters: bad }); expect(r.status, JSON.stringify(bad)).toBe(422);
    }
    expect((await preview(M(), t, { filters: ['nurture'] })).status).toBe(422);
  });

  it('leaves leads out with a plain reason, and counts them without showing who', async () => {
    const t = await msg({ course: w.courses.CA! });
    const fine = await lead();
    const optedOut = await lead(); const unsub = await lead(); const taken = await lead({ owner: C1() }); const booked = await lead({ stage: 'counselling_booked' }); const admitted = await lead({ stage: 'admitted' }); const lost = await lead({ stage: 'lost' });
    const hindi = await lead({ language: 'Hindi' }); const clat = await lead({ course: w.courses.CLAT! }); const recent = await lead(); const noMail = await lead({ email: null });
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [optedOut.id]);
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [unsub.id]);
    await admin.query(`update public.leads set taken_over_by = $2, taken_over_at = now() where id = $1`, [taken.id, C1()]);
    await admin.query(`insert into public.lead_flow_steps (business_id, lead_id, plan_no, stage, day, channel, label, due_at, status, done_at, simulated) values ($1, $2, 1, 'new_lead', 0, 'whatsapp', 'Welcome', now(), 'done', now() - interval '2 hours', true)`, [w.businessId, recent.id]);
    const all = [fine, optedOut, unsub, taken, booked, admitted, lost, hindi, clat, recent, noMail].map((l) => l.phone);
    const pv = await preview(M(), t, { kind: 'upload', values: all });
    expect(pv.status).toBe(200);
    const d = pv.body.data; const why = (s: RegExp) => d.leftOut.find((x: any) => s.test(x.reason))?.count ?? 0;
    expect(d.total).toBe(11); expect(d.upload).toEqual({ entries: 11, unmatched: 0 });
    expect(why(/asked not to be contacted/)).toBe(1); expect(why(/booked, admitted or lost/)).toBe(3); expect(why(/person took over/)).toBe(1);
    expect(why(/language is different/)).toBe(1); expect(why(/different course/)).toBe(1); expect(why(/last 24 hours/)).toBe(1);
    expect(d.willSend).toBe(3);                                         // fine, unsubscribed-from-email (this is WhatsApp) and the lead with no email (WhatsApp does not need one)
    const text = JSON.stringify(pv.body);
    for (const l of [fine, optedOut, taken, hindi]) { expect(text).not.toContain(l.phone); expect(text).not.toContain(l.name); expect(text).not.toContain(l.email); }
    // Email: the unsubscribed lead and the one with no address are left out instead.
    const mail = await msg({ channel: 'email', course: w.courses.CA! });
    const em = await preview(M(), mail, { channel: 'email', kind: 'upload', values: [fine.email, unsub.email, optedOut.email, noMail.phone] });
    expect(em.body.data.upload).toEqual({ entries: 4, unmatched: 0 });
    const why2 = (s: RegExp) => em.body.data.leftOut.find((x: any) => s.test(x.reason))?.count ?? 0;
    expect(why2(/unsubscribed from email/)).toBe(1); expect(why2(/asked not to be contacted/)).toBe(1); expect(why2(/No email address/)).toBe(1); expect(em.body.data.willSend).toBe(1);
  });

  it('the language and the course of the message decide who it can go to', async () => {
    const hi = await msg({ language: 'hi' }); const en = await lead(); const h = await lead({ language: 'Hindi' });
    const r = await preview(M(), hi, { filters: { stages: ['new_lead'] } });
    expect(r.body.data.message.language).toBe('hi');
    expect(r.body.data.leftOut.find((x: any) => /language is different/.test(x.reason)).count).toBeGreaterThanOrEqual(1);
    const id = (await create(M(), hi, { kind: 'upload', values: [en.phone, h.phone] })).body.data.id;
    expect((await byLead(id, h)).status).toBe('waiting'); expect((await byLead(id, en)).status).toBe('left_out');
  });

  it('an uploaded list matches existing leads only, in any phone format, and never creates a lead', async () => {
    const t = await msg(); const a = await lead(); const b = await lead({ email: `Mixed.Case.${randomUUID().slice(0, 6)}@Example.Test` });
    const before = Number((await q<{ c: string }>(`select count(*) as c from public.leads where business_id = $1`, [w.businessId]))[0]!.c);
    const values = [`+91 ${a.phone.slice(0, 5)} ${a.phone.slice(5)}`, ` ${b.email.toUpperCase()} `, '9999999999x', 'nobody@example.test', '+919000000001', a.phone, ''];
    const r = await preview(M(), t, { kind: 'upload', values });
    expect(r.status).toBe(200); expect(r.body.data.total).toBe(2); expect(r.body.data.willSend).toBe(2);
    expect(r.body.data.upload.entries).toBe(6); expect(r.body.data.upload.unmatched).toBe(3);   // the blank entry is dropped; three entries match no lead
    await create(M(), t, { kind: 'upload', values });
    expect(Number((await q<{ c: string }>(`select count(*) as c from public.leads where business_id = $1`, [w.businessId]))[0]!.c)).toBe(before);
    for (const bad of [[], [1, 2], ['x'.repeat(121)], ['   ']]) expect((await preview(M(), t, { kind: 'upload', values: bad as any })).status, JSON.stringify(bad).slice(0, 30)).toBe(422);
    expect((await preview(M(), t, { kind: 'upload', values: Array.from({ length: 5001 }, (_, i) => `98${String(i).padStart(8, '0')}`) })).status).toBe(422);
    expect((await preview(M(), t, { kind: 'upload' })).status).toBe(422);
  });

  it("another business's leads are never in the audience", async () => {
    const t = await msg(); const mine = await lead(); const theirs = await lead({ world: other });
    const r = await preview(M(), t, { kind: 'upload', values: [mine.phone, theirs.phone] });
    expect(r.body.data.total).toBe(1); expect(r.body.data.upload).toEqual({ entries: 2, unmatched: 1 });
  });

  it('the audience is frozen when the campaign is saved, and an empty one is refused', async () => {
    const t = await msg(); const a = await lead();
    const c = await create(M(), t, { filters: { createdFrom: '2099-01-01' } }); expect(c.status).toBe(422);
    const id = (await create(M(), t, { kind: 'upload', values: [a.phone] })).body.data.id;
    const late = await lead();
    expect((await recipients(id)).map((r: any) => r.customer_name)).toEqual([a.name]);
    expect((await q<any>(`select id from public.campaign_recipients where campaign_id = $1 and lead_id = $2`, [id, late.id]))).toHaveLength(0);
    const d = await head(id); expect(d.status).toBe('draft'); expect(d.counts).toMatchObject({ waiting: 1, total: 1 });
  });

  it('refuses an audience of more than 5,000 leads', async () => {
    const t = await msg();
    await admin.query(`insert into public.leads (business_id, customer_name, phone_e164, language, source, is_sample)
      select $1, 'Bulk Person ' || g, '+9170' || lpad(g::text, 8, '0'), 'en', 'manual', true from generate_series(1, 5001) g`, [w.businessId]);
    try {
      const r = await preview(M(), t, { filters: { stages: ['new_lead'] } });
      expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/at most 5,000/);
      expect((await create(M(), t, { filters: { stages: ['new_lead'] } })).status).toBe(422);
    } finally { await admin.query(`delete from public.leads where business_id = $1 and customer_name like 'Bulk Person %'`, [w.businessId]); }
  }, 120_000);
});

describe('starting and running', () => {
  it('starting needs an approved message that has not changed, a sensible pace and a sensible time', async () => {
    const a = await lead(); const t = await msg();
    const id = (await create(M(), t, { kind: 'upload', values: [a.phone] })).body.data.id;
    for (const pace of [0, 1001, 1.5, 'fast', undefined]) expect((await start(A(), id, { pace })).status, String(pace)).toBe(422);
    expect((await start(A(), id, { startAt: '2020-01-01T00:00:00Z' })).status).toBe(422);
    expect((await start(A(), id, { startAt: new Date(Date.now() + 90 * 864e5).toISOString() })).status).toBe(422);
    expect((await start(A(), id, { startAt: 'tomorrow' })).status).toBe(422);
    await admin.query(`update public.message_templates set status = 'draft', version = version + 1 where id = $1`, [t]);
    const r = await start(A(), id); expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/no longer approved/);
    await admin.query(`update public.message_templates set status = 'approved' where id = $1`, [t]);
    const r2 = await start(A(), id); expect(r2.status).toBe(422); expect(r2.body.error.message).toMatch(/changed after this campaign was saved/);
    await admin.query(`update public.campaigns set template_version = (select version from public.message_templates where id = $1) where id = $2`, [t, id]);
    expect((await start(A(), id)).status).toBe(200);
    expect((await start(A(), id)).status).toBe(422);                       // only once
    expect((await call(A(), 'POST', `/campaigns/${id}/pause`)).status).toBe(200);
    expect((await call(A(), 'POST', `/campaigns/${id}/pause`)).status).toBe(422);
    const audit = await q<any>(`select action from public.audit_events where business_id = $1 order by at`, [w.businessId]);
    expect(audit.map((x) => x.action)).toEqual(expect.arrayContaining(['Created a campaign', 'Started a campaign', 'Paused a campaign']));
  });

  it('writes each send down as a simulated note, and never a message, an email or a call', async () => {
    await demo();
    const a = await lead(); const b = await lead(); const before = await sentRows();
    const picture = await pic('Summer poster');
    const { id } = await running([a, b], { msgOpts: { image: picture } });
    const r = await tick(); expect(r.done).toBe(2);
    const rows = await recipients(id); expect(rows.map((x: any) => x.status)).toEqual(['done', 'done']);
    expect(rows[0].note).toBe('Simulated: a WhatsApp message with the picture "Summer poster" would go out now');
    const tl = await q<any>(`select kind, title, actor_name from public.timeline_events where lead_id = $1 and title like 'Simulated%campaign%'`, [a.id]);
    expect(tl).toHaveLength(1); expect(tl[0]).toMatchObject({ kind: 'automation', actor_name: 'Automation (simulated)' }); expect(tl[0].title).toMatch(/Simulated WhatsApp, campaign "Campaign \d+"/);
    expect(await sentRows()).toEqual(before);                              // no message and no email row was written
    const d = await head(id); expect(d.status).toBe('done'); expect(d.finishedAt).not.toBeNull(); expect(d.counts).toMatchObject({ done: 2, waiting: 0 });
    expect((await tick()).done).toBe(0);                                   // nothing more to do
  });

  it('writes an email note and an RCS note the same way', async () => {
    await demo();
    const a = await lead(); const b = await lead();
    const mail = await running([a], { channel: 'email' }); await tick();
    expect((await recipients(mail.id))[0].note).toBe('Simulated: an email, with an unsubscribe link, would go out now');
    const rcs = await running([b], { channel: 'rcs' }); await tick();
    expect((await recipients(rcs.id))[0].note).toBe('Simulated: an RCS message would go out now');
    expect((await sentRows())[0]!.e).toBe('0');
  });

  it('keeps to its pace: so many an hour, then waits', async () => {
    await demo();
    const ls = [await lead(), await lead(), await lead(), await lead(), await lead()];
    const { id } = await running(ls, { pace: 2 });
    expect((await tick()).done).toBe(2); expect((await tick()).done).toBe(0);
    expect((await head(id)).counts).toMatchObject({ done: 2, waiting: 3 });
    await admin.query(`update public.campaign_recipients set done_at = now() - interval '61 minutes' where campaign_id = $1 and status = 'done'`, [id]);
    expect((await tick()).done).toBe(2);
    await admin.query(`update public.campaign_recipients set done_at = now() - interval '3 hours' where campaign_id = $1 and status = 'done'`, [id]);
    expect((await tick()).done).toBe(1);
    expect((await head(id)).status).toBe('done');
  });

  it('sends only inside the calling hours (9 AM to 8 PM India time), unless the demo speed is on', async () => {
    const a = await lead(); const b = await lead(); const c1 = await running([a], { pace: 50 }); const c2 = await running([b], { pace: 50 });
    const nowIst = (await q<{ h: string }>(`select to_char(now() at time zone 'Asia/Kolkata', 'HH24:MI') as h`))[0]!.h;
    const openNow = nowIst >= '09:00' && nowIst < '20:00';
    // A window that does not contain this moment is never open, whatever time the test runs at (the window must stay inside 9 to 8).
    const closed = nowIst >= '09:00' && nowIst < '09:30' ? ['19:00', '19:30'] : ['09:00', '09:30'];
    await setBiz(`demo_speed = false, call_window_start = '${closed[0]}', call_window_end = '${closed[1]}'`);
    const r = await tick(); expect(r.done).toBe(0); expect(r.held).toBeGreaterThanOrEqual(2);
    expect((await head(c1.id)).counts.waiting).toBe(1);
    // The normal 9 to 8 window: open only when it really is between 9 AM and 8 PM in India.
    await setBiz(`call_window_start = '09:00', call_window_end = '20:00'`);
    expect((await tick()).done).toBe(openNow ? 2 : 0);
    await demo();
    expect((await tick()).done).toBe(openNow ? 0 : 2);                      // the demo speed ignores the hours
    expect((await head(c2.id)).counts).toMatchObject({ done: 1, waiting: 0 });
  });

  it('a campaign with a start time in the future waits for it', async () => {
    await demo();
    const a = await lead(); const { id } = await running([a], { startAt: new Date(Date.now() + 3 * 3600e3).toISOString() });
    expect((await head(id)).status).toBe('scheduled');
    expect((await tick()).done).toBe(0);
    await admin.query(`update public.campaigns set start_at = now() - interval '1 second' where id = $1`, [id]);
    expect((await head(id)).status).toBe('running'); expect((await tick()).done).toBe(1);
  });

  it('drops a lead that should no longer be messaged, with the reason, just before it would be sent', async () => {
    await demo();
    const ls = { out: await lead(), mailOut: await lead(), taken: await lead(), booked: await lead(), admitted: await lead(), lost: await lead(), deleted: await lead(), merged: await lead(), fine: await lead() };
    const keep = await lead();
    const ch = await running(Object.values(ls).concat([keep]));
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [ls.out.id]);
    await admin.query(`update public.leads set taken_over_by = $2, taken_over_at = now() where id = $1`, [ls.taken.id, C2()]);
    await admin.query(`update public.leads set stage = 'counselling_booked' where id = $1`, [ls.booked.id]);
    await admin.query(`update public.leads set stage = 'admitted' where id = $1`, [ls.admitted.id]);
    await admin.query(`update public.leads set stage = 'lost' where id = $1`, [ls.lost.id]);
    await admin.query(`update public.leads set deleted_at = now() where id = $1`, [ls.deleted.id]);
    await admin.query(`update public.leads set merged_into = $2, merged_at = now() where id = $1`, [ls.merged.id, ls.fine.id]);
    const r = await tick(); expect(r.cancelled).toBe(7);
    expect((await byLead(ch.id, ls.out)).note).toBe('The lead asked not to be contacted');
    expect((await byLead(ch.id, ls.taken)).note).toBe('A person took over');
    for (const k of ['booked', 'admitted', 'lost'] as const) expect((await byLead(ch.id, ls[k])).note).toBe('The lead is booked, admitted or lost');
    expect((await byLead(ch.id, ls.deleted)).note).toBe('The lead was merged or deleted'); expect((await byLead(ch.id, ls.merged)).note).toBe('The lead was merged or deleted');
    expect((await byLead(ch.id, ls.fine)).status).toBe('done'); expect((await byLead(ch.id, keep)).status).toBe('done');
    const d = await head(ch.id); expect(d.status).toBe('done');
    // A deleted or merged lead is hidden from everything the caller reads, like everywhere in the CRM: five of the seven dropped leads show in the counts.
    expect(d.reasons.filter((x: any) => x.status === 'cancelled').reduce((s: number, x: any) => s + x.count, 0)).toBe(5);
    expect(d.counts).toMatchObject({ cancelled: 5, done: 3 });
    // an email campaign also drops a lead that unsubscribed after it was saved
    const u = await lead(); const v = await lead(); const em = await running([u, v], { channel: 'email' });
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [u.id]); await tick();
    expect((await byLead(em.id, u)).note).toBe('The lead unsubscribed from email'); expect((await byLead(em.id, v)).status).toBe('done');
    const gone = await lead(); const e2 = await running([gone], { channel: 'email' });
    await admin.query(`update public.leads set email = null where id = $1`, [gone.id]); await tick();
    expect((await byLead(e2.id, gone)).note).toBe('No email address on this lead');
  });

  it('pauses itself when the message is changed or stops being approved, and resumes only on an approved message', async () => {
    await demo();
    const ls = [await lead(), await lead(), await lead()];
    const { id, t } = await running(ls, { pace: 1 });
    expect((await tick()).done).toBe(1);
    await admin.query(`update public.message_templates set status = 'draft', version = version + 1 where id = $1`, [t]);
    const r = await tick(); expect(r.paused).toBe(1); expect(r.done).toBe(0);
    let d = await head(id); expect(d.status).toBe('paused'); expect(d.pausedReason).toBe('The message is no longer approved'); expect(d.message.changed).toBe(true);
    expect((await tick()).done).toBe(0);                                               // a paused campaign sends nothing
    const res = await call(A(), 'POST', `/campaigns/${id}/resume`); expect(res.status).toBe(422); expect(res.body.error.message).toMatch(/approve it again/);
    await admin.query(`update public.message_templates set status = 'approved', approved_at = now() where id = $1`, [t]);
    expect((await call(A(), 'POST', `/campaigns/${id}/resume`)).status).toBe(200);     // it then uses the newly approved wording
    d = await head(id); expect(d.status).toBe('running'); expect(d.pausedReason).toBeNull(); expect(d.message.changed).toBe(false);
    await admin.query(`update public.campaign_recipients set done_at = now() - interval '2 hours' where campaign_id = $1 and status = 'done'`, [id]);
    expect((await tick()).done).toBe(1);
    const audit = await q<any>(`select action, severity from public.audit_events where business_id = $1 and action = 'A campaign paused itself'`, [w.businessId]);
    expect(audit.length).toBeGreaterThanOrEqual(1); expect(audit[0].severity).toBe('warning');
    // an edit that only changes the version (same status) also pauses it
    await admin.query(`update public.message_templates set version = version + 1 where id = $1`, [t]);
    expect((await tick()).paused).toBe(1); expect((await head(id)).pausedReason).toMatch(/changed after this campaign was started/);
  });

  it('pausing and cancelling stop the sending; a finished campaign cannot be cancelled', async () => {
    await demo();
    const ls = [await lead(), await lead(), await lead()];
    const { id } = await running(ls, { pace: 1 });
    expect((await call(M(), 'POST', `/campaigns/${id}/pause`)).status).toBe(200);
    expect((await tick()).done).toBe(0);
    expect((await call(A(), 'POST', `/campaigns/${id}/resume`)).status).toBe(200); expect((await tick()).done).toBe(1);
    const c = await call(M(), 'POST', `/campaigns/${id}/cancel`); expect(c.status).toBe(200); expect(c.body.data.cancelled).toBe(2);
    const d = await head(id); expect(d.status).toBe('cancelled'); expect(d.counts).toMatchObject({ done: 1, cancelled: 2, waiting: 0 });
    expect((await recipients(id)).filter((r: any) => r.status === 'cancelled').every((r: any) => r.note === 'The campaign was cancelled')).toBe(true);
    expect((await call(M(), 'POST', `/campaigns/${id}/cancel`)).status).toBe(422);
    const fin = await running([await lead()]); await tick(); expect((await head(fin.id)).status).toBe('done');
    expect((await call(M(), 'POST', `/campaigns/${fin.id}/cancel`)).status).toBe(422);
    const draft = (await create(M(), await msg(), { kind: 'upload', values: [(await lead()).phone] })).body.data.id;
    expect((await call(M(), 'POST', `/campaigns/${draft}/cancel`)).status).toBe(200);
  });
});

describe('what people see', () => {
  it("a counsellor's counts and list cover their own leads, and only the owner sees a full number", async () => {
    await demo();
    const mine = await lead({ owner: C1() }); const theirs = await lead({ owner: C2() }); const open = await lead({ owner: null });
    const { id } = await running([mine, theirs, open]); await tick();
    expect((await head(id, A())).counts.total).toBe(3);
    const c1 = await head(id, C1()); expect(c1.counts.total).toBe(2);                 // their own lead and the one nobody owns yet
    const list = (await call(C1(), 'GET', `/campaigns/${id}/leads`)).body.data.items as any[];
    expect(list.map((x) => x.name).sort()).toEqual([mine.name, open.name].sort());
    const m = list.find((x) => x.name === mine.name)!; expect(m.phoneMasked).toBe(false); expect(m.phone).toBe(`+91${mine.phone}`);
    const o = list.find((x) => x.name === open.name)!; expect(o.phoneMasked).toBe(true); expect(o.phone).not.toContain(open.phone);
    const adm = (await call(A(), 'GET', `/campaigns/${id}/leads?status=done`)).body.data; expect(adm.items).toHaveLength(3);
    for (const x of adm.items) { expect(x.phoneMasked).toBe(true); expect(x.phone).not.toMatch(/\d{10}/); expect(x.note).toMatch(/^Simulated/); }
    expect((await call(A(), 'GET', `/campaigns/${id}/leads?status=nonsense`)).status).toBe(422);
    expect((await call(A(), 'GET', `/campaigns/${id}/leads?status=waiting`)).body.data.items).toHaveLength(0);
  });

  it('the list and detail carry counts, reasons and the message, never a name or a number', async () => {
    const t = await msg(); const fine = await lead(); const out = await lead();
    await admin.query(`update public.leads set opted_out_at = now() where id = $1`, [out.id]);
    const id = (await create(M(), t, { kind: 'upload', values: [fine.phone, out.phone, 'nobody@example.test'] })).body.data.id;
    const list = await call(A(), 'GET', '/campaigns'); const item = list.body.data.items.find((x: any) => x.id === id);
    expect(item).toMatchObject({ status: 'draft', channel: 'whatsapp', audienceKind: 'upload', audience: { entries: 3, unmatched: 1 }, counts: { waiting: 1, leftOut: 1, total: 2 } });
    const d = (await call(A(), 'GET', `/campaigns/${id}`)).body.data;
    expect(d.reasons).toEqual([{ status: 'left_out', note: 'The lead asked not to be contacted', count: 1 }]);
    expect(d.message).toMatchObject({ id: t, status: 'approved', changed: false }); expect(d.courseNames).toEqual({});
    const byCourse = (await create(M(), t, { filters: { courses: [w.courses.CA!], stages: ['new_lead'] } })).body.data.id;
    expect((await head(byCourse)).courseNames).toEqual({ [w.courses.CA!]: 'CA' });
    const text = JSON.stringify([list.body, d]);
    for (const l of [fine, out]) { expect(text).not.toContain(l.phone); expect(text).not.toContain(l.name); expect(text).not.toContain(l.email); }
    expect(list.body.data.limits).toEqual({ audience: 5000, pacePerHour: { min: 1, max: 1000, default: 50 } });
  });

  it('a lead that was deleted after the campaign was saved disappears from its list and counts', async () => {
    const t = await msg(); const a = await lead(); const b = await lead();
    const id = (await create(M(), t, { kind: 'upload', values: [a.phone, b.phone] })).body.data.id;
    await admin.query(`update public.leads set deleted_at = now() where id = $1`, [a.id]);
    const items = (await call(A(), 'GET', `/campaigns/${id}/leads`)).body.data.items as any[];
    expect(items.map((x) => x.leadId)).toEqual([b.id]);
    expect((await head(id)).counts).toMatchObject({ waiting: 1, total: 1 });
    expect((await byLead(id, a)).status).toBe('waiting');                  // the row is still there for the server, which drops it before sending
  });

  it('a lead already messaged by one campaign is left out of the next one within 24 hours', async () => {
    await demo();
    const a = await lead(); const first = await running([a]); await tick();
    expect((await byLead(first.id, a)).status).toBe('done');
    const t2 = await msg(); const pv = await preview(M(), t2, { kind: 'upload', values: [a.phone] });
    expect(pv.body.data.willSend).toBe(0); expect(pv.body.data.leftOut[0].reason).toMatch(/last 24 hours/);
    expect((await create(M(), t2, { kind: 'upload', values: [a.phone] })).status).toBe(422);     // nobody left to message
    const mail = await msg({ channel: 'email' });                                                  // a different channel is fine
    expect((await preview(M(), mail, { channel: 'email', kind: 'upload', values: [a.phone] })).body.data.willSend).toBe(1);
    await admin.query(`update public.campaign_recipients set done_at = now() - interval '25 hours' where campaign_id = $1`, [first.id]);
    expect((await preview(M(), t2, { kind: 'upload', values: [a.phone] })).body.data.willSend).toBe(1);
  });
});
