import { Suspense } from 'react'
import type { Metadata } from 'next'
import { PaymentReturnClient } from '@/components/PaymentReturnClient'

export const metadata: Metadata = {
  title: 'Payment Confirmation | 365D4U Bespoke Studio',
  description:
    'Server-side payment verification for your custom fine jewelry commission.',
  referrer: 'no-referrer',
  robots: { index: false, follow: false },
}

export default function PaymentReturnPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-[#FAF8F5] px-4">
          <div className="maison-card p-10 text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E8E2D8] border-t-[#A88443] animate-spin" />
            <p className="font-editorial text-lg text-[#171513]">
              Preparing Payment Confirmation…
            </p>
          </div>
        </div>
      }
    >
      <PaymentReturnClient />
    </Suspense>
  )
}
