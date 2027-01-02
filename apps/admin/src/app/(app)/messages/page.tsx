import { notFound } from 'next/navigation';
import { MessagesScreen } from '@/components/messages-screen';
import { SALES_AUTOMATION_SHOWN } from '@/components/nav';

export default function MessagesPage() {
  if (!SALES_AUTOMATION_SHOWN) notFound();   // hidden for now, see nav.ts
  return <MessagesScreen />;
}
