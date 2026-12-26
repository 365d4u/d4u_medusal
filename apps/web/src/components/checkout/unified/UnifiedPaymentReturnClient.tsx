'use client'

import { useEffect, useState } from 'react'
import { PageContainer } from '@/components/layout/PageContainer'
import { Button } from '@/components/ui/Button'
import { approved, confirmPayment, failedPayment, paymentReturnParams, takeDeparture, unavailable, type PaymentView } from '@/lib/unified-payment'
import { isSafeInvoicePaymentPath } from '@/lib/invoice-return-redirect'
import { UnifiedCheckoutLoadingState, UnifiedCheckoutStatusCard } from './UnifiedCheckoutLayout'

export function PaymentProgress({ view, refresh }: { view: PaymentView; refresh: () => void }) {
  const clearing = approved(view)
  const settled = view.status === 'settled'
  const title = clearing ? 'Payment Approved' : settled ? 'Payment Received' :
    view.safe_to_retry ? 'Payment Not Completed' : 'Confirming Your Payment'
  return <UnifiedCheckoutStatusCard
    testId="payment-progress"
    badge={clearing || settled ? { label: title, variant: 'success' } : undefined}
    title={clearing ? 'Your Payment Is Being Processed' : settled ? 'Thank You' : title}
    body={clearing ? 'Your payment was approved. We’ll email you once it clears. No further payment is needed.'
      : settled ? 'Your payment is complete.'
      : view.status === 'failed' ? failedPayment
      : view.safe_to_retry ? 'Please return to your original payment link to try again.'
      : 'We’re checking your payment. Please do not pay again.'}
    actions={!settled && <Button type="button" variant="secondary" onClick={refresh}>Refresh Status</Button>}
  />
}

export function UnifiedPaymentReturnClient() {
  const [view, setView] = useState<PaymentView>()
  const [error, setError] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const retry = () => setAttempt(n => n + 1)
  useEffect(() => {
    let live = true
    const body = paymentReturnParams(new URLSearchParams(window.location.search))
    if (!body) { setError(true); return }
    void confirmPayment(body).then(result => {
      if (!live) return
      takeDeparture(result.ref)
      if (result.target_type === 'cart' && (result.status === 'settled' || result.safe_to_retry)) {
        window.location.replace(result.status === 'settled' ? '/checkout/success'
          : result.error?.code === 'TARGET_AMOUNT_CHANGED' ? '/checkout?payment_changed=1'
          : result.status === 'failed' ? '/checkout?payment_failed=1' : '/checkout')
        return
      }
      const card = result.target_type === 'payment_card' && /^\/pay\/[\w-]{43}$/.test(result.resume_path ?? '')
      if ((card || (result.target_type === 'invoice' && isSafeInvoicePaymentPath(result.resume_path))) && result.resume_path &&
          (result.safe_to_retry || result.status === 'settled')) {
        const suffix = !card && result.status === 'settled' ? '/thank-you' : result.status === 'failed' ? '?payment_failed=1' : ''
        window.location.replace(result.resume_path + suffix)
        return
      }
      setView(result)
    }).catch(() => { if (live) setError(true) })
    return () => { live = false }
  }, [attempt])
  useEffect(() => {
    if (!view || view.safe_to_retry || ['settled', 'manual_review_required'].includes(view.status)) return
    const timer = setTimeout(retry, approved(view) ? 30_000 : 5000)
    return () => clearTimeout(timer)
  }, [view])
  return <PageContainer maskSensitiveContent>
    {view ? <PaymentProgress view={view} refresh={retry} /> :
      error ? <UnifiedCheckoutStatusCard title="Check Your Payment" body={unavailable}
        actions={<Button variant="secondary" onClick={retry}>Try Again</Button>} /> :
        <UnifiedCheckoutLoadingState title="Confirming Your Payment…" subtitle="Checking your payment status." />}
  </PageContainer>
}
