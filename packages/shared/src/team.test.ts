import { describe, expect, it } from 'vitest';
import { EMAIL_MAX, ROLE_INFO, emailProblem, isRole, personNameProblem } from './team';

describe('team rules', () => {
  it('knows the three roles and explains each in words', () => {
    expect(Object.keys(ROLE_INFO).sort()).toEqual(['admin', 'counsellor', 'manager']);
    for (const r of Object.values(ROLE_INFO)) { expect(r.label.length).toBeGreaterThan(2); expect(r.blurb.length).toBeGreaterThan(20); }
    expect(isRole('admin')).toBe(true); expect(isRole('owner')).toBe(false); expect(isRole(null)).toBe(false);
  });
  it('accepts names of 2 to 80 characters after trimming, and refuses the rest', () => {
    expect(personNameProblem('Asha Rao')).toBeNull(); expect(personNameProblem('  Jo ')).toBeNull();
    expect(personNameProblem('A')).not.toBeNull(); expect(personNameProblem('   ')).not.toBeNull();
    expect(personNameProblem('x'.repeat(80))).toBeNull(); expect(personNameProblem('x'.repeat(81))).not.toBeNull();
  });
  it('accepts ordinary email addresses and refuses broken or very long ones', () => {
    expect(emailProblem(' asha@example.com ')).toBeNull();
    for (const bad of ['', 'asha', 'asha@', '@example.com', 'a b@example.com', 'asha@example']) expect(emailProblem(bad), bad).not.toBeNull();
    expect(emailProblem('a'.repeat(EMAIL_MAX) + '@example.com')).not.toBeNull();
  });
});
