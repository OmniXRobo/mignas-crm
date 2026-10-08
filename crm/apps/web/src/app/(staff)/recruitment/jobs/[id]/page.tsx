import { JobBoardPage } from '@/components/pages/recruitment';

export default async function Route({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <JobBoardPage id={id} />;
}
