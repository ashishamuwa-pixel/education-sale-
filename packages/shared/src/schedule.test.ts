import { describe, expect, it } from 'vitest';
import { followUpPlan, isInsideWindow, nextWindowStart, retryTimes } from './schedule';

const W = { start: '09:00', end: '20:00' };
// India time written as UTC+5:30 so the tests read in IST.
const ist = (s: string) => new Date(s + '+05:30');

describe('calling window (09:00 to 20:00 IST)', () => {
  it.each([['2026-12-21T09:00:00', true], ['2026-12-21T13:30:00', true], ['2026-12-21T19:59:59', true], ['2026-12-21T20:00:00', false],
    ['2026-12-21T08:59:59', false], ['2026-12-21T23:30:00', false], ['2026-12-21T00:00:00', false]] as const)('%s inside=%s', (t, inside) =>
    expect(isInsideWindow(ist(t), W)).toBe(inside));

  it('keeps a time that is already inside the window', () => { const t = ist('2026-12-21T11:02:00'); expect(nextWindowStart(t, W)).toEqual(t); });
  it('waits for 09:00 the same day when it is early morning', () => expect(nextWindowStart(ist('2026-12-21T06:15:00'), W)).toEqual(ist('2026-12-21T09:00:00')));
  it('waits for 09:00 the next day when the window has closed', () => expect(nextWindowStart(ist('2026-12-21T20:00:00'), W)).toEqual(ist('2026-12-22T09:00:00')));
  it('crosses a month and year end', () => expect(nextWindowStart(ist('2026-12-31T22:00:00'), W)).toEqual(ist('2027-01-01T09:00:00')));
  it('reads the day in India, not UTC (23:00 IST is still the 21st, 17:30 UTC)', () => expect(nextWindowStart(new Date('2026-12-21T17:30:00Z'), W)).toEqual(ist('2026-12-22T09:00:00')));
  it('honours a business that narrowed its window', () => expect(isInsideWindow(ist('2026-12-21T18:30:00'), { start: '10:00', end: '18:00' })).toBe(false));
});

describe('follow-up plan', () => {
  it('normal speed: Day 1, 3, 7, 15, 21 are that many days after the start, in an open window; close is 3 days after Day 21', () => {
    const p = followUpPlan(ist('2026-12-21T11:00:00'), 'normal', W);
    expect(p.days.map((d) => d.day)).toEqual([1, 3, 7, 15, 21]);
    expect(p.days.map((d) => d.at.toISOString())).toEqual(['2026-12-22', '2026-12-24', '2026-12-28', '2027-01-05', '2027-01-11'].map((d) => ist(d + 'T11:00:00').toISOString()));
    expect(p.closeAt).toEqual(ist('2027-01-14T11:00:00'));
  });
  it('normal speed moves a message out of the night into the morning', () => {
    const p = followUpPlan(ist('2026-12-21T21:00:00'), 'normal', W);
    expect(p.days[0]!.at).toEqual(ist('2026-12-23T09:00:00'));
  });
  it('demo speed: the whole cycle, to the silence close, takes one minute and ignores the window', () => {
    const start = ist('2026-12-21T23:00:00');
    const p = followUpPlan(start, 'demo', W);
    expect(p.closeAt.getTime() - start.getTime()).toBe(60_000);
    expect(p.days[4]!.at.getTime() - start.getTime()).toBe(52_500);
    expect(p.days.every((d, i) => i === 0 || d.at > p.days[i - 1]!.at)).toBe(true);
  });
});

describe('call retries', () => {
  it('3 retries over 48 hours: every 16 hours, each moved into an open window', () => {
    const t = retryTimes(ist('2026-12-21T10:00:00'), 3, 48, 'normal', W);
    expect(t).toEqual([ist('2026-12-22T02:00:00'), ist('2026-12-22T18:00:00'), ist('2026-12-23T10:00:00')].map((x) => nextWindowStart(x, W)));
    expect(t[0]).toEqual(ist('2026-12-22T09:00:00'));
    expect(t.every((x) => isInsideWindow(x, W))).toBe(true);
  });
  it('demo speed retries every 8 seconds', () => {
    const t = retryTimes(ist('2026-12-21T23:00:00'), 3, 48, 'demo', W);
    expect(t.map((x) => x.getTime() - ist('2026-12-21T23:00:00').getTime())).toEqual([8000, 16000, 24000]);
  });
});
