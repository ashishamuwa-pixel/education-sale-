import { Suspense } from 'react';
import { InboxScreen } from '@/components/inbox-screen';
import { Skeleton } from '@/components/ui';

export default function InboxPage() {
  return <Suspense fallback={<Skeleton className="h-96 w-full" />}><InboxScreen /></Suspense>;
}
