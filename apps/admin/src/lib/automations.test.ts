import { describe, expect, it } from 'vitest';
import type { AutomationRules } from '@crm/shared';
import { describeChanges, fromForm, hmLabel, preview, problem, sameRules, sentence, timeOptions, toForm } from './automations';

const R = (o: Partial<{ start: string; end: string; delay: number; max: number; span: number }> = {}): AutomationRules => ({
  callWindow: { start: o.start ?? '09:00', end: o.end ?? '20:00' }, firstCallDelayMinutes: o.delay ?? 2, retries: { max: o.max ?? 3, spanHours: o.span ?? 48 } });

describe('hmLabel', () => {
  it('writes 12-hour times with a lower-case am or pm', () => {
    expect(hmLabel('09:00')).toBe('9:00 am'); expect(hmLabel('12:00')).toBe('12:00 pm'); expect(hmLabel('00:30')).toBe('12:30 am');
    expect(hmLabel('13:05')).toBe('1:05 pm'); expect(hmLabel('20:30')).toBe('8:30 pm'); expect(hmLabel('21:00')).toBe('9:00 pm'); expect(hmLabel('11:59')).toBe('11:59 am');
  });
});

describe('timeOptions', () => {
  it('runs from 9 am to 9 pm every half hour, in order', () => {
    const o = timeOptions('10:00');
    expect(o[0]).toBe('09:00'); expect(o.at(-1)).toBe('21:00'); expect(o).toHaveLength(25); expect(o).toContain('13:30');
  });
  it('keeps a stored time that is not on the list, in its place, and ignores nonsense', () => {
    const o = timeOptions('09:15');
    expect(o).toHaveLength(26); expect(o.indexOf('09:15')).toBe(1);
    expect(timeOptions('x')).toHaveLength(25);
  });
});

describe('the form', () => {
  it('round-trips the rules', () => { expect(fromForm(toForm(R({ start: '10:30', delay: 0, max: 5, span: 168 })))).toEqual(R({ start: '10:30', delay: 0, max: 5, span: 168 })); });
  it('turns an empty or lettered box into a problem in words, not a zero', () => {
    const f = toForm(R());
    expect(problem(f)).toBeNull();
    expect(problem({ ...f, delay: '' })?.message).toBe('The first call can wait 0 to 30 minutes');
    expect(problem({ ...f, max: 'abc' })?.message).toBe('Retries must be between 1 and 5');
    expect(problem({ ...f, span: ' ' })?.message).toBe('Spread the retries over 1 to 168 hours');
    expect(problem({ ...f, delay: '1.5' })?.field).toBe('firstCallDelayMinutes');
    expect(problem({ ...f, start: '10:00', end: '10:30' })?.message).toBe('The calling hours must be at least one hour long');
  });
  it('knows when two sets of rules are the same', () => {
    expect(sameRules(R(), R())).toBe(true);
    for (const o of [{ start: '09:30' }, { end: '19:00' }, { delay: 3 }, { max: 4 }, { span: 47 }]) expect(sameRules(R(), R(o)), JSON.stringify(o)).toBe(false);
  });
});

describe('describeChanges', () => {
  it('lists only what differs', () => {
    expect(describeChanges(R(), R())).toEqual([]);
    expect(describeChanges(R(), R({ start: '10:00', end: '19:00', delay: 1, max: 4, span: 72 }))).toEqual([
      'Calling hours: 9:00 am to 8:00 pm, now 10:00 am to 7:00 pm', 'First call: after 2 minutes, now after 1 minute', 'Retries: 3, now 4', 'Retries spread over: 48 hours, now 72 hours']);
    expect(describeChanges(R(), R({ end: '21:00' }))).toEqual(['Calling hours: 9:00 am to 8:00 pm, now 9:00 am to 9:00 pm']);
    expect(describeChanges(R({ span: 2 }), R({ span: 1 }))).toEqual(['Retries spread over: 2 hours, now 1 hour']);
  });
});

describe('sentence', () => {
  it('says the defaults the way the brief does', () => {
    expect(sentence(R())).toBe('The AI calls a new lead 2 minutes after it arrives, and only between 9:00 am and 8:00 pm India time (outside those hours it waits for the next opening). '
      + 'If nobody picks up, it tries up to 3 more times over 48 hours, so 4 calls in all. After the last try, a WhatsApp message goes out anyway.');
  });
  it('uses singular words for one', () => {
    const s = sentence(R({ delay: 1, max: 1, span: 1 }));
    expect(s).toContain('1 minute after'); expect(s).toContain('1 more time over 1 hour, so 2 calls');
  });
});

describe('preview', () => {
  it('works the default example out: arrives 10:00 am, first call 10:02 am, retries 16 hours apart (the one that lands at 2:02 am waits for 9:00 am)', () => {
    expect(preview(R())).toEqual([
      { label: 'Lead arrives', when: 'Day 1, 10:00 am' }, { label: 'First call', when: 'Day 1, 10:02 am' },
      { label: 'Retry 1', when: 'Day 2, 9:00 am' }, { label: 'Retry 2', when: 'Day 2, 6:02 pm' }, { label: 'Retry 3', when: 'Day 3, 10:02 am' },
    ]);
  });
  it('moves the first call to the opening when the delay lands outside the hours', () => {
    expect(preview(R({ start: '11:00', end: '20:00' }))[1]).toEqual({ label: 'First call', when: 'Day 1, 11:00 am' });
    expect(preview(R({ start: '09:00', end: '10:01' }))[1]).toEqual({ label: 'First call', when: 'Day 2, 9:00 am' });
  });
  it('has one line per retry plus the arrival and the first call', () => {
    expect(preview(R({ max: 1 }))).toHaveLength(3); expect(preview(R({ max: 5 }))).toHaveLength(7);
  });
  it('counts the first call after a zero delay at the arrival time', () => { expect(preview(R({ delay: 0 }))[1]).toEqual({ label: 'First call', when: 'Day 1, 10:00 am' }); });
});
