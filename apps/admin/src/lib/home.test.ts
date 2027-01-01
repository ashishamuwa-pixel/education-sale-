import { describe, expect, it } from 'vitest';
import { barPercent, greeting, NOTIFICATION_LABEL, sessionState, todayLong } from './home';

// India is UTC+5:30. 18:29 UTC on 21 December is 23:59 in India; 18:30 UTC is already 00:00 on the 22nd there.
const at = (iso: string) => Date.parse(iso);

describe('greeting', () => {
  it('goes by the India hour, not the computer\'s', () => {
    expect(greeting(at('2026-12-21T00:29:00Z'), 'Priya Shah')).toBe('Good morning, Priya');      // 05:59 in India
    expect(greeting(at('2026-12-21T06:29:00Z'), 'Priya Shah')).toBe('Good morning, Priya');      // 11:59
    expect(greeting(at('2026-12-21T06:30:00Z'), 'Priya Shah')).toBe('Good afternoon, Priya');    // 12:00
    expect(greeting(at('2026-12-21T11:29:00Z'), 'Priya Shah')).toBe('Good afternoon, Priya');    // 16:59
    expect(greeting(at('2026-12-21T11:30:00Z'), 'Priya Shah')).toBe('Good evening, Priya');      // 17:00
    expect(greeting(at('2026-12-21T18:29:00Z'), 'Priya Shah')).toBe('Good evening, Priya');      // 23:59
    expect(greeting(at('2026-12-21T18:30:00Z'), 'Priya Shah')).toBe('Good morning, Priya');      // 00:00 next day
  });
  it('uses the first name only, and copes with a missing name', () => {
    expect(greeting(at('2026-12-21T06:30:00Z'), '  Sample   counsellor 1 ')).toBe('Good afternoon, Sample');
    expect(greeting(at('2026-12-21T06:30:00Z'), '')).toBe('Good afternoon');
  });
});

describe('todayLong', () => {
  it('is the India date', () => {
    expect(todayLong(at('2026-12-21T18:29:00Z'))).toBe('Monday, 21 December');
    expect(todayLong(at('2026-12-21T18:30:00Z'))).toBe('Tuesday, 22 December');
  });
});

describe('barPercent', () => {
  it('scales to the largest, never hides a non-zero count, and shows nothing for zero', () => {
    expect(barPercent(10, 10)).toBe(100);
    expect(barPercent(5, 10)).toBe(50);
    expect(barPercent(1, 1000)).toBe(3);
    expect(barPercent(0, 10)).toBe(0);
    expect(barPercent(3, 0)).toBe(0);
  });
});

describe('sessionState', () => {
  it('names the state in plain words', () => {
    expect(sessionState({ status: 'scheduled', needsOutcome: true })).toEqual({ label: 'Needs an outcome', tone: 'warn' });
    expect(sessionState({ status: 'scheduled', needsOutcome: false })).toEqual({ label: 'Upcoming', tone: 'plain' });
    expect(sessionState({ status: 'completed', needsOutcome: false })).toEqual({ label: 'Completed', tone: 'good' });
    expect(sessionState({ status: 'no_show', needsOutcome: false })).toEqual({ label: 'No-show', tone: 'plain' });
  });
});

describe('NOTIFICATION_LABEL', () => {
  it('has a plain label for every kind the database can write', () => {
    expect(Object.keys(NOTIFICATION_LABEL).sort()).toEqual(['counselling_booked', 'handoff_failed', 'hot_lead', 'lead_assigned', 'lead_merged', 'lead_replied', 'message_failed', 'slot_change_requested']);
  });
});

import { percentText, stageShares, weeklySummary } from './home';
describe('percentText', () => {
  it('shows whole percents, and never rounds a real share down to zero', () => {
    expect(percentText(1, 3)).toBe('33%');
    expect(percentText(1, 1000)).toBe('<1%');
    expect(percentText(5, 5)).toBe('100%');
  });
  it('is 0% for nothing, or when there is nothing to divide by', () => {
    expect(percentText(0, 10)).toBe('0%');
    expect(percentText(3, 0)).toBe('0%');
    expect(percentText(-2, 10)).toBe('0%');
  });
});
describe('stageShares', () => {
  it('gives each stage a width of its share, at least 2 when it has leads', () => {
    const r = stageShares([{ stage: 'a', count: 99 }, { stage: 'b', count: 1 }, { stage: 'c', count: 0 }]);
    expect(r.map((x) => x.width)).toEqual([99, 2, 0]);
  });
  it('gives every stage zero width when there are no leads', () => {
    expect(stageShares([{ stage: 'a', count: 0 }, { stage: 'b', count: 0 }]).every((x) => x.width === 0)).toBe(true);
    expect(stageShares([])).toEqual([]);
  });
});
describe('weeklySummary', () => {
  it('adds up the weeks and compares the newest week with the one before', () => {
    const s = weeklySummary([{ leads: 4, reached: 1 }, { leads: 6, reached: 2 }, { leads: 10, reached: 3 }]);
    expect(s).toMatchObject({ total: 20, reached: 6, reachedText: '30%', thisWeek: 10, lastWeek: 6, change: 4 });
  });
  it('reports a fall as a negative change, and no comparison with fewer than two weeks', () => {
    expect(weeklySummary([{ leads: 5, reached: 0 }, { leads: 2, reached: 0 }]).change).toBe(-3);
    expect(weeklySummary([{ leads: 5, reached: 0 }])).toMatchObject({ thisWeek: 5, lastWeek: null, change: null });
    expect(weeklySummary([])).toMatchObject({ total: 0, thisWeek: null, change: null, reachedText: '0%' });
  });
});
