import { CandidatePage } from '@/components/pages/candidate';

export default async function Route({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CandidatePage id={id} />;
}
