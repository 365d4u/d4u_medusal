import { unifiedInvoiceEnabled } from '@/lib/unified-payment-bff'
import { InvoiceCheckoutClient as UnifiedInvoiceCheckoutClient } from '@/components/checkout/InvoiceCheckoutClient'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { isUnifiedInvoiceToken } from '@d4u/contracts'
import { InvoiceCheckoutClient } from '@/components/InvoiceCheckoutClient'

export const metadata: Metadata = {
  title: 'Order receipt · 365D4U',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function InvoiceReceiptPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  if (!isUnifiedInvoiceToken(token)) notFound()
  if (await unifiedInvoiceEnabled({ token })) return <UnifiedInvoiceCheckoutClient key={token} token={token} receiptMode />
  return <InvoiceCheckoutClient key={token} token={token} receiptMode />
}
