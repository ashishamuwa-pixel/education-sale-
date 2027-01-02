import { describe, expect, it } from 'vitest';
import type { FlowStep } from '@crm/shared/flow';
import { cell, countByChannel, daysOf, sameSteps, withoutStep } from './flow';

const s = (o: Partial<FlowStep> = {}): FlowStep => ({ stage: 'new_lead', day: 1, channel: 'whatsapp', label: 'Follow-up', ...o });

describe('the timeline grid', () => {
  it('lists every day that any stage uses, once, in order', () => {
    expect(daysOf([s({ day: 7 }), s({ day: 0 }), s({ day: 7, stage: 'admitted' }), s({ day: 1 })])).toEqual([0, 1, 7]);
    expect(daysOf([])).toEqual([]);
  });
  it('puts the steps of one stage and day in the order they go out', () => {
    const list = [s({ channel: 'email', label: 'Mail' }), s({ channel: 'ai_call', label: 'Call' }), s({ channel: 'whatsapp', label: 'B' }), s({ channel: 'whatsapp', label: 'A' }), s({ stage: 'admitted' }), s({ day: 3 })];
    expect(cell(list, 'new_lead', 1).map((x) => x.label)).toEqual(['A', 'B', 'Call', 'Mail']);
    expect(cell(list, 'interested', 1)).toEqual([]);
  });
  it('counts steps by channel', () => { expect(countByChannel([s(), s({ day: 2 }), s({ channel: 'email' })])).toEqual({ whatsapp: 2, ai_call: 0, email: 1, rcs: 0 }); expect(countByChannel([s({ channel: 'rcs' })]).rcs).toBe(1); });
  it('knows when an edit changed nothing, and removes one step by its key', () => {
    expect(sameSteps([s(), s({ day: 3 })], [s({ day: 3 }), s({ label: ' follow-up ' })])).toBe(true);
    expect(sameSteps([s()], [s(), s({ day: 3 })])).toBe(false);
    expect(withoutStep([s(), s({ day: 3 })], s({ label: 'FOLLOW-UP' }))).toEqual([s({ day: 3 })]);
  });
});

import { stepStatusLabel } from './flow';
describe('how a finished step is described', () => {
  it('says simulated unless the step was queued for a real send to a test contact', () => {
    expect(stepStatusLabel('done', true)).toBe('Done (simulated)');
    expect(stepStatusLabel('done', false)).toBe('Done (real, to a test contact)');
  });
  it('reads the same for every other status, real or not', () => {
    for (const st of ['waiting', 'held', 'skipped', 'cancelled'] as const) expect(stepStatusLabel(st, false)).toBe(stepStatusLabel(st, true));
    expect(stepStatusLabel('skipped', false)).toBe('Skipped');
  });
});
