import { Suspense } from 'react';
import { FollowUpsScreen } from '@/components/follow-ups-screen';
import { Skeleton } from '@/components/ui';

export default function FollowUpsPage() {
  return <Suspense fallback={<Skeleton className="h-96 w-full" />}><FollowUpsScreen /></Suspense>;
}
