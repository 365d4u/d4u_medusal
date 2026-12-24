import type { Metadata } from 'next'
import { AccountProductsClient } from '@/components/account/AccountProductsClient'

export const metadata: Metadata = {
  title: 'Product Orders',
  description: 'View your custom jewelry, design progress, and payment details.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountProductsPage() {
  return <AccountProductsClient />
}
