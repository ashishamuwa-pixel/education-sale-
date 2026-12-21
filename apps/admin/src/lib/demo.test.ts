import { describe, expect, it } from 'vitest';
import { buildTrack, fingerprint, isFinished, isSettled, QUIET_MS, runningFor, SETTLE_MS, stallHint } from './demo';
import type { TrackStep } from './demo';
import type { Call, Cycle, Lead, LeadProfile, Message } from './types';

const T0 = '2026-12-21T05:30:00.000Z';
const lead = (o: Partial<Lead> = {}): Lead => ({
  id: 'l1', name: 'Aarav Demo', phone: '+91 90•• ••1234', phoneMasked: true, email: null, language: 'en', source: 'website_form', stage: 'new_lead', temperature: null,
  ownerId: 'o1', ownerName: 'Sample counsellor 1', takenOverBy: null, takenOverByName: null, takenOverAt: null, callAttempts: 0, lastCallAt: null, lastCallOutcome: null,
  lastCallDurationSec: null, nextStep: 'First contact', enquiry: null, lastActivityAt: T0, isSample: true, createdAt: T0, courseId: 'c1', courseName: 'CA', courseCode: 'CA', ...o,
});
const call = (o: Partial<Call>): Call => ({ id: 'c' + (o.attempt ?? 1), attempt: 1, status: 'answered', outcome: 'interested_now', temperature: 'hot', language: 'en', startedAt: T0, endedAt: T0,
  durationSec: 72, transcript: 'AI: Hello', summary: null, simulated: true, ...o });
const msg = (template: string | null, o: Partial<Message> = {}): Message => ({ id: 'm' + Math.random(), direction: 'out', template, body: 'x', sender: 'automation', meta: {}, simulated: true, at: T0, ...o });
const cycle = (o: Partial<Cycle> = {}): Cycle => ({ startedAt: T0, closedAt: null, closeReason: null, lastDaySent: null, repliedAt: null, ...o });
const profile = (o: Partial<LeadProfile> = {}): LeadProfile => ({ lead: lead(), calls: [], messages: [], timeline: [], sessions: [], cycle: null, notes: [], todos: [], merged: null, mergedLeads: [], ...o });
type Id = 'arrived' | 'owner' | 'call' | 'score' | 'thank_you' | 'slot' | 'cycle' | 'result';
const byId = (p: LeadProfile) => Object.fromEntries(buildTrack(p).steps.map((s) => [s.id, s])) as Record<Id, TrackStep>;

describe('the step track', () => {
  it('right after the lead arrives: arrived and owner done, everything else waiting', () => {
    const t = byId(profile());
    expect(t.arrived).toMatchObject({ state: 'done', detail: 'Website form · CA' });
    expect(t.owner).toMatchObject({ state: 'done', detail: 'Given to Sample counsellor 1' });
    for (const id of ['call', 'score', 'thank_you', 'slot', 'cycle', 'result'] as const) expect(t[id].state, id).toBe('waiting');
    expect(buildTrack(profile()).finished).toBe(false);
  });

  it('says plainly when no counsellor was free', () => {
    expect(byId(profile({ lead: lead({ ownerId: null, ownerName: null }) })).owner!.detail).toBe('Left unassigned: no counsellor was free');
  });

  it('a call that is ringing is active, and a call that was answered scores the lead', () => {
    expect(byId(profile({ calls: [call({ status: 'in_progress', outcome: null, temperature: null, durationSec: null })] })).call).toMatchObject({ state: 'active', detail: 'Try 1: ringing' });
    const t = byId(profile({ lead: lead({ stage: 'qualified', temperature: 'hot' }), calls: [call({})] }));
    expect(t.call).toMatchObject({ state: 'done', detail: 'Try 1: answered, 1m 12s' });
    expect(t.score).toMatchObject({ state: 'done', detail: 'Hot · Interested now' });
  });

  it('an answered call that has no score yet shows scoring in progress, not done', () => {
    expect(byId(profile({ calls: [call({})] })).score).toMatchObject({ state: 'active', detail: 'Scoring the call…' });
  });

  it('an unanswered first try is a retry coming, not the end of calling', () => {
    const t = byId(profile({ calls: [call({ status: 'not_answered', outcome: null, temperature: null, durationSec: 0 })] }));
    expect(t.call).toMatchObject({ state: 'active', detail: 'Try 1: not answered · trying again soon' });
    expect(t.score.state).toBe('waiting');
  });

  it('never answered: after the last try the WhatsApp goes anyway, scoring is skipped and says why', () => {
    const calls = [1, 2, 3, 4].map((attempt) => call({ attempt, status: 'not_answered', outcome: null, temperature: null, durationSec: 0 }));
    const t = byId(profile({ calls, messages: [msg('thank_you_brochure'), msg('slot_offer')], cycle: cycle() }));
    expect(t.call.state).toBe('done');
    expect(t.call.detail).toContain('Try 4: not answered');
    expect(t.score).toMatchObject({ state: 'skipped', detail: 'Nobody picked up, so there is no score' });
    expect(t.thank_you).toMatchObject({ state: 'done', detail: 'Sent anyway, after the last try' });
  });

  it('the slot step shows the lead\'s reply: 1 confirms, 2 offers other slots', () => {
    const base = [msg('thank_you_brochure'), msg('slot_offer')];
    expect(byId(profile({ messages: base })).slot.detail).toBe('Offered. Reply 1 confirms, 2 changes the slot');
    expect(byId(profile({ messages: [...base, msg('slot_options')] })).slot.detail).toBe('The lead replied 2: other slots were offered');
    expect(byId(profile({ messages: [...base, msg('slot_options'), msg('slot_confirmed')] })).slot.detail).toBe('The lead replied 1: the slot is confirmed');
  });

  it('the cycle lists the days sent, and says why it stopped', () => {
    const msgs = [msg('thank_you_brochure'), msg('slot_offer'), msg('followup_day_1'), msg('followup_day_3')];
    expect(byId(profile({ messages: msgs, cycle: cycle() })).cycle).toMatchObject({ state: 'active', detail: 'Days 1 and 3 sent' });
    expect(byId(profile({ messages: msgs.slice(0, 3), cycle: cycle() })).cycle.detail).toBe('Day 1 sent');
    expect(byId(profile({ messages: msgs.slice(0, 2), cycle: cycle() })).cycle.detail).toBe('Started: Day 1 is next');
    const closed = (reason: string) => byId(profile({ messages: msgs, cycle: cycle({ closedAt: T0, closeReason: reason }) })).cycle;
    expect(closed('replied')).toMatchObject({ state: 'done', detail: 'Days 1 and 3 sent. The lead replied, so the follow-ups stopped' });
    expect(closed('booked').detail).toContain('Counselling was booked');
    expect(closed('taken_over').detail).toContain('A person took over');
    expect(closed('silent').detail).toContain('No reply, so the lead was closed');
  });

  it('a full run of five days reads as five days', () => {
    const days = [1, 3, 7, 15, 21].map((d) => msg(`followup_day_${d}`));
    expect(byId(profile({ messages: days, cycle: cycle({ closedAt: T0, closeReason: 'silent' }) })).cycle.detail).toBe('Days 1, 3, 7, 15 and 21 sent. No reply, so the lead was closed');
  });

  it('a wrong number: nothing is sent, and the steps after the call are skipped', () => {
    const t = byId(profile({ lead: lead({ stage: 'lost', temperature: 'cool' }), calls: [call({ outcome: 'wrong_number', temperature: 'cool' })] }));
    expect(t.thank_you).toMatchObject({ state: 'skipped', detail: 'Nothing is sent to a wrong number' });
    expect(t.slot.state).toBe('skipped');
    expect(t.cycle.state).toBe('skipped');
    expect(t.result).toMatchObject({ state: 'done', detail: 'Ended in Lost · Cool' });
  });

  it('the result row says "Now in" while it is running and "Ended in" when it is over', () => {
    expect(byId(profile({ lead: lead({ stage: 'qualified', temperature: 'warm' }), calls: [call({})], messages: [msg('thank_you_brochure')], cycle: cycle() })).result)
      .toMatchObject({ state: 'active', detail: 'Now in Qualified · Warm' });
    expect(byId(profile({ lead: lead({ stage: 'counselling_booked', temperature: 'hot' }), calls: [call({})], cycle: cycle({ closedAt: T0, closeReason: 'booked' }) })).result)
      .toMatchObject({ state: 'done', detail: 'Ended in Counselling booked · Hot' });
  });
});

describe('settled', () => {
  it('is over only when the flow has stopped AND nothing has changed for a few seconds', () => {
    expect(isSettled(false, SETTLE_MS * 10)).toBe(false);
    expect(isSettled(true, SETTLE_MS - 1)).toBe(false);
    expect(isSettled(true, SETTLE_MS)).toBe(true);
  });
  it('until then the last row says "Now in", even though the flow has stopped', () => {
    const p = profile({ lead: lead({ stage: 'counselling_booked', temperature: 'hot' }), calls: [call({})], cycle: cycle({ closedAt: T0, closeReason: 'booked' }) });
    expect(buildTrack(p, false).steps.find((s) => s.id === 'result')).toMatchObject({ state: 'active', detail: 'Now in Counselling booked · Hot' });
    expect(buildTrack(p, true).steps.find((s) => s.id === 'result')).toMatchObject({ state: 'done', detail: 'Ended in Counselling booked · Hot' });
  });
});

describe('finished', () => {
  it('is true when the cycle has closed, or the lead is Lost, Admitted or has counselling booked', () => {
    expect(isFinished(profile())).toBe(false);
    expect(isFinished(profile({ cycle: cycle() }))).toBe(false);
    expect(isFinished(profile({ cycle: cycle({ closedAt: T0, closeReason: 'replied' }) }))).toBe(true);
    for (const stage of ['lost', 'admitted', 'counselling_booked'] as const) expect(isFinished(profile({ lead: lead({ stage }) })), stage).toBe(true);
    for (const stage of ['new_lead', 'ai_calling', 'qualified', 'nurture'] as const) expect(isFinished(profile({ lead: lead({ stage }) })), stage).toBe(false);
  });
});

describe('fingerprint', () => {
  it('changes when a call, a message, the cycle or the stage changes, and not otherwise', () => {
    const a = profile();
    expect(fingerprint(a)).toBe(fingerprint(profile()));
    expect(fingerprint(profile({ calls: [call({ status: 'in_progress' })] }))).not.toBe(fingerprint(a));
    expect(fingerprint(profile({ calls: [call({ status: 'in_progress' })] }))).not.toBe(fingerprint(profile({ calls: [call({ status: 'answered' })] })));
    expect(fingerprint(profile({ messages: [msg('slot_offer')] }))).not.toBe(fingerprint(a));
    expect(fingerprint(profile({ lead: lead({ stage: 'qualified' }) }))).not.toBe(fingerprint(a));
    expect(fingerprint(profile({ cycle: cycle({ lastDaySent: 1 }) }))).not.toBe(fingerprint(profile({ cycle: cycle() })));
  });
});

describe('stallHint', () => {
  const base = { finished: false, quietMs: QUIET_MS, workerRunning: true, speedAtSend: true, now: Date.parse('2026-12-21T06:00:00Z') };   // 11:30 in India
  it('says nothing while things move, or once finished', () => {
    expect(stallHint({ ...base, quietMs: QUIET_MS - 1 })).toBeNull();
    expect(stallHint({ ...base, finished: true })).toBeNull();
  });
  it('blames a switched-off worker first', () => {
    expect(stallHint({ ...base, workerRunning: false })).toContain('background worker is switched off');
  });
  it('explains the calling window when demo speed was off and it is night in India', () => {
    expect(stallHint({ ...base, speedAtSend: false, now: Date.parse('2026-12-21T17:00:00Z') })).toContain('outside calling hours');   // 22:30 in India
    expect(stallHint({ ...base, speedAtSend: false, now: Date.parse('2026-12-21T02:00:00Z') })).toContain('outside calling hours');   // 07:30 in India
  });
  it('explains slow speed when demo speed was off in the daytime', () => {
    expect(stallHint({ ...base, speedAtSend: false })).toContain('real schedule');
  });
  it('is gentle when everything looks right', () => {
    expect(stallHint(base)).toContain('may be a few seconds away');
  });
});

describe('runningFor', () => {
  it('counts minutes and seconds, never below zero', () => {
    expect(runningFor(T0, Date.parse(T0) + 42_000)).toBe('0:42');
    expect(runningFor(T0, Date.parse(T0) + 42_900)).toBe('0:42');
    expect(runningFor(T0, Date.parse(T0) + 65_000)).toBe('1:05');
    expect(runningFor(T0, Date.parse(T0) - 5_000)).toBe('0:00');
  });
});
