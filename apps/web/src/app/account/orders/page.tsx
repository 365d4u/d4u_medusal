import { Suspense } from 'react'
import type { Metadata } from 'next'
import { AccountStandardOrdersClient } from '@/components/account/AccountStandardOrdersClient'

export const metadata: Metadata = {
  title: 'Product Orders | 365D4U Account',
  description:
    'View your custom jewelry and ready-to-ship orders on 365D4U.',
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
