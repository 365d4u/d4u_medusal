'use client'

import { useEffect, useRef, useState } from 'react'
import { PageContainer } from '@/components/layout/PageContainer'
import { Button, ButtonLink } from '@/components/ui/Button'
import { approved, confirmPayment, failedPayment, paymentReturnParams, PaymentRequestError, takeDeparture, unavailable, type PaymentView } from '@/lib/unified-payment'
import { isSafeInvoicePaymentPath } from '@/lib/invoice-return-redirect'
import { safeTrackPaymentAttemptFailed, type PaymentFailureCode, type PaymentFailureStage, type PaymentOrderSource } from '@/lib/tracking'
import { UnifiedCheckoutLoadingState, UnifiedCheckoutStatusCard } from './UnifiedCheckoutLayout'

const SAFE_CARD_PATH_RE = /^\/pay\/[\w-]{43}$/

export function resolveReturnFallback(paymentPath?: string | null): { href: string; label: string } {
  if (paymentPath && (isSafeInvoicePaymentPath(paymentPath) || SAFE_CARD_PATH_RE.test(paymentPath))) {
    return { href: paymentPath, label: 'Return to Payment Page' }
  }
  return { href: '/checkout', label: 'Return to Checkout' }
}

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
      : view.channel === 'ocean_card' && view.status === 'failed' ? failedPayment
      : view.safe_to_retry ? 'Please return to your original payment link to try again.'
      : 'We’re checking your payment. Please do not pay again.'}
    actions={!settled && <Button type="button" variant="secondary" onClick={refresh}>Refresh Status</Button>}
  />
}

export function UnifiedPaymentReturnClient({ fallbackPath }: { fallbackPath?: string } = {}) {
  const [view, setView] = useState<PaymentView>()
  const [errorKind, setErrorKind] = useState<'not_found' | 'transient' | null>(null)
  const [attempt, setAttempt] = useState(0)
  const reportedReturnRef = useRef<Set<string>>(new Set())
  const retry = () => {
    setErrorKind(null)
    setAttempt(n => n + 1)
  }
  const fallback = resolveReturnFallback(fallbackPath)
  useEffect(() => {
    let live = true
    const body = paymentReturnParams(new URLSearchParams(window.location.search))
    if (!body) { setErrorKind('not_found'); return }
    void confirmPayment(body).then(result => {
      if (!live) return
      takeDeparture(result.ref)
      if (result.status !== 'settled' && !approved(result)) {
        const failure: { failureStage: PaymentFailureStage; failureCode: PaymentFailureCode } | null =
          result.status === 'cancelled' || (body.cancelled && result.safe_to_retry)
            ? { failureStage: 'gateway_cancelled', failureCode: 'cancelled' }
            : result.status === 'expired'
              ? { failureStage: 'gateway_declined', failureCode: 'expired' }
              : result.status === 'failed'
                ? { failureStage: 'gateway_declined', failureCode: 'declined' }
                : result.safe_to_retry
                  ? { failureStage: 'returned_unpaid', failureCode: 'returned_unpaid' }
                  : null
        const reportKey = `${result.ref}:${failure?.failureStage ?? ''}:${failure?.failureCode ?? ''}`
        if (failure && !reportedReturnRef.current.has(reportKey)) {
          reportedReturnRef.current.add(reportKey)
          const orderSource: PaymentOrderSource =
            result.target_type === 'cart'
              ? 'standard'
              : result.target_type === 'invoice'
                ? 'invoice'
                : 'custom_card'
          safeTrackPaymentAttemptFailed?.({
            orderSource,
            provider: result.channel,
            failureStage: failure.failureStage,
            failureCode: failure.failureCode,
            amountCents: result.amount_cents,
            currency: result.currency_code,
          })
        }
      }
      const explicitFailure = result.channel === 'ocean_card' && result.status === 'failed' &&
        result.error?.code === 'PAYMENT_FAILED' && !body.cancelled
      if (result.target_type === 'cart' && (result.status === 'settled' || result.safe_to_retry)) {
        window.location.replace(result.status === 'settled' ? '/checkout/success'
          : result.error?.code === 'TARGET_AMOUNT_CHANGED' ? '/checkout?payment_changed=1'
          : explicitFailure ? '/checkout?payment_failed=1' : '/checkout')
        return
      }
      const card = result.target_type === 'payment_card' && SAFE_CARD_PATH_RE.test(result.resume_path ?? '')
      if ((card || (result.target_type === 'invoice' && isSafeInvoicePaymentPath(result.resume_path))) && result.resume_path &&
          (result.safe_to_retry || result.status === 'settled')) {
        const suffix = !card && result.status === 'settled' ? '/thank-you' : explicitFailure ? '?payment_failed=1' : ''
        window.location.replace(result.resume_path + suffix)
        return
      }
      setView(result)
    }).catch((err: unknown) => {
      if (!live) return
      const notFound = err instanceof PaymentRequestError &&
        (err.status === 404 || err.code === 'PAYMENT_NOT_FOUND')
      setErrorKind(notFound ? 'not_found' : 'transient')
    })
    return () => { live = false }
  }, [attempt])
  useEffect(() => {
    if (!view || view.safe_to_retry || ['settled', 'manual_review_required'].includes(view.status)) return
    const timer = setTimeout(retry, approved(view) ? 30_000 : 5000)
    return () => clearTimeout(timer)
  }, [view])
  return <PageContainer maskSensitiveContent>
    {view ? <PaymentProgress view={view} refresh={retry} /> :
      errorKind === 'not_found' ? <UnifiedCheckoutStatusCard
        testId="payment-return-not-found"
        title="Check Your Payment"
        body="We couldn’t verify your payment from this browser tab. Return to checkout to review your order or try again."
        actions={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <ButtonLink href={fallback.href} variant="primary" data-testid="payment-return-fallback">
              {fallback.label}
            </ButtonLink>
            <Button type="button" variant="secondary" onClick={retry}>Try Again</Button>
          </div>
        }
      /> :
      errorKind ? <UnifiedCheckoutStatusCard title="Check Your Payment" body={unavailable}
        actions={
          <div className="flex flex-wrap items-center justify-center gap-3">
            <ButtonLink href={fallback.href} variant="primary" data-testid="payment-return-transient-fallback">
              {fallback.label}
            </ButtonLink>
            <Button type="button" variant="secondary" onClick={retry}>Try Again</Button>
          </div>
        } /> :
        <UnifiedCheckoutLoadingState title="Confirming Your Payment…" subtitle="Checking your payment status." />}
  </PageContainer>
}
