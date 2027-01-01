import { describe, expect, it } from 'vitest';
import { fmtMinutes, presetRange, rangeError, share } from './report';

// 18:00 UTC is 23:30 on 21 December in India; 20:00 UTC is already 01:30 on 22 December there.
const lateEvening = Date.parse('2026-12-21T18:00:00Z');
const justAfterMidnightIst = Date.parse('2026-12-21T20:00:00Z');

describe('presetRange', () => {
  it('ends today in India time and counts today as one of the days', () => {
    expect(presetRange('7', lateEvening)).toEqual({ from: '2026-12-15', to: '2026-12-21' });
    expect(presetRange('30', lateEvening)).toEqual({ from: '2026-11-22', to: '2026-12-21' });
    expect(presetRange('90', lateEvening)).toEqual({ from: '2026-09-23', to: '2026-12-21' });
  });
  it('uses the India date, not the computer\'s, so 1:30 am in India is already the next day', () => {
    expect(presetRange('7', justAfterMidnightIst).to).toBe('2026-12-22');
  });
  it('starts "this month" on the 1st', () => {
    expect(presetRange('month', lateEvening)).toEqual({ from: '2026-12-01', to: '2026-12-21' });
    expect(presetRange('month', Date.parse('2027-03-01T00:30:00+05:30'))).toEqual({ from: '2027-03-01', to: '2027-03-01' });
  });
  it('crosses a year end', () => { expect(presetRange('7', Date.parse('2027-01-03T10:00:00+05:30'))).toEqual({ from: '2026-12-28', to: '2027-01-03' }); });
});

describe('rangeError', () => {
  it('accepts a good range, one day, and exactly 366 days', () => {
    expect(rangeError('2026-03-01', '2026-03-31')).toBeNull();
    expect(rangeError('2026-03-01', '2026-03-01')).toBeNull();
    expect(rangeError('2026-01-01', '2027-01-01')).toBeNull();
  });
  it('explains an empty date, an end before the start, and more than 366 days', () => {
    expect(rangeError('', '2026-03-01')).toMatch(/start date and an end date/);
    expect(rangeError('2026-03-31', '2026-03-01')).toMatch(/before the start/);
    expect(rangeError('2026-01-01', '2027-01-02')).toMatch(/at most 366/);
  });
});

describe('share', () => {
  it('rounds to a whole percent and never divides by zero', () => {
    expect(share(1, 3)).toBe('33%'); expect(share(2, 3)).toBe('67%'); expect(share(0, 0)).toBe('0%'); expect(share(5, 5)).toBe('100%');
  });
});

describe('fmtMinutes', () => {
  it('reads minutes as minutes, hours or days', () => {
    expect(fmtMinutes(2)).toBe('2 min'); expect(fmtMinutes(59.6)).toBe('1 h'); expect(fmtMinutes(200)).toBe('3 h 20 min'); expect(fmtMinutes(2880)).toBe('2 d');
    expect(fmtMinutes(11086.5)).toBe('7 d 17 h');
  });
});
