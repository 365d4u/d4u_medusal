import { Suspense } from 'react'
import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { AccountOrdersClient } from '@/components/AccountOrdersClient'

export const metadata: Metadata = {
  title: 'My Orders | 365D4U',
  description: 'View custom orders, cart orders, and payment links.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function AccountCustomOrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string | string[] }>
}) {
  if ((await searchParams).tab === 'history') redirect('/account/products')
  return <Suspense fallback={null}><AccountOrdersClient /></Suspense>
}
