import { describe, expect, it } from 'vitest';
import { linePoints, niceMax, smoothPath, ticks, weekLabel } from './chart';

describe('the Home chart helpers', () => {
  it('rounds the top of the axis up to a friendly number', () => {
    expect([0, 3, 4, 5, 9, 11, 23, 47, 72, 101, 480].map(niceMax)).toEqual([4, 4, 4, 5, 10, 20, 25, 50, 100, 200, 500]);
  });
  it('makes evenly spaced grid values', () => { expect(ticks(100)).toEqual([0, 25, 50, 75, 100]); expect(ticks(4)).toEqual([0, 1, 2, 3, 4]); });
  it('labels a week by its Monday, whatever the viewer time zone', () => {
    expect(weekLabel('2026-12-28')).toBe('28 Dec'); expect(weekLabel('2026-01-05')).toBe('5 Jan'); expect(weekLabel('nonsense')).toBe('nonsense');
  });
  it('puts zero at the bottom and the top value at the top', () => {
    expect(linePoints([0, 10, 5], 200, 100, 10)).toEqual([[0, 100], [100, 0], [200, 50]]);
    expect(linePoints([3], 200, 100, 10)).toEqual([[0, 70]]);
    expect(linePoints([-5], 200, 100, 10)).toEqual([[0, 100]]);
  });
  it('draws a path through every point', () => {
    expect(smoothPath([])).toBe(''); expect(smoothPath([[0, 5]])).toBe('M0,5');
    expect(smoothPath([[0, 100], [100, 0]])).toBe('M0,100 C50,100 50,0 100,0');
  });
});

import { tickCount } from './chart';
describe('tickCount', () => {
  it('picks a number of gaps that makes every grid line a whole number', () => {
    for (const top of [4, 5, 10, 20, 25, 50, 100, 250, 1000]) {
      const n = tickCount(top);
      expect(Number.isInteger(top / n), String(top)).toBe(true);
      expect(n).toBeGreaterThanOrEqual(4 - 1);
    }
    expect(tickCount(4)).toBe(4);
    expect(tickCount(5)).toBe(5);
    expect(tickCount(10)).toBe(5);
  });
});
