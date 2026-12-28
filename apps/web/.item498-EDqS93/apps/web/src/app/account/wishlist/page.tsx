import type { Metadata } from 'next'
import { AccountWishlistClient } from '@/components/account/AccountWishlistClient'

export const metadata: Metadata = {
  title: 'Saved Items | 365D4U Account',
  description: 'Your saved 365D4U fine jewelry designs.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function AccountWishlistPage() {
  return <AccountWishlistClient />
}
