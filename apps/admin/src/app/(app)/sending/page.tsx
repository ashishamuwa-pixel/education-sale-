import { notFound } from 'next/navigation';
import { SendingScreen } from '@/components/sending-screen';
import { SALES_AUTOMATION_SHOWN } from '@/components/nav';

export default function SendingPage() {
  if (!SALES_AUTOMATION_SHOWN) notFound();   // hidden for now, see nav.ts
  return <SendingScreen />;
}
