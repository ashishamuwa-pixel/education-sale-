import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { admin, api, leadsOf, makeWorld, post, type World } from './support/helpers';

let w: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('lead sources API', () => {
  it('lets an admin add a source, shows its secret once, and stores only a hash that works for capture', async () => {
    const res = await api(w.people.admin!.id, 'POST', '/sources', { kind: 'meta_lead_ads', label: 'Meta Lead Ads', courseId: w.courses.CA });
    expect(res.status).toBe(201);
    const { id, secret, address } = (await res.json()).data;
    expect(address).toBe(`/api/v1/capture/${id}`);
    const stored = await admin.query(`select secret_hash from public.lead_sources where id = $1`, [id]);
    expect(stored.rows[0].secret_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(stored.rows[0].secret_hash).not.toBe(secret);
    expect((await post({ id, secret }, { name: 'Via Meta', phone: '9500000001' })).status).toBe(202);
    const l = (await leadsOf(w.businessId)).find((x) => x.phone_e164 === '+919500000001');
    expect(l).toMatchObject({ source: 'meta_lead_ads', course_id: w.courses.CA });
  });

  it('refuses a manager and a counsellor, and a bad kind', async () => {
    for (const k of ['manager', 'c1']) expect((await api(w.people[k]!.id, 'POST', '/sources', { kind: 'meta_lead_ads', label: 'X' })).status).toBe(403);
    expect((await api(w.people.admin!.id, 'POST', '/sources', { kind: 'facebook', label: 'X' })).status).toBe(422);
  });

  it('refuses a request with no token or a forged one', async () => {
    const { app } = await import('./support/helpers');
    expect((await app.request('/api/v1/sources')).status).toBe(401);
    expect((await app.request('/api/v1/sources', { headers: { Authorization: 'Bearer abc.def.ghi' } })).status).toBe(401);
  });

  it('rotates a secret: the old one stops working at once', async () => {
    const made = (await (await api(w.people.admin!.id, 'POST', '/sources', { kind: 'website_form', label: 'Second form' })).json()).data;
    expect((await post(made, { name: 'Before', phone: '9500000002' })).status).toBe(202);
    const rotated = (await (await api(w.people.admin!.id, 'POST', `/sources/${made.id}/rotate`)).json()).data;
    expect((await post(made, { name: 'Old key', phone: '9500000003' })).status).toBe(401);
    expect((await post({ id: made.id, secret: rotated.secret }, { name: 'New key', phone: '9500000003' })).status).toBe(202);
  });

  it('turns a source off', async () => {
    const made = (await (await api(w.people.admin!.id, 'POST', '/sources', { kind: 'website_form', label: 'Temp' })).json()).data;
    expect((await api(w.people.admin!.id, 'DELETE', `/sources/${made.id}`)).status).toBe(200);
    expect((await post(made, { name: 'Late', phone: '9500000004' })).status).toBe(401);
  });

  it('imports CSV rows through the same checks, reporting new, known and invalid rows', async () => {
    const csv = (await (await api(w.people.admin!.id, 'POST', '/sources', { kind: 'csv_import', label: 'CSV import' })).json()).data;
    expect(csv.address).toBeNull();
    await post(w.source, { name: 'Already Here', phone: '9500000010' });
    const rows = [
      { name: 'Import One', phone: '9500000011', course: 'CA' },
      { name: 'Import Two', phone: '+91 95000 00012', language: 'Hindi' },
      { name: 'Already Here', phone: '95000 00010' },
      { name: 'Bad Phone', phone: '123' },
      'not an object',
    ];
    const res = await api(w.people.manager!.id, 'POST', `/sources/${csv.id}/import`, { rows });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ created: 2, duplicate: 1, invalid: 2, invalidRows: [4, 5] });
    const imported = (await leadsOf(w.businessId)).filter((l) => l.source === 'csv_import');
    expect(imported).toHaveLength(2);
    expect(imported.find((l) => l.customer_name === 'Import Two').language).toBe('hi');
  });

  it('refuses an import from a counsellor, into a non-CSV source, or over 2000 rows', async () => {
    const csv = (await (await api(w.people.admin!.id, 'POST', '/sources', { kind: 'csv_import', label: 'CSV two' })).json()).data;
    expect((await api(w.people.c1!.id, 'POST', `/sources/${csv.id}/import`, { rows: [{ phone: '9500000020' }] })).status).toBe(403);
    expect((await api(w.people.admin!.id, 'POST', `/sources/${w.source.id}/import`, { rows: [{ phone: '9500000021' }] })).status).toBe(422);
    expect((await api(w.people.admin!.id, 'POST', `/sources/${csv.id}/import`, { rows: Array(2001).fill({ phone: '9500000022' }) })).status).toBe(422);
  });

  it('lists sources with 30-day numbers for admins and managers only', async () => {
    const res = await api(w.people.manager!.id, 'GET', '/sources');
    expect(res.status).toBe(200);
    const rows = (await res.json()).data as { label: string; leads30d: number }[];
    expect(rows.find((r) => r.label === 'Website form')!.leads30d).toBeGreaterThan(0);
    expect((await api(w.people.c1!.id, 'GET', '/sources')).status).toBe(403);
  });
});
