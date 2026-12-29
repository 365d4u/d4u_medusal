import { Suspense } from 'react'
import type { Metadata } from 'next'
import { unifiedCartEnabled } from '@/lib/unified-payment-bff'
import { CheckoutPageClient, UnifiedCartCheckoutClient } from '@/components/checkout/CheckoutPageClient'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Secure Checkout',
  description: 'Complete your 365D4U fine jewelry order with encrypted payment.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function CheckoutPage() {
  const unified = await unifiedCartEnabled()
  return (
    <Suspense
      fallback={
        <PageContainer width="default">
          <Card padding="lg" className="my-10 text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
            <p className="m-0 text-sm font-semibold text-[#111111]">
              Preparing Secure Checkout…
            </p>
          </Card>
        </PageContainer>
      }
    >
      {unified ? <UnifiedCartCheckoutClient /> : <CheckoutPageClient />}
    </Suspense>
  )
}
