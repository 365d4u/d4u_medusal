'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { clearCheckoutDraft } from '@/lib/checkout-draft'
import { useRouter, useSearchParams } from 'next/navigation'
import { safeTrackPaymentAttemptFailed, trackConfirmedPurchases } from '@/lib/tracking'
import { Truck } from 'lucide-react'
import { formatDateTime, formatMilestoneFundingLabel } from '@/lib/format'
import { captureBffOrderPaymentIntent } from '@/lib/account-api'
import {
  clearOrderReturnResume,
  ORDER_RETURN_LOGIN_PATH,
  prepareOrderReturnAuthAction,
  readOrderReturnResume,
  type OrderReturnResumeMatch,
} from '@/lib/storage'
import {
  CANCELLED_NO_REF_RETURN_MESSAGE,
  CANCELLED_ORDER_RETURN_MESSAGE,
  captureCardPaymentIntent,
  checkCardPayment,
  clearCapturedReviewLock,
  clearCardPaymentHandoff,
  clearPaymentAttempt,
  clearPaymentContext,
  describeStoreError,
  fetchPaymentCard,
  formatPaymentMethodLabel,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  isCombinedCardCaptureReceipt,
  isFlowMilestoneItem,
  isInternalPaymentRef,
  isPaymentCardReceiptResponse,
  isSelfServeDepositReceipt,
  isSingleOrderCaptureReceipt,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  readCapturedReviewLock,
  readCardPaymentHandoff,
  resolvePaymentCardItemTitle,
  resolvePaymentContext,
  runStatelessReturnCheck,
  SAFE_RETRY_MESSAGE,
  saveCapturedReviewLock,
  StoreApiError,
  type CaptureIntentResponse,
  type PaymentCardReceipt,
  type PendingPaymentContext,
  type PublicPaymentCard,
} from '@/lib/store-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { SelfServeOrderConfirmedCard } from './checkout/SelfServeOrderConfirmedCard'
import { ComplianceAssurance } from './ComplianceAssurance'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

type ReturnPhase =
  | 'verifying'
  | 'settled'
  | 'pending'
  | 'cancelled'
  | 'failed'
  | 'refunded'
  | 'unallocated'
  | 'auth_required'
  | 'missing_session'
  | 'error'

function cleanupMatchedPayment(
  ctx: PendingPaymentContext | null,
  fallbackMatch?: OrderReturnResumeMatch | null
): void {
  const match: OrderReturnResumeMatch | null = ctx
    ? {
        intentId: ctx.intent_id,
        ref: ctx.ref ?? ctx.attempt_ref ?? fallbackMatch?.ref ?? null,
        orderId: ctx.order_id ?? fallbackMatch?.orderId ?? null,
      }
    : fallbackMatch ?? null

  if (match && (match.intentId || match.ref || match.orderId)) {
    clearOrderReturnResume(match)
  }
  if (!ctx) return
  clearPaymentContext(ctx)
  const attemptRef = ctx.attempt_ref ?? ctx.ref
  if (ctx.target === 'card' && ctx.card_no) {
    clearPaymentAttempt(`card:${ctx.card_no}`, { returnRef: attemptRef })
    if (ctx.card_token) clearCardPaymentHandoff(ctx.card_token, ctx.intent_id)
  } else if (ctx.target === 'order' && ctx.order_id) {
    clearPaymentAttempt(`order:${ctx.order_id}`, { returnRef: attemptRef })
  }
}

export function PaymentReturnClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const isResumeReturn = searchParams.get('resume')?.trim() === '1'
  const queryIntentId = searchParams.get('intent_id')?.trim() || null
  const queryRef = searchParams.get('ref')?.trim() || null
  const queryTarget = searchParams.get('target')?.trim() || null
  const queryOrderId = searchParams.get('order_id')?.trim() || null
  const queryProviderToken = searchParams.get('token')?.trim() || null
  const queryPayerId = searchParams.get('PayerID')?.trim() || null
  const queryCancelledRaw = searchParams.get('cancelled')?.trim().toLowerCase() || null
  const isExplicitlyCancelled =
    queryCancelledRaw === '1' || queryCancelledRaw === 'true'

  const lookupKey = `${isResumeReturn ? 'resume' : ''}|${queryIntentId ?? ''}|${queryRef ?? ''}|${queryTarget ?? ''}|${queryOrderId ?? ''}|${queryProviderToken ?? ''}|${queryPayerId ?? ''}|${queryCancelledRaw ?? ''}`

  const [phase, setPhase] = useState<ReturnPhase>('verifying')
  const [context, setContext] = useState<PendingPaymentContext | null>(null)
  const [receipt, setReceipt] = useState<CaptureIntentResponse | null>(null)
  const [statelessReceipt, setStatelessReceipt] =
    useState<PaymentCardReceipt | null>(null)
  const [paidCardDetails, setPaidCardDetails] =
    useState<PublicPaymentCard | null>(null)
  const [message, setMessage] = useState<string>('')
  const [canRetryError, setCanRetryError] = useState<boolean>(true)
  const [savedCardToken, setSavedCardToken] = useState<string | null>(null)
  const [savedOrderId, setSavedOrderId] = useState<string | null>(null)
  const [authLoginHref, setAuthLoginHref] = useState<string>(ORDER_RETURN_LOGIN_PATH)
  const [authButtonLabel, setAuthButtonLabel] = useState<string>(
    'Sign In & Continue Confirmation'
  )
  const [retrying, setRetrying] = useState(false)

  const mountedRef = useRef(true)
  const requestSeqRef = useRef(0)
  const settledKeyRef = useRef<string | null>(null)
  const reportedFailureKeyRef = useRef<string | null>(null)
  const clearedSettledTokenRef = useRef<string | null>(null)
  const isCardFlowRef = useRef<boolean>(!isResumeReturn && queryTarget !== 'order')
  const statelessAuthRequiredRef = useRef<boolean>(false)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    // Settled card and direct single-order receipts carry server-issued tranche IDs.
    // Never derive Purchase event IDs or amounts from return URL parameters.
    if (phase !== 'settled') return
    if (savedCardToken && clearedSettledTokenRef.current !== savedCardToken) {
      clearedSettledTokenRef.current = savedCardToken
      clearCheckoutDraft({ kind: 'card', target: savedCardToken })
    }
    const directPurchases =
      receipt && isSingleOrderCaptureReceipt(receipt)
        ? receipt.tracking_purchases
        : undefined
    const purchases = statelessReceipt?.tracking_purchases ?? directPurchases
    if (purchases?.length) trackConfirmedPurchases?.(purchases, true)
  }, [phase, statelessReceipt, receipt, savedCardToken])

  const verifyCapture = useCallback(async (initialReturn = false) => {
    // Never overwrite an already settled confirmation for the exact same lookupKey.
    if (settledKeyRef.current === lookupKey) {
      return
    }

    const seq = ++requestSeqRef.current
    setRetrying(true)
    setPhase('verifying')
    setMessage('')
    setCanRetryError(true)

    try {
      const resumeState =
        isResumeReturn && !queryIntentId && !queryRef
          ? readOrderReturnResume()
          : null

      const effectiveLookupIntentId = queryIntentId ?? resumeState?.intent_id ?? null
      const effectiveLookupRef = queryRef ?? resumeState?.ref ?? null
      const effectiveLookupOrderId = queryOrderId ?? resumeState?.order_id ?? null

      const localCtx = resolvePaymentContext({
        intentId: effectiveLookupIntentId,
        ref: effectiveLookupRef,
      })

      if (!mountedRef.current || requestSeqRef.current !== seq) return

      setContext(localCtx)
      setSavedCardToken(localCtx?.card_token ?? null)
      setSavedOrderId(
        localCtx?.order_id ??
          (queryTarget === 'order' || isResumeReturn
            ? effectiveLookupOrderId
            : null)
      )

      const reportReturnFailureOnce = (params: {
        provider?: unknown
        failureStage: 'gateway_declined' | 'gateway_cancelled' | 'returned_unpaid'
        failureCode: 'declined' | 'expired' | 'cancelled' | 'returned_unpaid'
      }) => {
        if (reportedFailureKeyRef.current === lookupKey) return
        reportedFailureKeyRef.current = lookupKey
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'custom_card',
          provider: params.provider,
          failureStage: params.failureStage,
          failureCode: params.failureCode,
          amountCents: localCtx?.amount_cents ?? null,
          currency: localCtx?.currency_code,
          attemptScopeKey: localCtx?.card_no ? `card:${localCtx.card_no}` : undefined,
        })
      }

      const shouldTryStatelessCardReturn =
        !isResumeReturn &&
        Boolean(queryRef) &&
        queryTarget !== 'order' &&
        !statelessAuthRequiredRef.current &&
        localCtx?.target !== 'order'

      // 1. Stateless cross-WebView verification (zero sessionStorage, zero card_token, zero Cookies).
      if (shouldTryStatelessCardReturn && queryRef) {
        isCardFlowRef.current = true
        const outcome = await runStatelessReturnCheck({
          returnRef: queryRef,
          isExplicitlyCancelled,
          // The server must verify an unpaid intent before retiring it.
          providerToken: initialReturn && !isExplicitlyCancelled ? queryProviderToken : null,
          payerId: initialReturn && !isExplicitlyCancelled ? queryPayerId : null,
        })

        if (!mountedRef.current || requestSeqRef.current !== seq) {
          return
        }
        if (settledKeyRef.current === lookupKey) return

        const enrichPaidCardDetails = (tokenToFetch: string) => {
          void fetchPaymentCard(tokenToFetch)
            .then((cardSnapshot) => {
              if (mountedRef.current && requestSeqRef.current === seq) {
                setPaidCardDetails(cardSnapshot)
              }
            })
            .catch(() => {
              // Non-blocking enrichment failure falls back cleanly to receipt scope note.
            })
        }

        if (outcome.kind === 'settled') {
          settledKeyRef.current = lookupKey
          setStatelessReceipt(outcome.receipt)
          setReceipt(null)
          setPhase('settled')
          if (localCtx?.card_token) {
            clearCapturedReviewLock(localCtx.card_token)
            enrichPaidCardDetails(localCtx.card_token)
          }
          cleanupMatchedPayment(localCtx, {
            intentId: queryIntentId,
            ref: queryRef,
            orderId: queryOrderId,
          })
          return
        }

        // A matching same-tab handoff can reopen the form directly. The card
        // page rechecks its status before showing the no-charge notice.
        if (localCtx?.target === 'card' && localCtx.card_token &&
            ((outcome.kind === 'pending' && isExplicitlyCancelled) ||
             (outcome.kind === 'cancelled' && readCardPaymentHandoff(localCtx.card_token)?.ref === queryRef))) {
          reportReturnFailureOnce({
            provider: localCtx.payment_provider ?? (isExplicitlyCancelled ? 'paypal_ppcp' : undefined),
            failureStage: 'gateway_cancelled',
            failureCode: 'cancelled',
          })
          router.replace(`/pay/${encodeURIComponent(localCtx.card_token)}`)
          return
        }
        if (outcome.kind === 'pending') {
          reportReturnFailureOnce({
            provider: localCtx?.payment_provider,
            failureStage: 'returned_unpaid',
            failureCode: 'returned_unpaid',
          })
          setPhase('pending')
          setMessage(outcome.message)
          return
        }

        if (outcome.kind === 'cancelled') {
          reportReturnFailureOnce({
            provider: localCtx?.payment_provider ?? (isExplicitlyCancelled ? 'paypal_ppcp' : undefined),
            failureStage: 'gateway_cancelled',
            failureCode: 'cancelled',
          })
          setPhase('cancelled')
          setMessage(outcome.message)
          // Keep card context until CardCheckoutClient verifies the fresh card.
          return
        }

        if (outcome.kind === 'failed') {
          // Backend distinguishes 200 { status: 'failed' } vs { status: 'unallocated_needs_refund' }.
          // NEVER fire an extra POST /capture probe and NEVER clear idempotency here.
          const existingLock = localCtx?.card_token
            ? readCapturedReviewLock(localCtx.card_token)
            : null
          if (existingLock) {
            setPhase('unallocated')
            setMessage(existingLock.message)
            return
          }
          reportReturnFailureOnce({
            provider: localCtx?.payment_provider,
            failureStage: 'gateway_declined',
            failureCode: 'declined',
          })
          setPhase('failed')
          setMessage(outcome.message)
          return
        }

        if (outcome.kind === 'refunded') {
          if (localCtx?.card_token) {
            clearCapturedReviewLock(localCtx.card_token, undefined, {
              intentId: localCtx.intent_id,
            })
          }
          setPhase('refunded')
          setMessage(outcome.message)
          cleanupMatchedPayment(localCtx, {
            intentId: queryIntentId,
            ref: queryRef,
            orderId: queryOrderId,
          })
          return
        }

        if (outcome.kind === 'unallocated') {
          if (localCtx?.card_token) {
            saveCapturedReviewLock(localCtx.card_token, {
              message: outcome.message,
              reference: localCtx.card_no ?? '',
              intent_id: localCtx.intent_id,
              created_at: new Date().toISOString(),
            })
          }
          setPhase('unallocated')
          setMessage(outcome.message)
          return
        }

        if (outcome.kind === 'error') {
          setCanRetryError(outcome.canRetry)
          setPhase('error')
          setMessage(outcome.message)
          return
        }

        // outcome.kind === 'auth_required': this return_ref belongs to a signed-in single-order payment.
        statelessAuthRequiredRef.current = true
        isCardFlowRef.current = false
        if (isExplicitlyCancelled) {
          reportReturnFailureOnce({
            provider: localCtx?.payment_provider ?? 'paypal_ppcp',
            failureStage: 'gateway_cancelled',
            failureCode: 'cancelled',
          })
          setPhase('cancelled')
          setMessage(CANCELLED_ORDER_RETURN_MESSAGE)
          return
        }
        if (!localCtx) {
          setPhase('missing_session')
          setMessage(
            'This return link belongs to a signed-in custom order. Visit My Account to view your latest order balance and payment status.'
          )
          return
        }
        // Fall through below to BFF-authenticated single-order capture via HttpOnly cookie.
      }

      if (isExplicitlyCancelled) {
        reportReturnFailureOnce({
          provider: localCtx?.payment_provider ?? 'paypal_ppcp',
          failureStage: 'gateway_cancelled',
          failureCode: 'cancelled',
        })
        const isOrderCancelled =
          queryTarget === 'order' ||
          localCtx?.target === 'order' ||
          statelessAuthRequiredRef.current
        isCardFlowRef.current = !isOrderCancelled
        setPhase('cancelled')
        setMessage(
          isOrderCancelled
            ? CANCELLED_ORDER_RETURN_MESSAGE
            : CANCELLED_NO_REF_RETURN_MESSAGE
        )
        return
      }

      // 2. Signed-in single-order return (via HttpOnly Cookie BFF) or same-tab anonymous card fallback.
      if (!localCtx) {
        if (isResumeReturn && resumeState) {
          clearOrderReturnResume({
            intentId: resumeState.intent_id,
            ref: resumeState.ref,
            orderId: resumeState.order_id,
          })
        }
        isCardFlowRef.current = queryTarget === 'card'
        setPhase('missing_session')
        return
      }

      const effectiveIntentId = localCtx.intent_id
      const isCardFlow = localCtx.target === 'card'
      isCardFlowRef.current = isCardFlow
      const cardToken = localCtx.card_token ?? null

      if (isCardFlow && !cardToken) {
        setPhase('missing_session')
        return
      }

      try {
        let captured: CaptureIntentResponse
        if (isCardFlow && !initialReturn) {
          const check = await checkCardPayment(cardToken!,effectiveIntentId)
          if (!mountedRef.current || requestSeqRef.current !== seq) return
          if (check.status !== 'settled') {
            if (check.safe_to_retry === true && check.intent_id === effectiveIntentId) {
              reportReturnFailureOnce({
                provider: localCtx?.payment_provider,
                failureStage:
                  check.status === 'cancelled'
                    ? 'gateway_cancelled'
                    : check.status === 'failed' || (check.status as string) === 'expired'
                      ? 'gateway_declined'
                      : 'returned_unpaid',
                failureCode:
                  check.status === 'cancelled'
                    ? 'cancelled'
                    : (check.status as string) === 'expired'
                      ? 'expired'
                      : check.status === 'failed'
                        ? 'declined'
                        : 'returned_unpaid',
              })
              setPhase('cancelled')
              setMessage(SAFE_RETRY_MESSAGE)
              return
            }
            if (check.status === 'unallocated_needs_refund')
              throw new StoreApiError(409,'UNALLOCATED_NEEDS_REFUND','Payment requires review')
            setPhase('pending')
            setMessage('Please wait for confirmation before making another payment.')
            return
          }
          captured = check
        } else {
          captured = isCardFlow
            ? await captureCardPaymentIntent(cardToken!, effectiveIntentId)
            : await captureBffOrderPaymentIntent(localCtx.order_id ?? effectiveLookupOrderId,effectiveIntentId)
        }

        if (!mountedRef.current || requestSeqRef.current !== seq) {
          return
        }

        settledKeyRef.current = lookupKey
        if (isPaymentCardReceiptResponse(captured)) {
          setStatelessReceipt(captured.receipt)
          setReceipt(null)
          setPhase('settled')
          if (isCardFlow && cardToken) {
            clearCapturedReviewLock(cardToken)
            void fetchPaymentCard(cardToken)
              .then((cardSnapshot) => {
                if (mountedRef.current && requestSeqRef.current === seq) {
                  setPaidCardDetails(cardSnapshot)
                }
              })
              .catch(() => {
                // Non-blocking enrichment failure falls back cleanly to receipt scope note.
              })
          }
        } else {
          setReceipt(captured)
          setStatelessReceipt(null)
          setPhase('settled')
        }
        cleanupMatchedPayment(localCtx)
      } catch (err) {
        if (!mountedRef.current || requestSeqRef.current !== seq) {
          return
        }
        if (settledKeyRef.current === lookupKey) return

        if (err instanceof StoreApiError) {
          if (err.status === 401 && !isCardFlow) {
            const authAction = prepareOrderReturnAuthAction({
              intent_id: effectiveIntentId,
              ref: localCtx.ref ?? effectiveLookupRef,
              order_id: localCtx.order_id ?? effectiveLookupOrderId,
            })
            setAuthLoginHref(authAction.loginHref)
            setAuthButtonLabel(authAction.buttonLabel)
            setPhase('auth_required')
            setMessage(authAction.message)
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
            if (isCardFlow && cardToken) {
              clearCapturedReviewLock(cardToken, undefined, {
                intentId: effectiveIntentId,
              })
            }
            setPhase('refunded')
            setMessage(describeStoreError(err, { phase: 'capture' }))
            cleanupMatchedPayment(localCtx)
            return
          }
          if (err.code === 'UNALLOCATED_NEEDS_REFUND') {
            const unallocatedMsg = describeStoreError(err, { phase: 'capture' })
            if (isCardFlow && cardToken) {
              saveCapturedReviewLock(cardToken, {
                message: unallocatedMsg,
                reference: localCtx.card_no ?? '',
                intent_id: effectiveIntentId,
                created_at: new Date().toISOString(),
              })
            }
            setPhase('unallocated')
            setMessage(unallocatedMsg)
            return
          }
        }

        setPhase('error')
        setMessage(describeStoreError(err, { phase: 'capture' }))
      }
    } finally {
      if (mountedRef.current && requestSeqRef.current === seq) {
        setRetrying(false)
      }
    }
  }, [
    router,
    lookupKey,
    isResumeReturn,
    queryIntentId,
    queryRef,
    queryTarget,
    queryOrderId,
    queryProviderToken,
    queryPayerId,
    isExplicitlyCancelled,
  ])

  useEffect(() => {
    // Reset stale previous transaction state when query parameters change.
    settledKeyRef.current = null
    reportedFailureKeyRef.current = null
    statelessAuthRequiredRef.current = false
    isCardFlowRef.current = !isResumeReturn && queryTarget !== 'order'
    setReceipt(null)
    setStatelessReceipt(null)
    setPaidCardDetails(null)
    setContext(null)
    setSavedCardToken(null)
    setSavedOrderId(null)
    setAuthLoginHref(ORDER_RETURN_LOGIN_PATH)
    setAuthButtonLabel('Sign In & Continue Confirmation')
    void verifyCapture(true)
  }, [verifyCapture, queryTarget, isResumeReturn])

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
      ) : phase === 'settled' && statelessReceipt ? (
        (() => {
          const receiptHasShipping = statelessReceipt.items.some(
            isShippingFeeBillItem
          )
          const receiptHasCustom = statelessReceipt.items.some(
            (item) => !isShippingFeeBillItem(item)
          )
          const settledHeading =
            receiptHasShipping && !receiptHasCustom
              ? 'Settled Shipping Fee'
              : receiptHasShipping && receiptHasCustom
                ? 'Settled Items'
                : 'Settled Jewelry Pieces'
          const paidCardItemsById = new Map(
            (paidCardDetails?.items ?? []).map((cardItem) => [
              paymentTargetId(cardItem),
              cardItem,
            ])
          )
          const deselectedIds = paidCardDetails?.deselected_order_ids ?? []

          if (isSelfServeDepositReceipt(statelessReceipt, deselectedIds.length)) {
            return (
              <SelfServeOrderConfirmedCard
                receipt={statelessReceipt}
                variant="return"
                testId="return-settled-receipt"
                totalTestId="return-receipt-total"
              />
            )
          }

          return (
            <Card
              padding="lg"
              className="space-y-6 min-w-0 overflow-hidden"
              data-testid="return-settled-receipt"
            >
              <div className="text-center space-y-3 border-b border-[#E5E5E5] pb-6">
                <Badge variant="success">✓ Payment Confirmed</Badge>
                <h1 className="text-3xl sm:text-4xl font-bold tracking-[-0.02em] text-[#0B0B0B]">
                  Payment Confirmed Receipt
                </h1>
                <p
                  className="text-3xl sm:text-4xl font-bold text-[#0B0B0B] tabular-nums"
                  data-testid="return-receipt-total"
                >
                  <MoneyText
                    cents={statelessReceipt.amount_cents}
                    currencyCode={statelessReceipt.currency_code}
                  />
                </p>
                <p className="text-xs text-[#595959] tabular-nums">
                  {formatPaymentMethodLabel(statelessReceipt.payment_method)}
                  {statelessReceipt.paid_at
                    ? ` · Paid ${formatDateTime(statelessReceipt.paid_at)}`
                    : ''}
                </p>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                    {settledHeading}
                  </h2>
                  {statelessReceipt.masked_customer_email ? (
                    <span className="text-xs text-[#737373] font-mono">
                      {statelessReceipt.masked_customer_email}
                    </span>
                  ) : null}
                </div>
                {statelessReceipt.items.length > 0 ? (
                  <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
                    {statelessReceipt.items.map((item, idx) =>
                      isShippingFeeBillItem(item) ? (
                        <div
                          key={`${item.bill_no}-${idx}`}
                          className="p-4 flex items-start justify-between gap-4 bg-[#F6F6F6]/60"
                          data-testid={`return-shipping-item-${item.bill_no}`}
                        >
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <Badge
                                variant={isShippingUpgrade(item) ? 'dark' : 'neutral'}
                              >
                                <Truck className="h-3 w-3" aria-hidden="true" />
                                {formatShippingFeeBillBadge(item)}
                              </Badge>
                              <span className="text-xs text-[#737373]">
                                Separate shipping charge
                              </span>
                            </div>
                            <p className="text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                              {item.title || formatShippingFeeBillBadge(item)}
                            </p>
                            <p className="text-xs font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                              {formatShippingMethodTransition(item)}
                            </p>
                            {(() => {
                              const metaParts = [
                                !isInternalPaymentRef(item.source_order_no)
                                  ? `Order #${item.source_order_no}`
                                  : null,
                                !isInternalPaymentRef(item.bill_no)
                                  ? `Bill ${item.bill_no}`
                                  : null,
                              ].filter(Boolean)
                              return metaParts.length > 0 ? (
                                <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
                                  {metaParts.join(' · ')}
                                </p>
                              ) : null
                            })()}
                          </div>
                          <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                            <MoneyText
                              cents={item.amount_cents}
                              currencyCode={statelessReceipt.currency_code}
                            />
                          </p>
                        </div>
                      ) : isFlowMilestoneItem(item) ? (
                        <div
                          key={`${item.progress_link_item_id}-${idx}`}
                          className="p-4 flex items-center justify-between gap-4"
                          data-testid={`return-flow-item-${item.progress_link_item_id}`}
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <p className="text-sm font-semibold text-[#0B0B0B]">
                                {item.title || item.order_no}
                              </p>
                              {item.milestone_label ? (
                                <Badge variant="neutral">
                                  {item.milestone_label}
                                </Badge>
                              ) : null}
                            </div>
                            <p className="text-xs text-[#595959] tabular-nums">
                              Order {item.order_no} · Insured Physical Delivery
                            </p>
                          </div>
                          <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                            <MoneyText
                              cents={item.amount_cents}
                              currencyCode={statelessReceipt.currency_code}
                            />
                          </p>
                        </div>
                      ) : (
                        (() => {
                          const visibleOrderNo = !isInternalPaymentRef(item.order_no)
                            ? item.order_no
                            : null
                          const visibleTitle =
                            item.title && !isInternalPaymentRef(item.title)
                              ? item.title
                              : visibleOrderNo || 'Custom Commission'
                          return (
                            <div
                              key={`${item.order_no}-${idx}`}
                              className="p-4 flex items-center justify-between gap-4"
                            >
                              <div className="min-w-0 space-y-0.5">
                                <p className="text-sm font-semibold text-[#0B0B0B]">
                                  {visibleTitle}
                                </p>
                                <p className="text-xs text-[#595959] tabular-nums">
                                  {visibleOrderNo
                                    ? `Order ${visibleOrderNo} · Insured Physical Delivery`
                                    : 'Insured Physical Delivery'}
                                </p>
                              </div>
                              <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                                <MoneyText
                                  cents={item.amount_cents}
                                  currencyCode={statelessReceipt.currency_code}
                                />
                              </p>
                            </div>
                          )
                        })()
                      )
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-[#595959]">
                    Your payment has been confirmed and recorded.
                  </p>
                )}
              </div>

              {deselectedIds.length > 0 ? (
                <Card
                  tone="subtle"
                  padding="sm"
                  className="space-y-1"
                  data-testid="return-receipt-deselected"
                >
                  <p className="text-xs font-semibold text-[#111111]">
                    Items Not Included in This Payment
                  </p>
                  <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
                    {(() => {
                      const labels = deselectedIds
                        .map((id) => {
                          const matched = paidCardItemsById.get(id)
                          if (!matched) return null
                          if (isShippingFeeBillItem(matched)) {
                            const billPart = !isInternalPaymentRef(matched.bill_no)
                              ? ` ${matched.bill_no}`
                              : ''
                            const orderPart = !isInternalPaymentRef(matched.source_order_no)
                              ? ` (Order #${matched.source_order_no})`
                              : ''
                            return `${formatShippingFeeBillBadge(matched)}${billPart}${orderPart}`
                          }
                          if (isFlowMilestoneItem(matched)) {
                            if (!isInternalPaymentRef(matched.order_no)) {
                              return `Order ${matched.order_no}`
                            }
                            const flowTitle = resolvePaymentCardItemTitle(matched)
                            return !isInternalPaymentRef(flowTitle)
                              ? flowTitle
                              : 'Custom Commission'
                          }
                          if (!isInternalPaymentRef(matched.custom_order_no)) {
                            return `Order ${matched.custom_order_no}`
                          }
                          const customTitle = resolvePaymentCardItemTitle(matched)
                          return !isInternalPaymentRef(customTitle)
                            ? customTitle
                            : 'Custom Commission'
                        })
                        .filter((label): label is string => Boolean(label))
                      return labels.length > 0
                        ? `${labels.join(', ')} — these deselected items remain unpaid.`
                        : 'Deselected items on this payment card remain unpaid.'
                    })()}
                  </p>
                </Card>
              ) : !paidCardDetails ? (
                <p
                  className="text-xs text-[#595959] leading-relaxed"
                  data-testid="return-receipt-scope-note"
                >
                  This payment covers only the items listed above. Any other items or shipping fee bills not listed above remain unpaid.
                </p>
              ) : null}

              <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-xs sm:text-sm text-[#595959] leading-relaxed">
                Order updates belong to{' '}
                <span className="font-semibold text-[#0B0B0B]">
                  {statelessReceipt.masked_customer_email || 'the order owner'}
                </span>
                .
                {receiptHasShipping && !receiptHasCustom
                  ? ' Your shipping fee payment has been applied to your delivery arrangements. Sign in with your email to review your order history in My Account.'
                  : ' Sign in with a one-time 6-digit email code to track 4-stage progress, approve 3D previews, and manage your order in My Account.'}
              </div>

              {receiptHasCustom ? (
                <ComplianceAssurance
                  compact
                  includesShippingFee={receiptHasShipping}
                />
              ) : null}

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <ButtonLink
                  href={
                    receiptHasShipping && !receiptHasCustom
                      ? '/account/orders'
                      : '/account/products'
                  }
                  variant="primary"
                  className="flex-1 bg-[#0B0B0B] hover:bg-[#262626]"
                >
                  {receiptHasShipping && !receiptHasCustom
                    ? 'View My Orders in My Account'
                    : 'Manage your order in My Account'}
                </ButtonLink>
                {savedCardToken ? (
                  <ButtonLink
                    href={`/pay/${encodeURIComponent(savedCardToken)}`}
                    variant="secondary"
                  >
                    View Payment Card
                  </ButtonLink>
                ) : (
                  <ButtonLink href="/" variant="secondary" prefetch={false}>
                    Continue Shopping
                  </ButtonLink>
                )}
              </div>
            </Card>
          )
        })()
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
            ) : !isPaymentCardReceiptResponse(receipt) ? (
              <p className="text-sm text-[#595959]">
                {!isInternalPaymentRef(receipt.order.order_no) ? (
                  <>
                    Credited directly to order{' '}
                    <strong className="text-[#0B0B0B]">
                      {receipt.order.order_no}
                    </strong>
                  </>
                ) : (
                  <>Credited directly to your custom order</>
                )}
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
            ) : null}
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
                {receipt.receipts.map((item) => {
                  const visibleOrderNo = !isInternalPaymentRef(item.order.order_no)
                    ? item.order.order_no
                    : null
                  const visibleTitle =
                    item.order.title && !isInternalPaymentRef(item.order.title)
                      ? item.order.title
                      : visibleOrderNo || 'Custom Commission'
                  return (
                    <div
                      key={item.tranche_id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div>
                        <p className="text-sm font-semibold text-[#0B0B0B]">
                          {visibleTitle}
                        </p>
                        <p className="text-xs text-[#595959] mt-0.5">
                          {visibleOrderNo ? `${visibleOrderNo} · ` : ''}Remaining balance:{' '}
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
                  )
                })}
              </div>
            </div>
          ) : !isPaymentCardReceiptResponse(receipt) ? (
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
          ) : null}

          <ComplianceAssurance compact />

          <div className="flex flex-col sm:flex-row gap-3 pt-2">
            <ButtonLink
              href="/account/products"
              variant="primary"
              className="flex-1"
            >
              {savedOrderId ? 'Return to Custom Order' : 'Go to My Custom Orders'}
            </ButtonLink>
            {savedCardToken ? (
              <ButtonLink
                href={`/pay/${encodeURIComponent(savedCardToken)}`}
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
              'Your bank or payment provider has not finalized this payment yet. Wait a moment and click Check Status Again below—no duplicate charge will be created.'}
          </p>
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            <Button
              variant="primary"
              loading={retrying}
              onClick={() => void verifyCapture()}
              className="w-full sm:w-auto"
            >
              {retrying ? 'Checking…' : 'Check Status Again'}
            </Button>
            {savedCardToken ? (
              <ButtonLink
                href={`/pay/${encodeURIComponent(savedCardToken)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/products"
                prefetch={false}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                {savedOrderId ? 'Return to Custom Order' : 'My Custom Orders'}
              </ButtonLink>
            )}
          </div>
        </Card>
      ) : phase === 'cancelled' ? (
        <Card padding="lg" className="text-center space-y-5">
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Payment Not Completed
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {message ||
              'This payment session was cancelled or expired before completion. Choose another payment method on your original link.'}
          </p>
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            {savedCardToken ? (
              <ButtonLink
                href={`/pay/${encodeURIComponent(savedCardToken)}`}
                variant="primary"
                className="w-full sm:w-auto"
              >
                Change payment method
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/products"
                prefetch={false}
                variant="primary"
                className="w-full sm:w-auto"
              >
                {savedOrderId ? 'Return to Custom Order' : 'My Custom Orders'}
              </ButtonLink>
            )}
          </div>
        </Card>
      ) : phase === 'failed' ? (
        <Card
          padding="lg"
          className="text-center space-y-5"
          data-testid="return-failed-notice"
        >
          <Badge variant="danger">Payment Not Completed</Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Payment Could Not Be Settled
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {message ||
              `This payment could not be settled. Please do not submit another payment before checking with ${SITE_CONTACT_CONFIG.email.displayValue} — if funds were captured, our team will assist with refund review.`}
          </p>
          {(() => {
            const publicCardNo = !isInternalPaymentRef(context?.card_no)
              ? context?.card_no
              : null
            const publicOrderNo = !isInternalPaymentRef(context?.order_no)
              ? context?.order_no
              : null
            return publicCardNo || publicOrderNo ? (
              <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-center text-xs text-[#595959]">
                {publicCardNo ? 'Payment Card: ' : 'Order: '}
                <span className="font-semibold text-[#0B0B0B] tabular-nums">
                  {publicCardNo ?? publicOrderNo}
                </span>
              </div>
            ) : null
          })()}
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            <ButtonLink
              href="/contact"
              prefetch={false}
              variant="primary"
              className="w-full sm:w-auto"
            >
              Contact Support
            </ButtonLink>
            <ButtonLink
              href="/account/products"
              variant="secondary"
              className="w-full sm:w-auto"
            >
              My Custom Orders
            </ButtonLink>
          </div>
        </Card>
      ) : phase === 'refunded' ? (
        <Card padding="lg" className="space-y-5">
          <div className="text-center space-y-3">
            <Badge variant="success">Refund Completed</Badge>
            <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
              Payment Already Refunded
            </h1>
            <p className="text-sm text-[#595959] leading-relaxed max-w-lg mx-auto">
              {message ||
                'This duplicate payment has already been refunded to your original payment method. Please allow standard bank processing time for the credit to appear on your statement.'}
            </p>
          </div>
          {(() => {
            const publicCardNo = !isInternalPaymentRef(context?.card_no)
              ? context?.card_no
              : null
            const publicOrderNo = !isInternalPaymentRef(context?.order_no)
              ? context?.order_no
              : null
            return publicCardNo || publicOrderNo ? (
              <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-center text-xs text-[#595959]">
                {publicCardNo ? 'Payment Card: ' : 'Order: '}
                <span className="font-semibold text-[#0B0B0B] tabular-nums">
                  {publicCardNo ?? publicOrderNo}
                </span>
              </div>
            ) : null
          })()}
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            {savedCardToken ? (
              <ButtonLink
                href={`/pay/${encodeURIComponent(savedCardToken)}`}
                variant="primary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/products"
                variant="primary"
                className="w-full sm:w-auto"
              >
                {savedOrderId ? 'Return to Custom Order' : 'View My Custom Orders'}
              </ButtonLink>
            )}
            <ButtonLink href="/" variant="secondary" className="w-full sm:w-auto">
              Studio Home
            </ButtonLink>
          </div>
        </Card>
      ) : phase === 'unallocated' ? (
        (() => {
          const publicCardNo = !isInternalPaymentRef(context?.card_no)
            ? context?.card_no
            : null
          const publicOrderNo = !isInternalPaymentRef(context?.order_no)
            ? context?.order_no
            : null
          const publicRef = publicCardNo || publicOrderNo || null
          const mailSubject = publicRef
            ? `Payment Support · ${publicRef}`
            : 'Payment Support Request'
          return (
            <Card
              padding="lg"
              className="space-y-5"
              data-testid="return-unallocated-capture"
            >
              <div className="text-center space-y-3">
                <Badge variant="warning">
                  Payment Captured · Support Assistance
                </Badge>
                <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
                  Payment Captured — Please Do Not Pay Again
                </h1>
                <p className="text-sm text-[#595959] leading-relaxed max-w-lg mx-auto">
                  {message ||
                    'Your payment was captured — please do not submit another payment. Because an item on this payment card could no longer be settled, our jewelry concierge and finance team have been notified automatically and will prioritize your refund or adjustment.'}
                </p>
              </div>
              <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-center space-y-1 text-xs text-[#595959]">
                {publicRef ? (
                  <p>
                    {publicCardNo ? 'Payment Card: ' : 'Order: '}
                    <span className="font-semibold text-[#0B0B0B] tabular-nums">
                      {publicRef}
                    </span>
                  </p>
                ) : null}
                <p>
                  Please contact{' '}
                  <a
                    href={`${SITE_CONTACT_CONFIG.email.href}?subject=${encodeURIComponent(mailSubject)}`}
                    className="font-semibold text-[#0B0B0B] underline underline-offset-4"
                  >
                    {SITE_CONTACT_CONFIG.email.displayValue}
                  </a>{' '}
                  {publicRef
                    ? 'with this reference if you need immediate assistance.'
                    : 'with your payment card number or order number if you need immediate assistance.'}
                </p>
              </div>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
                <ButtonLink
                  href="/contact"
                  variant="primary"
                  className="w-full sm:w-auto"
                >
                  Contact Support
                </ButtonLink>
                <ButtonLink
                  href="/"
                  variant="secondary"
                  className="w-full sm:w-auto"
                >
                  Return to Studio Home
                </ButtonLink>
              </div>
            </Card>
          )
        })()
      ) : phase === 'auth_required' ? (
        <Card padding="lg" className="text-center space-y-5">
          <Badge variant="warning">Sign In Required</Badge>
          <h1 className="font-serif-luxury text-2xl sm:text-3xl font-semibold text-[#0D0D0D]">
            Sign In to Confirm Your Payment
          </h1>
          <p className="text-sm text-[#595959] max-w-md mx-auto leading-relaxed">
            {message ||
              'Please sign in with the order owner account to finish confirming this payment—your checkout reference is preserved.'}
          </p>
          {context?.intent_no && !isInternalPaymentRef(context.intent_no) ? (
            <p className="text-xs text-[#737373] tabular-nums">
              Pending Reference: {context.intent_no}
            </p>
          ) : null}
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            <ButtonLink
              href={authLoginHref}
              variant="primary"
              className="w-full sm:w-auto bg-[#0D0D0D] hover:bg-[#262626]"
            >
              {authButtonLabel}
            </ButtonLink>
            <Button
              variant="secondary"
              loading={retrying}
              onClick={() => void verifyCapture()}
              className="w-full sm:w-auto"
            >
              {retrying ? 'Checking…' : 'Retry Confirmation'}
            </Button>
          </div>
        </Card>
      ) : phase === 'missing_session' ? (
        <Card padding="lg" className="text-center space-y-5">
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Payment Confirmation Notice
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Checkout Session Not Found on This Tab
          </h1>
          <p className="text-sm text-[#595959] max-w-lg mx-auto leading-relaxed">
            {message ||
              'No verifiable payment reference was found in this link or browser tab. If you already completed payment, re-open your original payment card link to view your receipt, or sign in to My Custom Orders to check your latest balance.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <ButtonLink
              href="/account/products"
              variant="primary"
              className="w-full sm:w-auto"
            >
              Sign In to My Custom Orders
            </ButtonLink>
            <ButtonLink
              href="/contact"
              prefetch={false}
              variant="secondary"
              className="w-full sm:w-auto"
            >
              Contact Support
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
              `We could not immediately confirm the status with your bank or payment provider. Please do not submit a second payment—retry verification below or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`}
          </p>
          {context?.intent_no && !isInternalPaymentRef(context.intent_no) ? (
            <p className="text-xs text-[#737373] tabular-nums">
              Reference: {context.intent_no}
            </p>
          ) : null}
          <div className="flex flex-col sm:flex-row flex-wrap items-center justify-center gap-3 pt-2">
            {canRetryError ? (
              <Button
                variant="primary"
                loading={retrying}
                onClick={() => void verifyCapture()}
                className="w-full sm:w-auto"
              >
                {retrying ? 'Checking…' : 'Check Status Again'}
              </Button>
            ) : null}
            {savedCardToken ? (
              <ButtonLink
                href={`/pay/${encodeURIComponent(savedCardToken)}`}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                Return to Payment Card
              </ButtonLink>
            ) : (
              <ButtonLink
                href="/account/products"
                prefetch={false}
                variant="secondary"
                className="w-full sm:w-auto"
              >
                {savedOrderId ? 'Return to Custom Order' : 'My Custom Orders'}
              </ButtonLink>
            )}
          </div>
        </Card>
      )}
    </PageContainer>
  )
}
