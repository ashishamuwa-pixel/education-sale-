import { describe, expect, it } from 'vitest';
import { ago, dayHeading, fmtDay, fmtDateTime, fmtDuration, initials, isoToIst, istDay, istToIso } from './format';

describe('formatting', () => {
  const now = Date.parse('2026-12-21T12:00:00Z');
  it('says how long ago in plain words', () => {
    expect(ago('2026-12-21T11:59:50Z', now)).toBe('just now');
    expect(ago('2026-12-21T11:55:00Z', now)).toBe('5 min ago');
    expect(ago('2026-12-21T09:00:00Z', now)).toBe('3 h ago');
    expect(ago('2026-12-20T09:00:00Z', now)).toBe('yesterday');
    expect(ago('2026-12-18T09:00:00Z', now)).toBe('3 days ago');
    expect(ago('2026-11-03T09:00:00Z', now)).toBe('3 Nov');
  });
  it('shows times in India time', () => {
    expect(fmtDateTime('2026-12-21T05:30:00Z')).toBe('21 Dec, 11:00 am');
    expect(fmtDateTime('2026-12-21T14:45:00Z')).toBe('21 Dec, 8:15 pm');
  });
  it('formats durations and initials', () => {
    expect(fmtDuration(45)).toBe('45s'); expect(fmtDuration(125)).toBe('2m 05s'); expect(fmtDuration(null)).toBe('');
    expect(initials('Aarav Shah')).toBe('AS'); expect(initials('  ')).toBe('?');
  });

  it('names days in India time, even when the moment is a different date elsewhere', () => {
    const now = Date.parse('2026-12-21T20:00:00Z');   // 22 Dec, 1:30 am in India
    expect(istDay(now)).toBe('2026-12-22');
    expect(dayHeading('2026-12-22T05:00:00Z', now)).toBe('Today');
    expect(dayHeading('2026-12-23T05:00:00Z', now)).toBe('Tomorrow');
    expect(dayHeading('2026-12-21T05:00:00Z', now)).toBe('Yesterday');
    expect(dayHeading('2026-12-25T05:00:00Z', now)).toBe('Fri 25 Dec');
    expect(dayHeading('2027-01-05T05:00:00Z', now)).toBe('Tue 5 Jan 2027');
  });
  it('turns a typed India date and time into a moment and back', () => {
    expect(istToIso('2026-12-24', '10:30')).toBe('2026-12-24T05:00:00.000Z');
    expect(istToIso('2026-12-24', '00:15')).toBe('2026-12-23T18:45:00.000Z');
    expect(istToIso('', '10:30')).toBeNull(); expect(istToIso('2026-12-24', '')).toBeNull(); expect(istToIso('2026-13-45', '10:30')).toBeNull();
    expect(isoToIst('2026-12-23T18:45:00.000Z')).toEqual({ date: '2026-12-24', time: '00:15' });
  });

  it('shows a stored calendar date as the same day, whatever the time zone', () => {
    expect(fmtDay('2026-06-01')).toBe('1 Jun 2026'); expect(fmtDay('2027-12-31')).toBe('31 Dec 2027'); expect(fmtDay('2026-01-01')).toBe('1 Jan 2026');
  });
});
