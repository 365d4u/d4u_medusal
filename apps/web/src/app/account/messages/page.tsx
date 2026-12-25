import type { Metadata } from 'next'
import { AccountMessagesClient } from '@/components/account/AccountMessagesClient'

export const metadata: Metadata = {
  title: 'Messages | 365D4U',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function AccountMessagesPage() {
  return <AccountMessagesClient />
}
