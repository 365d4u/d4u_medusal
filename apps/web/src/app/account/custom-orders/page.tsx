import type { Metadata } from 'next'
import { AccountOrdersClient } from '@/components/AccountOrdersClient'

export const metadata: Metadata = {
  title: 'My Custom Orders | 365D4U Bespoke Studio',
  description:
    'Track your custom fine jewelry milestones, deliverables, and flexible payments.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountCustomOrdersPage() {
  return <AccountOrdersClient />
}
