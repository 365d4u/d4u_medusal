import type { Metadata } from 'next'
import { UnifiedOrderDetailClient } from '@/components/account/UnifiedOrderDetailClient'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Order Detail | 365D4U Account',
  description: 'View your order details, fulfillment progress, and payments on 365D4U.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function AccountUnifiedOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>
}) {
  const { id } = await params
  return <UnifiedOrderDetailClient orderId={id} />
}
