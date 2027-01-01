import { describe, expect, it } from 'vitest';
import { activeChips, addView, cleanFilters, isView, MAX_VIEWS, parseViews, removeView } from './views';

const KEYS = ['stage', 'temperature', 'source', 'courseId', 'owner'] as const;

describe('cleanFilters', () => {
  it('keeps only known filters that have a value, and never the search text', () => {
    expect(cleanFilters({ stage: 'qualified', temperature: '', q: 'aarav', page: '3', owner: 'me' }, KEYS)).toEqual({ stage: 'qualified', owner: 'me' });
  });
  it('drops values that are absurdly long', () => { expect(cleanFilters({ stage: 'x'.repeat(200) }, KEYS)).toEqual({}); });
});

describe('parseViews', () => {
  it('reads what was stored', () => {
    expect(parseViews(JSON.stringify([{ name: 'Hot', filters: { temperature: 'hot' } }]), KEYS)).toEqual([{ name: 'Hot', filters: { temperature: 'hot' } }]);
  });
  it('survives nothing, rubbish and the wrong shape', () => {
    expect(parseViews(null, KEYS)).toEqual([]);
    expect(parseViews('not json', KEYS)).toEqual([]);
    expect(parseViews('{"a":1}', KEYS)).toEqual([]);
    expect(parseViews(JSON.stringify([1, null, { name: 5 }, { name: 'x' }, { name: 'Empty', filters: {} }]), KEYS)).toEqual([]);
  });
  it('drops unknown filters (such as a saved search) and repeated names', () => {
    const raw = JSON.stringify([{ name: 'A', filters: { stage: 'lost', q: 'secret' } }, { name: 'a', filters: { stage: 'nurture' } }]);
    expect(parseViews(raw, KEYS)).toEqual([{ name: 'A', filters: { stage: 'lost' } }]);
  });
  it('keeps at most the limit', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ name: `v${i}`, filters: { stage: 'lost' } }));
    expect(parseViews(JSON.stringify(many), KEYS)).toHaveLength(MAX_VIEWS);
  });
});

describe('addView / removeView', () => {
  it('adds a view with its name trimmed, and replaces one with the same name', () => {
    const a = addView([], '  Hot leads ', { temperature: 'hot', q: 'x' }, KEYS);
    expect(a.views).toEqual([{ name: 'Hot leads', filters: { temperature: 'hot' } }]);
    const b = addView(a.views, 'hot LEADS', { temperature: 'warm' }, KEYS);
    expect(b.views).toEqual([{ name: 'hot LEADS', filters: { temperature: 'warm' } }]);
  });
  it('says what is wrong instead of saving an empty or nameless view', () => {
    expect(addView([], '', { stage: 'lost' }, KEYS).error).toMatch(/name/i);
    expect(addView([], 'Nothing', { q: 'only search' }, KEYS).error).toMatch(/filter/i);
    expect(addView([], 'x'.repeat(41), { stage: 'lost' }, KEYS).error).toMatch(/name/i);
  });
  it('stops at the limit, but still lets a name be updated', () => {
    let v: ReturnType<typeof addView>['views'] = [];
    for (let i = 0; i < MAX_VIEWS; i++) v = addView(v, `v${i}`, { stage: 'lost' }, KEYS).views;
    expect(addView(v, 'extra', { stage: 'lost' }, KEYS).error).toMatch(/remove one/i);
    expect(addView(v, 'v0', { stage: 'nurture' }, KEYS).error).toBeUndefined();
  });
  it('removes by name', () => { expect(removeView([{ name: 'A', filters: { stage: 'lost' } }, { name: 'B', filters: { stage: 'lost' } }], 'A').map((v) => v.name)).toEqual(['B']); });
});

describe('isView', () => {
  it('matches when the filters on screen are exactly the view, whatever the search box holds', () => {
    const v = { name: 'A', filters: { stage: 'lost', owner: 'me' } };
    expect(isView(v, { stage: 'lost', owner: 'me', q: 'abc', page: '2' }, KEYS)).toBe(true);
    expect(isView(v, { stage: 'lost' }, KEYS)).toBe(false);
    expect(isView(v, { stage: 'lost', owner: 'me', source: 'website' }, KEYS)).toBe(false);
  });
});

describe('activeChips', () => {
  const ctx = { courses: [{ id: 'c1', name: 'CA Foundation' }], people: [{ id: 'p1', name: 'Priya' }], meId: 'me1' };
  it('gives one chip per active filter, in plain words and a fixed order', () => {
    const chips = activeChips({ owner: 'p1', courseId: 'c1', stage: 'qualified', temperature: 'hot', source: 'meta_lead_ads', q: 'aarav', page: '2' }, ctx);
    expect(chips.map((c) => c.key)).toEqual(['q', 'stage', 'temperature', 'courseId', 'source', 'owner']);
    expect(chips.find((c) => c.key === 'stage')!.label).toBe('Stage: Qualified');
    expect(chips.find((c) => c.key === 'temperature')!.label).toBe('Temperature: Hot');
    expect(chips.find((c) => c.key === 'courseId')!.label).toBe('Course: CA Foundation');
    expect(chips.find((c) => c.key === 'owner')!.label).toBe('Owner: Priya');
    expect(chips.find((c) => c.key === 'q')!.label).toBe('Search: “aarav”');
  });
  it('says Mine and Unassigned, and has no chips when nothing is on', () => {
    expect(activeChips({ owner: 'me' }, ctx)[0]!.label).toBe('Owner: Mine');
    expect(activeChips({ owner: 'me1' }, ctx)[0]!.label).toBe('Owner: Mine');
    expect(activeChips({ owner: 'unassigned' }, ctx)[0]!.label).toBe('Owner: Unassigned');
    expect(activeChips({ stage: '', q: '' }, ctx)).toEqual([]);
  });
  it('does not fall over before the course and people lists have loaded', () => {
    expect(activeChips({ courseId: 'c1', owner: 'p1' })[0]!.label).toBe('Course: selected course');
  });
  it('shortens a long search', () => { expect(activeChips({ q: 'a'.repeat(40) })[0]!.label.length).toBeLessThan(40); });
});
