import type { Metadata } from 'next'
import { CardCheckoutClient } from '@/components/CardCheckoutClient'

/**
 * Static brand-only metadata: NEVER expose the private card token, order amounts,
 * customer email, or any order details in HTML metadata or Open Graph previews.
 */
export const metadata: Metadata = {
  title: 'Secure Payment · 365D4U | Custom365D',
  description: 'Complete your 365D4U fine jewelry order payment securely.',
  openGraph: {
    title: 'Secure Payment · 365D4U | Custom365D',
    description: 'Complete your 365D4U fine jewelry order payment securely.',
    type: 'website',
    siteName: '365D4U | Custom365D',
  },
  twitter: {
    card: 'summary',
    title: 'Secure Payment · 365D4U | Custom365D',
    description: 'Complete your 365D4U fine jewelry order payment securely.',
  },
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function PayCardPage({
  params,
}: {
  params: Promise<{ token: string }>
}) {
  const { token } = await params
  return <CardCheckoutClient token={token} />
}
