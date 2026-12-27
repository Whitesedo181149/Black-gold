import { PaymentCheckoutClient } from '@/components/PaymentCheckoutClient';

export default async function PaymentOrderPage({
  params,
}: {
  params: Promise<{ orderId: string }>;
}) {
  const { orderId } = await params;
  return <PaymentCheckoutClient rawOrderId={orderId} />;
}
