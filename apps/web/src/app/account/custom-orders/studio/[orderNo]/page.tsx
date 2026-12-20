import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { studioOrderNumber } from '@d4u/contracts/studio-order'
import { StudioOrderDetailClient } from '@/components/account/StudioOrderDetailClient'

export const metadata: Metadata = {
  title: 'Custom Order Details | 365D4U',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function StudioOrderPage({ params }: { params: Promise<{ orderNo: string }> }) {
  const { orderNo } = await params
  if (!studioOrderNumber.test(orderNo)) notFound()
  return <StudioOrderDetailClient orderNo={orderNo} />
}
