import { CampaignDetailScreen } from '@/components/campaign-detail';

export default async function CampaignPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CampaignDetailScreen id={id} />;
}
