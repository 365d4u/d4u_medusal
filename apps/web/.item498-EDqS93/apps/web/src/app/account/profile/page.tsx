import type { Metadata } from 'next'
import { AccountProfileClient } from '@/components/account/AccountProfileClient'

export const metadata: Metadata = {
  title: 'Profile & Security | 365D4U Account',
  description:
    'Update your 365D4U profile, password credentials, and active device sessions.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountProfilePage() {
  return <AccountProfileClient />
}
