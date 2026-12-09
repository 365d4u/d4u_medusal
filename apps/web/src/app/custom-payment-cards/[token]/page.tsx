import type { Metadata } from 'next'
import { CardCheckoutClient } from '@/components/CardCheckoutClient'

export const metadata: Metadata = {
  title: 'Concierge Payment Card | 365D4U Bespoke Studio',
  description:
    'Review and complete your private bespoke jewelry payment securely.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function CustomPaymentCardPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  return <CardCheckoutClient token={token} />
}
