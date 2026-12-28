import type { Metadata } from 'next'
import { CheckoutResumeClient } from '@/components/checkout/CheckoutResumeClient'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Resuming Checkout',
  description: 'Attaching your shopping bag to your 365D4U account.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountCheckoutResumePage() {
  return <CheckoutResumeClient />
}
