'use client'

import { useEffect, useRef, useState } from 'react'
import { CheckCircle2 } from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { installmentMethod } from '@/lib/installments'
import { isInternalPaymentRef } from '@/lib/store-api'
import { approved, confirmPayment, failedPayment, paymentReturnParams, PaymentRequestError, takeDeparture, unavailable, type PaymentView } from '@/lib/unified-payment'
import { isSafeInvoicePaymentPath } from '@/lib/invoice-return-redirect'
import { safeTrackPaymentAttemptFailed, type PaymentFailureCode, type PaymentFailureStage, type PaymentOrderSource } from '@/lib/tracking'
import { UnifiedCheckoutLoadingState, UnifiedCheckoutStatusCard } from './UnifiedCheckoutLayout'

const SAFE_CARD_PATH_RE = /^\/pay\/[\w-]{43}$/
const INTERNAL_ORDER_PREFIX_RE = /^(?:CC[_-]|CO[_-]|CART[_-]|INV[_-]|UPI[_-]|ORDER[_-]|PAYSES[_-])/i

export function resolveReturnFallback(paymentPath?: string | null): { href: string; label: string } {
  if (paymentPath && (isSafeInvoicePaymentPath(paymentPath) || SAFE_CARD_PATH_RE.test(paymentPath))) {
    return { href: paymentPath, label: 'Return to Payment Page' }
  }
  return { href: '/checkout', label: 'Return to Checkout' }
}

export function formatApprovedChannelLabel(channel?: string | null): string {
  const fromProvider = installmentMethod(channel)
  if (fromProvider) return fromProvider
  switch ((channel ?? '').trim().toLowerCase()) {
    case 'klarna':
      return 'Klarna'
    case 'afterpay':
      return 'Afterpay'
    default:
      return 'Installment'
  }
}

export function formatApprovedAmount(amountCents: number, currencyCode: string): string {
  const code = (currencyCode || 'usd').trim().toUpperCase()
  const formatted = formatMajorDecimalCurrency((amountCents / 100).toFixed(2), code)
  return formatted.includes(code) ? formatted : `${formatted} ${code}`
}

export function sanitizeApprovedOrderReference(orderReference?: string | null): string | null {
  if (typeof orderReference !== 'string') return null
  const trimmed = orderReference.trim()
  if (!trimmed) return null
  const bare = trimmed.replace(/^Order\s+/i, '').trim()
  const bareNoHash = bare.replace(/^#/, '').trim()
  if (!bareNoHash || isInternalPaymentRef(bareNoHash) || INTERNAL_ORDER_PREFIX_RE.test(bareNoHash)) {
    return null
  }
  if (/^\d+$/.test(bareNoHash)) return `Order #${bareNoHash}`
  return trimmed.startsWith('Order ') ? trimmed : `Order ${bare}`
}

export interface InstallmentApprovedCardProps {
  channel?: string | null
  amountCents: number
  currencyCode: string
  orderReference?: string | null
  testId?: string
}

export function InstallmentApprovedCard({
  channel,
  amountCents,
  currencyCode,
  orderReference,
  testId = 'payment-progress',
}: InstallmentApprovedCardProps) {
  const channelLabel = formatApprovedChannelLabel(channel)
  const amountLabel = formatApprovedAmount(amountCents, currencyCode)
  const safeOrderRef = sanitizeApprovedOrderReference(orderReference)

  return (
    <div
      className="mx-auto max-w-2xl min-w-0"
      data-testid={testId}
      data-payment-clearing="ocean_80000"
    >
      <Card
        padding="lg"
        className="my-4 sm:my-8 rounded-2xl border-[#E5E2DC] space-y-6 min-w-0 overflow-hidden"
      >
        <div className="text-center space-y-3 border-b border-[#E5E2DC] pb-6">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
            <CheckCircle2 className="h-7 w-7" strokeWidth={2} aria-hidden="true" />
          </div>
          <div className="flex justify-center">
            <Badge variant="success">Payment Approved</Badge>
          </div>
          <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#0B0B0B]">
            Thank You! Your Payment Is Confirmed
          </h1>
          <p className="m-0 text-sm text-[#595959] max-w-lg mx-auto leading-relaxed">
            Your {channelLabel} payment has been approved. No further action is needed — final bank
            settlement completes automatically within 1–4 hours, and your official receipt will be
            emailed once cleared.
          </p>
        </div>

        <section
          aria-label="Approved payment summary"
          className="rounded-xl bg-[#F7F6F3] p-5 text-sm"
        >
          <dl className="m-0 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {safeOrderRef ? (
              <div>
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                  Order Reference
                </dt>
                <dd
                  data-testid="approved-order-reference"
                  className="m-0 mt-1 text-base font-semibold text-[#0B0B0B] tabular-nums"
                >
                  {safeOrderRef}
                </dd>
              </div>
            ) : null}
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Payment Method
              </dt>
              <dd className="m-0 mt-1 text-base font-semibold text-[#0B0B0B]">
                {channelLabel}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Amount Approved
              </dt>
              <dd
                data-testid="approved-amount"
                className="m-0 mt-1 text-base font-semibold text-[#0B0B0B] tabular-nums"
              >
                {amountLabel}
              </dd>
            </div>
            <div>
              <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                Status
              </dt>
              <dd className="m-0 mt-1">
                <Badge variant="success">Approved · Auto-Settling</Badge>
              </dd>
            </div>
            {!safeOrderRef ? (
              <div>
                <dt className="text-xs font-medium uppercase tracking-[0.1em] text-[#737373]">
                  Settlement
                </dt>
                <dd className="m-0 mt-1 font-medium text-[#595959]">
                  Automatic (1–4 hours)
                </dd>
              </div>
            ) : null}
          </dl>
        </section>

        <div className="space-y-4 pt-1 text-center">
          <div className="flex flex-col sm:flex-row justify-center gap-3">
            <ButtonLink
              href="/"
              variant="primary"
              size="md"
              className="w-full sm:w-auto"
            >
              Continue Shopping
            </ButtonLink>
          </div>
          <p className="m-0 text-sm text-[#595959]">
            Need assistance with your order?{' '}
            <a
              href="/contact"
              className="font-semibold text-[#0B0B0B] underline underline-offset-2"
            >
              Message Us
            </a>
          </p>
        </div>
      </Card>
    </div>
  )
}

export function PaymentProgress({
  view,
  refresh,
  orderReference,
}: {
  view: PaymentView
  refresh: () => void
  orderReference?: string | null
}) {
  if (view.status === 'awaiting_clearing' && view.clearing_kind === 'ocean_80000') {
    return (
      <InstallmentApprovedCard
        channel={view.channel}
        amountCents={view.amount_cents}
        currencyCode={view.currency_code}
        orderReference={orderReference ?? view.receipt?.display_ref ?? null}
      />
    )
  }
  const paypalPending =
    view.status === 'awaiting_clearing' && view.clearing_kind === 'paypal_pending'
  const settled = view.status === 'settled'
  const title = paypalPending
    ? 'Your Payment Is Being Processed'
    : settled
      ? 'Payment Received'
      : view.safe_to_retry
        ? 'Payment Not Completed'
        : 'Confirming Your Payment'
  return <UnifiedCheckoutStatusCard
    testId="payment-progress"
    badge={
      paypalPending
        ? { label: 'Payment Pending', variant: 'warning' }
        : settled
          ? { label: title, variant: 'success' }
          : undefined
    }
    title={paypalPending ? 'Your Payment Is Being Processed' : settled ? 'Thank You' : title}
    body={paypalPending ? 'Your PayPal payment is still clearing. We’ll email you once it clears. No further payment is needed.'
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
