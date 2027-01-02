import { describe, expect, it } from 'vitest';
import { NAV, SALES_AUTOMATION_SHOWN, VISIBLE_NAV } from './nav';

describe('the sidebar', () => {
  it('shows Team only to admins and managers, and every other entry to everyone', () => {
    const team = NAV.find((n) => n.href === '/team')!;
    expect(team.built).toBe(true); expect(team.roles).toEqual(['admin', 'manager']);
    expect(NAV.filter((n) => n.href !== '/team' && n.href !== '/sending' && n.roles)).toEqual([]);
    expect(NAV.find((n) => n.href === '/sending')).toMatchObject({ group: 'Sales automation', label: 'Sending', built: true, roles: ['admin'] });
  });

  it('has the Timeline under its own heading, open to every role, and no two entries share an address', () => {
    const t = NAV.find((n) => n.href === '/timeline')!;
    expect(t).toMatchObject({ group: 'Sales automation', label: 'Timeline', built: true }); expect(t.roles).toBeUndefined();
    const messages = NAV.find((n) => n.href === '/messages')!;
    expect(messages).toMatchObject({ group: 'Sales automation', label: 'Messages', built: true }); expect(messages.roles).toBeUndefined();
    const tara = NAV.find((n) => n.href === '/tara')!;
    expect(tara).toMatchObject({ group: 'Sales automation', label: 'Tara', built: true }); expect(tara.roles).toBeUndefined();
    expect(new Set(NAV.map((n) => n.href)).size).toBe(NAV.length);
  });

  it('keeps the Sales automation screens out of the menu while they are hidden, and keeps everything else', () => {
    expect(SALES_AUTOMATION_SHOWN).toBe(false);
    expect(VISIBLE_NAV.some((n) => n.group === 'Sales automation')).toBe(false);
    expect(VISIBLE_NAV.map((n) => n.href)).toEqual(expect.arrayContaining(['/', '/pipeline', '/leads', '/follow-ups', '/ai-calls', '/inbox', '/counselling', '/courses', '/reports', '/automations', '/lead-sources', '/team']));
    expect(NAV.filter((n) => n.group === 'Sales automation').length).toBe(5);   // still defined, only hidden
  });
});
