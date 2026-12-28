import type { Metadata } from 'next'
import { CheckoutSuccessClient } from '@/components/checkout/CheckoutSuccessClient'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Order Confirmed',
  description: 'Thank you for your 365D4U fine jewelry order.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function CheckoutSuccessPage() {
  return <CheckoutSuccessClient />
}
