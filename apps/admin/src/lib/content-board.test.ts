import { describe, expect, it } from 'vitest';
import { boardCounts, buildBoard, dayLabel, emptySteps, inFilter, messageFor, offeredFilters } from './content-board';
import type { MessageItem, PlanStep } from './types';

const msg = (o: Partial<MessageItem> = {}): MessageItem => ({ id: 'm1', channel: 'whatsapp', stage: 'new_lead', name: 'Welcome', language: 'en', courseId: null, courseName: null, subject: null, parts: ['Hi {first_name}'], status: 'draft',
  version: 1, isSample: false, createdByName: null, updatedBy: null, updatedByName: null, updatedAt: '2027-01-01T00:00:00Z', approvedByName: null, approvedAt: null, warnings: [], video: null, buttons: [], picture: null, carousel: null, ...o });
const plan: PlanStep[] = [
  { stage: 'new_lead', day: 0, channel: 'whatsapp', label: 'Welcome' }, { stage: 'new_lead', day: 3, channel: 'whatsapp', label: 'Follow-up' }, { stage: 'new_lead', day: 1, channel: 'email', label: 'Hello email' },
  { stage: 'interested', day: 1, channel: 'whatsapp', label: 'Next steps' },
];
const opts = { plan, channel: 'whatsapp' as const, language: 'en' as const, courseId: 'all' as const };

describe('dayLabel', () => { it('says "Right away" for day 0 and "Day N" otherwise', () => { expect(dayLabel(0)).toBe('Right away'); expect(dayLabel(7)).toBe('Day 7'); }); });

describe('messageFor', () => {
  const s = { stage: 'new_lead' as const, channel: 'whatsapp' as const, label: 'welcome' };
  it('matches by channel, stage, name (any capitals) and language', () => {
    expect(messageFor([msg()], s, 'en', 'all')?.id).toBe('m1');
    expect(messageFor([msg({ language: 'hi' })], s, 'en', 'all')).toBeNull(); expect(messageFor([msg({ channel: 'email' })], s, 'en', 'all')).toBeNull(); expect(messageFor([msg({ stage: 'admitted' })], s, 'en', 'all')).toBeNull();
  });
  it('prefers a message for the chosen course, else the one for every course, and the furthest on in review', () => {
    const every = msg({ id: 'every' }), c1 = msg({ id: 'c1', courseId: 'course-1' });
    expect(messageFor([every, c1], s, 'en', 'course-1')?.id).toBe('c1'); expect(messageFor([every, c1], s, 'en', 'all')?.id).toBe('every');
    expect(messageFor([c1], s, 'en', 'course-2')).toBeNull();
    expect(messageFor([msg({ id: 'd', status: 'draft' }), msg({ id: 'a', status: 'approved' }), msg({ id: 'r', status: 'retired' })], s, 'en', 'all')?.id).toBe('a');
  });
});

describe('buildBoard', () => {
  it('makes one card for each step of the channel, by stage and in day order, with empty cards for steps nobody wrote', () => {
    const b = buildBoard({ ...opts, items: [msg()] });
    expect(b.map((x) => x.id)).toEqual(['new_lead', 'interested']);
    expect(b[0]!.cards.map((c) => [c.label, c.day, c.state])).toEqual([['Welcome', 0, 'draft'], ['Follow-up', 3, 'empty']]);
    expect(b[1]!.cards.map((c) => c.state)).toEqual(['empty']);
  });
  it('keeps the channels apart', () => {
    const e = buildBoard({ ...opts, channel: 'email', items: [msg({ channel: 'email', name: 'Hello email' })] });
    expect(e.flatMap((x) => x.cards).map((c) => c.label)).toEqual(['Hello email']);
  });
  it('puts messages that match no step in a last section, so none is lost', () => {
    const b = buildBoard({ ...opts, items: [msg(), msg({ id: 'x', name: 'Old idea', status: 'approved' })] });
    const last = b[b.length - 1]!; expect(last.id).toBe('other'); expect(last.cards.map((c) => [c.label, c.day, c.state])).toEqual([['Old idea', null, 'approved']]);
  });
  it('shows only the language chosen', () => {
    const b = buildBoard({ ...opts, items: [msg({ language: 'hi' })] });
    expect(b.flatMap((x) => x.cards).every((c) => c.state === 'empty')).toBe(true);
  });
  it('gives two days with the same name the same message', () => {
    const b = buildBoard({ ...opts, plan: [...plan, { stage: 'new_lead', day: 7, channel: 'whatsapp', label: 'Welcome' }], items: [msg({ status: 'approved' })] });
    expect(b[0]!.cards.filter((c) => c.label === 'Welcome').map((c) => c.state)).toEqual(['approved', 'approved']);
  });
});

describe('counts and filters', () => {
  const b = buildBoard({ ...opts, items: [msg({ status: 'approved' }), msg({ id: 'n', stage: 'interested', name: 'Next steps', status: 'in_review' })] });
  it('counts every card, the approved ones and each state', () => {
    const c = boardCounts(b); expect(c.total).toBe(3); expect(c.approved).toBe(1); expect(c.by).toMatchObject({ all: 3, approved: 1, in_review: 1, empty: 1, draft: 0 });
  });
  it('offers All and Approved always and the rest only when some card is in that state', () => {
    const c = boardCounts(b);
    expect(offeredFilters(c.by, 'all').map((f) => f.key)).toEqual(['all', 'approved', 'in_review', 'empty']);
    expect(offeredFilters(c.by, 'draft').map((f) => f.key)).toContain('draft');
  });
  it('filters cards by state', () => { const cards = b.flatMap((x) => x.cards); expect(cards.filter((c) => inFilter(c, 'approved')).length).toBe(1); expect(cards.filter((c) => inFilter(c, 'all')).length).toBe(3); });
  it('lists the steps with no message once for each stage and name', () => {
    expect(emptySteps(buildBoard({ ...opts, items: [] }))).toEqual([{ stage: 'new_lead', label: 'Welcome' }, { stage: 'new_lead', label: 'Follow-up' }, { stage: 'interested', label: 'Next steps' }]);
  });
});
