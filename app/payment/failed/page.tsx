import { PaymentOutcomeView } from '@/components/PaymentOutcomeView';

export default async function PaymentFailedPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string; drawId?: string; reason?: string }>;
}) {
  const { orderId, drawId, reason } = await searchParams;
  return (
    <PaymentOutcomeView
      mode="failed"
      rawOrderId={orderId ? String(orderId) : undefined}
      rawDrawId={drawId ? String(drawId) : undefined}
      rawReason={reason ? String(reason) : undefined}
    />
  );
}
