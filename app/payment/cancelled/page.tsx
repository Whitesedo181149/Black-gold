import { PaymentOutcomeView } from '@/components/PaymentOutcomeView';

export default async function PaymentCancelledPage({
  searchParams,
}: {
  searchParams: Promise<{ orderId?: string; drawId?: string; reason?: string }>;
}) {
  const { orderId, drawId, reason } = await searchParams;
  return (
    <PaymentOutcomeView
      mode="cancelled"
      rawOrderId={orderId ? String(orderId) : undefined}
      rawDrawId={drawId ? String(drawId) : undefined}
      rawReason={reason ? String(reason) : undefined}
    />
  );
}
