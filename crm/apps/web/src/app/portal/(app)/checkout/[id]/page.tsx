import { PortalCheckout } from '@/components/portal/portal-checkout';

export default async function CheckoutPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PortalCheckout orderId={id} />;
}
