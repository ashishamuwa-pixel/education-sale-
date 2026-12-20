import { Suspense } from 'react';
import { LeadsScreen } from '@/components/leads-screen';
import { Skeleton } from '@/components/ui';

export default function LeadsPage() {
  return <Suspense fallback={<Skeleton className="h-96 w-full" />}><LeadsScreen /></Suspense>;
}
