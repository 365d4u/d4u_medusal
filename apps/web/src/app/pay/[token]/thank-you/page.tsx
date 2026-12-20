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
  return <InvoiceCheckoutClient key={token} token={token} receiptMode />
}
