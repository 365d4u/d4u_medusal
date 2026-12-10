'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { formatMilestoneFundingLabel } from '@/lib/format'
import {
  capturePaymentIntent,
  clearCustomerSessionIfMatches,
  clearPaymentAttempt,
  clearPaymentContext,
  describeStoreError,
  getCustomerToken,
  isCombinedCardCaptureReceipt,
  resolvePaymentContext,
  SESSION_CHANGE_EVENT,
  StoreApiError,
  type CaptureIntentResponse,
  type PendingPaymentContext,
} from '@/lib/store-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { CustomerSignInCard } from './CustomerSignInCard'

type ReturnPhase =
  | 'verifying'
  | 'settled'
  | 'pending'
  | 'refunded'
  | 'unallocated'
  | 'auth_required'
  | 'missing_session'
  | 'error'

function cleanupMatchedPayment(ctx: PendingPaymentContext | null): void {
  if (!ctx) return
  clearPaymentContext(ctx)
  if (ctx.target === 'card' && ctx.card_no) {
    clearPaymentAttempt(`card:${ctx.card_no}`, { returnRef: ctx.ref })
  } else if (ctx.target === 'order' && ctx.order_id) {
    clearPaymentAttempt(`order:${ctx.order_id}`, { returnRef: ctx.ref })
  }
}

export function PaymentReturnClient() {
  const searchParams = useSearchParams()
  const queryIntentId = searchParams.get('intent_id')
  const queryRef = searchParams.get('ref')
  const queryTarget = searchParams.get('target')
  const queryOrderId = searchParams.get('order_id')

  const lookupKey = `${queryIntentId ?? ''}|${queryRef ?? ''}|${queryTarget ?? ''}|${queryOrderId ?? ''}`

  const [phase, setPhase] = useState<ReturnPhase>('verifying')
  const [context, setContext] = useState<PendingPaymentContext | null>(null)
  const [receipt, setReceipt] = useState<CaptureIntentResponse | null>(null)
  const [message, setMessage] = useState<string>('')
  const [savedCardToken, setSavedCardToken] = useState<string | null>(null)
  const [savedOrderId, setSavedOrderId] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)

  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const settledKeyRef = useRef<string | null>(null)
  const activeTokenRef = useRef<string | null>(null)
  const isCardFlowRef = useRef<boolean>(queryTarget === 'card')

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const verifyCapture = useCallback(
    async (overrideBearerToken?: string) => {
      // Never overwrite an already settled confirmation for the exact same lookupKey.
      if (settledKeyRef.current === lookupKey) {
        return
      }

      const seq = ++requestSeqRef.current
      isCardFlowRef.current = queryTarget === 'card'
      setRetrying(true)
      setPhase('verifying')
      setMessage('')

      // Strict exact-match lookup: empty query or conflicting ref/intent_id returns null.
      // Never trust URL success flags (e.g. payment_status=1); always confirm via /capture.
      const ctx = resolvePaymentContext({
        intentId: queryIntentId,
        ref: queryRef,
      })

      if (!mountedRef.current || requestSeqRef.current !== seq) return

      setContext(ctx)
      setSavedCardToken(ctx?.card_token ?? null)
      setSavedOrderId(ctx?.order_id ?? (queryTarget === 'order' ? queryOrderId : null))

      if (!ctx) {
        setPhase('missing_session')
        setRetrying(false)
        return
      }

      const effectiveIntentId = ctx.intent_id
      const isCardFlow = ctx.target === 'card'
      isCardFlowRef.current = isCardFlow
      const cardToken = ctx.card_token ?? null
      const bearerToken = overrideBearerToken ?? getCustomerToken()

      if (!isCardFlow) {
        activeTokenRef.current = bearerToken
      }

      if (isCardFlow && !cardToken) {
        setPhase('missing_session')
        setRetrying(false)
        return
      }

      if (!isCardFlow && !bearerToken) {
        setPhase('auth_required')
        setMessage(
          'Please sign in to confirm this payment and update your custom order balance.'
        )
        setRetrying(false)
        return
      }

      const auth = isCardFlow
        ? ({ kind: 'card', cardToken: cardToken! } as const)
        : ({ kind: 'customer', bearerToken: bearerToken! } as const)

      try {
        const captured = await capturePaymentIntent(effectiveIntentId, auth)
        if (
          !mountedRef.current ||
          requestSeqRef.current !== seq ||
          (!isCardFlow && getCustomerToken() !== bearerToken)
        ) {
          return
        }

        settledKeyRef.current = lookupKey
        setReceipt(captured)
        setPhase('settled')
        cleanupMatchedPayment(ctx)
      } catch (err) {
        if (
          !mountedRef.current ||
          requestSeqRef.current !== seq ||
          (!isCardFlow && getCustomerToken() !== bearerToken)
        ) {
          return
        }
        if (settledKeyRef.current === lookupKey) return

        if (err instanceof StoreApiError) {
          if (err.status === 401 && !isCardFlow && bearerToken) {
            // Only clear the expired JWT if still active; preserve ctx & intent_id for inline re-auth.
            activeTokenRef.current = null
            clearCustomerSessionIfMatches(bearerToken)
            setPhase('auth_required')
            setMessage(
              'Your session expired while completing checkout. Sign in again to continue confirming this authorized payment.'
            )
            return
          }
          if (
            err.code === 'PAYMENT_PENDING' ||
            err.code === 'SESSION_NOT_READY'
          ) {
            setPhase('pending')
            setMessage(describeStoreError(err, { phase: 'capture' }))
            return
          }
          if (err.code === 'CAPTURE_REFUNDED') {
            setPhase('refunded')
            setMessage(describeStoreError(err, { phase: 'capture' }))
            cleanupMatchedPayment(ctx)
            return
          }
          if (err.code === 'UNALLOCATED_NEEDS_REFUND') {
            setPhase('unallocated')
            setMessage(describeStoreError(err, { phase: 'capture' }))
            cleanupMatchedPayment(ctx)
            return
          }
        }

        setPhase('error')
        setMessage(describeStoreError(err, { phase: 'capture' }))
      } finally {
        if (mountedRef.current && requestSeqRef.current === seq) {
          setRetrying(false)
        }
      }
    },
    [lookupKey, queryIntentId, queryRef, queryTarget, queryOrderId]
  )

  useEffect(() => {
    // Reset stale previous transaction state when query parameters change.
    settledKeyRef.current = null
    isCardFlowRef.current = queryTarget === 'card'
    activeTokenRef.current = getCustomerToken()
    setReceipt(null)
    setContext(null)
    setSavedCardToken(null)
    setSavedOrderId(null)
    void verifyCapture()
  }, [verifyCapture, queryTarget])

  useEffect(() => {
    const handleSessionChange = () => {
      const current = getCustomerToken()
      if (current === activeTokenRef.current) {
        return
      }
      activeTokenRef.current = current

      // Anonymous combined payment cards authenticate strictly via card_token;
      // global customer sign-out or account switch must not disrupt them.
      if (isCardFlowRef.current) {
        return
      }

      // Immediately invalidate any in-flight customer capture and clear rendered receipt/order PII.
      requestSeqRef.current += 1
      settledKeyRef.current = null
      setReceipt(null)
      setContext(null)
      setSavedOrderId(null)
      setRetrying(false)

      if (!current) {
        setPhase('auth_required')
        setMessage(
          'You have signed out. Sign in to view or confirm your custom order payment.'
        )
      } else {
        void verifyCapture(current)
      }
    }

    window.addEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    return () => {
      window.removeEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    }
  }, [verifyCapture])

  return (
    <PageContainer width="narrow">
      {phase === 'verifying' ? (
        <Card padding="lg" className="text-center space-y-4">
          <div className="mx-auto h-10 w-10 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Payment Confirmation
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Confirming Your Custom Payment…
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            Please keep this tab open while we confirm settlement with your payment provider and update your custom order milestones.
          </p>
        </Card>
      ) : phase === 'settled' && receipt ? (
        <Card padding="lg" className="space-y-6">
          <div className="text-center space-y-3 border-b border-[#E5E5E5] pb-6">
            <Badge variant="success">✓ Payment Confirmed &amp; Recorded</Badge>
            <h1 className="text-3xl sm:text-4xl font-bold text-[#0B0B0B]">
              Thank You for Your Payment
            </h1>
            {isCombinedCardCaptureReceipt(receipt) ? (
              <p className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
                <MoneyText
                  cents={receipt.total_charged_cents}
                  currencyCode={receipt.card.currency_code}
                />
              </p>
            ) : (
              <p className="text-sm text-[#595959]">
                Credited directly to order{' '}
                <strong className="text-[#0B0B0B]">
                  {receipt.order.order_no}
                </strong>
                {context ? (
                  <>
                    {' '}
                    (
                    <MoneyText
                      cents={context.amount_cents}
                      currencyCode={context.currency_code}
                    />
                    )
                  </>
                ) : null}
                .
              </p>
            )}
            <p className="text-xs text-[#737373]">
              When email notifications are enabled, a payment receipt is sent to the order&apos;s contact email.
            </p>
          </div>

          {isCombinedCardCaptureReceipt(receipt) ? (
            <div className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                Updated Custom Jewelry Orders
              </h2>
              <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
                {receipt.receipts.map((item) => (
                  <div
                    key={item.tranche_id}
                    className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div>
                      <p className="text-sm font-semibold text-[#0B0B0B]">
                        {item.order.title || item.order.order_no}
                      </p>
                      <p className="text-xs text-[#595959] mt-0.5">
                        {item.order.order_no} · Remaining balance:{' '}
                        <MoneyText
                          cents={item.remaining_balance_cents}
                          currencyCode={item.order.currency_code}
                        />
                      </p>
                    </div>
                    <Badge
                      variant={
                        item.is_fully_paid || item.highest_threshold_met_stage_no > 0
                          ? 'success'
                          : 'dark'
                      }
                      className="self-start sm:self-center"
                    >
                      {formatMilestoneFundingLabel(
                        item.is_fully_paid,
                        item.highest_threshold_met_stage_no,
                        'card'
                      )}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 space-y-2.5 text-sm">
              <div className="flex justify-between gap-3">
                <span className="text-[#595959]">Custom Piece</span>
                <span className="font-semibold text-[#0B0B0B] text-right">
                  {receipt.order.title}
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#595959]">Remaining Balance</span>
                <span className="font-semibold text-[#0B0B0B]">
                  <MoneyText
                    cents={receipt.remaining_balance_cents}
                    currencyCode={receipt.order.currency_code}
                  />
                </span>
              </div>
              <div className="flex justify-between gap-3">
                <span className="text-[#595959]">Funding Status</span>
                <span className="font-semibold text-[#15803D] text-right">
                  {formatMilestoneFundingLabel(
                    receipt.is_fully_paid,
                    receipt.highest_threshold_met_stage_no,
                    'order'
                  )}
                </span>
              </div>
            </div>
          )}

          <ComplianceAssurance compact />

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            {savedOrderId ? (
              <ButtonLink
                href={`/account/custom-orders/${encodeURIComponent(savedOrderId)}`}
                variant="primary"
                className="flex-1"
              >
                Return to Custom Order
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/custom-orders"
                variant="primary"
                className="flex-1"
              >
                Go to My Custom Orders
              </ButtonLink>
            )}
            {savedCardToken ? (
              <ButtonLink
                href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                variant="secondary"
              >
                View Card Receipt
              </ButtonLink>
            ) : null}
          </div>
        </Card>
      ) : phase === 'pending' ? (
        <Card padding="lg" className="text-center space-y-5">
          <Badge variant="warning">Awaiting Provider Confirmation</Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Payment Still Confirming
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {message ||
              'Your payment provider has not finalized this payment yet. If you completed authorization, click Retry Verification below—no duplicate charge will be created.'}
          </p>
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              variant="primary"
              loading={retrying}
              onClick={() => void verifyCapture()}
              className="w-full sm:w-auto"
            >
              {retrying ? 'Checking…' : 'Retry Verification'}
            </Button>
            {savedCardToken ? (
              <ButtonLink
                href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : null}
            {savedOrderId ? (
              <ButtonLink
                href={`/account/custom-orders/${encodeURIComponent(savedOrderId)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Custom Order
              </ButtonLink>
            ) : null}
            {!savedCardToken && !savedOrderId ? (
              <ButtonLink
                href="/account/custom-orders"
                variant="secondary"
                className="w-full sm:w-auto"
              >
                View My Custom Orders
              </ButtonLink>
            ) : null}
          </div>
        </Card>
      ) : phase === 'refunded' ? (
        <Card padding="lg" className="space-y-5">
          <div className="text-center space-y-3">
            <Badge variant="success">Refund Completed</Badge>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
              Duplicate or Unallocated Charge Refunded
            </h1>
            <p className="text-sm text-[#595959] leading-relaxed max-w-lg mx-auto">
              {message ||
                'This duplicate or unallocated charge has already been refunded to your original payment method. Please allow standard bank processing time for the credit to appear on your statement.'}
            </p>
          </div>
          {context?.intent_no ? (
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-center text-xs text-[#595959]">
              Reference Number:{' '}
              <span className="font-semibold text-[#0B0B0B] tabular-nums">
                {context.intent_no}
              </span>
            </div>
          ) : null}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            {savedOrderId ? (
              <ButtonLink
                href={`/account/custom-orders/${encodeURIComponent(savedOrderId)}`}
                variant="primary"
                className="w-full sm:w-auto"
              >
                Return to Custom Order
              </ButtonLink>
            ) : savedCardToken ? (
              <ButtonLink
                href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                variant="primary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/custom-orders"
                variant="primary"
                className="w-full sm:w-auto"
              >
                View My Custom Orders
              </ButtonLink>
            )}
            <ButtonLink href="/" variant="secondary" className="w-full sm:w-auto">
              Studio Home
            </ButtonLink>
          </div>
        </Card>
      ) : phase === 'unallocated' ? (
        <Card padding="lg" className="space-y-5">
          <div className="text-center space-y-3">
            <Badge variant="warning">Priority Concierge Assistance</Badge>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
              Funds Safely Recorded · Concierge &amp; Finance Notified
            </h1>
            <p className="text-sm text-[#595959] leading-relaxed max-w-lg mx-auto">
              {message ||
                'Your funds have been safely recorded. Because an order balance or status changed during checkout, our jewelry concierge and finance team have been notified automatically and will prioritize your refund or adjustment.'}
            </p>
          </div>
          {context?.intent_no ? (
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-center text-xs text-[#595959]">
              Reference Number:{' '}
              <span className="font-semibold text-[#0B0B0B] tabular-nums">
                {context.intent_no}
              </span>
            </div>
          ) : null}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink
              href="/account/custom-orders"
              variant="primary"
              className="w-full sm:w-auto"
            >
              View My Custom Orders
            </ButtonLink>
            <ButtonLink href="/" variant="secondary" className="w-full sm:w-auto">
              Return to Studio Home
            </ButtonLink>
          </div>
        </Card>
      ) : phase === 'auth_required' ? (
        <div className="space-y-4">
          <CustomerSignInCard
            compact
            title="Sign In to Complete Payment Confirmation"
            subtitle="Sign in again to continue confirming this authorized payment—your checkout reference is preserved."
            submitLabel="Sign In & Confirm Payment"
            notice={message}
            onSignedIn={(newToken) => {
              if (activeTokenRef.current !== newToken) {
                activeTokenRef.current = newToken
                void verifyCapture(newToken)
              }
            }}
          />
          {context?.intent_no ? (
            <p className="text-center text-xs text-[#737373] tabular-nums">
              Pending Reference: {context.intent_no}
            </p>
          ) : null}
        </div>
      ) : phase === 'missing_session' ? (
        <Card padding="lg" className="text-center space-y-5">
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Payment Confirmation Notice
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Checkout Session Not Found on This Tab
          </h1>
          <p className="text-sm text-[#595959] max-w-lg mx-auto leading-relaxed">
            For your privacy, payment credentials stay strictly within the browser tab where checkout began and require a matching return reference. If you already completed payment, please return to your original payment card link and refresh, or sign in to My Custom Orders to view your latest balance.
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink
              href="/account/custom-orders"
              variant="primary"
              className="w-full sm:w-auto"
            >
              Sign In to My Custom Orders
            </ButtonLink>
            <ButtonLink
              href="/custom-payment-cards/lookup"
              variant="secondary"
              className="w-full sm:w-auto"
            >
              Open a Payment Card Link
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <Card padding="lg" className="text-center space-y-5">
          <Badge variant="danger">Confirmation Interrupted</Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Unable to Confirm Payment Status Right Now
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {message ||
              'We could not immediately confirm the status with your bank or payment provider. Please do not submit a second payment—retry verification below or contact support@custom365d.com.'}
          </p>
          {context?.intent_no ? (
            <p className="text-xs text-[#737373] tabular-nums">
              Reference: {context.intent_no}
            </p>
          ) : null}
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              variant="primary"
              loading={retrying}
              onClick={() => void verifyCapture()}
              className="w-full sm:w-auto"
            >
              {retrying ? 'Retrying…' : 'Retry Verification'}
            </Button>
            {savedCardToken ? (
              <ButtonLink
                href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : savedOrderId ? (
              <ButtonLink
                href={`/account/custom-orders/${encodeURIComponent(savedOrderId)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Custom Order
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/custom-orders"
                variant="secondary"
                className="w-full sm:w-auto"
              >
                My Custom Orders
              </ButtonLink>
            )}
          </div>
        </Card>
      )}
    </PageContainer>
  )
}
