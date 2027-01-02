import { notFound } from 'next/navigation';
import { TaraScreen } from '@/components/tara-screen';
import { SALES_AUTOMATION_SHOWN } from '@/components/nav';

export default function TaraPage() {
  if (!SALES_AUTOMATION_SHOWN) notFound();   // hidden for now, see nav.ts
  return <TaraScreen />;
}
