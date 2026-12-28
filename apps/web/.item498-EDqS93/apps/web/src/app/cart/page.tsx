import type { Metadata } from 'next'
import { CartPageClient } from '@/components/cart/CartPageClient'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Shopping Bag',
  description: 'Review your 365D4U fine jewelry shopping bag before secure checkout.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function CartPage() {
  return <CartPageClient />
}
