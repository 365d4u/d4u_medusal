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
import { clearCheckoutDraft } from '@/lib/checkout-draft'
import {
  completeCheckoutAttempt,
  confirmCheckoutReturn,
  type CheckoutReturnSummary,
  describeCheckoutError,
  fetchCheckoutReceipt,
  fetchCheckoutStatus,
  isValidCheckoutReturnRef,
  shouldAutoCompleteCapturedPending,
  shouldAutoPollCheckoutReturnState,
  type PublicCheckoutAttemptView,
} from '@/lib/cart-api'
import { checkoutProviderToken, checkoutReturnToken } from '@/lib/checkout-return'
import { formatMajorDecimalCurrency } from '@/lib/format'
import { StoreApiError } from '@/lib/store-api'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

const MAX_AUTO_POLLS = 10
type ReturnView = PublicCheckoutAttemptView | (CheckoutReturnSummary & {
  attempt_ref?: never
  failure_code?: never
  provider_id?: never
})

function isMissingAttempt(err: unknown) {
  return err instanceof StoreApiError &&
    (err.code === 'CHECKOUT_SESSION_MISSING' || err.code === 'ATTEMPT_NOT_FOUND' || err.status === 404)
}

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

  const rawToken = searchParams.get('rt')
  const rt = rawToken && checkoutReturnToken.test(rawToken) ? rawToken : null
  const providerToken = searchParams.get('token')
  const cancelled = searchParams.get('cancelled') === '1'
  const stateless = useRef(false)

  const [attempt, setAttempt] = useState<ReturnView | null>(null)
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
        if (view.cart_id) {
          clearCheckoutDraft({ kind: 'cart', target: view.cart_id })
        }
        clearCartLocal()
        router.replace('/checkout/success')
      }
    },
    [clearCartLocal, clearPollTimer, router]
  )

  const run = useCallback(async (complete: boolean) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    setBusy(true)
    setErrorMessage(null)
    const ref = validRefParam ?? attempt?.attempt_ref
    const readReturn = async (token: string) => {
      stateless.current = true
      const result = await confirmCheckoutReturn({
        rt: token,
        ...(cancelled ? { cancelled: true } : providerToken && checkoutProviderToken.test(providerToken)
          ? { provider_token: providerToken } : {}),
      })
      setMissingSession(false)
      setAttempt(result)
      if (cancelled && result.state === 'cancelled' && result.safe_to_retry)
        router.replace('/checkout?cancelled=1')
    }
    try {
      // A token-only URL must never inspect or clear another bag's cookie.
      if (rt && (!ref || cancelled || stateless.current)) {
        await readReturn(rt)
        return
      }
      if (complete && ref) {
        try {
          const result = await completeCheckoutAttempt(ref)
          if (result.state === 'captured_order_pending') autoCompletedCapturedRef.current = ref
          handleViewResult(result)
          return
        } catch (err) {
          if (rt || !isMissingAttempt(err)) throw err
          // A dropped create response may still have an authenticated prepare.
          // Retry only the read, always for this exact payment.
          autoCompletedCapturedRef.current = ref
        }
      }
      handleViewResult(await fetchCheckoutStatus(ref))
    } catch (err) {
      if (isMissingAttempt(err)) {
        clearPollTimer()
        // A successful return clears the checkout cookie. Only trust the signed
        // receipt for this ref, never the most recent order from a different bag.
        const receipt = ref && await fetchCheckoutReceipt().catch(() => null)
        if (receipt && receipt.order?.attempt_ref === ref) {
          router.replace('/checkout/success')
          return
        }
        if (rt && !stateless.current) {
          try {
            await readReturn(rt)
            return
          } catch (fallbackError) {
            if (!isMissingAttempt(fallbackError)) {
              setErrorMessage(describeCheckoutError(fallbackError))
              return
            }
          }
        }
        if (attempt?.klarna_approved || attempt?.afterpay_approved || attempt?.state === 'captured_order_pending') {
          setErrorMessage('We could not refresh this payment. Please do not pay again.')
        } else {
          if (missingSession) setErrorMessage('We still can’t verify this payment. If you submitted it, please contact support before trying again.')
          setMissingSession(true)
        }
      } else {
        setErrorMessage(describeCheckoutError(err))
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }, [attempt, clearPollTimer, handleViewResult, missingSession, router, validRefParam, rt, providerToken, cancelled])

  const runStatusCheck = useCallback(() => run(false), [run])
  const runComplete = useCallback(() => run(true), [run])

  // Single-flight initial action on mount (safe under React StrictMode):
  // - ONLY auto-POST `complete` when a syntactically valid `ref` query param is present
  //   (matching the active `d4u_web_chk_v1` cookie server-side).
  // - Without a valid ref, start with a read-only status check.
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
  // only for the original return ref.
  useEffect(() => {
    if (!attempt || !validRefParam || attempt.attempt_ref !== validRefParam) return
    if (!shouldAutoCompleteCapturedPending(attempt)) return
    if (autoCompletedCapturedRef.current === attempt.attempt_ref) return
    autoCompletedCapturedRef.current = attempt.attempt_ref
    void runComplete()
  }, [attempt, validRefParam, runComplete])

  // Bounded auto-polling for `initiating`, `verifying`, AND `awaiting_provider`
  // (closes the Oceanpayment post-redirect webhook race cleanly!).
  useEffect(() => {
    clearPollTimer()
    if (!attempt || missingSession) return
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
  }, [attempt, missingSession, pollCount, runStatusCheck, clearPollTimer])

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
                Did you submit a payment?
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                We couldn’t verify a payment in this browser. If you haven’t paid,
                you can return to checkout. If you submitted a payment or are unsure,
                please don’t pay again. Check your email or use the browser where you started.
              </p>
            </div>
          </div>

          {errorMessage && <Alert variant="warning">{errorMessage}</Alert>}
          <div className="flex flex-wrap gap-3 pt-1">
            <ButtonLink href="/checkout" variant="primary" size="md">
              I haven’t paid · Return to checkout
            </ButtonLink>
            <Button variant="secondary" size="md" disabled={busy} loading={busy} onClick={() => void runStatusCheck()}>
              Check payment status
            </Button>
            <ButtonLink href="/account/orders" variant="secondary" size="md">
              View order history
            </ButtonLink>
          </div>
          <p className="m-0 text-xs text-[#737373]">
            Still unsure? Send your checkout email and payment time to{' '}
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

  if (attempt?.state === 'completed' && attempt.order && !attempt.attempt_ref) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 text-center space-y-4" data-testid="checkout-return-confirmed">
          <CheckCircle2 className="mx-auto size-10 text-emerald-700" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Order Confirmed</h1>
          <p>Order #{attempt.order.display_id} · {formatMajorDecimalCurrency(attempt.order.total, attempt.order.currency_code)}</p>
          <p>We’ll send your order confirmation by email.</p>
        </Card>
      </PageContainer>
    )
  }

  if (attempt?.klarna_approved || attempt?.afterpay_approved ||
      (attempt?.state === 'captured_order_pending' && !attempt.attempt_ref)) {
    return (
      <PageContainer width="narrow">
        <Card padding="lg" className="my-10 text-center space-y-4" data-testid={attempt.afterpay_approved ? 'checkout-afterpay-approved' : attempt.klarna_approved ? 'checkout-klarna-approved' : 'checkout-return-captured-pending'}>
          <CheckCircle2 className="mx-auto size-10 text-emerald-700" aria-hidden="true" />
          <h1 className="text-2xl font-bold">Payment Approved</h1>
          <p>{attempt.afterpay_approved ? 'Afterpay · ' : attempt.klarna_approved ? 'Klarna · ' : ''}
            {formatMajorDecimalCurrency(attempt.amount, attempt.currency_code)}</p>
          <p>No further payment is needed.</p>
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
                Payment Approved
              </h1>
              <p className="m-0 text-sm text-[#595959] leading-relaxed">
                Your payment of{' '}
                <strong className="text-[#111111] tabular-nums">
                  {formatMajorDecimalCurrency(
                    attempt.amount,
                    attempt.currency_code
                  )}
                </strong>{' '}
                has been confirmed. No further payment is needed.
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

  // A verified read may have restored a lost PayPal binding. Only a shopper's
  // explicit action can finish that same order after the initial return.
  const canFinishPayPal = attempt?.state === 'awaiting_provider' &&
    attempt.attempt_ref === validRefParam && attempt.provider_id === 'pp_paypal_paypal'
  if (
    attempt?.state === 'initiating' ||
    attempt?.state === 'verifying' ||
    (attempt?.state === 'awaiting_provider' && validRefParam && !canFinishPayPal && pollCount < MAX_AUTO_POLLS)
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
                . Please don’t pay again while we check.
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
            <ButtonLink href="/account/orders" variant="secondary" size="md">
              Order History
            </ButtonLink>
          </div>
          {pollCount >= MAX_AUTO_POLLS && (
            <p className="text-sm">Still waiting? Contact{' '}
              <a className="underline" href={SITE_CONTACT_CONFIG.email.href}>{SITE_CONTACT_CONFIG.email.displayValue}</a>
              {' with your checkout email and payment time.'}
            </p>
          )}
        </Card>
      </PageContainer>
    )
  }

  if (attempt?.safe_to_retry === true && (
    attempt.state === 'declined' || attempt.state === 'cancelled' || attempt.state === 'expired'
  )) {
    const title =
      attempt.state === 'declined'
        ? 'Payment Declined'
        : attempt.state === 'cancelled'
          ? 'Payment Cancelled'
          : 'Checkout Session Expired'
    const description =
      attempt.state === 'declined'
        ? 'Your provider declined this payment. You were not charged. You can try another method.'
        : attempt.state === 'cancelled'
          ? 'Payment was cancelled. You were not charged.'
          : 'This payment expired without a charge. You can return to checkout.'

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
            We couldn’t confirm the outcome yet. Please don’t pay again. Check the status or contact{' '}
            <a className="underline" href={SITE_CONTACT_CONFIG.email.href}>{SITE_CONTACT_CONFIG.email.displayValue}</a>.
          </p>
          {errorMessage && <Alert variant="warning">{errorMessage}</Alert>}
        </div>

        <div className="flex flex-wrap gap-3">
          {canFinishPayPal && (
            <Button variant="secondary" size="md" disabled={busy} onClick={() => void runComplete()}>
              Finish this PayPal order
            </Button>
          )}
          <Button
            variant="primary"
            size="md"
            loading={busy}
            disabled={busy}
            onClick={() => void runStatusCheck()}
          >
            <RefreshCw className="h-4 w-4" strokeWidth={1.8} />
            <span>Check payment status</span>
          </Button>
          <ButtonLink href="/account/orders" variant="secondary" size="md">
            View order history
          </ButtonLink>
          {(attempt?.state === 'expired' || attempt?.state === 'awaiting_provider') && (
            <ButtonLink href="/checkout" variant="secondary" size="md">
              Review unfinished payment
            </ButtonLink>
          )}
        </div>
      </Card>
    </PageContainer>
  )
}
