'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { formatMoney } from '@/lib/format'
import {
  capturePaymentIntent,
  clearPaymentAttempt,
  clearPaymentContext,
  describeStoreError,
  getCustomerToken,
  isCombinedCardCaptureReceipt,
  resolvePaymentContext,
  StoreApiError,
  type CaptureIntentResponse,
  type PendingPaymentContext,
} from '@/lib/store-api'
import { BrandHeader } from './BrandHeader'
import { ComplianceAssurance } from './ComplianceAssurance'

type ReturnPhase =
  | 'verifying'
  | 'settled'
  | 'pending'
  | 'unallocated'
  | 'missing_session'
  | 'error'

export function PaymentReturnClient() {
  const searchParams = useSearchParams()
  const queryIntentId = searchParams.get('intent_id')
  const queryRef = searchParams.get('ref')
  const queryTarget = searchParams.get('target')
  const queryOrderId = searchParams.get('order_id')

  const [phase, setPhase] = useState<ReturnPhase>('verifying')
  const [context, setContext] = useState<PendingPaymentContext | null>(null)
  const [receipt, setReceipt] = useState<CaptureIntentResponse | null>(null)
  const [message, setMessage] = useState<string>('')
  const [savedCardToken, setSavedCardToken] = useState<string | null>(null)
  const [savedOrderId, setSavedOrderId] = useState<string | null>(queryOrderId)
  const [retrying, setRetrying] = useState(false)

  const verifyCapture = useCallback(async () => {
    setRetrying(true)
    setPhase('verifying')
    setMessage('')

    // Never trust URL success flags (e.g. payment_status=1). Always verify via server /capture.
    const ctx = resolvePaymentContext({
      intentId: queryIntentId,
      ref: queryRef,
    })
    setContext(ctx)

    const effectiveIntentId = queryIntentId || ctx?.intent_id || null
    const effectiveTarget =
      ctx?.target ?? (queryTarget === 'card' ? 'card' : queryTarget === 'order' ? 'order' : null)
    const cardToken = ctx?.card_token ?? null
    const bearerToken = getCustomerToken()

    if (cardToken) setSavedCardToken(cardToken)
    if (ctx?.order_id || queryOrderId) {
      setSavedOrderId(ctx?.order_id ?? queryOrderId)
    }

    if (!effectiveIntentId) {
      setPhase('missing_session')
      setRetrying(false)
      return
    }

    const auth =
      effectiveTarget === 'card' || cardToken
        ? cardToken
          ? ({ kind: 'card', cardToken } as const)
          : null
        : bearerToken
          ? ({ kind: 'customer', bearerToken } as const)
          : null

    if (!auth) {
      setPhase('missing_session')
      setRetrying(false)
      return
    }

    try {
      const captured = await capturePaymentIntent(effectiveIntentId, auth)
      setReceipt(captured)
      setPhase('settled')
      if (ctx) {
        clearPaymentContext(ctx)
        if (ctx.target === 'card' && ctx.card_no) {
          clearPaymentAttempt(`card:${ctx.card_no}`)
        } else if (ctx.target === 'order' && ctx.order_id) {
          clearPaymentAttempt(`order:${ctx.order_id}`)
        }
      }
    } catch (err) {
      if (err instanceof StoreApiError) {
        if (
          err.code === 'PAYMENT_PENDING' ||
          err.code === 'SESSION_NOT_READY'
        ) {
          setPhase('pending')
          setMessage(describeStoreError(err))
          setRetrying(false)
          return
        }
        if (
          err.code === 'UNALLOCATED_NEEDS_REFUND' ||
          err.code === 'CAPTURE_REFUNDED'
        ) {
          setPhase('unallocated')
          setMessage(describeStoreError(err))
          if (ctx) clearPaymentContext(ctx)
          setRetrying(false)
          return
        }
      }
      setPhase('error')
      setMessage(describeStoreError(err))
    } finally {
      setRetrying(false)
    }
  }, [queryIntentId, queryRef, queryTarget, queryOrderId])

  useEffect(() => {
    void verifyCapture()
  }, [verifyCapture])

  return (
    <>
      <BrandHeader active="return" />

      <main className="mx-auto w-full max-w-2xl px-4 sm:px-6 lg:px-8 py-10 sm:py-16">
        {phase === 'verifying' ? (
          <div className="maison-card p-8 sm:p-12 text-center space-y-4">
            <div className="mx-auto h-10 w-10 rounded-full border-2 border-[#E8E2D8] border-t-[#A88443] animate-spin" />
            <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
              Server-Side Payment Verification
            </p>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              Confirming Your Bespoke Payment…
            </h1>
            <p className="text-sm text-[#5D564E] max-w-md mx-auto">
              Please keep this tab open while we verify settlement directly with the payment gateway and update your studio milestones.
            </p>
          </div>
        ) : phase === 'settled' && receipt ? (
          <div className="space-y-6">
            <div className="maison-card p-6 sm:p-10 space-y-6">
              <div className="text-center space-y-3 border-b border-[#E8E2D8] pb-6">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ECF6F2] border border-[#1F6F54]/20 px-3.5 py-1 text-xs font-medium text-[#1F6F54]">
                  <span>✓</span> Payment Verified &amp; Recorded
                </span>
                <h1 className="font-editorial text-3xl sm:text-4xl text-[#171513]">
                  Thank You for Your Payment
                </h1>
                {isCombinedCardCaptureReceipt(receipt) ? (
                  <p className="font-editorial text-2xl text-[#171513] tabular-nums">
                    {formatMoney(
                      receipt.total_charged_cents,
                      receipt.card.currency_code
                    )}
                  </p>
                ) : (
                  <p className="text-sm text-[#5D564E]">
                    Credited directly to order{' '}
                    <strong className="text-[#171513]">
                      {receipt.order.order_no}
                    </strong>
                    {context
                      ? ` (${formatMoney(
                          context.amount_cents,
                          context.currency_code
                        )})`
                      : ''}
                    .
                  </p>
                )}
              </div>

              {isCombinedCardCaptureReceipt(receipt) ? (
                <div className="space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8C8377]">
                    Updated Custom Jewelry Orders
                  </h2>
                  <div className="divide-y divide-[#E8E2D8] rounded-xl border border-[#E8E2D8]">
                    {receipt.receipts.map((item) => (
                      <div
                        key={item.tranche_id}
                        className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div>
                          <p className="text-sm font-medium text-[#171513]">
                            {item.order.title || item.order.order_no}
                          </p>
                          <p className="text-xs text-[#8C8377] tabular-nums">
                            {item.order.order_no} · Remaining balance:{' '}
                            {formatMoney(
                              item.remaining_balance_cents,
                              item.order.currency_code
                            )}
                          </p>
                        </div>
                        <span className="inline-flex items-center rounded-full bg-[#ECF6F2] px-2.5 py-0.5 text-[11px] font-medium text-[#1F6F54] self-start sm:self-center">
                          {item.is_fully_paid
                            ? 'Paid in Full'
                            : `Stage ${Math.max(1, item.highest_threshold_met_stage_no)} Funded`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5] p-4 space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-[#5D564E]">Custom Piece</span>
                    <span className="font-medium text-[#171513]">
                      {receipt.order.title}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5D564E]">Remaining Balance</span>
                    <span className="font-semibold text-[#171513] tabular-nums">
                      {formatMoney(
                        receipt.remaining_balance_cents,
                        receipt.order.currency_code
                      )}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#5D564E]">Funding Status</span>
                    <span className="font-medium text-[#1F6F54]">
                      {receipt.is_fully_paid
                        ? 'Paid in Full'
                        : `Milestone Stage ${Math.max(1, receipt.highest_threshold_met_stage_no)} Reached`}
                    </span>
                  </div>
                </div>
              )}

              <ComplianceAssurance compact />

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                {savedOrderId ? (
                  <Link
                    href={`/account/custom-orders/${encodeURIComponent(savedOrderId)}`}
                    className="maison-btn-primary flex-1"
                  >
                    Return to Custom Order
                  </Link>
                ) : (
                  <Link
                    href="/account/custom-orders"
                    className="maison-btn-primary flex-1"
                  >
                    Go to My Custom Orders
                  </Link>
                )}
                {savedCardToken ? (
                  <Link
                    href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                    className="maison-btn-secondary"
                  >
                    View Card Receipt
                  </Link>
                ) : null}
              </div>
            </div>
          </div>
        ) : phase === 'pending' ? (
          <div className="maison-card p-8 sm:p-10 text-center space-y-5">
            <span className="inline-flex items-center rounded-full bg-[#FEF6EB] border border-[#C4A265]/40 px-3 py-1 text-xs font-medium text-[#9A5B13]">
              Awaiting Provider Confirmation
            </span>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              Payment Still Confirming
            </h1>
            <p className="text-sm text-[#5D564E] max-w-md mx-auto leading-relaxed">
              {message ||
                'Your payment provider is still finalizing authorization. You may safely retry verification below—no duplicate charge will be created.'}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                disabled={retrying}
                onClick={() => void verifyCapture()}
                className="maison-btn-primary w-full sm:w-auto"
              >
                {retrying ? 'Checking…' : 'Retry Verification'}
              </button>
              <Link
                href="/account/custom-orders"
                className="maison-btn-secondary w-full sm:w-auto"
              >
                View My Custom Orders
              </Link>
            </div>
          </div>
        ) : phase === 'unallocated' ? (
          <div className="maison-card p-8 sm:p-10 space-y-5">
            <div className="text-center space-y-3">
              <span className="inline-flex items-center rounded-full bg-[#FEF6EB] border border-[#C4A265]/40 px-3 py-1 text-xs font-medium text-[#9A5B13]">
                Priority Concierge Assistance
              </span>
              <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
                Funds Safely Recorded · Concierge Review Initiated
              </h1>
              <p className="text-sm text-[#5D564E] leading-relaxed max-w-lg mx-auto">
                Your payment has been securely recorded by our system. Because an order balance or status changed during checkout, our jewelry concierge and finance team have been notified automatically and will prioritize returning the funds to your original payment method or assisting you directly.
              </p>
            </div>
            {context?.intent_no ? (
              <div className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5] p-4 text-center text-xs text-[#5D564E]">
                Reference Number:{' '}
                <span className="font-semibold text-[#171513] tabular-nums">
                  {context.intent_no}
                </span>
              </div>
            ) : null}
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <Link
                href="/account/custom-orders"
                className="maison-btn-primary w-full sm:w-auto"
              >
                View My Custom Orders
              </Link>
              <Link href="/" className="maison-btn-secondary w-full sm:w-auto">
                Return to Studio Home
              </Link>
            </div>
          </div>
        ) : phase === 'missing_session' ? (
          <div className="maison-card p-8 sm:p-10 text-center space-y-5">
            <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
              Payment Verification Notice
            </p>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              Checkout Session Not Found on This Tab
            </h1>
            <p className="text-sm text-[#5D564E] max-w-lg mx-auto leading-relaxed">
              For your privacy, payment card credentials remain strictly within the browser tab where checkout began. If you have already completed payment, please return to your original payment card link and refresh—server-side confirmation updates your receipt automatically—or sign in to My Custom Orders to view your latest balance.
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <Link
                href="/account/custom-orders"
                className="maison-btn-primary w-full sm:w-auto"
              >
                Sign In to My Custom Orders
              </Link>
              <Link href="/" className="maison-btn-secondary w-full sm:w-auto">
                Open a Payment Card Link
              </Link>
            </div>
          </div>
        ) : (
          <div className="maison-card p-8 sm:p-10 text-center space-y-5">
            <span className="inline-flex items-center rounded-full bg-[#FDF2F2] border border-[#9E2A2B]/20 px-3 py-1 text-xs font-medium text-[#9E2A2B]">
              Verification Interrupted
            </span>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              We Could Not Confirm Settlement Yet
            </h1>
            <p className="text-sm text-[#5D564E] max-w-md mx-auto leading-relaxed">
              {message ||
                'A temporary connection issue interrupted verification. Please retry below, or check your original payment card link.'}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                disabled={retrying}
                onClick={() => void verifyCapture()}
                className="maison-btn-primary w-full sm:w-auto"
              >
                {retrying ? 'Retrying…' : 'Retry Verification'}
              </button>
              {savedCardToken ? (
                <Link
                  href={`/custom-payment-cards/${encodeURIComponent(savedCardToken)}`}
                  className="maison-btn-secondary w-full sm:w-auto"
                >
                  Return to Payment Card
                </Link>
              ) : (
                <Link
                  href="/account/custom-orders"
                  className="maison-btn-secondary w-full sm:w-auto"
                >
                  My Custom Orders
                </Link>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  )
}
