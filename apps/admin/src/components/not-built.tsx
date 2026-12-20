import { Hammer } from 'lucide-react';
import { NAV } from './nav';
import { Card, EmptyState } from './ui';

/** The page for a sidebar entry whose screen comes in a later step. It says so plainly and shows nothing made up. */
export function NotBuilt({ href }: { href: string }) {
  const item = NAV.find((n) => n.href === href)!;
  return <div className="mx-auto max-w-5xl">
    <h1 className="text-2xl font-semibold">{item.label}</h1>
    <Card className="mt-6"><EmptyState icon={<Hammer size={22} />} title="This screen is not built yet">{item.blurb} It is planned for a later step; the data behind it is already being collected.</EmptyState></Card>
  </div>;
}
