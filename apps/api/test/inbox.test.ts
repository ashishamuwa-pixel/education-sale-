import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { dispatchHandoffs } from '../src/engine/dispatcher';
import { dispatchMessages } from '../src/whatsapp/dispatcher';
import { MockWhatsApp } from '../src/whatsapp/mock';
import type { OutgoingText, WhatsAppProvider } from '../src/whatsapp/types';
import { admin, api, app, makeWorld, post, q, startJourney, type World } from './support/helpers';

let w: World; let other: World;
const call = async (uid: string, method: string, path: string, body?: unknown) => { const r = await api(uid, method, path, body); return { status: r.status, body: await r.json() }; };
const idOf = (world: World, name: string) => q<{ id: string }>(`select id from public.leads where business_id = $1 and customer_name = $2`, [world.businessId, name]).then((r) => r[0]!.id);
/** A message that already happened (a lead's reply, an automation message): written directly, as the engine's webhook would. */
const seed = (leadId: string, direction: 'in' | 'out', body: string, ago = '1 minute', sender?: string) => admin.query(
  `insert into public.messages (business_id, lead_id, direction, body, sender, at) select business_id, id, $2, $3, $4, now() - $5::interval from public.leads where id = $1`,
  [leadId, direction, body, sender ?? (direction === 'in' ? 'lead' : 'automation'), ago]);
const own = (name: string) => q<{ owner_id: string }>(`select owner_id from public.leads where business_id = $1 and customer_name = $2`, [w.businessId, name]).then((r) => r[0]!.owner_id);

/** Earlier tests leave messages queued, and a worker claims the oldest first: park them so each test sees only its own. */
const park = () => admin.query(`update public.messages set status = 'sent', next_try_at = null where status in ('queued', 'sending')`);

/** A stand-in provider that records what it is asked to send and can be told to fail. */
class Spy implements WhatsAppProvider {
  sent: OutgoingText[] = []; failWith: string | null = null; simulated = false;
  async sendText(m: OutgoingText) { if (this.failWith) throw new Error(this.failWith); this.sent.push(m); return { providerRef: `spy:${m.idempotencyKey}`, simulated: this.simulated }; }
}

beforeAll(async () => {
  w = await makeWorld({ counsellors: 2 });
  other = await makeWorld({ counsellors: 1 });
  for (const [name, phone] of [['Chat One', '9400000001'], ['Chat Two', '9400000002'], ['Chat Three', '9400000003'], ['Chat Silent', '9400000004'], ['Chat Pool', '9400000005'], ['Chat 100%', '9400000006']] as const)
    await post(w.source, { name, phone, course: 'CA', language: 'English' });
  await admin.query(`update public.leads set owner_id = null where business_id = $1 and customer_name = 'Chat Pool'`, [w.businessId]);
  await post(other.source, { name: 'Chat Foreign', phone: '9499999999' });
  const one = await idOf(w, 'Chat One'), two = await idOf(w, 'Chat Two'), three = await idOf(w, 'Chat Three'), pool = await idOf(w, 'Chat Pool'), foreign = await idOf(other, 'Chat Foreign');
  await seed(one, 'out', 'Hi, thanks for your enquiry', '30 minutes'); await seed(one, 'in', 'Can you tell me the fees?', '10 minutes');
  await seed(two, 'out', 'Hi Two', '3 hours'); await seed(two, 'in', 'Hello', '2 hours'); await seed(two, 'out', 'Did you get the brochure?', '1 hour');
  await seed(three, 'in', 'I am interested', '5 days');
  await seed(pool, 'in', 'Please call me', '20 minutes');
  await seed(await idOf(w, 'Chat 100%'), 'out', 'An old automatic message', '6 days');
  await seed(foreign, 'in', 'Hi from another academy', '5 minutes');
});
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('GET /inbox', () => {
  it('needs a sign-in', async () => { expect((await app.request('/api/v1/inbox')).status).toBe(401); });

  it('lists only leads that have messages, newest message first, and never a raw number to someone who does not own the lead', async () => {
    const { body } = await call(w.people.manager!.id, 'GET', '/inbox');
    expect(body.data.items.map((i: any) => i.name)).toEqual(['Chat One', 'Chat Pool', 'Chat Two', 'Chat Three', 'Chat 100%']);
    expect(JSON.stringify(body)).not.toMatch(/9400000\d{3}/);
    expect(body.data.items.every((i: any) => i.phoneMasked === true)).toBe(true);
    const one = body.data.items.find((i: any) => i.name === 'Chat One');
    expect(one.last).toMatchObject({ direction: 'in', preview: 'Can you tell me the fees?' });
    expect(one.unread).toBe(1);
    expect(body.data.items.some((i: any) => i.name === 'Chat Foreign')).toBe(false);   // another business
  });

  it('shows a counsellor only conversations of their own leads and the unassigned pool', async () => {
    const c1 = w.people.c1!.id;
    const items = (await call(c1, 'GET', '/inbox')).body.data.items;
    expect(items.length).toBeGreaterThan(0);
    for (const i of items) expect([c1, null]).toContain(i.ownerId);
    expect(items.some((i: any) => i.name === 'Chat Pool')).toBe(true);
    const mine = items.find((i: any) => i.ownerId === c1);
    if (mine) expect(mine.phoneMasked).toBe(false);   // their own lead: the whole number, as everywhere else
  });

  it('splits into Unread, Needs a reply and With a person, and the counts agree with the lists', async () => {
    const m = w.people.manager!.id;
    const names = async (tab: string) => (await call(m, 'GET', `/inbox?tab=${tab}`)).body.data.items.map((i: any) => i.name).sort();
    expect(await names('unread')).toEqual(['Chat One', 'Chat Pool', 'Chat Three', 'Chat Two']);   // Chat Two's "Hello" was answered by automation, but no person has opened it
    expect(await names('needs_reply')).toEqual(['Chat One', 'Chat Pool', 'Chat Three']);   // the lead wrote last; Chat Two was answered by automation
    expect(await names('with_person')).toEqual([]);
    const counts = (await call(m, 'GET', '/inbox')).body.data.counts;
    expect(counts).toEqual({ all: 5, unread: 4, needsReply: 3, withPerson: 0 });
  });

  it('keeps "read" per person: reading changes only the reader\'s unread count', async () => {
    const m = w.people.manager!.id, adminId = w.people.admin!.id;
    const one = await idOf(w, 'Chat One');
    expect((await call(m, 'POST', `/inbox/${one}/read`)).status).toBe(200);
    const mine = (await call(m, 'GET', '/inbox')).body.data;
    expect(mine.items.find((i: any) => i.name === 'Chat One').unread).toBe(0);
    expect(mine.counts.unread).toBe(3);
    expect((await call(adminId, 'GET', '/inbox')).body.data.items.find((i: any) => i.name === 'Chat One').unread).toBe(1);   // the admin has not read it
    // A newer reply makes it unread again.
    await seed(one, 'in', 'Hello? Anyone there?', '-2 seconds');   // after the manager read it
    expect((await call(m, 'GET', '/inbox')).body.data.items.find((i: any) => i.name === 'Chat One').unread).toBe(1);
  });

  it('searches by name, treating % and _ as plain characters, and refuses nonsense', async () => {
    const m = w.people.manager!.id;
    expect((await call(m, 'GET', '/inbox?q=chat%20t')).body.data.items.map((i: any) => i.name).sort()).toEqual(['Chat Three', 'Chat Two']);
    expect((await call(m, 'GET', '/inbox?q=%25')).body.data.items.map((i: any) => i.name)).toEqual(['Chat 100%']);   // only the name that really has a %
    expect((await call(m, 'GET', '/inbox?q=_')).body.data.items).toEqual([]);
    expect((await call(m, 'GET', '/inbox?tab=archived')).status).toBe(422);
    expect((await call(m, 'GET', '/inbox?pageSize=500')).status).toBe(422);
  });
});

describe('GET /inbox/:leadId', () => {
  it('gives the whole conversation in order, with who wrote what', async () => {
    const two = await idOf(w, 'Chat Two');
    const { status, body } = await call(w.people.manager!.id, 'GET', `/inbox/${two}`);
    expect(status).toBe(200);
    expect(body.data.messages.map((m: any) => [m.direction, m.sender, m.body])).toEqual([['out', 'automation', 'Hi Two'], ['in', 'lead', 'Hello'], ['out', 'automation', 'Did you get the brochure?']]);
    expect(body.data.lead).toMatchObject({ name: 'Chat Two', phoneMasked: true });
    expect(JSON.stringify(body)).not.toMatch(/9400000\d{3}/);
  });

  it('does not reveal a conversation the caller may not see', async () => {
    const foreign = await idOf(other, 'Chat Foreign');
    expect((await call(w.people.manager!.id, 'GET', `/inbox/${foreign}`)).status).toBe(404);
    expect((await call(w.people.manager!.id, 'GET', '/inbox/not-an-id')).status).toBe(404);
    const c1 = w.people.c1!.id, c2 = w.people.c2!.id;
    const theirs = (await call(w.people.manager!.id, 'GET', '/inbox')).body.data.items.find((i: any) => i.ownerId === c2 && i.name !== 'Chat Pool');
    if (theirs) expect((await call(c1, 'GET', `/inbox/${theirs.leadId}`)).status).toBe(404);
  });

  it('says why the box is closed: not taken over, taken by someone else, or the 24 hours have passed', async () => {
    const m = w.people.manager!.id, c1 = w.people.c1!.id, c2 = w.people.c2!.id;
    const pool = await idOf(w, 'Chat Pool'), three = await idOf(w, 'Chat Three'), two = await idOf(w, 'Chat Two');
    const compose = async (uid: string, id: string) => (await call(uid, 'GET', `/inbox/${id}`)).body.data.compose;
    expect(await compose(m, pool)).toMatchObject({ canSend: false, blockedBy: 'not_taken_over', canTakeOver: true });
    expect(await compose(c1, pool)).toMatchObject({ canSend: false, blockedBy: 'not_taken_over', canTakeOver: false });   // a counsellor cannot take over the pool
    expect((await call(m, 'POST', `/leads/${pool}/takeover`)).status).toBe(200);
    expect(await compose(c1, pool)).toMatchObject({ canSend: false, blockedBy: 'someone_else' });
    expect(await compose(m, pool)).toMatchObject({ canSend: true, blockedBy: null });
    expect((await compose(m, pool)).windowClosesAt).toBeTruthy();
    // Chat Three's only reply is five days old.
    expect((await call(m, 'POST', `/leads/${three}/takeover`)).status).toBe(200);
    expect(await compose(m, three)).toMatchObject({ canSend: false, blockedBy: 'window_closed', windowClosesAt: null });
    // Chat Two: its owner can take over.
    const owner = await own('Chat Two');
    expect(await compose(owner, two)).toMatchObject({ canTakeOver: true, blockedBy: 'not_taken_over' });
    void c2;
  });
});

describe('POST /inbox/:leadId/messages', () => {
  it('refuses until the lead is taken over, then queues the message for the person who took it over', async () => {
    const one = await idOf(w, 'Chat One'); const owner = await own('Chat One');
    const before = await call(owner, 'POST', `/inbox/${one}/messages`, { body: 'Hello from me' });
    expect(before.status).toBe(422); expect(before.body.error.message).toMatch(/take over/i);
    expect((await call(owner, 'POST', `/leads/${one}/takeover`)).status).toBe(200);
    const sent = await call(owner, 'POST', `/inbox/${one}/messages`, { body: '  The fee is on the brochure.  ', clientKey: 'k-1' });
    expect(sent.status).toBe(201); expect(sent.body.data.status).toBe('queued');
    const row = (await q(`select * from public.messages where id = $1`, [sent.body.data.id]))[0];
    expect(row).toMatchObject({ direction: 'out', sender: 'human', sent_by: owner, status: 'queued', body: 'The fee is on the brochure.', simulated: false });
    const thread = (await call(owner, 'GET', `/inbox/${one}`)).body.data.messages.filter((m: any) => m.sender === 'human').at(-1);
    expect(thread).toMatchObject({ sender: 'human', status: 'queued', senderName: expect.stringContaining('Sample') });
    // Writing counts as having read what came before.
    expect(await q(`select 1 from public.conversation_reads where user_id = $1 and lead_id = $2 and read_at >= $3`, [owner, one, row.at])).toHaveLength(1);
  });

  it('keeps one message when the same send arrives twice (a double click)', async () => {
    const one = await idOf(w, 'Chat One'); const owner = await own('Chat One');
    const a = await call(owner, 'POST', `/inbox/${one}/messages`, { body: 'Double', clientKey: 'dbl-1' });
    const b = await call(owner, 'POST', `/inbox/${one}/messages`, { body: 'Double', clientKey: 'dbl-1' });
    expect(a.body.data.id).toBe(b.body.data.id);
    expect(await q(`select 1 from public.messages where lead_id = $1 and body = 'Double'`, [one])).toHaveLength(1);
  });

  it('lets a manager write in a chat someone else took over, but not another counsellor', async () => {
    const m = w.people.manager!.id, c2 = w.people.c2!.id;
    const pool = await idOf(w, 'Chat Pool');   // taken over by the manager in the test above
    const asC2 = await call(c2, 'POST', `/inbox/${pool}/messages`, { body: 'Let me in' });
    expect(asC2.status).toBe(403);
    expect((await call(m, 'POST', `/inbox/${pool}/messages`, { body: 'Hello, this is the manager' })).status).toBe(201);
    const admin2 = w.people.admin!.id;
    expect((await call(admin2, 'POST', `/inbox/${pool}/messages`, { body: 'And the admin' })).status).toBe(201);
    const one = await idOf(w, 'Chat One');   // taken over by its owner
    expect((await call(m, 'POST', `/inbox/${one}/messages`, { body: 'Manager here' })).status).toBe(201);
  });

  it('refuses free text once the lead has been silent for 24 hours, and a lead that never wrote', async () => {
    const three = await idOf(w, 'Chat Three');   // taken over above; its last reply is five days old
    const r = await call(w.people.manager!.id, 'POST', `/inbox/${three}/messages`, { body: 'Are you still there?' });
    expect(r.status).toBe(422); expect(r.body.error.message).toMatch(/24 hours/);
    const silent = await idOf(w, 'Chat Silent');
    await call(w.people.manager!.id, 'POST', `/leads/${silent}/takeover`);
    expect((await call(w.people.manager!.id, 'POST', `/inbox/${silent}/messages`, { body: 'Hello?' })).status).toBe(422);
    expect(await q(`select 1 from public.messages where lead_id in ($1, $2) and sender = 'human'`, [three, silent])).toHaveLength(0);
  });

  it('refuses an empty or too long message, and a lead the caller cannot see', async () => {
    const m = w.people.manager!.id; const one = await idOf(w, 'Chat One');
    expect((await call(m, 'POST', `/inbox/${one}/messages`, { body: '   ' })).status).toBe(422);
    expect((await call(m, 'POST', `/inbox/${one}/messages`, {})).status).toBe(422);
    expect((await call(m, 'POST', `/inbox/${one}/messages`, { body: 'x'.repeat(1001) })).status).toBe(422);
    expect((await call(m, 'POST', `/inbox/${one}/messages`, { body: 'x'.repeat(1000) })).status).toBe(201);
    const foreign = await idOf(other, 'Chat Foreign');
    expect((await call(m, 'POST', `/inbox/${foreign}/messages`, { body: 'Hi' })).status).toBe(403);
  });

  it('writes who wrote to whom in the audit log, never what was written', async () => {
    const rows = await q(`select action, target from public.audit_events where business_id = $1 and action = 'Sent WhatsApp message'`, [w.businessId]);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(JSON.stringify(r)).not.toMatch(/brochure|manager|Double/i);
    const tl = await q(`select kind, title from public.timeline_events where business_id = $1 and title = 'WhatsApp message sent'`, [w.businessId]);
    expect(tl.length).toBeGreaterThan(0);
  });

  it('limits one person to 20 messages a minute', async () => {
    const world = await makeWorld({ counsellors: 1 });
    await post(world.source, { name: 'Flood', phone: '9411111111', course: 'CA' });
    const id = await idOf(world, 'Flood'); const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [id]))[0]!.owner_id;
    await seed(id, 'in', 'hi'); await call(owner, 'POST', `/leads/${id}/takeover`);
    const codes: number[] = [];
    for (let i = 0; i < 21; i++) codes.push((await call(owner, 'POST', `/inbox/${id}/messages`, { body: `m${i}`, clientKey: `f-${i}` })).status);
    expect(codes.slice(0, 20).every((c) => c === 201)).toBe(true);
    expect(codes[20]).toBe(429);
  });
});

describe('sending queued messages', () => {
  it('hands each message to the provider once, with the real number, and marks it sent', async () => {
    await park();
    const world = await makeWorld({ counsellors: 1 });
    await post(world.source, { name: 'Send One', phone: '9422222222', course: 'CA' });
    const id = await idOf(world, 'Send One'); const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [id]))[0]!.owner_id;
    await seed(id, 'in', 'hello'); await call(owner, 'POST', `/leads/${id}/takeover`);
    const sent = await call(owner, 'POST', `/inbox/${id}/messages`, { body: 'One', clientKey: 's-1' });
    const spy = new Spy(); spy.simulated = true;
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 1, failed: 0 });
    expect(spy.sent).toEqual([{ idempotencyKey: sent.body.data.id, leadId: id, to: '+919422222222', body: 'One' }]);
    expect((await q(`select status, provider_ref, simulated, attempts from public.messages where id = $1`, [sent.body.data.id]))[0]).toMatchObject({ status: 'sent', provider_ref: `spy:${sent.body.data.id}`, simulated: true, attempts: 1 });
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 0 });   // nothing is sent twice
    expect(spy.sent).toHaveLength(1);
    expect((await call(owner, 'GET', `/inbox/${id}`)).body.data.messages.at(-1)).toMatchObject({ status: 'sent', simulated: true });
  });

  it('waits and tries again after a failure, then gives up after five tries and tells the sender, without a number in the error', async () => {
    await park();
    const world = await makeWorld({ counsellors: 1 });
    await post(world.source, { name: 'Send Fail', phone: '9433333333', course: 'CA' });
    const id = await idOf(world, 'Send Fail'); const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [id]))[0]!.owner_id;
    await seed(id, 'in', 'hello'); await call(owner, 'POST', `/leads/${id}/takeover`);
    const sent = await call(owner, 'POST', `/inbox/${id}/messages`, { body: 'Will fail' });
    const mid = sent.body.data.id as string;
    const spy = new Spy(); spy.failWith = 'Provider refused +919433333333 with Bearer abc123def';
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 0, failed: 1 });
    let row = (await q(`select status, attempts, last_error, next_try_at > now() as waits from public.messages where id = $1`, [mid]))[0];
    expect(row).toMatchObject({ status: 'queued', attempts: 1, waits: true });
    expect(row.last_error).not.toMatch(/9433333333|abc123def/);
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 0, failed: 0 });   // not yet due
    for (let i = 2; i <= 5; i++) {
      await admin.query(`update public.messages set next_try_at = now() where id = $1`, [mid]);
      expect(await dispatchMessages(spy)).toMatchObject({ failed: 1 });
    }
    row = (await q(`select status, attempts from public.messages where id = $1`, [mid]))[0];
    expect(row).toMatchObject({ status: 'failed', attempts: 5 });
    expect(await q(`select 1 from public.notifications where user_id = $1 and lead_id = $2 and kind = 'message_failed'`, [owner, id])).toHaveLength(1);
    const shown = (await call(owner, 'GET', `/inbox/${id}`)).body.data.messages.at(-1);
    expect(shown).toMatchObject({ status: 'failed', canRetry: true });
    expect(JSON.stringify(shown)).not.toMatch(/9433333333/);
    // Retry: only the sender or a manager; then it goes out.
    expect((await call(world.people.manager!.id, 'POST', `/messages/${mid}/retry`)).status).toBe(200);
    expect((await call(world.people.manager!.id, 'POST', `/messages/${mid}/retry`)).status).toBe(422);   // no longer failed
    const ok = new Spy();
    expect(await dispatchMessages(ok)).toMatchObject({ sent: 1 });
    expect(ok.sent.map((m) => m.body)).toEqual(['Will fail']);
  });

  it('lets only the sender or a manager retry, and sends a lead\'s messages in the order they were written', async () => {
    await park();
    const world = await makeWorld({ counsellors: 2 });
    await post(world.source, { name: 'Send Order', phone: '9444444444', course: 'CA' });
    const id = await idOf(world, 'Send Order'); const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [id]))[0]!.owner_id;
    const stranger = Object.values(world.people).find((p) => p.role === 'counsellor' && p.id !== owner)!.id;
    await seed(id, 'in', 'hello'); await call(owner, 'POST', `/leads/${id}/takeover`);
    const first = (await call(owner, 'POST', `/inbox/${id}/messages`, { body: 'first' })).body.data.id as string;
    await call(owner, 'POST', `/inbox/${id}/messages`, { body: 'second' });
    const spy = new Spy(); spy.failWith = 'down';
    expect(await dispatchMessages(spy)).toMatchObject({ failed: 1 });   // only the first is tried: the second waits behind it
    spy.failWith = null;
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 0 });     // the first is still waiting to be retried
    await admin.query(`update public.messages set next_try_at = now() where id = $1`, [first]);
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 1 });
    expect(await dispatchMessages(spy)).toMatchObject({ sent: 1 });
    expect(spy.sent.map((m) => m.body)).toEqual(['first', 'second']);
    await admin.query(`update public.messages set status = 'failed' where id = $1`, [first]);
    expect((await call(stranger, 'POST', `/messages/${first}/retry`)).status).toBe(403);
    expect((await call(owner, 'POST', `/messages/${first}/retry`)).status).toBe(200);
    // The owner can see a message the manager wrote in their chat, but it is not theirs to retry.
    const mgrMsg = (await call(world.people.manager!.id, 'POST', `/inbox/${id}/messages`, { body: 'From the manager' })).body.data.id as string;
    await admin.query(`update public.messages set status = 'failed' where id = $1`, [mgrMsg]);
    expect((await call(owner, 'POST', `/messages/${mgrMsg}/retry`)).status).toBe(403);
    expect((await call(world.people.manager!.id, 'POST', `/messages/${mgrMsg}/retry`)).status).toBe(200);
    expect((await call(owner, 'POST', '/messages/nope/retry')).status).toBe(404);
  });
});

describe('the simulated provider', () => {
  it('sends nothing real, and the simulated lead answers a person\'s message through the engine, like any other reply', async () => {
    await park();
    const world = await makeWorld({ counsellors: 1 });
    const j = await startJourney(world, 'never_answers', '2026-12-22 10:00', { name: 'Mock Chat' });
    const owner = (await q<{ owner_id: string }>(`select owner_id from public.leads where id = $1`, [j.leadId]))[0]!.owner_id;
    await seed(j.leadId, 'in', 'Hi, please tell me about CA', '1 minute');
    await call(owner, 'POST', `/leads/${j.leadId}/takeover`); await dispatchHandoffs(j.engine);   // the engine learns a person is in charge
    const sent = await call(owner, 'POST', `/inbox/${j.leadId}/messages`, { body: 'Happy to help' });
    expect(await dispatchMessages(new MockWhatsApp())).toMatchObject({ sent: 1 });
    expect((await q(`select status, simulated, provider_ref from public.messages where id = $1`, [sent.body.data.id]))[0]).toMatchObject({ status: 'sent', simulated: true });
    await call(owner, 'POST', `/inbox/${j.leadId}/read`);
    await j.run(new Date(Date.now() + 5 * 60_000));
    const thread = (await call(owner, 'GET', `/inbox/${j.leadId}`)).body.data.messages;
    const last = thread.at(-1);
    expect(last).toMatchObject({ direction: 'in', sender: 'lead' });
    expect((await call(owner, 'GET', '/inbox')).body.data.items.find((i: any) => i.leadId === j.leadId).unread).toBe(1);
    // Sending again is a repeat of nothing: the same message id never makes a second reply.
    await new MockWhatsApp().sendText({ idempotencyKey: sent.body.data.id, leadId: j.leadId, to: '+910000000000', body: 'x' });
    await j.run(new Date(Date.now() + 10 * 60_000));
    expect((await call(owner, 'GET', `/inbox/${j.leadId}`)).body.data.messages.filter((m: any) => m.direction === 'in')).toHaveLength(2);   // the seeded one and one reply
  });
});
