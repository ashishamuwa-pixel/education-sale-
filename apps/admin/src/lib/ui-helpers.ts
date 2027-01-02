/** Soft avatar colours, all from the theme's own tokens. The same name always gets the same one, so a person is recognisable at a glance. */
export const AVATAR_TONES = [
  'bg-brand-soft text-brand', 'bg-violet-soft text-violet', 'bg-good-soft text-good', 'bg-warm-soft text-warm', 'bg-cool-soft text-cool', 'bg-sunken text-ink-2',
] as const;

export function avatarTone(name: string): (typeof AVATAR_TONES)[number] {
  let h = 0;
  for (const ch of name.trim().toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_TONES[h % AVATAR_TONES.length]!;
}

/** What the notification bell shows: nothing for none, the number up to 9, then "9+". */
export const badgeCount = (n: number): string => (n <= 0 ? '' : n > 9 ? '9+' : String(n));

/** The group and screen shown in the top bar, for example ["Admissions", "Leads"]; a sub-entry adds a third part, ["Outreach", "Content plan", "Email"]. Unknown paths give only the product name. */
export function crumbsFor(path: string, nav: { group: string; href: string; label: string; children?: { href: string; label: string }[] }[]): string[] {
  const hit = [...nav].sort((a, b) => b.href.length - a.href.length).find((n) => (n.href === '/' ? path === '/' : path === n.href || path.startsWith(n.href + '/')));
  if (!hit) return ['JK Shah Classes'];
  const child = hit.children?.find((c) => path === c.href || path.startsWith(c.href + '/'));
  return child ? [hit.group, hit.label, child.label] : [hit.group, hit.label];
}
