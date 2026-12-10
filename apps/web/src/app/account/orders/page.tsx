import type { Metadata } from 'next'
import { AccountStandardOrdersClient } from '@/components/account/AccountStandardOrdersClient'

export const metadata: Metadata = {
  title: 'Standard Orders | 365D4U Account',
  description: 'View your ready-to-wear fine jewelry orders on 365D4U.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountStandardOrdersPage() {
  return <AccountStandardOrdersClient />
}
