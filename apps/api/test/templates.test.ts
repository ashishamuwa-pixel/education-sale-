import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { AnthropicWriter, WriterError, readDraft, setWriterForTests, type MessageWriter } from '../src/templates/writer';
import { admin, api, app, makeWorld, q, type World } from './support/helpers';

// Made-up people and made-up wording only. Nothing here sends a message; the writing helper is always a fake and nothing reaches the network.
let w: World, other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() as any }; };
const A = () => w.people.admin!.id, M = () => w.people.manager!.id, C1 = () => w.people.c1!.id;
const wa = (o: Record<string, unknown> = {}) => ({ channel: 'whatsapp', stage: 'new_lead', name: 'Follow-up', language: 'en', courseId: null, parts: ['Hello {first_name}', 'Thanks for asking about {course}'], ...o });
const em = (o: Record<string, unknown> = {}) => ({ channel: 'email', stage: 'interested', name: 'Email', language: 'hi', courseId: null, subject: 'Hello {first_name}', parts: ['One line\nAnother line'], ...o });
const make = async (who: string, body: object) => { const r = await call(who, 'POST', '/templates', body); expect(r.status).toBe(201); return r.body.data.id as string; };
const row = async (id: string) => (await q<any>(`select status, version, approved_by, approved_at, updated_by from public.message_templates where id = $1`, [id]))[0];
const move = (who: string, id: string, to: string) => call(who, 'POST', `/templates/${id}/status`, { to });

beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); other = await makeWorld({ counsellors: 1 }); });
beforeEach(() => setWriterForTests(undefined));
afterAll(async () => { setWriterForTests(undefined); await closePool(); await admin.end(); });

describe('reading the library', () => {
  it('needs a sign-in and starts empty, with no sample wording in a real business', async () => {
    expect((await app.request('/api/v1/templates')).status).toBe(401);
    const r = await call(C1(), 'GET', '/templates');
    expect(r.status).toBe(200); expect(r.body.data.items).toEqual([]); expect(r.body.data.canEdit).toBe(false);
    expect((await call(M(), 'GET', '/templates')).body.data.canEdit).toBe(true); expect((await call(A(), 'GET', '/templates')).body.data.canEdit).toBe(true);
  });
  it('shows only its own business', async () => {
    const id = await make(A(), wa({ name: 'Mine only' }));
    expect((await call(other.people.admin!.id, 'GET', '/templates')).body.data.items).toEqual([]);
    expect((await call(C1(), 'GET', '/templates')).body.data.items.map((i: any) => i.id)).toContain(id);
    expect((await call(other.people.admin!.id, 'PUT', `/templates/${id}`, { ...wa(), version: 1 })).status).toBe(403);
    expect((await call(other.people.admin!.id, 'POST', `/templates/${id}/status`, { to: 'in_review' })).status).toBe(403);
    expect((await row(id)).status).toBe('draft');
  });
});

describe('writing a message', () => {
  it('lets managers and admins write, and a counsellor not even for a draft', async () => {
    expect((await call(C1(), 'POST', '/templates', wa())).status).toBe(403);
    expect((await app.request('/api/v1/templates', { method: 'POST' })).status).toBe(401);
    const id = await make(M(), wa()); expect(await row(id)).toMatchObject({ status: 'draft', version: 1, updated_by: M() });
    await make(A(), em());
  });
  it('says which field is wrong, before anything is saved', async () => {
    const bad = async (body: object, field: string) => { const r = await call(A(), 'POST', '/templates', body); expect(r.status).toBe(422); expect(r.body.error.field).toBe(field); };
    await bad(wa({ parts: ['Hi {name}'] }), 'parts.0'); await bad(wa({ parts: [] }), 'parts'); await bad(wa({ parts: ['a\nb'] }), 'parts.0');
    await bad(wa({ name: '' }), 'name'); await bad(wa({ language: 'fr' }), 'language'); await bad(wa({ stage: 'lost' }), 'stage'); await bad(em({ subject: '' }), 'subject');
    await bad(wa({ courseId: 'nope' }), 'courseId'); await bad(wa({ parts: ['See http://x.test'] }), 'parts.0');
  });
  it('the database refuses a bad message even if the API check is skipped', async () => {
    const asUser = async (who: string, sql: string, args: unknown[]) => {
      const c = await admin.connect();
      try { await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: who, role: 'authenticated' })]); await c.query('set local role authenticated'); return await c.query(sql, args); }
      finally { await c.query('rollback').catch(() => {}); c.release(); }
    };
    const save = (who: string, ...a: unknown[]) => asUser(who, 'select public.save_message_template($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)', [null, null, ...a]);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['Fee {fee}']))).rejects.toThrow(/not one of the words/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['Open { here']))).rejects.toThrow(/curly bracket/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['two\nlines']))).rejects.toThrow(/one line/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['a', 'b', 'c', 'd']))).rejects.toThrow(/1 to 3/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['x'.repeat(501)]))).rejects.toThrow(/at most 500/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, 'subj', JSON.stringify(['ok']))).rejects.toThrow(/no subject/);
    await expect(save(A(), 'email', 'new_lead', 'x', 'en', null, null, JSON.stringify(['ok']))).rejects.toThrow(/subject/);
    await expect(save(A(), 'email', 'new_lead', 'x', 'en', null, 'Hi {bad}', JSON.stringify(['ok']))).rejects.toThrow(/not one of the words/);
    await expect(save(A(), 'email', 'new_lead', 'x', 'en', null, 'Hi', JSON.stringify(['a', 'b']))).rejects.toThrow(/one body/);
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', other.courses.CA, null, JSON.stringify(['ok']))).rejects.toThrow(/course/);   // another business's course
    await expect(save(A(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify([5]))).rejects.toThrow(/list of texts/);
    await expect(save(C1(), 'whatsapp', 'new_lead', 'x', 'en', null, null, JSON.stringify(['ok']))).rejects.toThrow(/manager or an admin/);
  });
  it('keeps the words and a course, and trims spaces', async () => {
    const id = await make(A(), wa({ courseId: w.courses.CA, parts: ['  Hello  '], name: '  Padded ' }));
    const item = (await call(A(), 'GET', '/templates')).body.data.items.find((i: any) => i.id === id);
    expect(item).toMatchObject({ name: 'Padded', parts: ['Hello'], courseName: 'CA', status: 'draft', isSample: false, subject: null });
  });
});

describe('editing and the version check', () => {
  it('raises the version on each edit, and refuses an edit made on an older copy', async () => {
    const id = await make(A(), wa());
    const one = await call(A(), 'PUT', `/templates/${id}`, { ...wa({ parts: ['Second words'] }), version: 1 });
    expect(one.status).toBe(200); expect(one.body.data).toMatchObject({ id, version: 2, status: 'draft' });
    const stale = await call(A(), 'PUT', `/templates/${id}`, { ...wa({ parts: ['Lost edit'] }), version: 1 });
    expect(stale.status).toBe(409); expect(stale.body.error.message).toContain('Reload');
    expect((await call(A(), 'PUT', `/templates/${id}`, wa())).status).toBe(422);   // no version sent
    expect((await call(A(), 'PUT', '/templates/not-an-id', { ...wa(), version: 1 })).status).toBe(404);
    expect((await q<any>(`select parts from public.message_templates where id = $1`, [id]))[0].parts).toEqual(['Second words']);
  });
  it('sends an approved message back to draft when it is edited, and clears the approval', async () => {
    const id = await make(A(), wa({ name: 'To approve' })); await move(A(), id, 'in_review'); expect((await move(A(), id, 'approved')).status).toBe(200);
    expect(await row(id)).toMatchObject({ status: 'approved', approved_by: A() });
    const r = await call(M(), 'PUT', `/templates/${id}`, { ...wa({ name: 'To approve', parts: ['Changed'] }), version: (await row(id)).version });
    expect(r.body.data.status).toBe('draft'); expect(await row(id)).toMatchObject({ status: 'draft', approved_by: null, approved_at: null, updated_by: M() });
  });
});

describe('moving a message through review', () => {
  it('goes draft, in review, approved, retired, and back to draft', async () => {
    const id = await make(A(), wa({ name: 'Journey' }));
    for (const to of ['in_review', 'approved', 'retired', 'draft']) { const r = await move(A(), id, to); expect(r.status).toBe(200); expect((await row(id)).status).toBe(to); }
  });
  it('refuses a move that is not allowed, a bad word, a counsellor, and a missing message', async () => {
    const id = await make(A(), wa({ name: 'Rules' }));
    const skip = await move(A(), id, 'approved'); expect(skip.status).toBe(422); expect(skip.body.error.message).toContain('cannot become');
    expect((await move(A(), id, 'nonsense')).status).toBe(422);
    expect((await move(C1(), id, 'in_review')).status).toBe(403);
    expect((await move(A(), '6f1d0a54-0000-4000-8000-000000000000', 'in_review')).status).toBe(403);
    expect((await move(A(), 'bad', 'in_review')).status).toBe(404);
    expect((await row(id)).status).toBe('draft');
  });
  it('makes a manager get someone else to approve what they wrote, but not an admin', async () => {
    const mine = await make(M(), wa({ name: 'Manager wrote' })); await move(M(), mine, 'in_review');
    const refused = await move(M(), mine, 'approved'); expect(refused.status).toBe(403); expect(refused.body.error.message).toContain('Someone else');
    expect((await move(A(), mine, 'approved')).status).toBe(200);
    const theirs = await make(A(), wa({ name: 'Admin wrote' })); await move(A(), theirs, 'in_review'); expect((await move(M(), theirs, 'approved')).status).toBe(200);
    const own = await make(A(), wa({ name: 'Admin approves own' })); await move(A(), own, 'in_review'); expect((await move(A(), own, 'approved')).status).toBe(200);
  });
  it('keeps one audit line for each change, without the words of the message', async () => {
    const id = await make(A(), wa({ name: 'Audited', parts: ['Secret words {first_name}'] })); await move(A(), id, 'in_review');
    const lines = await q<any>(`select action, target from public.audit_events where business_id = $1 and target like '%Audited%' order by at, id`, [w.businessId]);
    expect(lines.map((l) => l.action)).toEqual(['Wrote a message', 'Moved a message to in review']);
    expect(JSON.stringify(lines)).not.toContain('Secret');
  });
});

describe('the timeline plan, for the Content plan cards', () => {
  it('gives every WhatsApp and email step of the timeline with its day, and nothing from the phone calls', async () => {
    const d = (await call(C1(), 'GET', '/templates')).body.data;
    expect(d.plan.length).toBeGreaterThan(0);
    for (const p of d.plan) { expect(['whatsapp', 'email']).toContain(p.channel); expect(Number.isInteger(p.day)).toBe(true); expect(typeof p.label).toBe('string'); expect(typeof p.stage).toBe('string'); }
    const days = d.plan.map((p: any) => p.day); expect(days).toEqual([...days].sort((x: number, y: number) => x - y));
    const labels = new Set(d.plan.map((p: any) => `${p.stage}|${p.channel}|${p.label.toLowerCase()}`)); expect(labels.size).toBe(d.steps.length);
  });
});

describe('coverage of the timeline', () => {
  it('counts a step as covered only by an approved message of that stage, channel, name and language', async () => {
    const before = (await call(A(), 'GET', '/templates')).body.data;
    const welcome = await make(A(), wa({ name: 'welcome' }));   // the name matches "Welcome" whatever its capitals
    const en = () => call(A(), 'GET', '/templates').then((r) => r.body.data.coverage.find((c: any) => c.language === 'en'));
    expect((await en()).covered).toBe(0);
    await move(A(), welcome, 'in_review'); expect((await en()).covered).toBe(0);   // in review does not count
    await move(A(), welcome, 'approved'); const after = await en();
    expect(after.covered).toBe(1); expect(after.steps).toBe(before.steps.length); expect(after.missing.some((s: any) => s.label === 'Welcome')).toBe(false);
    expect((await call(A(), 'GET', '/templates')).body.data.coverage.find((c: any) => c.language === 'hi').covered).toBe(0);
    await move(A(), welcome, 'retired'); expect((await en()).covered).toBe(0);
  });
});

describe('who can read and write the table directly', () => {
  it('lets nobody write straight into it, and keeps the helper functions away from the public', async () => {
    const c = await admin.connect();
    try {
      await c.query('begin'); await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: A(), role: 'authenticated' })]); await c.query('set local role authenticated');
      await expect(c.query(`insert into public.message_templates (business_id, channel, stage, name, language, parts) values ($1, 'whatsapp', 'new_lead', 'x', 'en', '["a"]')`, [w.businessId])).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role authenticated');
      await expect(c.query(`update public.message_templates set status = 'approved'`)).rejects.toThrow(/permission denied/);
      await c.query('rollback'); await c.query('begin'); await c.query('set local role anon');
      await expect(c.query(`select public.set_message_status(gen_random_uuid(), 'approved')`)).rejects.toThrow(/permission denied/);
    } finally { await c.query('rollback').catch(() => {}); c.release(); }
  });
});

describe('AI writing help', () => {
  const ask = (who: string, o: Record<string, unknown> = {}) => call(who, 'POST', '/templates/ai-draft', { channel: 'whatsapp', stage: 'new_lead', name: 'Welcome', language: 'en', brief: 'A friendly hello after they enquire', ...o });
  const fake = (draft: { subject: string | null; parts: string[] }, seen: unknown[] = []): MessageWriter => ({ write: async (r) => { seen.push(r); return draft; } });

  it('is off until a key is set, and says so plainly', async () => {
    expect((await call(A(), 'GET', '/templates')).body.data.aiAvailable).toBe(process.env.ANTHROPIC_API_KEY ? true : false);
    setWriterForTests(null);
    expect((await call(A(), 'GET', '/templates')).body.data.aiAvailable).toBe(false);
    const r = await ask(A()); expect(r.status).toBe(503); expect(r.body.error.message).toContain('not switched on');
  });
  it('returns a draft and saves nothing, and sends the writer only the brief, the stage, the language and the course name', async () => {
    const seen: any[] = []; setWriterForTests(fake({ subject: null, parts: ['Hello {first_name}, thanks for your interest in {course}.'] }, seen));
    const before = (await q<any>(`select count(*)::int as c from public.message_templates`))[0].c;
    const r = await ask(A(), { courseId: w.courses.CA });
    expect(r.status).toBe(200); expect(r.body.data).toMatchObject({ draftOnly: true, subject: null, parts: ['Hello {first_name}, thanks for your interest in {course}.'], warnings: [] });
    expect(seen[0]).toEqual({ channel: 'whatsapp', stage: 'new_lead', name: 'Welcome', language: 'en', courseName: 'CA', brief: 'A friendly hello after they enquire' });
    expect((await q<any>(`select count(*)::int as c from public.message_templates`))[0].c).toBe(before);
  });
  it('writes an email with a subject and one body, and warns about money without refusing', async () => {
    setWriterForTests(fake({ subject: 'Hello {first_name}', parts: ['Our fees are ₹5000.\nSee you.'] }));
    const r = await ask(M(), { channel: 'email', stage: 'interested', name: 'Email', language: 'hi' });
    expect(r.status).toBe(200); expect(r.body.data.subject).toBe('Hello {first_name}'); expect(r.body.data.warnings.join()).toContain('money');
  });
  it('refuses a counsellor, a missing brief, and another business\'s course', async () => {
    setWriterForTests(fake({ subject: null, parts: ['Hi'] }));
    expect((await ask(C1())).status).toBe(403);
    const none = await ask(A(), { brief: ' ' }); expect(none.status).toBe(422); expect(none.body.error.field).toBe('brief');
    expect((await ask(A(), { brief: 'x'.repeat(501) })).status).toBe(422);
    expect((await ask(A(), { stage: 'lost' })).status).toBe(422);
    const r = await ask(A(), { courseId: other.courses.CA }); expect(r.status).toBe(200);   // the name lookup is the caller's own: another business's course is simply not found
  });
  it('never passes on an answer the library would refuse, or a failure', async () => {
    setWriterForTests(fake({ subject: null, parts: ['The fee is {fee}'] })); const bad = await ask(A()); expect(bad.status).toBe(502); expect(bad.body.error.code).toBe('BAD_DRAFT');
    setWriterForTests(fake({ subject: null, parts: ['one\nline'] })); expect((await ask(A())).status).toBe(502);
    setWriterForTests({ write: async () => { throw new WriterError('The writing helper is not available right now', 'unavailable'); } });
    const down = await ask(A()); expect(down.status).toBe(502); expect(down.body.error.code).toBe('UNAVAILABLE');
    setWriterForTests({ write: async () => { throw new Error('secret-key-sk-123 leaked'); } });
    const boom = await ask(A()); expect(boom.status).toBe(500); expect(JSON.stringify(boom.body)).not.toContain('sk-123');
  });
  it('slows down a person who keeps asking', async () => {
    setWriterForTests(fake({ subject: null, parts: ['Hello {first_name}'] }));
    const who = w.people.manager!.id; let last = 0;
    for (let i = 0; i < 8; i++) last = (await ask(who)).status;
    expect(last).toBe(429);
  });
});

describe('the real writer, with a pretend network', () => {
  const okBody = (text: string) => new Response(JSON.stringify({ content: [{ type: 'text', text }] }), { status: 200 });
  const req = { channel: 'whatsapp' as const, stage: 'new_lead' as const, name: 'Welcome', language: 'en' as const, courseName: 'CA', brief: 'hello' };

  it('sends the key only in a header, the brief and course name as the only facts, and reads the JSON out of the reply', async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const f = (async (url: string, init: RequestInit) => { seen = { url, init }; return okBody('Sure:\n{"subject": null, "parts": ["Hello {first_name}"]}'); }) as unknown as typeof fetch;
    const d = await new AnthropicWriter('test-key-not-real', 'some-model', f).write(req);
    expect(d).toEqual({ subject: null, parts: ['Hello {first_name}'] });
    expect(seen!.url).toBe('https://api.anthropic.com/v1/messages');
    const h = seen!.init.headers as Record<string, string>; expect(h['x-api-key']).toBe('test-key-not-real');
    const body = JSON.parse(seen!.init.body as string); expect(JSON.stringify(body)).not.toContain('test-key-not-real');
    expect(body.model).toBe('some-model'); expect(body.messages[0].content).toContain('Course: CA'); expect(body.messages[0].content).toContain('hello');
    expect(body.system).toContain('Never write a fee');
  });
  it('turns a failed call, a bad status and a reply without JSON into plain errors that hold no key or body', async () => {
    const run = (f: typeof fetch) => new AnthropicWriter('test-key-not-real', 'm', f).write(req).then(() => null, (e: WriterError) => e);
    const down = await run((async () => { throw new Error('connect test-key-not-real'); }) as unknown as typeof fetch);
    expect(down).toBeInstanceOf(WriterError); expect(down!.kind).toBe('unavailable'); expect(down!.message).not.toContain('test-key');
    const bad = await run((async () => new Response('{"error":"secret detail"}', { status: 401 })) as unknown as typeof fetch);
    expect(bad!.kind).toBe('unavailable'); expect(bad!.message).not.toContain('secret');
    const junk = await run((async () => okBody('no json here')) as unknown as typeof fetch); expect(junk!.kind).toBe('unusable');
  });
  it('reads only well-formed drafts', () => {
    expect(readDraft('{"subject":"S","parts":[" a "]}')).toEqual({ subject: 'S', parts: ['a'] });
    expect(readDraft('{"parts":["a"]}')).toEqual({ subject: null, parts: ['a'] });
    expect(readDraft('{"parts":"a"}')).toBeNull(); expect(readDraft('{"parts":[1]}')).toBeNull(); expect(readDraft('not json')).toBeNull(); expect(readDraft('{broken')).toBeNull();
  });
});
