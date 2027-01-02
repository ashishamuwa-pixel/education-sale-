import { notFound } from 'next/navigation';
import { VideosScreen } from '@/components/videos-screen';
import { SALES_AUTOMATION_SHOWN } from '@/components/nav';

export default function VideosPage() {
  if (!SALES_AUTOMATION_SHOWN) notFound();   // hidden for now, see nav.ts
  return <VideosScreen />;
}
