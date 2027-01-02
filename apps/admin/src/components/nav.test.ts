import { describe, expect, it } from 'vitest';
import { CONTENT_CHANNELS, NAV } from './nav';

describe('the sidebar', () => {
  it('shows Team only to admins and managers, Sending only to admins, and every other entry to everyone', () => {
    const team = NAV.find((n) => n.href === '/team')!;
    expect(team.built).toBe(true); expect(team.roles).toEqual(['admin', 'manager']);
    expect(NAV.filter((n) => n.href !== '/team' && n.href !== '/sending' && n.roles)).toEqual([]);
    expect(NAV.find((n) => n.href === '/sending')).toMatchObject({ group: 'Outreach', label: 'Sending', built: true, roles: ['admin'] });
  });

  it('has the Outreach group in the order Content plan, Campaign plan, Timeline (then Tara and Sending), and no two entries share an address', () => {
    const outreach = NAV.filter((n) => n.group === 'Outreach');
    expect(outreach.map((n) => n.label)).toEqual(['Content plan', 'Campaign plan', 'Timeline', 'Tara', 'Sending']);
    expect(NAV.some((n) => (n.group as string) === 'Sales automation')).toBe(false);
    expect(outreach.find((n) => n.label === 'Timeline')).toMatchObject({ href: '/timeline', built: true });
    expect(outreach.find((n) => n.label === 'Campaign plan')).toMatchObject({ href: '/campaigns', built: false });
    expect(new Set(NAV.map((n) => n.href)).size).toBe(NAV.length);
  });

  it('puts WhatsApp, Email, RCS, Carousel and Videos under Content plan, each at its own address', () => {
    const content = NAV.find((n) => n.href === '/content')!;
    expect(content).toMatchObject({ group: 'Outreach', built: true });
    expect(content.children).toEqual([{ href: '/content/whatsapp', label: 'WhatsApp' }, { href: '/content/email', label: 'Email' }, { href: '/content/rcs', label: 'RCS' }, { href: '/content/carousel', label: 'Carousel' }, { href: '/content/videos', label: 'Videos' }]);
    expect(CONTENT_CHANNELS.map((c) => c.key)).toEqual(['whatsapp', 'email', 'rcs', 'carousel', 'videos']);
  });

  it('keeps every screen that was there before', () => {
    const hrefs = NAV.map((n) => n.href);
    for (const h of ['/', '/pipeline', '/leads', '/follow-ups', '/ai-calls', '/inbox', '/counselling', '/courses', '/reports', '/automations', '/lead-sources', '/team', '/timeline', '/tara', '/sending']) expect(hrefs).toContain(h);
  });
});
