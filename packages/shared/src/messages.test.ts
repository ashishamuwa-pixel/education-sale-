import { describe, expect, it } from 'vitest';
import { checkButtons, checkMessage, checkMove, messageWarnings, movesFrom, renderMessage, type MessageDraft } from './messages';

const wa = (o: Partial<MessageDraft> = {}): MessageDraft => ({ channel: 'whatsapp', stage: 'new_lead', name: 'Follow-up', language: 'en', courseId: null, subject: null, parts: ['Hello {first_name}', 'About {course}'], ...o });
const em = (o: Partial<MessageDraft> = {}): MessageDraft => ({ channel: 'email', stage: 'interested', name: 'Email', language: 'hi', courseId: 'c1', subject: 'Hello {first_name}', parts: ['Line one\nLine two'], ...o });

describe('checking a message', () => {
  it('accepts a WhatsApp message of one to three parts and an email with a subject and a body', () => {
    expect(checkMessage(wa())).toBeNull(); expect(checkMessage(wa({ parts: ['one'] }))).toBeNull(); expect(checkMessage(wa({ parts: ['a', 'b', 'c'] }))).toBeNull(); expect(checkMessage(em())).toBeNull();
  });
  it('says which field is wrong', () => {
    expect(checkMessage(null)?.field).toBe('message');
    expect(checkMessage(wa({ channel: 'sms' as never }))?.field).toBe('channel'); expect(checkMessage(wa({ stage: 'lost' as never }))?.field).toBe('stage');
    for (const name of ['', '  ', 'x'.repeat(41), 'a\nb']) expect(checkMessage(wa({ name }))?.field).toBe('name');
    expect(checkMessage(wa({ language: 'fr' as never }))?.field).toBe('language');
    expect(checkMessage(wa({ parts: [] }))?.field).toBe('parts'); expect(checkMessage(wa({ parts: ['a', 'b', 'c', 'd'] }))?.field).toBe('parts');
    expect(checkMessage(wa({ parts: [5 as never] }))?.field).toBe('parts');
  });
  it('keeps WhatsApp parts to one short line each', () => {
    expect(checkMessage(wa({ parts: ['x'.repeat(501)] }))?.field).toBe('parts.0'); expect(checkMessage(wa({ parts: ['x'.repeat(500)] }))).toBeNull();
    expect(checkMessage(wa({ parts: ['ok', 'two\nlines'] }))).toMatchObject({ field: 'parts.1' }); expect(checkMessage(wa({ parts: ['ok', '   '] }))).toMatchObject({ field: 'parts.1' });
    expect(checkMessage(wa({ subject: 'Hi' }))?.field).toBe('subject');
  });
  it('lets an email body have line breaks and needs a subject', () => {
    expect(checkMessage(em({ subject: '' }))?.field).toBe('subject'); expect(checkMessage(em({ subject: 'a\nb' }))?.field).toBe('subject'); expect(checkMessage(em({ subject: 'x'.repeat(121) }))?.field).toBe('subject');
    expect(checkMessage(em({ parts: ['a', 'b'] }))?.field).toBe('parts'); expect(checkMessage(em({ parts: ['x'.repeat(4001)] }))?.field).toBe('parts.0');
  });
  it('allows only the two changing words and https links', () => {
    expect(checkMessage(wa({ parts: ['Hi {name}'] }))?.message).toContain('{name}');
    expect(checkMessage(wa({ parts: ['Fee is {fee}'] }))?.field).toBe('parts.0');
    expect(checkMessage(wa({ parts: ['Open { here'] }))?.message).toContain('curly bracket');
    expect(checkMessage(wa({ parts: ['See http://x.test'] }))?.message).toContain('https');
    expect(checkMessage(wa({ parts: ['See https://x.test'] }))).toBeNull();
    expect(checkMessage(em({ subject: 'Hi {oops}' }))?.field).toBe('subject');
  });
  it('refuses hidden characters', () => { expect(checkMessage(wa({ parts: ['a\u0007b'] }))?.message).toContain('hidden'); });
});

describe('an RCS message', () => {
  const rc = (o: Partial<MessageDraft> = {}): MessageDraft => ({ channel: 'rcs', stage: 'new_lead', name: 'Hello', language: 'en', courseId: null, subject: null, parts: ['Hello {first_name}\nAbout {course}'], ...o });
  it('is one body of up to 1000 characters, line breaks allowed, no subject, the same two words', () => {
    expect(checkMessage(rc())).toBeNull(); expect(checkMessage(rc({ parts: ['x'.repeat(1000)] }))).toBeNull();
    expect(checkMessage(rc({ parts: ['x'.repeat(1001)] }))?.field).toBe('parts.0'); expect(checkMessage(rc({ parts: ['a', 'b'] }))?.message).toBe('An RCS message has one body');
    expect(checkMessage(rc({ subject: 'Hi' }))?.field).toBe('subject'); expect(checkMessage(rc({ parts: ['   '] }))?.message).toBe('The RCS message is empty');
    expect(checkMessage(rc({ parts: ['Fee is {fee}'] }))?.field).toBe('parts.0'); expect(checkMessage(rc({ parts: ['See http://x.test'] }))?.message).toContain('https');
  });
});

describe('the buttons of an RCS message', () => {
  it('are up to three short, different, plain lines', () => {
    expect(checkButtons([])).toBeNull(); expect(checkButtons(['Tell me more', 'Call me', 'Not now'])).toBeNull(); expect(checkButtons(['x'.repeat(25)])).toBeNull();
    expect(checkButtons(['a', 'b', 'c', 'd'])?.message).toContain('at most 3'); expect(checkButtons(['x'.repeat(26)])?.field).toBe('buttons.0');
    expect(checkButtons([' '])?.message).toBe('Button 1 is empty'); expect(checkButtons(['a\nb'])?.message).toContain('one line');
    expect(checkButtons(['{first_name}'])?.message).toContain('curly'); expect(checkButtons(['https://x.test'])?.message).toContain('not a link');
    expect(checkButtons(['Yes', ' yes '])?.message).toContain('say the same'); expect(checkButtons('Yes')?.field).toBe('buttons'); expect(checkButtons([1])?.field).toBe('buttons');
  });
});

describe('warnings are advice, not refusals', () => {
  it('points out money, dates, promises and long numbers, and stays quiet otherwise', () => {
    expect(messageWarnings({ subject: null, parts: ['Hello {first_name}, thanks for your interest in {course}'] })).toEqual([]);
    expect(messageWarnings({ subject: null, parts: ['Fees are ₹5000'] })[0]).toContain('money');
    expect(messageWarnings({ subject: null, parts: ['There is a 20% discount'] })[0]).toContain('money');
    expect(messageWarnings({ subject: null, parts: ['Starts on 5 March'] }).join()).toContain('date');
    expect(messageWarnings({ subject: 'Join in 2027', parts: ['x'] }).join()).toContain('date');
    expect(messageWarnings({ subject: null, parts: ['We guarantee selection'] }).join()).toContain('guarantee');
    expect(messageWarnings({ subject: null, parts: ['Call 9876543210'] }).join()).toContain('phone');
    expect(checkMessage(wa({ parts: ['Fees are ₹5000'] }))).toBeNull();
  });
});

describe('the preview', () => {
  it('fills the two words and nothing else', () => {
    expect(renderMessage('Hi {first_name}, about {course}. {first_name}!', { firstName: 'Asha', course: 'CA' })).toBe('Hi Asha, about CA. Asha!');
    expect(renderMessage('{other}', { firstName: 'A', course: 'B' })).toBe('{other}');
  });
});

describe('who can move a message', () => {
  it('offers only the allowed moves', () => {
    expect(movesFrom('draft')).toEqual(['in_review', 'retired']); expect(movesFrom('in_review')).toEqual(['approved', 'draft']);
    expect(movesFrom('approved')).toEqual(['retired']); expect(movesFrom('retired')).toEqual(['draft']);
  });
  it('lets managers and admins move a message, never counsellors', () => {
    expect(checkMove('draft', 'in_review', 'counsellor', false)).toContain('manager');
    expect(checkMove('draft', 'in_review', 'manager', true)).toBeNull(); expect(checkMove('retired', 'draft', 'admin', false)).toBeNull();
    expect(checkMove('draft', 'approved', 'admin', false)).toContain('cannot'); expect(checkMove('approved', 'draft', 'admin', false)).toContain('cannot');
  });
  it('makes a manager get someone else to approve their own message, but lets an admin approve it', () => {
    expect(checkMove('in_review', 'approved', 'manager', true)).toContain('Someone else');
    expect(checkMove('in_review', 'approved', 'manager', false)).toBeNull(); expect(checkMove('in_review', 'approved', 'admin', true)).toBeNull();
  });
});
