import { CareersJob } from '@/components/careers/careers-job';

export default async function CareersJobPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CareersJob id={id} />;
}
