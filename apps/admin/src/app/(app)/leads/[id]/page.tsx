import { LeadProfileScreen } from '@/components/lead-profile';

export default async function LeadPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <LeadProfileScreen id={id} />;
}
