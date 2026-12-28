import type { Metadata } from 'next'
import { AccountAddressesClient } from '@/components/account/AccountAddressesClient'

export const metadata: Metadata = {
  title: 'Address Book | 365D4U Account',
  description: 'Manage your saved shipping and billing addresses on 365D4U.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountAddressesPage() {
  return <AccountAddressesClient />
}
