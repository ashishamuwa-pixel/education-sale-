import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { admin, api, leadsOf, makeWorld, nextPhone, post, q, type World } from './support/helpers';
import { addressOf } from '../src/sources/controller';

let w: World; let other: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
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

const ADM = () => w.people.admin!.id;
const MGR = () => w.people.manager!.id;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const mk = async (kind = 'website_form', label = 'New source', courseId?: string) => (await call(ADM(), 'POST', '/sources', { kind, label, courseId })).body.data as { id: string; secret: string; address: string | null };
const listed = async (uid = MGR()) => (await call(uid, 'GET', '/sources')).body.data as any[];
const one = async (id: string, uid = MGR()) => (await listed(uid)).find((x) => x.id === id);
const audits = (like: string) => q<{ action: string; target: string; severity: string }>(`select action, target, severity from public.audit_events where business_id = $1 and action like $2 order by at, id`, [w.businessId, like]);

describe('Lead sources screen: the overview', () => {
  it('shows course, sample mark, address and how the last 30 days of arrivals ended', async () => {
    const s = await mk('website_form', 'Overview form', w.courses.CA);
    const p1 = nextPhone(), p2 = nextPhone();
    expect((await post(s, { name: 'Arrived One', phone: p1 })).status).toBe(202);
    expect((await post(s, { name: 'Arrived Two', phone: p2 })).status).toBe(202);
    expect((await post(s, { name: 'Arrived One Again', phone: p1 })).status).toBe(202);   // a known person
    expect((await post(s, { name: 'No Phone', phone: '123' })).status).toBe(422);
    expect((await post(s, { name: 'Wrong Key', phone: nextPhone() }, 'not-the-secret')).status).toBe(401);
    await admin.query(`update public.leads set stage = 'qualified' where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + p1]);
    const row = await one(s.id);
    expect(row).toMatchObject({ label: 'Overview form', kind: 'website_form', active: true, courseId: w.courses.CA, courseName: 'CA', isSample: false, leads30d: 2, qualifiedPct: 50,
      address: `/api/v1/capture/${s.id}`, arrivals30d: { created: 2, duplicate: 1, refused: 1, invalid: 1 } });
    expect(row.lastLead).toBeTruthy();
  });

  it('ignores arrivals older than 30 days, and shows nothing for a source with no leads', async () => {
    const s = await mk('website_form', 'Old news');
    await post(s, { name: 'Old Lead', phone: nextPhone() });
    await post(s, { name: 'Wrong Key', phone: nextPhone() }, 'nope');
    await admin.query(`update public.capture_events set received_at = now() - interval '40 days' where source_id = $1 and result = 'refused'`, [s.id]);
    await admin.query(`update public.leads set created_at = now() - interval '40 days' where source_id = $1`, [s.id]);
    expect(await one(s.id)).toMatchObject({ leads30d: 0, qualifiedPct: 0, arrivals30d: { created: 1, duplicate: 0, refused: 0, invalid: 0 } });
    const empty = await mk('whatsapp_click_to_chat', 'Quiet');
    expect(await one(empty.id)).toMatchObject({ leads30d: 0, qualifiedPct: 0, lastLead: null, courseId: null, courseName: null, arrivals30d: { created: 0, duplicate: 0, refused: 0, invalid: 0 } });
  });

  it('counts an import under its source, and a CSV source has no address', async () => {
    const s = await mk('csv_import', 'Overview CSV');
    expect(s.address).toBeNull();
    const res = await call(MGR(), 'POST', `/sources/${s.id}/import`, { rows: [{ name: 'Imp A', phone: nextPhone() }, { name: 'Imp B', phone: nextPhone() }, { name: 'Imp C', phone: '1' }] });
    expect(res.body.data).toMatchObject({ created: 2, invalid: 1 });
    expect(await one(s.id)).toMatchObject({ address: null, leads30d: 2, arrivals30d: { created: 2, duplicate: 0, refused: 0, invalid: 1 } });
  });

  it('is for admins and managers of the same business only', async () => {
    const s = await mk('website_form', 'Mine only');
    expect(await one(s.id, ADM())).toBeTruthy();
    expect((await call(w.people.c1!.id, 'GET', '/sources')).status).toBe(403);
    const theirs = await listed(other.people.manager!.id);
    expect(theirs.find((x) => x.id === s.id)).toBeUndefined();
    expect(theirs.every((x) => x.label !== 'Mine only')).toBe(true);
  });

  it('builds the full address only when a public address is set', () => {
    expect(addressOf('website_form', 'abc', undefined)).toBe('/api/v1/capture/abc');
    expect(addressOf('website_form', 'abc', 'https://api.example.com')).toBe('https://api.example.com/api/v1/capture/abc');
    expect(addressOf('website_form', 'abc', 'https://api.example.com/')).toBe('https://api.example.com/api/v1/capture/abc');
    expect(addressOf('csv_import', 'abc', 'https://api.example.com')).toBeNull();
  });
});

describe('Lead sources screen: editing', () => {
  it('changes the name and default course, and audits it once', async () => {
    const s = await mk('website_form', 'Before name');
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: '  After name  ', courseId: w.courses.CLAT })).status).toBe(200);
    expect(await one(s.id)).toMatchObject({ label: 'After name', courseId: w.courses.CLAT, courseName: 'CLAT and AILET' });
    await post(s, { name: 'Default Course', phone: nextPhone() });
    expect((await q(`select course_id from public.leads where source_id = $1`, [s.id]))[0].course_id).toBe(w.courses.CLAT);
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'After name', courseId: null })).status).toBe(200);
    expect((await one(s.id)).courseId).toBeNull();
    expect((await audits('Edited lead source')).filter((a) => a.target === 'After name').length).toBe(2);
  });

  it('does nothing and logs nothing when nothing changed', async () => {
    const s = await mk('website_form', 'Same as ever', w.courses.CA);
    const before = (await audits('Edited lead source')).length;
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Same as ever', courseId: w.courses.CA })).status).toBe(200);
    expect((await audits('Edited lead source')).length).toBe(before);
  });

  it('refuses a blank or long name, a bad course, an inactive new course, and other people\'s sources', async () => {
    const s = await mk('website_form', 'Strict');
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: '   ', courseId: null })).status).toBe(422);
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'x'.repeat(81), courseId: null })).status).toBe(422);
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Strict', courseId: 'nope' })).status).toBe(422);
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Strict' })).status).toBe(422);               // the course must be said, even if empty
    const foreign = (await q<{ id: string }>(`select id from public.courses where business_id = $1 limit 1`, [other.businessId]))[0]!.id;
    expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Strict', courseId: foreign })).status).toBe(422);
    await admin.query(`update public.courses set active = false where id = $1`, [w.courses.ACCA]);
    try {
      expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Strict', courseId: w.courses.ACCA })).status).toBe(422);
      expect((await call(ADM(), 'POST', '/sources', { kind: 'website_form', label: 'Born with it', courseId: w.courses.ACCA })).status).toBe(422);
      // A source that already has the course keeps it when only the name changes.
      await admin.query(`update public.lead_sources set course_id = $2 where id = $1`, [s.id, w.courses.ACCA]);
      expect((await call(ADM(), 'PUT', `/sources/${s.id}`, { label: 'Strict renamed', courseId: w.courses.ACCA })).status).toBe(200);
    } finally { await admin.query(`update public.courses set active = true where id = $1`, [w.courses.ACCA]); }
    expect((await call(other.people.admin!.id, 'PUT', `/sources/${s.id}`, { label: 'Stolen', courseId: null })).status).toBe(422);
    expect((await call(ADM(), 'PUT', '/sources/nope', { label: 'X', courseId: null })).status).toBe(404);
    expect((await one(s.id)).label).toBe('Strict renamed');
  });

  it('is closed to managers and counsellors', async () => {
    const s = await mk('website_form', 'Admin only');
    for (const uid of [MGR(), w.people.c1!.id]) {
      expect((await call(uid, 'PUT', `/sources/${s.id}`, { label: 'Hacked', courseId: null })).status).toBe(403);
      expect((await call(uid, 'POST', `/sources/${s.id}/active`, { active: false })).status).toBe(403);
    }
    expect(await one(s.id)).toMatchObject({ label: 'Admin only', active: true });
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: false });
    for (const uid of [MGR(), w.people.c1!.id]) expect((await call(uid, 'POST', `/sources/${s.id}/active`, { active: true })).status).toBe(403);
    expect((await one(s.id)).active).toBe(false);
  });
});

describe('Lead sources screen: turning on and off', () => {
  it('turns a source off and back on, and capture follows', async () => {
    const s = await mk('website_form', 'Switchable');
    expect((await post(s, { name: 'First One', phone: nextPhone() })).status).toBe(202);
    expect((await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: false })).body.data).toEqual({ id: s.id, active: false });
    expect((await one(s.id)).active).toBe(false);
    expect((await post(s, { name: 'While Off', phone: nextPhone() })).status).toBe(401);
    expect((await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: true })).body.data).toEqual({ id: s.id, active: true });
    expect((await post(s, { name: 'Back On', phone: nextPhone() })).status).toBe(202);
    expect((await audits('Turned off lead source')).filter((a) => a.target === 'Switchable')).toEqual([{ action: 'Turned off lead source', target: 'Switchable', severity: 'warning' }]);
    expect((await audits('Turned on lead source')).filter((a) => a.target === 'Switchable')).toEqual([{ action: 'Turned on lead source', target: 'Switchable', severity: 'warning' }]);
  });

  it('does nothing and logs nothing when it is already in that state, and refuses odd input', async () => {
    const s = await mk('website_form', 'Twice');
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: true });
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: false });
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: false });
    await call(ADM(), 'DELETE', `/sources/${s.id}`);
    expect((await audits('Turned %')).filter((a) => a.target === 'Twice').length).toBe(1);
    expect((await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: 'yes' })).status).toBe(422);
    expect((await call(ADM(), 'POST', `/sources/${s.id}/active`, {})).status).toBe(422);
    expect((await call(other.people.admin!.id, 'POST', `/sources/${s.id}/active`, { active: true })).status).toBe(422);
    expect((await one(s.id)).active).toBe(false);
  });

  it('keeps a turned-off CSV source from importing, and lets it import again once on', async () => {
    const s = await mk('csv_import', 'Off CSV');
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: false });
    expect((await call(MGR(), 'POST', `/sources/${s.id}/import`, { rows: [{ name: 'Nobody', phone: nextPhone() }] })).status).toBe(422);
    await call(ADM(), 'POST', `/sources/${s.id}/active`, { active: true });
    expect((await call(MGR(), 'POST', `/sources/${s.id}/import`, { rows: [{ name: 'Somebody', phone: nextPhone() }] })).status).toBe(200);
  });
});

describe('Lead sources screen: secrets', () => {
  it('never writes a secret into the audit log, and shows it only when it is made', async () => {
    const s = await mk('website_form', 'Quiet keeper');
    const rotated = (await call(ADM(), 'POST', `/sources/${s.id}/rotate`)).body.data;
    expect(rotated.secret).not.toBe(s.secret);
    const log = JSON.stringify(await q(`select * from public.audit_events where business_id = $1`, [w.businessId]));
    expect(log).not.toContain(s.secret);
    expect(log).not.toContain(rotated.secret);
    expect(JSON.stringify(await listed())).not.toContain(rotated.secret);
    expect(JSON.stringify(await listed())).not.toMatch(/secret/i);
  });
});
