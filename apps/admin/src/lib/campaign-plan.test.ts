import { describe, expect, it } from 'vitest';
import { contentHref, doneNote, filterRows, filtersOn, groupByStage, needsAttention, NO_FILTERS, rowPercent, rowTotal, stepTitle } from './campaign-plan';
import type { CampaignRow } from './types';

const row = (o: Partial<CampaignRow> = {}): CampaignRow => ({ stage: 'new_lead', day: 0, channel: 'whatsapp', label: 'Welcome', onTimeline: true, leads: 0, waiting: 0, held: 0, done: 0, skipped: 0, cancelled: 0, doneSimulated: 0, doneReal: 0, nextDueAt: null, reasons: [], ...o });

describe('rows', () => {
  it('counts every planned step and the percent that is settled (done, skipped or cancelled)', () => {
    const r = row({ waiting: 2, held: 1, done: 3, skipped: 1, cancelled: 1 });
    expect(rowTotal(r)).toBe(8); expect(rowPercent(r)).toBe(63); expect(rowPercent(row())).toBe(0);
  });
  it('wants a look when a step is held or skipped, or its step left the Timeline', () => {
    expect(needsAttention(row({ done: 2 }))).toBe(false); expect(needsAttention(row({ held: 1 }))).toBe(true); expect(needsAttention(row({ skipped: 1 }))).toBe(true);
    expect(needsAttention(row({ onTimeline: false, done: 1 }))).toBe(true); expect(needsAttention(row({ onTimeline: false }))).toBe(false);
  });
  it('titles a step by its day, channel and name', () => {
    expect(stepTitle(row())).toBe('Right away · WhatsApp · Welcome'); expect(stepTitle(row({ day: 3, channel: 'ai_call', label: 'Call back' }))).toBe('Day 3 · AI call · Call back');
  });
  it('links to the Content plan only for a channel that has messages', () => {
    expect(contentHref(row())).toBe('/content/whatsapp'); expect(contentHref(row({ channel: 'email' }))).toBe('/content/email'); expect(contentHref(row({ channel: 'rcs' }))).toBe('/content/rcs'); expect(stepTitle(row({ channel: 'rcs', day: 2, label: 'Hi' }))).toContain('RCS'); expect(contentHref(row({ channel: 'ai_call' }))).toBeNull();
  });
});

describe('filters', () => {
  const rows = [row(), row({ day: 3, label: 'Follow-up', waiting: 4 }), row({ channel: 'email', label: 'Email', skipped: 2, leads: 2 }), row({ stage: 'interested', label: 'Course details', held: 1, leads: 1 })];
  it('keeps everything when nothing is chosen', () => { expect(filterRows(rows, NO_FILTERS)).toHaveLength(4); expect(filtersOn(NO_FILTERS)).toBe(false); });
  it('filters by stage, channel and by what is in the row', () => {
    expect(filterRows(rows, { ...NO_FILTERS, stage: 'interested' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTERS, channel: 'email' })).toHaveLength(1);
    expect(filterRows(rows, { ...NO_FILTERS, state: 'waiting' }).map((r) => r.label)).toEqual(['Follow-up']);
    expect(filterRows(rows, { ...NO_FILTERS, state: 'attention' }).map((r) => r.label)).toEqual(['Email', 'Course details']);
    expect(filterRows(rows, { ...NO_FILTERS, state: 'empty' }).map((r) => r.label)).toEqual(['Welcome']);
  });
  it('searches the step name in any capitals and ignores spaces around it', () => {
    expect(filterRows(rows, { ...NO_FILTERS, q: '  FOLLOW ' }).map((r) => r.label)).toEqual(['Follow-up']); expect(filtersOn({ ...NO_FILTERS, q: 'x' })).toBe(true); expect(filtersOn({ ...NO_FILTERS, q: '  ' })).toBe(false);
  });
});

describe('groups and notes', () => {
  it('groups by stage in Timeline order with each stage in day order, and leaves out empty stages', () => {
    const g = groupByStage([row({ stage: 'interested', day: 1 }), row({ day: 7, label: 'b' }), row({ day: 1, label: 'a' })]);
    expect(g.map((x) => x.stage)).toEqual(['new_lead', 'interested']); expect(g[0]!.rows.map((r) => r.day)).toEqual([1, 7]);
  });
  it('says plainly what "done" means', () => {
    expect(doneNote({ done: 0, doneReal: 0, doneSimulated: 0 })).toBe('Nothing has run yet.');
    expect(doneNote({ done: 5, doneReal: 0, doneSimulated: 5 })).toMatch(/simulated: nothing was really sent or called/);
    expect(doneNote({ done: 5, doneReal: 2, doneSimulated: 3 })).toMatch(/2 of the 5 .* your own test contacts/);
  });
});
