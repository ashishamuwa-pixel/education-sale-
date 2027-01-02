import { notFound } from 'next/navigation';
import { FlowScreen } from '@/components/flow-screen';
import { SALES_AUTOMATION_SHOWN } from '@/components/nav';

export default function TimelinePage() {
  if (!SALES_AUTOMATION_SHOWN) notFound();   // hidden for now, see nav.ts
  return <FlowScreen />;
}
