import type { Metadata } from 'next'
import { AccountOverviewClient } from '@/components/account/AccountOverviewClient'

export const metadata: Metadata = {
  title: 'My Account | 365D4U',
  description:
    'Overview of your 365D4U custom jewelry commissions, standard orders, addresses, and security.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountOverviewPage() {
  return <AccountOverviewClient />
}
