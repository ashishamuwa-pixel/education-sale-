import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closePool } from '../src/db';
import { convertRow, parseDuration, readBlock, readSentiment, readSummary, readTranscript, sentimentOutcome, MAX_ROWS_PER_REQUEST } from '../src/calls/bolify-import';
import { admin, api, makeWorld, nextPhone, post, q, type World } from './support/helpers';

// Everything here is made-up sample data. Nothing touches the network and no call is placed: the call requests are rows written by the test.

describe('reading one row of the Bolify export', () => {
  const row = (o: Record<string, string> = {}) => ({ phone_number: '+91 98765 43210', created_at: '2030-01-07T05:30:00.000Z', call_duration_in_sec: '01:50', call_sentiment: 'WARM', status: 'Completed', ...o });

  it('reads durations written as mm:ss, h:mm:ss or plain seconds', () => {
    expect(parseDuration('01:50')).toBe(110); expect(parseDuration('1:02:03')).toBe(3723); expect(parseDuration('45')).toBe(45);
    expect(parseDuration('')).toBe(0); expect(parseDuration('soon')).toBe(0); expect(parseDuration('99999')).toBe(7200);
  });

  it('turns Bolify\'s sentiment into an outcome, and never into a promise it did not hear', () => {
    expect(sentimentOutcome('HOT')).toBe('interested_now'); expect(sentimentOutcome('warm')).toBe('interested_later');
    expect(sentimentOutcome('NEGATIVE')).toBe('not_interested'); expect(sentimentOutcome('COLD')).toBe('unclear');
    expect(sentimentOutcome('')).toBe('unclear'); expect(sentimentOutcome(undefined)).toBe('unclear');
  });

  it('shows the conversation as AI and Student lines', () => {
    const raw = JSON.stringify([{ type: 'gpt', text: 'Hello Asha', date: 'x' }, { type: 'user', text: 'Hello.\n  Yes' }, { type: 'user', text: '   ' }, { type: 'tool', text: 'ok' }]);
    expect(readTranscript(raw)).toBe('AI: Hello Asha\nStudent: Hello. Yes\nOther: ok');
    expect(readTranscript('plain words')).toBe('plain words'); expect(readTranscript('')).toBeUndefined(); expect(readTranscript('[]')).toBeUndefined();
  });

  it('joins the outcome analysis and the meeting notes and keeps them within what a call may hold', () => {
    const s = readSummary('Call Outcome Analysis:\n\n1. Final Result: interested', 'Meeting Notes:\n\n1. Summary: asked about fees')!;
    expect(s).toBe('Bolify outcome:\n1. Final Result: interested\n\nBolify meeting notes:\n1. Summary: asked about fees');
    expect(readSummary('x'.repeat(3000), undefined)!.length).toBe(2000); expect(readSummary('', '  ')).toBeUndefined();
  });

  it('keeps the meeting notes and the outcome analysis apart, with their headings taken off, and Bolify\'s own sentiment word', () => {
    expect(readBlock('Meeting Notes:\n\n1. Summary: asked', /^\s*Meeting Notes:?/i)).toBe('1. Summary: asked');
    expect(readBlock('  ', /^x/)).toBeUndefined(); expect(readBlock('y'.repeat(30_000), /^x/)!.length).toBe(20_000);
    expect(readSentiment(' Hot ')).toBe('hot'); expect(readSentiment('NEGATIVE')).toBe('negative'); expect(readSentiment('great')).toBeUndefined(); expect(readSentiment(undefined)).toBeUndefined();
    expect(convertRow(row({ meeting_notes: 'Meeting Notes: a', outcome: 'Call Outcome Analysis: b', call_sentiment: 'COLD' }))).toMatchObject({ meetingNotes: 'a', outcomeAnalysis: 'b', sentiment: 'cold' });
  });

  it('counts Completed as answered and Failed as failed, and never as not answered', () => {
    const a = convertRow(row()); const f = convertRow(row({ status: 'Failed' }));
    expect(a).toMatchObject({ status: 'answered', duration: 110, outcome: 'interested_later', phone: '+919876543210' });
    expect(f).toMatchObject({ status: 'failed', outcome: undefined });
    for (const status of ['Completed', 'Failed', 'No answer', 'Busy', '']) {
      const c = convertRow(row({ status }));
      if ('status' in c) expect(['answered', 'failed']).toContain(c.status);
    }
  });

  it('skips rows it cannot place, with a reason', () => {
    expect(convertRow(row({ phone_number: 'Web' }))).toEqual({ skip: 'no_phone' });
    expect(convertRow(row({ created_at: 'yesterday' }))).toEqual({ skip: 'bad_time' });
    expect(convertRow(row({ status: 'Ringing' }))).toEqual({ skip: 'unknown_status' });
    expect(convertRow({ phone_number: 5 })).toEqual({ skip: 'invalid' });
  });

  it('gives the same row the same id every time, and another call another id', () => {
    const id = (o?: Record<string, string>) => (convertRow(row(o)) as { eventId: string }).eventId;
    expect(id()).toBe(id()); expect(id()).not.toBe(id({ created_at: '2030-01-07T05:31:00.000Z' })); expect(id()).not.toBe(id({ phone_number: '9876543211' }));
  });
});

describe('importing the export', () => {
  let w: World;
  beforeAll(async () => { w = await makeWorld({ counsellors: 1 }); });
  afterAll(async () => { await closePool(); await admin.end(); });

  const add = async (name = 'Asha Patil Shah') => {
    const phone = nextPhone();
    expect((await post(w.source, { name, phone, course: 'CA' })).status).toBe(202);
    const id = (await q<{ id: string }>(`select id from public.leads where business_id = $1 and phone_e164 = $2`, [w.businessId, '+91' + phone]))[0]!.id;
    return { id, phone };
  };
  /** A call request Bolify accepted at `at`, written straight into the table: the test never places a call. */
  const request = (leadId: string, at: Date, status = 'submitted', attempt = 1) => admin.query(
    `insert into public.call_attempts (business_id, lead_id, attempt, status, scheduled_at, requested_at) values ($1, $2, $3, $4, $5, $5)`, [w.businessId, leadId, attempt, status, at]);
  const send = (who: string, rows: unknown[]) => api(who, 'POST', '/calls/import', { rows });
  const T0 = new Date('2030-01-07T05:30:00.000Z');
  const file = (phone: string, minutesAfter: number, o: Record<string, string> = {}) => ({
    phone_number: '+91 ' + phone, created_at: new Date(T0.getTime() + minutesAfter * 60_000).toISOString(), call_duration_in_sec: '02:05', call_sentiment: 'HOT', status: 'Completed',
    call_transcribe: JSON.stringify([{ type: 'gpt', text: 'Hello' }, { type: 'user', text: 'Yes, I want to join' }]),
    meeting_notes: 'Meeting Notes:\n\n1. Summary:\nWants the CA course.', outcome: 'Call Outcome Analysis:\n\n1. Final Result: ready to join', ...o,
  });

  it('records a matching call with its conversation, summary and length, and completes the request', async () => {
    const l = await add(); await request(l.id, T0);
    const res = await send(w.people.manager!.id, [file(l.phone, 1)]);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ imported: 1, alreadyImported: 0, skipped: [] });
    const [c] = await q(`select status, outcome, temperature, duration_sec, transcript, summary, simulated from public.ai_calls where lead_id = $1`, [l.id]);
    expect(c).toMatchObject({ status: 'answered', outcome: 'interested_now', temperature: 'hot', duration_sec: 125, simulated: false });
    expect(c.transcript).toBe('AI: Hello\nStudent: Yes, I want to join'); expect(c.summary).toContain('ready to join'); expect(c.summary).toContain('Wants the CA course.');
    expect((await q(`select status from public.call_attempts where lead_id = $1`, [l.id]))[0].status).toBe('completed');
    expect((await q(`select stage from public.leads where id = $1`, [l.id]))[0].stage).toBe('qualified');
  });

  it('keeps the notes, the analysis and the sentiment as their own fields and shows them on the AI Calls screen', async () => {
    const l = await add(); await request(l.id, T0);
    await send(w.people.manager!.id, [file(l.phone, 1, { call_sentiment: 'WARM' })]);
    const [c] = await q(`select meeting_notes, outcome_analysis, sentiment, ai_score, recording_url from public.ai_calls where lead_id = $1`, [l.id]);
    expect(c).toMatchObject({ meeting_notes: '1. Summary:\nWants the CA course.', outcome_analysis: '1. Final Result: ready to join', sentiment: 'warm', ai_score: null, recording_url: null });
    const list = (await (await api(w.people.manager!.id, 'GET', '/calls?days=0&pageSize=100')).json()).data.items.find((i: { leadId: string }) => i.leadId === l.id);
    expect(list).toMatchObject({ meetingNotes: '1. Summary:\nWants the CA course.', outcomeAnalysis: '1. Final Result: ready to join', sentiment: 'warm', aiScore: null, recordingUrl: null });
  });

  it('leaves what a call already holds when a later import has no such text', async () => {
    const l = await add(); await request(l.id, T0);
    await send(w.people.manager!.id, [file(l.phone, 1)]);
    await send(w.people.manager!.id, [file(l.phone, 1, { meeting_notes: '', outcome: '', call_sentiment: '' })]);
    const [c] = await q(`select meeting_notes, outcome_analysis, sentiment from public.ai_calls where lead_id = $1`, [l.id]);
    expect(c).toMatchObject({ meeting_notes: '1. Summary:\nWants the CA course.', sentiment: 'hot' });
  });

  it('refuses a score outside 0 to 100 or a sentiment word Bolify does not use', async () => {
    const l = await add(); await request(l.id, T0);
    const { engineEvent } = await import('@crm/shared');
    const base = { type: 'call.completed', event_id: 'x1', lead_id: l.id, occurred_at: T0.toISOString(), simulated: false, attempt: 1, status: 'answered', duration_sec: 5 };
    expect(engineEvent.safeParse({ ...base, ai_score: 27, sentiment: 'cold' }).success).toBe(true);
    expect(engineEvent.safeParse({ ...base, ai_score: 101 }).success).toBe(false); expect(engineEvent.safeParse({ ...base, ai_score: -1 }).success).toBe(false);
    expect(engineEvent.safeParse({ ...base, sentiment: 'great' }).success).toBe(false);
  });

  it('imports the same file twice without repeating anything', async () => {
    const l = await add(); await request(l.id, T0);
    const rows = [file(l.phone, 2)];
    expect((await (await send(w.people.admin!.id, rows)).json()).data.imported).toBe(1);
    const again = (await (await send(w.people.admin!.id, rows)).json()).data;
    expect(again).toMatchObject({ imported: 0, alreadyImported: 1 });
    expect(await q(`select 1 from public.ai_calls where lead_id = $1`, [l.id])).toHaveLength(1);
  });

  it('skips a row with no matching request, and says why, without guessing a lead', async () => {
    const stranger = nextPhone();
    const late = await add(); await request(late.id, T0);
    const data = (await (await send(w.people.manager!.id, [file(stranger, 1), file(late.phone, 90), { ...file(late.phone, 1), phone_number: 'Web' }])).json()).data;
    expect(data.imported).toBe(0);
    expect(data.skipped.map((s: any) => [s.index, s.reason])).toEqual([[0, 'no_request'], [1, 'no_request'], [2, 'no_phone']]);
    expect(JSON.stringify(data)).not.toContain(late.phone);   // a skipped row never echoes a number back
    expect(await q(`select 1 from public.ai_calls where lead_id = $1`, [late.id])).toHaveLength(0);
  });

  it('matches each call to its own request when one number was called twice', async () => {
    const l = await add(); await request(l.id, T0, 'submitted', 1); await request(l.id, new Date(T0.getTime() + 30 * 60_000), 'submitted', 2);
    const data = (await (await send(w.people.manager!.id, [file(l.phone, 1, { call_sentiment: 'COLD' }), file(l.phone, 31, { call_sentiment: 'WARM' })])).json()).data;
    expect(data.imported).toBe(2);
    expect(await q(`select attempt, outcome from public.ai_calls where lead_id = $1 order by attempt`, [l.id])).toEqual([{ attempt: 1, outcome: 'unclear' }, { attempt: 2, outcome: 'interested_later' }]);
  });

  it('never schedules another call, whatever the file says', async () => {
    const l = await add(); await request(l.id, T0);
    await send(w.people.manager!.id, [file(l.phone, 1, { status: 'Completed', call_duration_in_sec: '00:03', call_sentiment: '' })]);
    const f = await add(); await request(f.id, T0);
    await send(w.people.manager!.id, [file(f.phone, 1, { status: 'Failed', call_transcribe: '', outcome: '', meeting_notes: '' })]);
    for (const id of [l.id, f.id]) expect(await q(`select 1 from public.call_attempts where lead_id = $1 and status in ('retry_pending', 'queued')`, [id])).toHaveLength(0);
    expect((await q(`select status from public.ai_calls where lead_id = $1`, [f.id]))[0].status).toBe('failed');
  });

  it('keeps the outcome the AI reported itself during the call', async () => {
    const l = await add(); await request(l.id, T0);
    await admin.query(`insert into public.ai_calls (business_id, lead_id, attempt, status, outcome, summary, ended_at, duration_sec) values ($1, $2, 1, 'answered', 'callback', 'Reported by the AI during the call: busy', now(), 0)`, [w.businessId, l.id]);
    await send(w.people.manager!.id, [file(l.phone, 1, { call_sentiment: 'HOT' })]);
    const [c] = await q(`select outcome, duration_sec, transcript from public.ai_calls where lead_id = $1`, [l.id]);
    expect(c).toMatchObject({ outcome: 'callback', duration_sec: 125 }); expect(c.transcript).toContain('Student:');
  });

  it('ignores a lead that was deleted', async () => {
    const l = await add(); await request(l.id, T0);
    expect((await api(w.people.manager!.id, 'POST', `/leads/${l.id}/delete`)).status).toBe(200);
    const data = (await (await send(w.people.manager!.id, [file(l.phone, 1)])).json()).data;
    expect(data).toMatchObject({ imported: 0 }); expect(data.skipped[0].reason).toBe('no_request');
  });

  it('is for managers and admins only, and takes small batches', async () => {
    expect((await send(w.people.c1!.id, [file(nextPhone(), 1)])).status).toBe(403);
    expect((await send(w.people.manager!.id, [])).status).toBe(422);
    expect((await send(w.people.manager!.id, Array.from({ length: MAX_ROWS_PER_REQUEST + 1 }, () => file(nextPhone(), 1)))).status).toBe(422);
    const res = await app_noauth();
    expect(res).toBe(401);
  });

  it('writes one audit line and no phone number into it', async () => {
    const l = await add(); await request(l.id, T0);
    await send(w.people.admin!.id, [file(l.phone, 1)]);
    const lines = await q(`select target from public.audit_events where business_id = $1 and action = 'Imported Bolify calls'`, [w.businessId]);
    expect(lines.length).toBeGreaterThan(0); for (const x of lines) expect(x.target).toMatch(/^\d+ call\(s\)$/);
  });
});

async function app_noauth() {
  const { app } = await import('./support/helpers');
  return (await app.request('/api/v1/calls/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"rows":[{}]}' })).status;
}
