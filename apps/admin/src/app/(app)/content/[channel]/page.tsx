import { notFound } from 'next/navigation';
import { ContentScreen } from '@/components/content-screen';
import { CONTENT_CHANNELS, type ContentChannel } from '@/components/nav';

export const dynamicParams = false;
export const generateStaticParams = () => CONTENT_CHANNELS.map((c) => ({ channel: c.key }));

export default async function ContentChannelPage({ params }: { params: Promise<{ channel: string }> }) {
  const { channel } = await params;
  if (!CONTENT_CHANNELS.some((c) => c.key === channel)) notFound();
  return <ContentScreen channel={channel as ContentChannel} />;
}
