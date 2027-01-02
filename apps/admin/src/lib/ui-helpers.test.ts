import { describe, expect, it } from 'vitest';
import { AVATAR_TONES, avatarTone, badgeCount, crumbsFor } from './ui-helpers';

const nav = [
  { group: 'Admissions', href: '/', label: 'Home' },
  { group: 'Admissions', href: '/leads', label: 'Leads' },
  { group: 'Conversations', href: '/ai-calls', label: 'AI Calls' },
];

describe('avatarTone', () => {
  it('gives the same name the same colour, whatever its case or spacing', () => {
    expect(avatarTone('Asha Patel')).toBe(avatarTone('  asha patel '));
  });
  it('always returns one of the theme colours', () => {
    for (const n of ['', 'A', 'Ravi Kumar', 'Sample counsellor 1', '日本語']) expect(AVATAR_TONES).toContain(avatarTone(n));
  });
  it('uses more than one colour across different names', () => {
    const seen = new Set(['Asha', 'Ravi', 'Meera', 'Kabir', 'Isha', 'Dev', 'Tara', 'Nikhil'].map(avatarTone));
    expect(seen.size).toBeGreaterThan(2);
  });
});

describe('badgeCount', () => {
  it('shows nothing for none, the number up to nine, then 9+', () => {
    expect(badgeCount(0)).toBe('');
    expect(badgeCount(-3)).toBe('');
    expect(badgeCount(1)).toBe('1');
    expect(badgeCount(9)).toBe('9');
    expect(badgeCount(10)).toBe('9+');
    expect(badgeCount(250)).toBe('9+');
  });
});

describe('crumbsFor', () => {
  it('names the group and the screen', () => {
    expect(crumbsFor('/leads', nav)).toEqual(['Admissions', 'Leads']);
    expect(crumbsFor('/', nav)).toEqual(['Admissions', 'Home']);
  });
  it('treats a lead page as part of Leads, and never matches Home for another path', () => {
    expect(crumbsFor('/leads/abc-123', nav)).toEqual(['Admissions', 'Leads']);
    expect(crumbsFor('/ai-calls', nav)).toEqual(['Conversations', 'AI Calls']);
  });
  it('adds the sub-entry of a screen that has them', () => {
    const n = [{ group: 'Outreach', href: '/content', label: 'Content plan', children: [{ href: '/content/whatsapp', label: 'WhatsApp' }, { href: '/content/email', label: 'Email' }] }];
    expect(crumbsFor('/content/email', n)).toEqual(['Outreach', 'Content plan', 'Email']); expect(crumbsFor('/content', n)).toEqual(['Outreach', 'Content plan']);
  });
  it('falls back to the product name for an unknown path', () => {
    expect(crumbsFor('/nowhere', nav)).toEqual(['JK Shah Classes']);
  });
});
