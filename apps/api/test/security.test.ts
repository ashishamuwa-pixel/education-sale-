import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asCaller, closePool } from '../src/db';
import { admin, makeWorld, post, type World } from './support/helpers';

let w: World; let other: World;
beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 });
  other = await makeWorld({ counsellors: 1 });
  // c1 and c2 each get leads by turns; one lead stays unassigned (manual flip); the other business gets one too.
  for (let i = 0; i < 4; i++) await post(w.source, { name: `Visible ${i}`, phone: `94000000${10 + i}` });
  await admin.query(`update public.leads set owner_id = null where id = (select id from public.leads where business_id = $1 and customer_name = 'Visible 3')`, [w.businessId]);
  await post(other.source, { name: 'Other Business', phone: '9499999999' });
});
afterAll(async () => { await closePool(); await admin.end(); });

const claims = (id: string) => ({ sub: id, role: 'authenticated' });
const list = (id: string) => asCaller(claims(id), (tx) => tx.query('select * from public.lead_list order by created_at')).then((r) => r.rows);

describe('who sees which lead', () => {
  it('a counsellor sees their own leads and the unassigned pool, nothing else', async () => {
    const rows = await list(w.people.c1!.id);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect([w.people.c1!.id, null]).toContain(r.owner_id);
    expect(rows.some((r) => r.owner_id === w.people.c2!.id)).toBe(false);
  });
  it('a manager and an admin see every lead of the business, and never another business', async () => {
    for (const k of ['manager', 'admin']) {
      const rows = await list(w.people[k]!.id);
      expect(rows).toHaveLength(4);
      expect(rows.every((r) => r.business_id === w.businessId)).toBe(true);
    }
  });
  it('a suspended person sees nothing', async () => {
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [w.people.c2!.id]);
    expect(await list(w.people.c2!.id)).toHaveLength(0);
    await admin.query(`update public.profiles set status = 'active' where id = $1`, [w.people.c2!.id]);
  });
});

describe('phone numbers', () => {
  it('shows the whole number only to the lead owner', async () => {
    const mine = (await list(w.people.c1!.id)).filter((r) => r.owner_id === w.people.c1!.id);
    expect(mine.every((r) => /^\+91\d{10}$/.test(r.phone) && r.phone_masked === false)).toBe(true);
    const asManager = await list(w.people.manager!.id);
    expect(asManager.every((r) => r.phone.includes('•') && r.phone_masked === true)).toBe(true);
    const pool = (await list(w.people.c1!.id)).filter((r) => r.owner_id === null);
    expect(pool.every((r) => r.phone.includes('•'))).toBe(true);
  });
  it('cannot be read from the leads table by anyone signed in', async () => {
    await expect(asCaller(claims(w.people.admin!.id), (tx) => tx.query('select phone_e164 from public.leads'))).rejects.toThrow(/permission denied/);
    await expect(asCaller(claims(w.people.admin!.id), (tx) => tx.query('select * from public.leads'))).rejects.toThrow(/permission denied/);
  });
  it('is revealed to a manager only with an audit line, and refused to a counsellor who does not own the lead', async () => {
    const lead = (await admin.query(`select id from public.leads where business_id = $1 and owner_id = $2 limit 1`, [w.businessId, w.people.c2!.id])).rows[0];
    const shown = await asCaller(claims(w.people.manager!.id), (tx) => tx.query('select public.reveal_phone($1) as p', [lead.id]));
    expect(shown.rows[0].p).toMatch(/^\+91\d{10}$/);
    const audit = await admin.query(`select action, actor_id from public.audit_events where business_id = $1 and action = 'Showed phone number'`, [w.businessId]);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].actor_id).toBe(w.people.manager!.id);
    await expect(asCaller(claims(w.people.c1!.id), (tx) => tx.query('select public.reveal_phone($1)', [lead.id]))).rejects.toThrow(/Lead not found|Only the lead/);
    // The owner needs no reveal and leaves no audit line.
    await asCaller(claims(w.people.c2!.id), (tx) => tx.query('select public.reveal_phone($1)', [lead.id]));
    expect((await admin.query(`select 1 from public.audit_events where business_id = $1 and action = 'Showed phone number'`, [w.businessId])).rows).toHaveLength(1);
  });
});

describe('secrets and the capture function', () => {
  it('nobody signed in can read a source secret hash, and counsellors cannot list sources', async () => {
    await expect(asCaller(claims(w.people.admin!.id), (tx) => tx.query('select secret_hash from public.lead_sources'))).rejects.toThrow(/permission denied/);
    const rows = await asCaller(claims(w.people.c1!.id), (tx) => tx.query('select id from public.lead_sources')).then((r) => r.rows);
    expect(rows).toHaveLength(0);
  });
  it('only the service role can run capture_lead: not anon, not a signed-in person', async () => {
    for (const role of ['anon', 'authenticated']) {
      const c = await admin.connect();
      try {
        await c.query('begin'); await c.query(`set local role ${role}`);
        await expect(c.query('select * from public.capture_lead($1, $2::jsonb)', [w.source.id, '{"phone":"9876543210"}'])).rejects.toThrow(/permission denied/);
      } finally { await c.query('rollback'); c.release(); }
    }
  });
  it('leaves capture_events and audit_events closed to counsellors', async () => {
    await expect(asCaller(claims(w.people.c1!.id), (tx) => tx.query('select * from public.capture_events'))).rejects.toThrow(/permission denied/);
    expect((await asCaller(claims(w.people.c1!.id), (tx) => tx.query('select * from public.audit_events'))).rows).toHaveLength(0);
  });
  it('lets a counsellor move only their own leads (through the checked function), and never write, reassign or score them directly', async () => {
    const mine = (await admin.query(`select id from public.leads where business_id = $1 and owner_id = $2 limit 1`, [w.businessId, w.people.c1!.id])).rows[0];
    const theirs = (await admin.query(`select id from public.leads where business_id = $1 and owner_id = $2 limit 1`, [w.businessId, w.people.c2!.id])).rows[0];
    const move = (id: string) => asCaller(claims(w.people.c1!.id), (tx) => tx.query(`select public.move_lead_stage($1, 'qualified')`, [id]));
    await move(mine.id);
    await expect(move(theirs.id)).rejects.toThrow();
    // Every direct write to a lead is refused: they all go through functions that check who is asking and leave a history line.
    for (const set of [`stage = 'qualified'`, `owner_id = '${w.people.c2!.id}'`, `temperature = 'hot'`, `customer_name = 'Renamed Directly'`, `email = 'x@example.test'`, `course_id = null`, `next_step = 'x'`])
      await expect(asCaller(claims(w.people.c1!.id), (tx) => tx.query(`update public.leads set ${set} where id = $1`, [mine.id])), set).rejects.toThrow(/permission denied/);
    const t = await admin.query(`select title, actor_name from public.timeline_events where lead_id = $1 and kind = 'stage'`, [mine.id]);
    expect(t.rows[0]).toMatchObject({ title: 'Moved to Qualified', actor_name: 'Sample c1' });
  });
});
