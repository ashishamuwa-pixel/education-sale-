import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isInsideWindow } from '@crm/shared';
import { closePool } from '../src/db';
import { setEngineForTests } from '../src/engine';
import { admin, calls, leadRow, makeWorld, msgs, q, startJourney, timeline, type World } from './support/helpers';

const W = { start: '09:00', end: '20:00' };
let w: World;
beforeAll(async () => { w = await makeWorld({ counsellors: 2 }); });
afterAll(async () => { setEngineForTests(undefined); await closePool(); await admin.end(); });

describe('hand-off to the engine', () => {
  it('queues a hand-off for every new lead, sends it once, and starts the first call 2 minutes later', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    const [h] = await q(`select status, reason, control, attempts, engine_ref from public.engine_handoffs where lead_id = $1`, [j.leadId]);
    expect(h).toMatchObject({ status: 'sent', reason: 'created', control: 'automation', attempts: 1, engine_ref: `mock-${j.leadId}` });
    const [t] = await q(`select kind, due_at from mock_engine.tasks where lead_id = $1 order by id limit 1`, [j.leadId]);
    expect(t.kind).toBe('call_start');
    expect(t.due_at).toEqual(j.at('2026-12-21T11:02:00'));
    expect((await timeline(j.leadId)).map((x) => x.title)).toContain('Handed to automation');
  });

  it('does not hand a lead over twice, and a known number enquiring again does not start a second journey', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    const { post } = await import('./support/helpers');
    await post(w.source, { name: 'Again', phone: j.phone, course: 'CA' });
    expect(await q(`select 1 from public.engine_handoffs where lead_id = $1`, [j.leadId])).toHaveLength(1);
  });
});

describe('the calling window (09:00 to 20:00 IST)', () => {
  it('a lead that arrives at 21:30 is called at 09:00 the next morning, not before', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T21:30:00');
    await j.run(j.at('2026-12-22T08:59:00'));
    expect(await calls(j.leadId)).toHaveLength(0);
    expect((await leadRow(j.leadId)).stage).toBe('new_lead');
    await j.run(j.at('2026-12-22T09:30:00'));
    const [c] = await calls(j.leadId);
    expect(c.started_at).toEqual(j.at('2026-12-22T09:00:00'));
  });

  it('a lead that arrives at 19:59 is called at 09:00 next day, because 20:01 is outside the window', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T19:59:00');
    await j.run(j.at('2026-12-22T09:30:00'));
    expect((await calls(j.leadId))[0].started_at).toEqual(j.at('2026-12-22T09:00:00'));
  });

  it('a call that ends just before 20:00 still gets its WhatsApp thank-you only the next morning', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T19:57:00');   // called at 19:59; a call lasts at least 95 seconds, so it always ends after 20:00
    await j.run(j.at('2026-12-21T23:30:00'));
    const [c] = await calls(j.leadId);
    expect(isInsideWindow(c.started_at, W)).toBe(true);
    expect(c.ended_at.getTime()).toBeGreaterThan(j.at('2026-12-21T20:00:00').getTime());
    expect(await msgs(j.leadId)).toHaveLength(0);                         // nothing goes out at night
    await j.run(j.at('2026-12-22T09:30:00'));
    const out = (await msgs(j.leadId)).filter((m) => m.direction === 'out');   // the lead's own reply may already have come in
    expect(out.slice(0, 2).map((m) => m.template)).toEqual(['thank_you_brochure', 'slot_offer']);
    expect(out[0].at).toEqual(j.at('2026-12-22T09:00:00'));
  });

  it('every call and every WhatsApp message of a whole journey is inside the window', async () => {
    const j = await startJourney(w, 'silent_to_close', '2026-12-21T18:30:00');
    await j.run(j.at('2027-02-01T00:00:00'));
    const started = (await calls(j.leadId)).map((c) => c.started_at as Date);
    const sent = (await msgs(j.leadId)).filter((m) => m.direction === 'out').map((m) => m.at as Date);
    expect(started.length).toBeGreaterThan(0); expect(sent.length).toBeGreaterThanOrEqual(7);
    for (const t of [...started, ...sent]) expect(isInsideWindow(t, W), t.toISOString()).toBe(true);
  });
});

describe('a hot lead who confirms the slot', () => {
  it('stores the call, scores it Hot, notifies the counsellor, sends the thank-you then the slot offer, and books on reply 1', async () => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T11:12:00'));   // call is over, WhatsApp messages are out, the lead has not replied yet
    const [call] = await calls(j.leadId);
    expect(call).toMatchObject({ attempt: 1, status: 'answered', outcome: 'interested_now', temperature: 'hot', simulated: true });
    expect(call.duration_sec).toBeGreaterThan(30);
    expect(call.transcript).toContain('AI:'); expect(call.transcript).toContain('Journey');
    let lead = await leadRow(j.leadId);
    expect(lead).toMatchObject({ temperature: 'hot', stage: 'qualified', last_call_outcome: 'interested_now', call_attempts: 1 });
    expect(lead.last_call_duration_sec).toBe(call.duration_sec);

    const hot = await q(`select user_id, kind from public.notifications where lead_id = $1 and kind = 'hot_lead'`, [j.leadId]);
    expect(hot).toEqual([{ user_id: lead.owner_id, kind: 'hot_lead' }]);

    const out = await msgs(j.leadId);
    expect(out.map((m) => m.template)).toEqual(['thank_you_brochure', 'slot_offer']);
    expect(out[0].at < out[1].at).toBe(true);
    expect(out[1].body).toMatch(/Reply 1 to confirm or 2 to change/);
    expect(out[1].meta).toMatchObject({ state: 'offered', offered_slot: j.at('2026-12-22T11:00:00').toISOString() });

    await j.run(j.at('2026-12-21T13:00:00'));   // the lead replies 1
    const [session] = await q(`select * from public.counselling_sessions where lead_id = $1`, [j.leadId]);
    expect(session).toMatchObject({ status: 'confirmed', booked_via: 'whatsapp_reply', kind: 'counselling', counsellor_id: lead.owner_id, simulated: true });
    expect(session.starts_at).toEqual(j.at('2026-12-22T11:00:00'));
    lead = await leadRow(j.leadId);
    expect(lead.stage).toBe('counselling_booked');
    const all = await msgs(j.leadId);
    expect(all.map((m) => m.template ?? 'reply')).toEqual(['thank_you_brochure', 'slot_offer', 'reply', 'slot_confirmed']);
    expect(all[2]).toMatchObject({ direction: 'in', body: '1', sender: 'lead' });
    expect((await q(`select 1 from public.notifications where lead_id = $1 and kind = 'counselling_booked'`, [j.leadId]))).toHaveLength(1);
    const [cycle] = await q(`select close_reason from public.follow_up_cycles where lead_id = $1`, [j.leadId]);
    expect(cycle.close_reason).toBe('booked');

    await j.run(j.at('2027-02-15T00:00:00'));   // a booked lead gets no Day 1/3/7/15/21 messages and is never closed
    expect((await msgs(j.leadId)).some((m) => m.template?.startsWith('followup_day_'))).toBe(false);
    expect((await leadRow(j.leadId)).stage).toBe('counselling_booked');
    expect((await timeline(j.leadId)).map((t) => t.actor_name)).toContain('Automation');
  });
});

describe('a call that is not answered', () => {
  it('is retried 3 times over 2 days inside the window, then the WhatsApp message goes out anyway', async () => {
    const j = await startJourney(w, 'never_answers', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-24T00:00:00'));
    const cs = await calls(j.leadId);
    expect(cs.map((c) => c.status)).toEqual(['not_answered', 'not_answered', 'not_answered', 'not_answered']);   // the first call and 3 retries
    expect(cs.map((c) => (c.started_at as Date).toISOString())).toEqual([
      j.at('2026-12-21T11:02:00'), j.at('2026-12-22T09:00:00'), j.at('2026-12-22T19:02:00'), j.at('2026-12-23T11:02:00')].map((d) => d.toISOString()));
    expect(cs.every((c) => isInsideWindow(c.started_at, W))).toBe(true);
    expect(cs[3].started_at.getTime() - cs[0].started_at.getTime()).toBeLessThanOrEqual(48 * 3_600_000);

    const lead = await leadRow(j.leadId);
    expect(lead).toMatchObject({ call_attempts: 4, temperature: null, stage: 'ai_calling', last_call_outcome: 'not_answered' });
    const out = await msgs(j.leadId);
    expect(out.map((m) => m.template)).toEqual(['thank_you_brochure', 'slot_offer']);
    expect(out[0].body).toMatch(/could not reach you/);
    expect(out[0].at >= cs[3].ended_at).toBe(true);   // only after the last try
    expect(await q(`select 1 from public.notifications where lead_id = $1 and kind = 'hot_lead'`, [j.leadId])).toHaveLength(0);
  });

  it('stops retrying as soon as someone answers, and sends the normal thank-you', async () => {
    const j = await startJourney(w, 'answers_second_try', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-22T12:00:00'));
    const cs = await calls(j.leadId);
    expect(cs.map((c) => c.status)).toEqual(['not_answered', 'answered']);
    expect((await msgs(j.leadId))[0].body).not.toMatch(/could not reach/);
    // This scenario's lead then confirms the slot, so the call result (warm) is kept and the stage has moved on to booked.
    expect(await leadRow(j.leadId)).toMatchObject({ temperature: 'warm', stage: 'counselling_booked', call_attempts: 2 });
  });
});

describe('scoring and stages from the call result', () => {
  it.each([
    ['warm_engages', 'warm', 'qualified'],
    ['cool_silent', 'cool', 'nurture'],
    ['wrong_number', 'cool', 'lost'],
  ] as const)('%s scores %s and moves to %s', async (scenario, temp, stage) => {
    const j = await startJourney(w, scenario, '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T11:10:00'));
    expect(await leadRow(j.leadId)).toMatchObject({ temperature: temp, stage });
  });

  it('sends nothing on WhatsApp after a wrong number and never notifies', async () => {
    const j = await startJourney(w, 'wrong_number', '2026-12-21T11:00:00');
    await j.run(j.at('2027-02-01T00:00:00'));
    expect(await msgs(j.leadId)).toHaveLength(0);
    expect(await q(`select 1 from public.follow_up_cycles where lead_id = $1`, [j.leadId])).toHaveLength(0);
  });
});

describe('the Day 1/3/7/15/21 follow-up cycle', () => {
  it('sends each day on time, then closes a lead that stays silent 3 days after Day 21', async () => {
    const j = await startJourney(w, 'silent_to_close', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T12:00:00'));
    const offer = (await msgs(j.leadId)).find((m) => m.template === 'slot_offer')!.at as Date;
    const [cycle] = await q(`select * from public.follow_up_cycles where lead_id = $1`, [j.leadId]);
    expect(cycle.started_at).toEqual(offer);

    await j.run(j.at('2027-02-01T00:00:00'));
    const follow = (await msgs(j.leadId)).filter((m) => m.template?.startsWith('followup_day_'));
    expect(follow.map((m) => m.template)).toEqual(['followup_day_1', 'followup_day_3', 'followup_day_7', 'followup_day_15', 'followup_day_21']);
    // Each lands on the right day (offer time is mid-morning, so no moving into the window is needed).
    expect(follow.map((m) => Math.round((m.at.getTime() - offer.getTime()) / 86_400_000))).toEqual([1, 3, 7, 15, 21]);
    const [closed] = await q(`select * from public.follow_up_cycles where lead_id = $1`, [j.leadId]);
    expect(closed).toMatchObject({ close_reason: 'silent', last_day_sent: 21 });
    expect(closed.closed_at.getTime() - follow[4].at.getTime()).toBe(3 * 86_400_000);
    expect(await leadRow(j.leadId)).toMatchObject({ stage: 'lost', next_step: 'Closed: no reply' });
    expect((await timeline(j.leadId)).map((t) => t.title)).toContain('Closed: no reply 3 days after Day 21');
  });

  it('a reply in the middle moves a Nurture lead on, stops the cycle and tells the counsellor; the lead is never closed', async () => {
    const j = await startJourney(w, { answersOnAttempt: 1, outcome: 'not_interested', reply: 'replies_after_day_7' }, '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T12:00:00'));
    expect((await leadRow(j.leadId)).stage).toBe('nurture');
    await j.run(j.at('2027-02-15T00:00:00'));
    const out = await msgs(j.leadId);
    expect(out.filter((m) => m.template?.startsWith('followup_day_')).map((m) => m.template)).toEqual(['followup_day_1', 'followup_day_3', 'followup_day_7']);
    expect(out.some((m) => m.direction === 'in')).toBe(true);
    const [cycle] = await q(`select close_reason, replied_at from public.follow_up_cycles where lead_id = $1`, [j.leadId]);
    expect(cycle.close_reason).toBe('replied'); expect(cycle.replied_at).not.toBeNull();
    expect(await leadRow(j.leadId)).toMatchObject({ stage: 'qualified', next_step: 'Reply to the lead' });
    expect(await q(`select 1 from public.notifications where lead_id = $1 and kind = 'lead_replied'`, [j.leadId])).toHaveLength(1);
  });

  it('a free-text reply to the slot offer does not book anything and does not get an automatic answer', async () => {
    const j = await startJourney(w, 'warm_engages', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T14:00:00'));
    expect(await q(`select 1 from public.counselling_sessions where lead_id = $1`, [j.leadId])).toHaveLength(0);
    expect((await msgs(j.leadId)).map((m) => m.template ?? 'reply')).toEqual(['thank_you_brochure', 'slot_offer', 'reply']);
    expect(await q(`select 1 from public.notifications where lead_id = $1 and kind = 'lead_replied'`, [j.leadId])).toHaveLength(1);
  });
});

describe('reply 2 changes the slot', () => {
  it('marks the offer as change-requested, tells the counsellor, offers another slot, and books that one on reply 1', async () => {
    const j = await startJourney(w, 'warm_changes_slot', '2026-12-21T11:00:00');
    await j.run(j.at('2026-12-21T18:00:00'));
    const all = await msgs(j.leadId);
    expect(all.map((m) => m.template ?? `reply:${m.body}`)).toEqual(['thank_you_brochure', 'slot_offer', 'reply:2', 'slot_options', 'reply:1', 'slot_confirmed']);
    expect(all[1].meta.state).toBe('change_requested');
    expect(await q(`select 1 from public.notifications where lead_id = $1 and kind = 'slot_change_requested'`, [j.leadId])).toHaveLength(1);
    const sessions = await q(`select starts_at, status from public.counselling_sessions where lead_id = $1`, [j.leadId]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].starts_at).toEqual(j.at('2026-12-23T17:00:00'));   // the new slot, not the first one
    expect((await leadRow(j.leadId)).stage).toBe('counselling_booked');
  });
});

describe('demo speed', () => {
  it('runs the whole cycle in about a minute, and does not wait for the calling window', async () => {
    await admin.query(`update public.businesses set demo_speed = true where id = $1`, [w.businessId]);
    try {
      const j = await startJourney(w, 'silent_to_close', '2026-12-21T23:00:00');   // 11 pm: outside the window
      await j.run(j.at('2026-12-21T23:00:04'));
      expect(await calls(j.leadId)).toHaveLength(0);
      await j.run(j.at('2026-12-21T23:02:00'));
      const offer = (await msgs(j.leadId)).find((m) => m.template === 'slot_offer')!.at as Date;
      await j.run(new Date(offer.getTime() + 120_000));
      const follow = (await msgs(j.leadId)).filter((m) => m.template?.startsWith('followup_day_'));
      expect(follow.map((m) => m.at.getTime() - offer.getTime())).toEqual([2500, 7500, 17500, 37500, 52500]);
      const [cycle] = await q(`select closed_at from public.follow_up_cycles where lead_id = $1`, [j.leadId]);
      expect(cycle.closed_at.getTime() - offer.getTime()).toBe(60_000);
      expect((await leadRow(j.leadId)).stage).toBe('lost');
    } finally { await admin.query(`update public.businesses set demo_speed = false where id = $1`, [w.businessId]); }
  });
});

describe('demo speed: retries', () => {
  it('a lead that never picks up is retried 8 seconds apart, not a minute apart', async () => {
    await admin.query(`update public.businesses set demo_speed = true where id = $1`, [w.businessId]);
    try {
      const j = await startJourney(w, 'never_answers', '2026-12-21T11:00:00');
      await j.run(j.at('2026-12-21T11:03:00'));
      const starts = (await calls(j.leadId)).map((c) => c.started_at.getTime());
      expect(starts).toHaveLength(4);                                       // the first try and three retries
      expect(starts.slice(1).map((t, i) => t - starts[i]!)).toEqual([8000, 8000, 8000]);
      expect((await msgs(j.leadId)).map((m) => m.template)).toContain('thank_you_brochure');   // after the last try the WhatsApp goes anyway
    } finally { await admin.query(`update public.businesses set demo_speed = false where id = $1`, [w.businessId]); }
  });
});

describe('languages', () => {
  it.each([['en', /thank you for speaking/i], ['hi', /धन्यवाद/], ['mr', /धन्यवाद/]] as const)('talks and writes in %s when the lead chose it', async (lang, re) => {
    const j = await startJourney(w, 'hot_confirms', '2026-12-21T11:00:00', { language: lang === 'en' ? 'English' : lang === 'hi' ? 'Hindi' : 'Marathi' });
    await j.run(j.at('2026-12-21T11:12:00'));
    expect((await msgs(j.leadId))[0].body).toMatch(re);
    expect((await calls(j.leadId))[0]).toMatchObject({ language: lang });
  });
});
