import { UnifiedPaymentReturnClient } from '@/components/checkout/unified/UnifiedPaymentReturnClient'
import { Suspense } from 'react'
import type { Metadata } from 'next'
import { PaymentReturnClient } from '@/components/PaymentReturnClient'
import { PageContainer } from '@/components/layout/PageContainer'
import { Card } from '@/components/ui/Card'

export const metadata: Metadata = {
  title: 'Payment Confirmation · 365D4U | Custom365D',
  description:
    'Payment confirmation and receipt for your 365D4U fine jewelry order.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default async function PayReturnPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const query = await searchParams
  const unified = query.target === 'unified' || String(query.rt ?? query.return_token).startsWith('urt_') ||
    String(query.intent_id ?? query.ref).startsWith('upi_')
  return (
    <Suspense
      fallback={
        <PageContainer width="narrow">
          <Card padding="lg" className="text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
            <p className="text-base font-semibold text-[#0B0B0B]">
              Preparing Payment Confirmation…
            </p>
          </Card>
        </PageContainer>
      }
    >
      {unified ? <UnifiedPaymentReturnClient /> : <PaymentReturnClient />}
    </Suspense>
  )
}
