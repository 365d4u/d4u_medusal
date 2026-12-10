import type { Metadata } from 'next'
import { OrderDetailClient } from '@/components/OrderDetailClient'

export const metadata: Metadata = {
  title: 'Custom Order Progress | 365D4U Bespoke Studio',
  description:
    'Review four-stage bespoke jewelry progress, complimentary previews, and remaining balance.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function AccountCustomOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return <OrderDetailClient orderId={id} />
}
