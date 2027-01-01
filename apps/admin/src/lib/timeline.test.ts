import { describe, expect, it } from 'vitest';
import { dayKey, dayLabel, groupByDay, timelineTone } from './timeline';

// India is UTC+5:30: 18:29 UTC is 23:59 in India, and 18:30 UTC is already the next day there.
const now = Date.parse('2027-01-01T10:00:00Z');
const item = (id: string, at: string) => ({ id, kind: 'note', actorName: 'A', title: id, body: null, at });

describe('dayKey', () => {
  it('uses the India day, not the UTC day', () => {
    expect(dayKey('2026-12-31T18:29:00Z')).toBe('2026-12-31');
    expect(dayKey('2026-12-31T18:30:00Z')).toBe('2027-01-01');
  });
});
describe('dayLabel', () => {
  it('says Today and Yesterday, then the weekday and date', () => {
    expect(dayLabel('2027-01-01', now)).toBe('Today');
    expect(dayLabel('2026-12-31', now)).toBe('Yesterday');
    expect(dayLabel('2026-12-28', now)).toMatch(/Mon.*28 Dec/);
  });
  it('adds the year only for another year', () => {
    expect(dayLabel('2026-12-28', now)).toContain('2026');
    expect(dayLabel('2027-01-01', Date.parse('2027-01-05T10:00:00Z'))).not.toContain('2027');
  });
});
describe('groupByDay', () => {
  it('groups events of the same India day and keeps the given (newest first) order', () => {
    // 2026-12-31 20:00 UTC is 01:30 on 1 January in India, so it belongs to Today, not Yesterday.
    const g = groupByDay([item('a', '2027-01-01T09:00:00Z'), item('b', '2027-01-01T04:00:00Z'), item('d', '2026-12-31T20:00:00Z'), item('c', '2026-12-31T16:00:00Z')], now);
    expect(g.map((x) => [x.label, x.items.map((i) => i.id)])).toEqual([['Today', ['a', 'b', 'd']], ['Yesterday', ['c']]]);
  });
  it('is empty for nothing', () => { expect(groupByDay([], now)).toEqual([]); });
});
describe('timelineTone', () => {
  it('gives calls, messages, sessions and hand-overs their own tones, and the rest plain', () => {
    expect(timelineTone('ai_call')).toBe('violet'); expect(timelineTone('whatsapp')).toBe('good'); expect(timelineTone('counselling')).toBe('cool');
    expect(timelineTone('takeover')).toBe('warm'); expect(timelineTone('whatever')).toBe('plain');
  });
});
