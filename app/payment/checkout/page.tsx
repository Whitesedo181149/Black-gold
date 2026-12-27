import { DirectPaymentCheckout } from '@/components/DirectPaymentCheckout';

export default async function PaymentCheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{ drawId?: string }>;
}) {
  const { drawId } = await searchParams;
  return <DirectPaymentCheckout initialDrawId={drawId ? String(drawId) : ''} />;
}
