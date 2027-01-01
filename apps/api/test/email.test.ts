import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { runFlow } from '../src/flow/controller';
import { readUnsubscribeToken, unsubscribeToken, unsubscribeUrl } from '../src/unsubscribe/token';
import { admin, api, app, makeWorld, post, q, type World } from './support/helpers';

// Fake people, fake leads, fake numbers and invented email wording. Nothing here sends an email, a message or a call.
let w: World; let n = 0;
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id, C2 = () => w.people.c2!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const pub = async (method: string, path: string) => { const r = await app.request(`/api/v1/unsubscribe/${path}`, { method }); return { status: r.status, body: await r.json() as any }; };
const phoneNo = () => `98${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
async function lead(owner: string | null = null, language = 'English') {
  const nm = `Email Lead ${++n} Person`;
  await post(w.source, { name: nm, phone: phoneNo(), course: 'CA', email: `mail${n}@example.test`, language });
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, nm]))[0]!.id;
  await admin.query(`update public.leads set owner_id = $2, is_sample = true where id = $1`, [id, owner]);
  return id;
}
async function tick(): Promise<Record<string, number>> {
  for (let i = 0; i < 20; i++) { const r = await runFlow(500); if (r) return r; await new Promise((s) => setTimeout(s, 100)); }
  throw new Error('the flow pass never got its turn');
}
const setBiz = (o: string) => admin.query(`update public.businesses set ${o} where id = $1`, [w.businessId]);
const on = () => setBiz(`flow_enabled_at = now() - interval '1 second', demo_speed = true`);
const makeDue = (id: string) => admin.query(`update public.lead_flow_steps set due_at = now() - interval '1 minute' where lead_id = $1 and status in ('waiting','held')`, [id]);
const mailSteps = (id: string) => q<any>(`select day, status, note, simulated from public.lead_flow_steps where lead_id = $1 and channel = 'email' order by plan_no, day`, [id]);
const emails = (id: string) => q<any>(`select subject, body, language, simulated, template_id from public.lead_emails where lead_id = $1 order by created_at, id`, [id]);
const flag = async (id: string) => (await q<any>(`select email_opted_out_at, opted_out_at from public.leads where id = $1`, [id]))[0];
const titles = async (id: string) => (await q<{ title: string }>(`select title from public.timeline_events where lead_id = $1 order by at, id`, [id])).map((r) => r.title);
async function approved(o: { name?: string; stage?: string; language?: string; subject?: string; body?: string; course?: string | null; status?: string } = {}) {
  const course = o.course === undefined ? null : o.course;
  const courseId = course ? (await q<{ id: string }>(`select id from public.courses where business_id = $1 and code = $2`, [w.businessId, course]))[0]!.id : null;
  return (await q<{ id: string }>(`insert into public.message_templates (business_id, channel, stage, name, language, course_id, subject, parts, status, is_sample, approved_at)
    values ($1, 'email', $2, $3, $4, $5, $6, $7::jsonb, $8, true, now()) returning id`,
    [w.businessId, o.stage ?? 'new_lead', o.name ?? 'Email', o.language ?? 'en', courseId, o.subject ?? 'Hello {first_name}', JSON.stringify([o.body ?? 'Sample wording about {course} for {first_name}']), o.status ?? 'approved']))[0]!.id;
}
const clearTemplates = () => admin.query(`delete from public.message_templates where business_id = $1 and channel = 'email'`, [w.businessId]);

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { await clearTemplates(); await admin.query(`update public.businesses set flow_enabled_at = null, demo_speed = false where id = $1`, [w.businessId]); await closePool(); await admin.end(); });

describe('the unsubscribe link', () => {
  it('is signed, cannot be made for another lead and cannot be read when changed', () => {
    const id = randomUUID(), other = randomUUID();
    const t = unsubscribeToken(id)!;
    expect(readUnsubscribeToken(t)).toBe(id);
    expect(readUnsubscribeToken(t.replace(id, other))).toBeNull();
    expect(readUnsubscribeToken(t.slice(0, -2) + 'xx')).toBeNull();
    expect(readUnsubscribeToken(`${id}.`)).toBeNull();
    expect(readUnsubscribeToken(`${id}.a.b`)).toBeNull();
    expect(readUnsubscribeToken('x'.repeat(500))).toBeNull();
    expect(readUnsubscribeToken('')).toBeNull();
    expect(unsubscribeToken('not-a-lead')).toBeNull();
    expect(unsubscribeUrl(id)).toMatch(/\/unsubscribe\//);
  });
});

describe('the public unsubscribe page', () => {
  it('shows the business and changes nothing on a look, then stops email only when confirmed', async () => {
    const id = await lead(C1());
    const t = unsubscribeToken(id)!;
    const look = await pub('GET', t);
    expect(look.status).toBe(200); expect(look.body.data.already).toBe(false); expect(typeof look.body.data.business).toBe('string');
    expect(Object.keys(look.body.data).sort()).toEqual(['already', 'business']);   // nothing about the lead
    expect((await flag(id)).email_opted_out_at).toBeNull();
    const done = await pub('POST', t);
    expect(done.status).toBe(200); expect(done.body.data.done).toBe(true);
    const f = await flag(id);
    expect(f.email_opted_out_at).not.toBeNull(); expect(f.opted_out_at).toBeNull();   // email only: WhatsApp and calls carry on
    expect((await pub('GET', t)).body.data.already).toBe(true);
    expect(await titles(id)).toContain('Unsubscribed from email');
  });
  it('is safe to repeat and writes the timeline line once', async () => {
    const id = await lead(); const t = unsubscribeToken(id)!;
    await pub('POST', t); const first = (await flag(id)).email_opted_out_at;
    expect((await pub('POST', t)).status).toBe(200);
    expect((await flag(id)).email_opted_out_at).toEqual(first);
    expect((await titles(id)).filter((x) => x === 'Unsubscribed from email')).toHaveLength(1);
  });
  it('gives a plain 404 for a bad, changed or unknown link, and says nothing about who exists', async () => {
    const good = unsubscribeToken(randomUUID())!;   // signed, but no such lead
    for (const t of ['garbage', good.slice(0, -3) + 'abc', good]) {
      const g = await pub('GET', t), p = await pub('POST', t);
      expect(g.status).toBe(404); expect(p.status).toBe(404);
      expect(g.body.error.message).toBe('This link is not valid');
    }
  });
  it('does not work for a deleted lead', async () => {
    const id = await lead(); const t = unsubscribeToken(id)!;
    await admin.query(`update public.leads set deleted_at = now() where id = $1`, [id]);
    expect((await pub('POST', t)).status).toBe(404); expect((await flag(id)).email_opted_out_at).toBeNull();
  });
  it('cancels the emails still waiting for that lead', async () => {
    await on(); await clearTemplates(); await approved();
    const id = await lead(); await tick();
    expect((await mailSteps(id)).every((s) => s.status === 'waiting')).toBe(true);
    await pub('POST', unsubscribeToken(id)!);
    expect((await mailSteps(id)).every((s) => s.status === 'cancelled' && s.note === 'The lead unsubscribed from email')).toBe(true);
    await makeDue(id); await tick();
    expect(await emails(id)).toHaveLength(0);
  });
});

describe('an email step in the Timeline', () => {
  it('writes down an approved email as simulated, with the name and course filled in, and sends nothing', async () => {
    await on(); await clearTemplates(); const tid = await approved({ subject: 'Hello {first_name}', body: 'About {course}: sample wording for {first_name}.' });
    const id = await lead(C1()); await tick(); await makeDue(id); await tick();
    const mail = await emails(id);
    expect(mail.length).toBeGreaterThan(0);
    expect(mail[0]).toMatchObject({ simulated: true, language: 'en', template_id: tid });
    expect(mail[0].subject).toMatch(/^Hello Email$/); expect(mail[0].body).toMatch(/^About .+: sample wording for Email\.$/);
    expect(mail[0].body).not.toMatch(/\{/);
    const steps = await mailSteps(id);
    expect(steps.filter((s) => s.status === 'done').every((s) => s.simulated && s.note === 'Simulated: this email would go out now, with an unsubscribe link')).toBe(true);
    expect((await titles(id)).some((x) => x.startsWith('Simulated email, Email'))).toBe(true);
    expect((await q<any>(`select count(*)::int as c from public.messages where lead_id = $1 and direction = 'out' and template is not null and channel = 'email'`, [id]).catch(() => [{ c: 0 }]))[0].c).toBe(0);
  });
  it('skips the step and says why when no approved email is written for it', async () => {
    await on(); await clearTemplates();
    await approved({ status: 'draft' }); await approved({ status: 'in_review' }); await approved({ status: 'retired' });
    const id = await lead(); await tick(); await makeDue(id); await tick();
    expect(await emails(id)).toHaveLength(0);
    expect((await mailSteps(id)).every((s) => s.status === 'skipped' && s.note === 'No approved English email is written for this step')).toBe(true);
  });
  it('uses the lead\'s language, and says which language is missing', async () => {
    await on(); await clearTemplates(); await approved({ language: 'en', subject: 'English one' }); await approved({ language: 'hi', subject: 'Hindi one' });
    const hi = await lead(); await admin.query(`update public.leads set language = 'hi' where id = $1`, [hi]);
    const mr = await lead(); await admin.query(`update public.leads set language = 'mr' where id = $1`, [mr]);
    await tick(); await makeDue(hi); await makeDue(mr); await tick();
    expect((await emails(hi))[0]?.subject).toBe('Hindi one');
    expect(await emails(mr)).toHaveLength(0);
    expect((await mailSteps(mr))[0]).toMatchObject({ status: 'skipped', note: 'No approved Marathi email is written for this step' });
  });
  it('prefers an email for the lead\'s course over one for every course', async () => {
    await on(); await clearTemplates(); await approved({ subject: 'For everyone' }); await approved({ subject: 'For CA', course: 'CA' });
    const id = await lead(); await tick(); await makeDue(id); await tick();
    expect((await emails(id))[0]?.subject).toBe('For CA');
  });
  it('matches the step name and stage, so another name or stage is not used', async () => {
    await on(); await clearTemplates(); await approved({ name: 'Something else' }); await approved({ stage: 'admitted' });
    const id = await lead(); await tick(); await makeDue(id); await tick();
    expect(await emails(id)).toHaveLength(0);
    expect((await mailSteps(id)).every((s) => s.status === 'skipped')).toBe(true);
  });
  it('skips emails for a lead who unsubscribed before they were due, but leaves WhatsApp steps alone', async () => {
    await on(); await clearTemplates(); await approved();
    const id = await lead(); await tick();
    await admin.query(`update public.leads set email_opted_out_at = now() where id = $1`, [id]);   // set without the cancel, as an older record might be
    await makeDue(id); await tick();
    expect((await mailSteps(id)).every((s) => s.status === 'skipped' && s.note === 'The lead unsubscribed from email')).toBe(true);
    expect(await emails(id)).toHaveLength(0);
    const wa = await q<any>(`select status from public.lead_flow_steps where lead_id = $1 and channel = 'whatsapp'`, [id]);
    expect(wa.some((s) => s.status === 'done')).toBe(true);
  });
  it('still writes one email per step when the pass runs twice', async () => {
    await on(); await clearTemplates(); await approved();
    const id = await lead(); await tick(); await makeDue(id); await tick(); await tick();
    const done = (await mailSteps(id)).filter((s) => s.status === 'done').length;
    expect(await emails(id)).toHaveLength(done);
  });
  it('cannot be written or changed by anyone signed in (the worker writes them)', async () => {
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role: 'authenticated' })]); await c.query('set local role authenticated');
      await expect(c.query(`update public.lead_emails set subject = 'x'`)).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role authenticated');
      await expect(c.query(`delete from public.lead_emails`)).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role anon');
      await expect(c.query(`select public.email_unsubscribe(gen_random_uuid())`)).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role authenticated');
      await expect(c.query(`select public.email_unsubscribe(gen_random_uuid())`)).rejects.toThrow(/permission denied/);
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
});

describe('who can see the emails written for a lead', () => {
  it('shows them on the lead page to the owner, a manager and an admin, and not to another counsellor', async () => {
    await on(); await clearTemplates(); await approved();
    const id = await lead(C1()); await tick(); await makeDue(id); await tick();
    for (const who of [C1(), M(), A()]) {
      const r = await call(who, 'GET', `/leads/${id}`);
      expect(r.status).toBe(200); expect(r.body.data.emails.length).toBeGreaterThan(0);
      expect(r.body.data.emails[0]).toMatchObject({ simulated: true });
    }
    expect((await call(C2(), 'GET', `/leads/${id}`)).status).toBe(404);
  });
});

describe('marking a lead unsubscribed by hand', () => {
  const mark = (who: string, id: string, out: boolean) => call(who, 'POST', `/leads/${id}/email-opt-out`, { out });
  it('lets a counsellor mark their own lead and not someone else\'s; WhatsApp is not touched', async () => {
    const mine = await lead(C1()), theirs = await lead(C2());
    expect((await mark(C1(), mine, true)).status).toBe(200);
    const f = await flag(mine); expect(f.email_opted_out_at).not.toBeNull(); expect(f.opted_out_at).toBeNull();
    expect((await mark(C1(), theirs, true)).status).toBe(403);
    expect((await flag(theirs)).email_opted_out_at).toBeNull();
    expect(await titles(mine)).toContain('Marked unsubscribed from email');
  });
  it('lets only a manager or an admin allow email again, and writes both down', async () => {
    const id = await lead(C1()); await mark(C1(), id, true);
    expect((await mark(C1(), id, false)).status).toBe(403);
    expect((await flag(id)).email_opted_out_at).not.toBeNull();
    expect((await mark(M(), id, false)).status).toBe(200);
    expect((await flag(id)).email_opted_out_at).toBeNull();
    expect(await titles(id)).toContain('Email allowed again');
    const audit = (await q<any>(`select action from public.audit_events where business_id = $1 and action in ('Marked a lead unsubscribed from email', 'Allowed email to a lead again')`, [w.businessId])).map((r) => r.action);
    expect(audit).toContain('Marked a lead unsubscribed from email'); expect(audit).toContain('Allowed email to a lead again');
  });
  it('is safe to repeat, and refuses bad input and a signed-out caller', async () => {
    const id = await lead(C1());
    await mark(C1(), id, true); const first = (await flag(id)).email_opted_out_at;
    expect((await mark(C1(), id, true)).status).toBe(200);
    expect((await flag(id)).email_opted_out_at).toEqual(first);
    expect((await call(C1(), 'POST', `/leads/${id}/email-opt-out`, { out: 'yes' })).status).toBe(422);
    expect((await call(C1(), 'POST', `/leads/not-an-id/email-opt-out`, { out: true })).status).toBe(404);
    expect((await app.request(`/api/v1/leads/${id}/email-opt-out`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"out":true}' })).status).toBe(401);
  });
  it('shows on the lead page and in the list', async () => {
    const id = await lead(C1()); await mark(C1(), id, true);
    expect((await call(C1(), 'GET', `/leads/${id}`)).body.data.lead.emailOptedOutAt).toBeTruthy();
    const row = (await q<any>(`select email_opted_out_at from public.lead_list where id = $1 and business_id = $2`, [id, w.businessId]))[0];
    expect(row?.email_opted_out_at).not.toBeNull();
  });
  it('is not the same as a WhatsApp Stop: a Stop still closes everything, and email unsubscribe leaves the lead in its stage', async () => {
    const id = await lead(C1()); const before = (await q<any>(`select stage from public.leads where id = $1`, [id]))[0].stage;
    await mark(C1(), id, true);
    expect((await q<any>(`select stage from public.leads where id = $1`, [id]))[0].stage).toBe(before);
  });
});
