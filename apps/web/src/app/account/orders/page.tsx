import { Suspense } from 'react'
import type { Metadata } from 'next'
import { AccountStandardOrdersClient } from '@/components/account/AccountStandardOrdersClient'

export const metadata: Metadata = {
  title: 'All Orders | 365D4U Account',
  description:
    'View your standard storefront orders, concierge invoices, and custom jewelry commissions on 365D4U.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountStandardOrdersPage() {
  return (
    <Suspense fallback={null}>
      <AccountStandardOrdersClient />
    </Suspense>
  )
}
