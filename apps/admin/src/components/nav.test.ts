import { describe, expect, it } from 'vitest';
import { NAV } from './nav';

describe('the sidebar', () => {
  it('shows Team only to admins and managers, and every other entry to everyone', () => {
    const team = NAV.find((n) => n.href === '/team')!;
    expect(team.built).toBe(true); expect(team.roles).toEqual(['admin', 'manager']);
    expect(NAV.filter((n) => n.href !== '/team' && n.roles)).toEqual([]);
  });
});
