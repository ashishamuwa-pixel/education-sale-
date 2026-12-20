import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asCaller, closePool } from '../src/db';
import { admin, api, app, makeWorld, nextPhone, post, q, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const MGR = () => w.people.manager!.id;
const ADM = () => w.people.admin!.id;
const C1 = () => w.people.c1!.id;
const C2 = () => w.people.c2!.id;
const list = async (uid = MGR(), qs = '') => (await call(uid, 'GET', '/courses' + qs)).body.data;
const find = async (name: string, uid = MGR()) => (await list(uid)).items.find((c: any) => c.name === name);
const audits = (world: World, like: string) => q<{ action: string; target: string }>(`select action, target from public.audit_events where business_id = $1 and action like $2 order by at, id`, [world.businessId, like]);
const course = (name: string) => q(`select * from public.courses where business_id = $1 and name = $2`, [w.businessId, name]).then((r) => r[0]);
const add = (body: object, uid = MGR()) => call(uid, 'POST', '/courses', body);
async function lead(world: World, name: string, text: string, owner?: string | null, stage?: string) {
  const phone = nextPhone();
  expect((await post(world.source, { name, phone, course: text, language: 'English' })).status).toBe(202);
  const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [world.businessId, '+91' + phone]))[0]!.id;
  if (owner !== undefined) await admin.query(`update public.leads set owner_id = $2 where id = $1`, [id, owner]);
  if (stage) await admin.query(`update public.leads set stage = $2 where id = $1`, [id, stage]);
  return id;
}

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
afterAll(async () => { await closePool(); await admin.end(); });

describe('GET /courses', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/courses')).status).toBe(401); });

  it('lists the business\'s courses in order with their batches, and never another business\'s', async () => {
    const d = await list();
    expect(d.items.map((c: any) => c.code)).toEqual(['ACCA', 'CA', 'CLAT']);   // the sample courses share order 0, so by name
    expect(d.items.find((c: any) => c.code === 'CLAT')).toMatchObject({ name: 'CLAT and AILET', aliases: ['clat', 'ailet'], active: true, isSample: true, batches: [] });
    expect(d.counts).toEqual({ all: 3, active: 3, inactive: 0 });
    expect((await list(other.people.manager!.id)).items.every((c: any) => c.id !== d.items[0].id)).toBe(true);
    expect(Object.keys(d).sort()).toEqual(['counts', 'items']);
  });

  it('counts leads per course as totals (in progress and admitted), within what the caller may see', async () => {
    const own = await lead(w, 'Cnt Own', 'CA', C1(), 'qualified');
    await lead(w, 'Cnt Admitted', 'CA', C1(), 'admitted');
    await lead(w, 'Cnt Lost', 'CA', C1(), 'lost');
    await lead(w, 'Cnt Other', 'CA', C2(), 'counselling_booked');
    await lead(w, 'Cnt Pool', 'CA', null, 'new_lead');
    await lead(w, 'Cnt Acca', 'ACCA', C2(), 'qualified');
    const m = (await list()).items;
    expect(m.find((c: any) => c.code === 'CA')).toMatchObject({ leads: 5, inProgress: 3, admitted: 1 });
    expect(m.find((c: any) => c.code === 'ACCA')).toMatchObject({ leads: 1, inProgress: 1, admitted: 0 });
    const c1 = (await list(C1())).items;   // a counsellor sees their own leads and the unassigned pool, like every other screen
    expect(c1.find((c: any) => c.code === 'CA')).toMatchObject({ leads: 4, inProgress: 2, admitted: 1 });
    expect(c1.find((c: any) => c.code === 'ACCA')).toMatchObject({ leads: 0 });
    expect(own).toBeTruthy();
  });

  it('filters by active or inactive and by search (a % is a plain character), counts ignore the status filter, and refuses nonsense', async () => {
    await admin.query(`update public.courses set active = false where business_id = $1 and code = 'ACCA'`, [w.businessId]);
    expect((await list(MGR(), '?status=inactive')).items.map((c: any) => c.code)).toEqual(['ACCA']);
    expect((await list(MGR(), '?status=active')).items.map((c: any) => c.code)).toEqual(['CA', 'CLAT']);
    expect((await list(MGR(), '?status=active')).counts).toEqual({ all: 3, active: 2, inactive: 1 });
    expect((await list(MGR(), '?q=ailet')).items.map((c: any) => c.code)).toEqual(['CLAT']);        // by another name
    expect((await list(MGR(), '?q=chartered')).items.map((c: any) => c.code)).toEqual(['CA']);
    expect((await list(MGR(), '?q=%25')).items).toEqual([]);
    expect((await call(MGR(), 'GET', '/courses?status=archived')).status).toBe(422);
    await admin.query(`update public.courses set active = true where business_id = $1 and code = 'ACCA'`, [w.businessId]);
  });
});

describe('adding a course', () => {
  it('a manager or admin adds one: aliases are tidied, the order goes after the last, and it is audited', async () => {
    const r = await add({ code: 'CS', name: 'Company Secretary', aliases: ['  CS  ', 'cs foundation', 'CS', '', 'cs foundation'], brochureUrl: ' https://example.test/cs.pdf ' });
    expect(r.status).toBe(201);
    const c = await course('Company Secretary');
    expect(c).toMatchObject({ code: 'CS', aliases: ['cs', 'cs foundation'], brochure_url: 'https://example.test/cs.pdf', active: true, is_sample: false });
    expect(c.sort_order).toBeGreaterThan(Math.max(...(await list()).items.filter((i: any) => i.name !== 'Company Secretary').map((i: any) => i.sortOrder)));
    expect(await audits(w, 'Added a course')).toContainEqual({ action: 'Added a course', target: 'Company Secretary' });
    expect((await add({ code: 'CMA', name: 'CMA India' }, ADM())).status).toBe(201);
    expect((await course('CMA India')).brochure_url).toBeNull();
  });

  it('a counsellor cannot, and nothing is saved', async () => {
    const before = (await q(`select count(*)::int as n from public.courses where business_id = $1`, [w.businessId]))[0].n;
    expect((await add({ code: 'XX', name: 'Nope' }, C1())).status).toBe(403);
    expect((await q(`select count(*)::int as n from public.courses where business_id = $1`, [w.businessId]))[0].n).toBe(before);
  });

  it('refuses nonsense with a clear message', async () => {
    const good = { code: 'OK1', name: 'Fine course' };
    const cases: [string, object, string?][] = [
      ['blank code', { ...good, code: '  ' }], ['long code', { ...good, code: 'x'.repeat(21) }], ['blank name', { ...good, name: '' }], ['long name', { ...good, name: 'x'.repeat(81) }],
      ['http link', { ...good, brochureUrl: 'http://example.test/a.pdf' }, 'https'], ['link with a space', { ...good, brochureUrl: 'https://example.test/a b.pdf' }], ['not a link', { ...good, brochureUrl: 'brochure' }],
      ['11 other names', { ...good, aliases: Array.from({ length: 11 }, (_, i) => 'alias' + i) }], ['long other name', { ...good, aliases: ['x'.repeat(61)] }],
      ['order too big', { ...good, sortOrder: 5000 }], ['negative order', { ...good, sortOrder: -1 }], ['empty body', {}],
    ];
    for (const [name, body, text] of cases) { const r = await add(body); expect(r.status, name).toBe(422); if (text) expect(r.body.error.message).toContain(text); }
    expect(await course('Fine course')).toBeUndefined();
  });

  it('refuses a code, name or other name that another course already answers to, however it is written', async () => {
    const clash = async (body: object, who: string) => { const r = await add(body); expect(r.status, JSON.stringify(body)).toBe(422); expect(r.body.error.message).toContain(who); };
    await clash({ code: 'ca', name: 'Another' }, 'CA');                               // code, any capitals
    await clash({ code: 'NEW1', name: '  clat AND ailet ' }, 'CLAT and AILET');          // name
    await clash({ code: 'NEW2', name: 'Fresh', aliases: ['Ailet'] }, 'CLAT and AILET');  // another course's other name
    await clash({ code: 'NEW3', name: 'Fresh', aliases: ['acca'] }, 'ACCA');             // another course's code
    await clash({ code: 'NEW4', name: 'Fresh', aliases: ['chartered accountancy'] }, 'CA');
    await clash({ code: 'clat', name: 'Fresh' }, 'CLAT and AILET');                     // a code that is another course's other name
    // An inactive course still counts: reactivating it later must not create a clash.
    await admin.query(`update public.courses set active = false where business_id = $1 and code = 'ACCA'`, [w.businessId]);
    await clash({ code: 'NEW5', name: 'ACCA' }, 'ACCA');
    await admin.query(`update public.courses set active = true where business_id = $1 and code = 'ACCA'`, [w.businessId]);
    // A word of its own is fine, and another business may use the same words.
    expect((await add({ code: 'OWN', name: 'Own words', aliases: ['own words', 'own'] })).status).toBe(201);
    expect((await add({ code: 'OWN', name: 'Own words', aliases: ['own words', 'own'] }, other.people.manager!.id)).status).toBe(201);   // the same words in another business
  });
});

describe('editing a course', () => {
  it('saves changes, can keep its own words, audits a change, and records a changed brochure link on its own', async () => {
    const id = (await find('Company Secretary')).id;
    const r = await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CS', name: 'Company Secretary (CS)', aliases: ['cs', 'company secretary'], brochureUrl: 'https://example.test/cs.pdf', sortOrder: 5 });
    expect(r.status).toBe(200);
    expect(await course('Company Secretary (CS)')).toMatchObject({ aliases: ['company secretary', 'cs'], sort_order: 5 });
    expect(await audits(w, 'Changed a course brochure%')).toEqual([]);   // same link: no brochure line
    await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CS', name: 'Company Secretary (CS)', aliases: ['cs'], brochureUrl: 'https://example.test/new.pdf' });
    expect(await audits(w, 'Changed a course brochure%')).toEqual([{ action: 'Changed a course brochure link', target: 'Company Secretary (CS)' }]);
    expect((await audits(w, 'Edited a course')).length).toBe(2);
    await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CS', name: 'Company Secretary (CS)', aliases: ['cs'], brochureUrl: null });
    expect((await course('Company Secretary (CS)')).brochure_url).toBeNull();
    expect((await audits(w, 'Changed a course brochure%')).length).toBe(2);   // clearing it counts as a change
    const clash = await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CA', name: 'Company Secretary (CS)' });
    expect(clash.status).toBe(422);
    expect((await course('Company Secretary (CS)')).code).toBe('CS');
  });

  it('is closed to counsellors, to other businesses, and to bad ids', async () => {
    const id = (await find('Company Secretary (CS)')).id;
    const body = { code: 'CS', name: 'Hacked' };
    expect((await call(C1(), 'PUT', `/courses/${id}`, body)).status).toBe(403);
    expect((await call(other.people.manager!.id, 'PUT', `/courses/${id}`, body)).status).toBe(403);
    expect((await call(MGR(), 'PUT', `/courses/${'0'.repeat(8)}-0000-0000-0000-${'0'.repeat(12)}`, body)).status).toBe(403);
    expect((await call(MGR(), 'PUT', '/courses/nope', body)).status).toBe(404);
    expect(await course('Hacked')).toBeUndefined();
  });

  it('is closed to a suspended manager until they are switched back on', async () => {
    const id = (await find('Company Secretary (CS)')).id;
    await admin.query(`update public.profiles set status = 'suspended' where id = $1`, [MGR()]);
    try {
      expect((await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CS', name: 'Suspended edit' })).status).toBe(403);
      expect((await call(MGR(), 'POST', '/courses', { code: 'SUSP', name: 'Suspended add' })).status).toBe(403);
    } finally { await admin.query(`update public.profiles set status = 'active' where id = $1`, [MGR()]); }
    expect(await course('Suspended edit')).toBeUndefined();
    expect(await course('Suspended add')).toBeUndefined();
    expect((await call(MGR(), 'PUT', `/courses/${id}`, { code: 'CS', name: 'Company Secretary (CS)' })).status).toBe(200);
  });

  it('changing a course\'s other names changes which new leads it catches', async () => {
    const id = (await find('ACCA')).id;
    await call(MGR(), 'PUT', `/courses/${id}`, { code: 'ACCA', name: 'ACCA', aliases: ['acca uk', 'association of chartered'] });
    const lid = await lead(w, 'Alias Lead', 'ACCA UK');
    expect((await q(`select course_id from public.leads where id = $1`, [lid]))[0].course_id).toBe(id);
    const miss = await lead(w, 'Alias Miss', 'Chartered accountant');   // not any course's word
    expect((await q(`select course_id, enquiry from public.leads where id = $1`, [miss]))[0]).toMatchObject({ course_id: null, enquiry: { course_text: 'Chartered accountant' } });
  });
});

describe('switching a course on and off', () => {
  it('Inactive: hidden from the filter lists and no longer matched to new leads, but leads that have it keep it; audited only on a real change; reversible', async () => {
    const id = (await find('ACCA')).id;
    const kept = await lead(w, 'Keeps Course', 'ACCA');
    expect((await call(MGR(), 'POST', `/courses/${id}/active`, { active: false })).status).toBe(200);
    await call(MGR(), 'POST', `/courses/${id}/active`, { active: false });   // already off: nothing changes
    expect((await q(`select course_id from public.leads where id = $1`, [kept]))[0].course_id).toBe(id);
    expect((await find('ACCA')).active).toBe(false);
    const filters = (await call(MGR(), 'GET', '/leads/filters')).body.data.courses.map((c: any) => c.code);
    expect(filters).not.toContain('ACCA');
    const fresh = await lead(w, 'No Course Now', 'ACCA');
    expect((await q(`select course_id, enquiry from public.leads where id = $1`, [fresh]))[0]).toMatchObject({ course_id: null, enquiry: { course_text: 'ACCA' } });
    expect(await audits(w, '%a course')).toContainEqual({ action: 'Deactivated a course', target: 'ACCA' });
    expect((await audits(w, 'Deactivated a course')).length).toBe(1);
    expect((await call(MGR(), 'POST', `/courses/${id}/active`, { active: true })).status).toBe(200);
    expect((await audits(w, 'Reactivated a course')).length).toBe(1);
    expect((await call(MGR(), 'GET', '/leads/filters')).body.data.courses.map((c: any) => c.code)).toContain('ACCA');
  });

  it('is closed to counsellors and other businesses, and refuses anything but true or false', async () => {
    const id = (await find('CLAT and AILET')).id;
    expect((await call(C1(), 'POST', `/courses/${id}/active`, { active: false })).status).toBe(403);
    expect((await call(other.people.manager!.id, 'POST', `/courses/${id}/active`, { active: false })).status).toBe(403);
    expect((await find('CLAT and AILET')).active).toBe(true);
    for (const b of [{}, { active: 'no' }, { active: null }, { active: 0 }]) expect((await call(MGR(), 'POST', `/courses/${id}/active`, b)).status).toBe(422);
  });
});

describe('batches', () => {
  let ca: string;
  beforeAll(async () => { ca = (await find('CA')).id; });
  const batches = async (name = 'CA') => (await find(name)).batches;

  it('a batch can be added with nothing but a name: its date and seats stay empty, and it is audited', async () => {
    const r = await call(MGR(), 'POST', `/courses/${ca}/batches`, { name: 'Morning batch' });
    expect(r.status).toBe(201);
    expect((await batches())[0]).toMatchObject({ name: 'Morning batch', mode: null, language: null, startsOn: null, seats: null, active: true });
    expect(await audits(w, 'Added a batch')).toEqual([{ action: 'Added a batch', target: 'CA / Morning batch' }]);
  });

  it('keeps every field, allows a past start date, and lists active batches first, then by date', async () => {
    await call(MGR(), 'POST', `/courses/${ca}/batches`, { name: 'Running batch', mode: 'hybrid', language: 'hi', startsOn: '2026-06-01', seats: 0 });
    await call(MGR(), 'POST', `/courses/${ca}/batches`, { name: 'Weekend batch', mode: 'online', language: 'en', startsOn: '2027-02-15', seats: 40 }, );
    const b = await batches();
    expect(b.find((x: any) => x.name === 'Running batch')).toMatchObject({ mode: 'hybrid', language: 'hi', startsOn: '2026-06-01', seats: 0 });
    expect(b.map((x: any) => x.name)).toEqual(['Running batch', 'Weekend batch', 'Morning batch']);   // dated ones first, the undated last
  });

  it('refuses nonsense and a repeated name, and adds nothing', async () => {
    const before = (await batches()).length;
    const cases: [string, object][] = [
      ['blank name', { name: ' ' }], ['long name', { name: 'x'.repeat(81) }], ['bad mode', { name: 'B', mode: 'remote' }], ['bad language', { name: 'B', language: 'fr' }],
      ['not a date', { name: 'B', startsOn: 'soon' }], ['impossible date', { name: 'B', startsOn: '2026-13-45' }], ['far past', { name: 'B', startsOn: '1999-01-01' }],
      ['negative seats', { name: 'B', seats: -1 }], ['too many seats', { name: 'B', seats: 100001 }], ['half a seat', { name: 'B', seats: 1.5 }],
      ['same name', { name: 'morning BATCH' }],
    ];
    for (const [name, body] of cases) expect((await call(MGR(), 'POST', `/courses/${ca}/batches`, body)).status, name).toBe(422);
    expect((await batches()).length).toBe(before);
    expect((await call(MGR(), 'POST', `/courses/${(await find('CLAT and AILET')).id}/batches`, { name: 'Morning batch' })).status).toBe(201);   // another course may reuse a name
  });

  it('can be edited and switched off and on; only a manager or admin may, only in their own business', async () => {
    const b = (await batches()).find((x: any) => x.name === 'Weekend batch');
    expect((await call(ADM(), 'PUT', `/batches/${b.id}`, { name: 'Weekend batch', mode: 'offline', language: 'mr', startsOn: '2027-03-01', seats: 55 })).status).toBe(200);
    expect((await batches()).find((x: any) => x.id === b.id)).toMatchObject({ mode: 'offline', language: 'mr', startsOn: '2027-03-01', seats: 55 });
    expect((await call(MGR(), 'PUT', `/batches/${b.id}`, { name: 'Morning batch' })).status).toBe(422);   // would repeat another batch's name
    expect((await call(MGR(), 'POST', `/batches/${b.id}/active`, { active: false })).status).toBe(200);
    await call(MGR(), 'POST', `/batches/${b.id}/active`, { active: false });
    expect((await batches()).find((x: any) => x.id === b.id).active).toBe(false);
    expect((await batches()).at(-1).id).toBe(b.id);   // inactive batches go last
    expect((await audits(w, 'Deactivated a batch')).length).toBe(1);
    expect((await call(MGR(), 'POST', `/batches/${b.id}/active`, { active: true })).status).toBe(200);
    expect((await call(MGR(), 'POST', `/batches/${b.id}/active`, { active: 'x' })).status).toBe(422);
    for (const [method, path, body] of [['PUT', `/batches/${b.id}`, { name: 'Hacked' }], ['POST', `/batches/${b.id}/active`, { active: false }], ['POST', `/courses/${ca}/batches`, { name: 'Hacked' }]] as const) {
      expect((await call(C1(), method, path, body)).status, 'counsellor ' + path).toBe(403);
      expect((await call(other.people.manager!.id, method, path, body)).status, 'other business ' + path).toBe(403);
    }
    expect((await batches()).map((x: any) => x.name)).not.toContain('Hacked');
    expect((await call(MGR(), 'PUT', '/batches/nope', { name: 'X' })).status).toBe(404);
  });

  it('every signed-in person in the business can read them, a counsellor included', async () => {
    expect((await find('CA', C1())).batches.length).toBeGreaterThan(0);
  });
});

describe('the database itself', () => {
  it('no longer lets anyone write to courses or batches directly, so the rules and the audit log cannot be skipped', async () => {
    const claims = (uid: string) => ({ sub: uid, role: 'authenticated' });
    const id = (await find('CA')).id;
    for (const uid of [MGR(), ADM()]) {
      for (const sql of [`update public.courses set name = 'Direct' where id = '${id}'`, `delete from public.courses where id = '${id}'`,
        `insert into public.courses (business_id, code, name) values ('${w.businessId}', 'DIR', 'Direct')`, `update public.batches set name = 'Direct'`, `delete from public.batches`])
        await expect(asCaller(claims(uid), (tx) => tx.query(sql)), sql).rejects.toThrow(/permission denied/);
    }
    expect(await course('Direct')).toBeUndefined();
    expect((await asCaller(claims(C1()), (tx) => tx.query('select count(*)::int as n from public.courses'))).rows[0].n).toBeGreaterThan(0);   // reading still works
  });
});
