import { Suspense } from 'react'
import type { Metadata } from 'next'
import { AccountOrdersClient } from '@/components/AccountOrdersClient'

export const metadata: Metadata = {
  title: 'My Orders | 365D4U',
  description:
    'View custom orders, cart orders, payment links and past custom pieces.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountCustomOrdersPage() {
  return <Suspense fallback={null}><AccountOrdersClient /></Suspense>
}
