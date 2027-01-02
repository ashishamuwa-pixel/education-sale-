import { describe, expect, it } from 'vitest';
import { cleanParts, countByStatus, filterMessages, snippet, type MessageFilter } from './messages';
import type { MessageItem } from './types';

const m = (o: Partial<MessageItem> = {}): MessageItem => ({ id: 'x', channel: 'whatsapp', stage: 'new_lead', name: 'Welcome', language: 'en', courseId: null, courseName: null, subject: null, parts: ['Hello'], status: 'draft',
  version: 1, isSample: false, createdByName: null, updatedBy: null, updatedByName: null, updatedAt: '2027-01-01T00:00:00Z', approvedByName: null, approvedAt: null, warnings: [], video: null, buttons: [], picture: null, carousel: null, ...o });
const all: MessageFilter = { channel: 'whatsapp', stage: 'all', language: 'all', courseId: 'all', status: 'all' };

describe('the library filters', () => {
  const list = [m({ id: '1' }), m({ id: '2', language: 'hi' }), m({ id: '3', channel: 'email', subject: 'S' }), m({ id: '4', stage: 'admitted', status: 'approved', courseId: 'c1' }), m({ id: '5', status: 'retired' })];
  it('shows one channel at a time', () => { expect(filterMessages(list, all).map((x) => x.id)).toEqual(['1', '2', '4', '5']); expect(filterMessages(list, { ...all, channel: 'email' }).map((x) => x.id)).toEqual(['3']); });
  it('narrows by stage, language, status and course', () => {
    expect(filterMessages(list, { ...all, stage: 'admitted' }).map((x) => x.id)).toEqual(['4']); expect(filterMessages(list, { ...all, language: 'hi' }).map((x) => x.id)).toEqual(['2']);
    expect(filterMessages(list, { ...all, status: 'retired' }).map((x) => x.id)).toEqual(['5']);
    expect(filterMessages(list, { ...all, courseId: 'c1' }).map((x) => x.id)).toEqual(['4']); expect(filterMessages(list, { ...all, courseId: 'none' }).map((x) => x.id)).toEqual(['1', '2', '5']);
  });
  it('counts messages by status', () => { expect(countByStatus(list)).toEqual({ draft: 3, in_review: 0, approved: 1, retired: 1 }); });
});

describe('small helpers', () => {
  it('drops blank trailing parts but keeps at least one', () => { expect(cleanParts([' a ', '', ' '])).toEqual(['a']); expect(cleanParts(['', ''])).toEqual(['']); expect(cleanParts(['a', '', 'c'])).toEqual(['a', '', 'c']); });
  it('shortens a long message for a card', () => { expect(snippet(m({ parts: ['a'.repeat(200)] }), 20)).toBe('a'.repeat(19) + '…'); expect(snippet(m({ parts: ['one', 'two  three'] }))).toBe('one two three'); });
});
