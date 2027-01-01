import { unifiedCardEnabled, unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'
import { InvoiceCheckoutClient as UnifiedInvoiceCheckoutClient } from '@/components/checkout/InvoiceCheckoutClient'
import type { Metadata } from 'next'
import { isUnifiedInvoiceToken } from '@d4u/contracts'
import { CardCheckoutClient } from '@/components/CardCheckoutClient'
import { InvoiceCheckoutClient } from '@/components/InvoiceCheckoutClient'

/**
 * Static brand-only metadata: NEVER expose private payment tokens, order amounts,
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

export default async function PayTokenPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const { token } = await params
  if (isUnifiedInvoiceToken(token)) {
    if (await unifiedInvoiceEnabled({ token })) return <UnifiedInvoiceCheckoutClient key={token} token={token} />
    const resolvedQuery = await searchParams
    const rawReturn = resolvedQuery?.payment_return
    const initialPaymentReturn = Array.isArray(rawReturn)
      ? rawReturn.includes('1')
      : rawReturn === '1'
    return (
      <InvoiceCheckoutClient
        key={token}
        token={token}
        initialPaymentReturn={initialPaymentReturn}
      />
    )
  }
  if (await unifiedCardEnabled()) return <CardCheckoutClient key={token} token={token} unified />
  return <CardCheckoutClient key={token} token={token} />
}
