'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  AlertTriangle,
  CheckCircle2,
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
import { formatMajorDecimalCurrency, parseMajorToCents } from '@/lib/format'
import { StoreApiError } from '@/lib/store-api'
import { safeTrackPaymentAttemptFailed } from '@/lib/tracking'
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

function isConfirmedPaidReturnView(view: ReturnView | null | undefined): boolean {
  if (!view) return false
  return Boolean(
    (view.state === 'completed' && view.order) ||
      view.state === 'captured_order_pending' ||
      view.klarna_approved ||
      view.afterpay_approved
  )
}

function isExplicitRetryableFailure(view: ReturnView | null | undefined): boolean {
  if (!view) return false
  return Boolean(
    view.safe_to_retry === true &&
      (view.state === 'declined' || view.state === 'cancelled' || view.state === 'expired')
  )
}

function shouldPollConfirmedReturnView(view: ReturnView | null | undefined): boolean {
  if (!view || view.state === 'completed') return false
  if (view.state === 'captured_order_pending') {
    return !view.attempt_ref || shouldAutoCompleteCapturedPending(view)
  }
  return Boolean((view.klarna_approved || view.afterpay_approved) && view.attempt_ref)
}

function buildReturnToCheckoutHref(ref?: string | null): string {
  return isValidCheckoutReturnRef(ref)
    ? `/checkout?return_ref=${encodeURIComponent(ref.trim())}`
    : '/checkout'
}

export {
  isValidCheckoutReturnRef,
  shouldAutoCompleteCapturedPending,
  shouldAutoPollCheckoutReturnState,
}

export function CheckoutReturnClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const { cart, clearCartLocal } = useCart()
  const activeCartId = useRef(cart?.id)
  activeCartId.current = cart?.id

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

  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const initialTriggeredRef = useRef(false)
  const inFlightRef = useRef(false)
  const redirectedRef = useRef(false)
  const reportedFailureRef = useRef<string | null>(null)
  const autoCompletedCapturedRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const reportReturnFailureOnce = useCallback(
    (
      dedupKey: string,
      params: {
        provider?: unknown
        failureStage: 'gateway_declined' | 'gateway_cancelled' | 'returned_unpaid'
        failureCode: 'declined' | 'expired' | 'cancelled' | 'returned_unpaid'
        amount?: string | null
        currency?: string | null
        cartId?: string | null
      }
    ) => {
      if (reportedFailureRef.current === dedupKey) return
      reportedFailureRef.current = dedupKey
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'standard',
        provider: params.provider,
        failureStage: params.failureStage,
        failureCode: params.failureCode,
        amountCents: params.amount ? parseMajorToCents(params.amount, { allowZero: true }) : null,
        currency: params.currency,
        attemptScopeKey: params.cartId ? `cart:${params.cartId}` : undefined,
      })
    },
    []
  )

  const resolvedReturnRef =
    validRefParam ??
    (attempt && 'attempt_ref' in attempt && isValidCheckoutReturnRef(attempt.attempt_ref)
      ? attempt.attempt_ref
      : null)
  const returnCheckoutHref = buildReturnToCheckoutHref(resolvedReturnRef)

  const clearPollTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const redirectOnce = useCallback(
    (href: string) => {
      if (!mounted.current || redirectedRef.current) return
      redirectedRef.current = true
      clearPollTimer()
      router.replace(href)
    },
    [clearPollTimer, router]
  )

  const handleViewResult = useCallback(
    (view: PublicCheckoutAttemptView) => {
      if (!mounted.current) return
      if (attempt?.state === 'captured_order_pending' && view.state !== 'completed' &&
          view.state !== 'captured_order_pending') return
      setAttempt(view)
      setErrorMessage(null)
      setMissingSession(false)
      if (view.state === 'completed' && view.order) {
        clearPollTimer()
        if (view.cart_id) {
          clearCheckoutDraft({ kind: 'cart', target: view.cart_id })
        }
        if (view.cart_id && view.cart_id === activeCartId.current) clearCartLocal()
        redirectOnce('/checkout/success')
        return
      }
      if (isConfirmedPaidReturnView(view)) {
        return
      }
      if (isExplicitRetryableFailure(view)) {
        if (view.state === 'cancelled') {
          reportReturnFailureOnce(view.attempt_ref || validRefParam || 'cancelled', {
            provider: view.provider_id ?? (cancelled ? 'pp_paypal_paypal' : undefined),
            failureStage: 'gateway_cancelled',
            failureCode: 'cancelled',
            amount: view.amount,
            currency: view.currency_code,
            cartId: view.cart_id,
          })
          redirectOnce('/checkout')
        } else {
          reportReturnFailureOnce(view.attempt_ref || validRefParam || view.state, {
            provider: view.provider_id,
            failureStage: 'gateway_declined',
            failureCode: view.state === 'expired' ? 'expired' : 'declined',
            amount: view.amount,
            currency: view.currency_code,
            cartId: view.cart_id,
          })
        }
        return
      }
      const nextRef = isValidCheckoutReturnRef(view.attempt_ref)
        ? view.attempt_ref
        : validRefParam
      reportReturnFailureOnce(nextRef || 'returned_unpaid', {
        provider: view.provider_id ?? (cancelled ? 'pp_paypal_paypal' : undefined),
        failureStage: cancelled ? 'gateway_cancelled' : 'returned_unpaid',
        failureCode: cancelled ? 'cancelled' : 'returned_unpaid',
        amount: view.amount,
        currency: view.currency_code,
        cartId: view.cart_id,
      })
      redirectOnce(buildReturnToCheckoutHref(nextRef))
    },
    [attempt, cancelled, clearCartLocal, clearPollTimer, redirectOnce, reportReturnFailureOnce, validRefParam]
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
      if (!mounted.current) return
      if (attempt?.state === 'captured_order_pending' && result.state !== 'completed' &&
          result.state !== 'captured_order_pending') return
      setMissingSession(false)
      setAttempt(result)
      if (result.state === 'cancelled' && result.safe_to_retry) {
        reportReturnFailureOnce(validRefParam || 'stateless_cancelled', {
          provider: cancelled ? 'pp_paypal_paypal' : undefined,
          failureStage: 'gateway_cancelled',
          failureCode: 'cancelled',
          amount: result.amount,
          currency: result.currency_code,
        })
        redirectOnce('/checkout')
        return
      }
      if (isExplicitRetryableFailure(result)) {
        reportReturnFailureOnce(validRefParam || `stateless_${result.state}`, {
          failureStage: 'gateway_declined',
          failureCode: result.state === 'expired' ? 'expired' : 'declined',
          amount: result.amount,
          currency: result.currency_code,
        })
        return
      }
      if (!isConfirmedPaidReturnView(result)) {
        reportReturnFailureOnce(validRefParam || 'stateless_returned_unpaid', {
          provider: cancelled ? 'pp_paypal_paypal' : undefined,
          failureStage: cancelled ? 'gateway_cancelled' : 'returned_unpaid',
          failureCode: cancelled ? 'cancelled' : 'returned_unpaid',
          amount: result.amount,
          currency: result.currency_code,
        })
        redirectOnce(buildReturnToCheckoutHref(validRefParam))
      }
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
          if (!mounted.current) return
          if (rt || !isMissingAttempt(err)) throw err
          // A dropped create response may still have an authenticated prepare.
          // Retry only the read, always for this exact payment.
          autoCompletedCapturedRef.current = ref
        }
      }
      handleViewResult(await fetchCheckoutStatus(ref))
    } catch (err) {
      if (!mounted.current) return
      if (isMissingAttempt(err)) {
        clearPollTimer()
        // A successful return clears the checkout cookie. Only trust the signed
        // receipt for this ref, never the most recent order from a different bag.
        const receipt = ref && await fetchCheckoutReceipt().catch(() => null)
        if (!mounted.current) return
        if (receipt && receipt.order?.attempt_ref === ref) {
          redirectOnce('/checkout/success')
          return
        }
        if (rt && !stateless.current) {
          try {
            await readReturn(rt)
            return
          } catch (fallbackError) {
            if (!isMissingAttempt(fallbackError)) {
              if (isConfirmedPaidReturnView(attempt)) {
                setErrorMessage(describeCheckoutError(fallbackError))
              } else {
                redirectOnce(buildReturnToCheckoutHref(ref))
              }
              return
            }
          }
        }
        if (isConfirmedPaidReturnView(attempt)) {
          setErrorMessage('We could not refresh this payment. Please do not pay again.')
        } else {
          if (missingSession) setErrorMessage('We still can’t verify this payment. If you submitted it, please contact support before trying again.')
          setMissingSession(true)
        }
      } else if (isConfirmedPaidReturnView(attempt)) {
        setErrorMessage(describeCheckoutError(err))
      } else {
        redirectOnce(buildReturnToCheckoutHref(ref))
      }
    } finally {
      inFlightRef.current = false
      setBusy(false)
    }
  }, [attempt, clearPollTimer, handleViewResult, missingSession, redirectOnce, reportReturnFailureOnce, validRefParam, rt, providerToken, cancelled])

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

  // Bounded auto-polling ONLY for confirmed captured / approved payments
  // awaiting final order creation (`captured_order_pending` / approved BNPL).
  useEffect(() => {
    clearPollTimer()
    if (!attempt || missingSession) return
    if (!shouldPollConfirmedReturnView(attempt)) return
    if (pollCount >= MAX_AUTO_POLLS) return

    const delayMs = Math.max(
      2000,
      Math.min(10000, (attempt.retry_after_seconds ?? 2) * 1000)
    )
    timerRef.current = setTimeout(() => {
      setPollCount((c) => c + 1)
      if (
        attempt.state === 'captured_order_pending' &&
        validRefParam &&
        attempt.attempt_ref === validRefParam &&
        shouldAutoCompleteCapturedPending(attempt)
      ) {
        void runComplete()
      } else {
        void runStatusCheck()
      }
    }, delayMs)

    return () => clearPollTimer()
  }, [attempt, missingSession, pollCount, validRefParam, runComplete, runStatusCheck, clearPollTimer])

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
        <Card padding="lg" className="my-12 text-center space-y-4" data-testid="checkout-return-loading">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
          <div className="space-y-1.5">
            <h1 className="m-0 text-lg font-semibold text-[#111111]">
              Confirming Your Payment…
            </h1>
            <p className="m-0 text-sm text-[#595959]">
              Checking your payment status. You can also return to checkout at any time.
            </p>
          </div>
          <div className="pt-1">
            <ButtonLink href={returnCheckoutHref} variant="secondary" size="md">
              Return to Checkout
            </ButtonLink>
          </div>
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

  if (attempt && isExplicitRetryableFailure(attempt)) {
    if (attempt.state === 'cancelled') return null
    const title =
      attempt.state === 'declined'
        ? 'Payment Declined'
        : 'Checkout Session Expired'
    const description =
      attempt.state === 'declined'
        ? 'Your provider declined this payment. You were not charged. You can try another method.'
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
      <Card padding="lg" className="my-12 text-center space-y-4" data-testid="checkout-return-redirecting">
        <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#e5e5e5] border-t-[#111111] animate-spin" />
        <div className="space-y-1.5">
          <h1 className="m-0 text-lg font-semibold text-[#111111]">
            Returning to Checkout…
          </h1>
          <p className="m-0 text-sm text-[#595959]">
            Your shopping bag and checkout details are saved.
          </p>
        </div>
        <div className="pt-1">
          <ButtonLink href={returnCheckoutHref} variant="primary" size="md">
            Return to Checkout
          </ButtonLink>
        </div>
      </Card>
    </PageContainer>
  )
}
