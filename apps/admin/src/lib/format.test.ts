import { describe, expect, it } from 'vitest';
import { ago, fmtDateTime, fmtDuration, initials } from './format';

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
});
