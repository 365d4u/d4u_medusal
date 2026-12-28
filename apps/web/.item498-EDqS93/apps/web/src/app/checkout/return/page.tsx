import { Suspense } from 'react'
import type { Metadata } from 'next'
import { CheckoutReturnClient } from '@/components/checkout/CheckoutReturnClient'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Verifying Payment',
  description: 'Confirming your 365D4U checkout payment status.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function CheckoutReturnPage() {
  return (
    <Suspense
      fallback={
        <PageContainer width="narrow">
          <Card padding="lg" className="my-12 text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
            <p className="m-0 text-base font-semibold text-[#111111]">
              Confirming Your Payment…
            </p>
          </Card>
        </PageContainer>
      }
    >
      <CheckoutReturnClient />
    </Suspense>
  )
}
