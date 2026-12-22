'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { useCart } from '@/components/cart/CartProvider'
import {
  completeCheckoutAttempt,
  describeCheckoutError,
  fetchCheckoutStatus,
  isValidCheckoutReturnRef,
  shouldAutoCompleteCapturedPending,
  shouldAutoPollCheckoutReturnState,
  type PublicCheckoutAttemptView,
} from '@/lib/cart-api'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { StoreApiError } from '@/lib/store-api'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const MAX_AUTO_POLLS = 10

export {
  isValidCheckoutReturnRef,
  shouldAutoCompleteCapturedPending,
  shouldAutoPollCheckoutReturnState,
}

export function CheckoutReturnClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { clearCartLocal } = useCart()

  const rawRefParam = searchParams.get('ref')?.trim() || null
  const validRefParam = isValidCheckoutReturnRef(rawRefParam) ? rawRefParam : null

  const [attempt, setAttempt] = useState<PublicCheckoutAttemptView | null>(null)
  const [busy, setBusy] = useState(true)
  const [missingSession, setMissingSession] = useState(false)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [pollCount, setPollCount] = useState(0)

  const initialTriggeredRef = useRef(false)
  const inFlightRef = useRef(false)
  const autoCompletedCapturedRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearPollTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const handleViewResult = useCallback(
    (view: PublicCheckoutAttemptView) => {
      setAttempt(view)
      setErrorMessage(null)
      setMissingSession(false)
      if (view.state === 'completed' && view.order) {
        clearPollTimer()
        clearCartLocal()
        router.replace('/checkout/success')
      }
    },
    [clearCartLocal, clearPollTimer, router]
  )

  const runComplete = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    setErrorMessage(null)
    try {
      const view = await completeCheckoutAttempt(validRefParam)
      handleViewResult(view)
    } catch (err) {
      if (
        err instanceof StoreApiError &&
        (err.code === 'CHECKOUT_SESSION_MISSING' ||
          err.code === 'ATTEMPT_NOT_FOUND' ||
          err.status === 404)
      ) {
        setMissingSession(true)
      } else {
        setErrorMessage(describeCheckoutError(err))
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }, [handleViewResult, validRefParam])

  const runStatusCheck = useCallback(async () => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    setErrorMessage(null)
    try {
      const view = await fetchCheckoutStatus(validRefParam)
      handleViewResult(view)
    } catch (err) {
      if (
        err instanceof StoreApiError &&
        (err.code === 'CHECKOUT_SESSION_MISSING' ||
          err.code === 'ATTEMPT_NOT_FOUND' ||
          err.status === 404)
      ) {
        setMissingSession(true)
      } else {
        setErrorMessage(describeCheckoutError(err))
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }, [handleViewResult, validRefParam])

  // Single-flight initial action on mount (safe under React StrictMode):
  // - ONLY auto-POST `complete` when a syntactically valid `ref` query param is present
  //   (matching the active `d4u_web_chk_v1` cookie server-side).
  // - Without a valid `ref`, run read-only `GET /account/api/checkout/status` and require
  //   an explicit user click to invoke `complete`.
  useEffect(() => {
    if (initialTriggeredRef.current) return
    initialTriggeredRef.current = true
    if (validRefParam) {
      void runComplete()
    } else {
      void runStatusCheck()
    }
    return () => clearPollTimer()
  }, [validRefParam, runComplete, runStatusCheck, clearPollTimer])

  // Auto-finalize once when status transitions to non-manual `captured_order_pending`
  // (only when arrived via valid ref; ref-less visits stay read-only until explicit user click).
  useEffect(() => {
    if (!attempt || !validRefParam) return
    if (!shouldAutoCompleteCapturedPending(attempt)) return
    if (autoCompletedCapturedRef.current === attempt.attempt_ref) return
    autoCompletedCapturedRef.current = attempt.attempt_ref
    void runComplete()
  }, [attempt, validRefParam, runComplete])

  // Bounded auto-polling for `initiating`, `verifying`, AND `awaiting_provider`
  // (closes the Oceanpayment post-redirect webhook race cleanly!).
  useEffect(() => {
    clearPollTimer()
    if (!attempt) return
    if (!shouldAutoPollCheckoutReturnState(attempt.state)) return
    if (pollCount >= MAX_AUTO_POLLS) return

    const delayMs = Math.max(
      2000,
      Math.min(10000, (attempt.retry_after_seconds ?? 2) * 1000)
    )
    timerRef.current = setTimeout(() => {
      setPollCount((c) => c + 1)
      void runStatusCheck()
    }, delayMs)

    return () => clearPollTimer()
  }, [attempt, pollCount, runStatusCheck, clearPollTimer])

  if (missingSession) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-return-missing">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111111]">
              <ShieldCheck className="h-5 w-5" strokeWidth={1.8} />
            </div>
            <div className="space-y-1.5">
              <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
                Checkout Session Not Found on This Browser
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                For your security, checkout recovery is tied to the browser where
                payment was started. If you completed payment on another device or
                browser tab, your order confirmation will arrive by email and
                appear in your 365D4U account.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3 pt-1">
            <ButtonLink href="/account/orders" variant="primary" size="md">
              View Order History
            </ButtonLink>
            <ButtonLink href="/checkout" variant="secondary" size="md">
              Return to Checkout
            </ButtonLink>
          </div>
          <p className="m-0 text-xs text-[#737373]">
            Need help confirming an order? Contact{' '}
            <a
              href={SITE_CONTACT_CONFIG.email.href}
              className="font-medium text-[#111111] underline"
            >
              {SITE_CONTACT_CONFIG.email.displayValue}
            </a>
            .
          </p>
        </Card>
      </PageContainer>
    )
  }

  if (busy && !attempt) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-12 text-center space-y-3" data-testid="checkout-return-loading">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
          <h1 className="m-0 text-lg font-semibold text-[#111111]">
            Confirming Your Payment…
          </h1>
          <p className="m-0 text-sm text-[#595959]">
            Please keep this page open while we verify settlement with the payment
            gateway.
          </p>
        </Card>
      </PageContainer>
    )
  }

  if (attempt?.klarna_approved || attempt?.afterpay_approved) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 text-center space-y-4" data-testid={attempt.afterpay_approved ? 'checkout-afterpay-approved' : 'checkout-klarna-approved'}>
          <CheckCircle2 className="mx-auto size-10 text-emerald-700" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Payment Approved</h1>
          <p>{attempt.afterpay_approved ? 'Afterpay' : 'Klarna'} has approved your payment of {formatMajorDecimalCurrency(attempt.amount, attempt.currency_code)}.
            No further payment is needed.</p>
          <p className="text-sm">Your order confirmation will be available once the payment is complete.</p>
          {errorMessage && <p role="status">We couldn’t refresh your payment status. Please check again shortly.</p>}
          <Button variant="secondary" loading={busy} disabled={busy} onClick={() => void runStatusCheck()}>
            Refresh Status
          </Button>
        </Card>
      </PageContainer>
    )
  }

  if (attempt?.state === 'captured_order_pending') {
    const needsManualReconciliation =
      attempt.failure_code === 'SALE_HOLD_RECONCILIATION_REQUIRED' ||
      attempt.failure_code === 'CART_CHANGED' ||
      attempt.failure_code === 'PAYMENT_SESSION_CHANGED'

    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-return-captured-pending">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#ecfdf5] text-[#15803d]">
              <CheckCircle2 className="h-5 w-5" strokeWidth={2} />
            </div>
            <div className="space-y-1.5">
              <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
                Payment Received · Finalizing Order
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                Your payment of{' '}
                <strong className="text-[#111111] tabular-nums">
                  {formatMajorDecimalCurrency(
                    attempt.amount,
                    attempt.currency_code
                  )}
                </strong>{' '}
                has been confirmed. We are finishing your order record — please do
                not submit a second payment.
              </p>
            </div>
          </div>

          {needsManualReconciliation ? (
            <Alert variant="warning" title="Concierge Reconciliation">
              Your payment is safely recorded, and our team needs to finish
              matching it to your order. Please email {SITE_CONTACT_CONFIG.email.displayValue} with
              reference <span className="font-mono">{attempt.attempt_ref}</span>.
            </Alert>
          ) : null}

          {errorMessage ? <Alert variant="danger">{errorMessage}</Alert> : null}

          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              size="md"
              loading={busy}
              onClick={() => void runComplete()}
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
              <span>Retry Order Finalization</span>
            </Button>
            <ButtonLink href="/account/orders" variant="secondary" size="md">
              Check Order History
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  if (
    attempt?.state === 'initiating' ||
    attempt?.state === 'verifying' ||
    (attempt?.state === 'awaiting_provider' && validRefParam && pollCount < MAX_AUTO_POLLS)
  ) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-return-verifying">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111111]">
              <Clock className="h-5 w-5" strokeWidth={1.8} />
            </div>
            <div className="space-y-1.5">
              <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
                Verifying Payment Status
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                We are waiting for final confirmation from the payment processor
                for{' '}
                <strong className="text-[#111111] tabular-nums">
                  {formatMajorDecimalCurrency(
                    attempt.amount,
                    attempt.currency_code
                  )}
                </strong>
                . This usually completes within a few seconds.
              </p>
            </div>
          </div>

          {errorMessage ? <Alert variant="danger">{errorMessage}</Alert> : null}

          <div className="flex flex-wrap gap-3">
            <Button
              variant="primary"
              size="md"
              loading={busy}
              onClick={() => void runStatusCheck()}
            >
              <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
              <span>Check Status Again</span>
            </Button>
            {attempt.state === 'awaiting_provider' && (
              <ButtonLink href="/checkout" variant="secondary" size="md">
                Change payment method
              </ButtonLink>
            )}
            {!validRefParam ? (
              <Button
                variant="secondary"
                size="md"
                loading={busy}
                data-testid="manual-complete-order-button"
                onClick={() => void runComplete()}
              >
                <span>Complete &amp; Verify Order</span>
              </Button>
            ) : null}
            <ButtonLink href="/account/orders" variant="secondary" size="md">
              Order History
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  if (
    attempt?.state === 'declined' ||
    attempt?.state === 'cancelled' ||
    attempt?.state === 'expired'
  ) {
    const title =
      attempt.state === 'declined'
        ? 'Payment Declined'
        : attempt.state === 'cancelled'
          ? 'Payment Cancelled'
          : 'Checkout Session Expired'
    const description =
      attempt.state === 'declined'
        ? 'Your card or payment provider declined this transaction. No order was created — your bag is still saved so you can try another method.'
        : attempt.state === 'cancelled'
          ? 'Payment was cancelled before capture. Your shopping bag is still saved below.'
          : 'This checkout session timed out before confirmation. Please return to checkout to review your bag.'

    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-return-failed">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#fef2f2] text-[#b91c1c]">
              <AlertTriangle className="h-5 w-5" strokeWidth={1.8} />
            </div>
            <div className="space-y-1.5">
              <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
                {title}
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                {description}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-3">
            <ButtonLink href="/checkout" variant="primary" size="md">
              Return to Checkout
            </ButtonLink>
            <ButtonLink href="/cart" variant="secondary" size="md">
              Review Shopping Bag
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  return (
    <PageContainer width="narrow">
      <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-return-awaiting">
        <div className="space-y-2">
          <h1 className="m-0 font-serif-luxury text-2xl font-semibold text-[#111111]">
            Payment Confirmation Pending
          </h1>
          <p className="m-0 text-sm text-[#595959] leading-relaxed">
            {errorMessage ||
              'Your payment has not yet been confirmed by the payment provider. You can check again or return to checkout.'}
          </p>
        </div>

        <div className="flex flex-wrap gap-3">
          <Button
            variant="primary"
            size="md"
            loading={busy}
            data-testid="manual-complete-order-button"
            onClick={() => void runComplete()}
          >
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
            <span>
              {validRefParam ? 'Check Status Again' : 'Complete & Verify Order'}
            </span>
          </Button>
          <ButtonLink href="/checkout" variant="secondary" size="md">
            Return to Checkout
          </ButtonLink>
        </div>
      </Card>
    </PageContainer>
  )
}
