import { notFound } from 'next/navigation';
import { NotBuilt } from '@/components/not-built';
import { NAV } from '@/components/nav';

const SECTIONS = NAV.filter((n) => !n.built && n.href !== '/').map((n) => n.href.slice(1));

/** Only the sidebar's own entries exist; anything else is a real 404. */
export const dynamicParams = false;
export const generateStaticParams = () => SECTIONS.map((section) => ({ section }));

export default async function SectionPage({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  if (!SECTIONS.includes(section)) notFound();   // also in development, where dynamicParams is not enforced
  return <NotBuilt href={'/' + section} />;
}
