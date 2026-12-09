'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  formatCentsToInput,
  formatDateTime,
  formatMoney,
  isImageMediaUrl,
  isVideoMediaUrl,
  parseMajorToCents,
  toSafeHttpUrl,
} from '@/lib/format'
import {
  buildSafeReturnPath,
  clearCustomerSession,
  clearPaymentAttempt,
  createOrderPaymentIntent,
  describeStoreError,
  fetchCustomerOrderDetail,
  getCustomerEmail,
  getCustomerToken,
  getOrCreatePaymentAttempt,
  isOceanProvider,
  savePaymentContext,
  StoreApiError,
  submitOceanCheckoutForm,
  validateBillingAddress,
  type BillingAddressInput,
  type CustomerOrderDetailResponse,
  type CustomProvider,
  type PaymentMode,
} from '@/lib/store-api'
import { BrandHeader } from './BrandHeader'
import { ComplianceAssurance } from './ComplianceAssurance'
import { CustomerSignInCard } from './CustomerSignInCard'
import { PaymentMethodSelector } from './PaymentMethodSelector'
import { StageTimeline } from './StageTimeline'

interface OrderDetailClientProps {
  orderId: string
}

type PresetChoice = 'next_milestone' | 'full_balance' | 'custom'

const DEFAULT_BILLING: BillingAddressInput = {
  first_name: '',
  last_name: '',
  address_1: '',
  address_2: '',
  phone: '',
  country_code: 'US',
  city: '',
  province: '',
  postal_code: '',
}

const ARTIFACT_KIND_LABELS: Record<string, string> = {
  concept_sketch: 'Concept Sketch',
  cad_3d_render: '3D CAD Preview',
  wax_model: 'Wax Model',
  production_qc_photo: 'Studio Bench Inspection',
  production_qc_video: 'Final Inspection Video',
  packaging_photo: 'Presentation Box & Packaging',
  other: 'Atelier Deliverable',
}

function providerLabel(provider: string): string {
  switch (provider) {
    case 'paypal_ppcp':
      return 'PayPal'
    case 'paypal_pay_in_4':
      return 'PayPal Pay Later'
    case 'ocean_card':
      return 'Credit / Debit Card'
    case 'ocean_applepay':
      return 'Apple Pay'
    case 'bank_wire':
      return 'Bank Wire'
    default:
      return provider.replace(/_/g, ' ')
  }
}

export function OrderDetailClient({ orderId }: OrderDetailClientProps) {
  const router = useRouter()
  const [token, setToken] = useState<string | null>(null)
  const [email, setEmail] = useState<string | null>(null)
  const [authChecked, setAuthChecked] = useState(false)
  const [sessionNotice, setSessionNotice] = useState<string | null>(null)

  const [detail, setDetail] = useState<CustomerOrderDetailResponse | null>(null)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)

  const [preset, setPreset] = useState<PresetChoice>('next_milestone')
  const [customAmountInput, setCustomAmountInput] = useState('')
  const [provider, setProvider] = useState<CustomProvider>('paypal_ppcp')
  const [billing, setBilling] = useState<BillingAddressInput>(DEFAULT_BILLING)
  const [oceanBlocked, setOceanBlocked] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)

  const loadDetail = useCallback(
    async (jwt: string) => {
      setLoading(true)
      setLoadError(null)
      setPaymentError(null)
      setOceanBlocked(false)
      try {
        const res = await fetchCustomerOrderDetail(jwt, orderId)
        setDetail(res)
        const nextStage = res.stages.find((s) => s.shortfall_cents > 0)
        if (nextStage && nextStage.shortfall_cents < res.remaining_balance_cents) {
          setPreset('next_milestone')
          setCustomAmountInput(formatCentsToInput(nextStage.shortfall_cents))
        } else if (res.remaining_balance_cents > 0) {
          setPreset('full_balance')
          setCustomAmountInput(formatCentsToInput(res.remaining_balance_cents))
        }
      } catch (err) {
        if (err instanceof StoreApiError && err.status === 401) {
          clearCustomerSession()
          setToken(null)
          setEmail(null)
          setSessionNotice(
            'Your private client session expired. Please sign in to view this order.'
          )
        } else {
          setLoadError(describeStoreError(err))
        }
      } finally {
        setLoading(false)
      }
    },
    [orderId]
  )

  useEffect(() => {
    const storedToken = getCustomerToken()
    const storedEmail = getCustomerEmail()
    setToken(storedToken)
    setEmail(storedEmail)
    setAuthChecked(true)
    if (storedToken) {
      void loadDetail(storedToken)
    }
  }, [loadDetail])

  const nextUnmetStage = useMemo(
    () => detail?.stages.find((s) => s.shortfall_cents > 0) ?? null,
    [detail]
  )

  const selectedAmountCents = useMemo(() => {
    if (!detail) return null
    if (preset === 'next_milestone' && nextUnmetStage) {
      return Math.min(
        nextUnmetStage.shortfall_cents,
        detail.remaining_balance_cents
      )
    }
    if (preset === 'full_balance') {
      return detail.remaining_balance_cents
    }
    return parseMajorToCents(customAmountInput, {
      maxCents: detail.remaining_balance_cents,
    })
  }, [detail, preset, nextUnmetStage, customAmountInput])

  const customInputError = useMemo(() => {
    if (!detail || preset !== 'custom') return null
    if (!customAmountInput.trim()) return null
    const parsed = parseMajorToCents(customAmountInput)
    if (parsed === null) {
      return 'Enter a valid positive amount (e.g. 250.00 or 1,200.00).'
    }
    if (parsed > detail.remaining_balance_cents) {
      return `Amount cannot exceed the remaining balance of ${formatMoney(
        detail.remaining_balance_cents,
        detail.order.currency_code
      )}.`
    }
    return null
  }, [detail, preset, customAmountInput])

  const artifactsByStage = useMemo(() => {
    const groups = new Map<number, CustomerOrderDetailResponse['artifacts']>()
    for (const artifact of detail?.artifacts ?? []) {
      const list = groups.get(artifact.stage) ?? []
      list.push(artifact)
      groups.set(artifact.stage, list)
    }
    return groups
  }, [detail])

  const handleSignOut = () => {
    clearCustomerSession()
    setToken(null)
    setEmail(null)
    setDetail(null)
    setSessionNotice('You have signed out cleanly.')
  }

  const handleSignedIn = (newToken: string, newEmail: string) => {
    setToken(newToken)
    setEmail(newEmail)
    setSessionNotice(null)
    void loadDetail(newToken)
  }

  const handlePayNow = async () => {
    if (!token || !detail) return
    setPaymentError(null)

    if (!selectedAmountCents || selectedAmountCents <= 0) {
      setPaymentError('Please enter a valid payment amount.')
      return
    }
    if (selectedAmountCents > detail.remaining_balance_cents) {
      setPaymentError('The payment amount exceeds your remaining order balance.')
      return
    }
    if (isOceanProvider(provider)) {
      if (oceanBlocked) {
        setPaymentError(
          'Credit Card and Apple Pay are unavailable for this payment amount. Please select PayPal or PayPal Pay Later.'
        )
        return
      }
      const billingError = validateBillingAddress(billing)
      if (billingError) {
        setPaymentError(billingError)
        return
      }
    }

    const paymentMode: PaymentMode =
      provider === 'paypal_pay_in_4'
        ? 'installment'
        : selectedAmountCents === detail.remaining_balance_cents
          ? 'full'
          : 'partial'

    const fingerprint = JSON.stringify({
      order_id: detail.order.id,
      version: detail.order.version,
      amount_cents: selectedAmountCents,
      provider,
      paymentMode,
    })

    const { idempotencyKey, returnRef } = getOrCreatePaymentAttempt(
      `order:${detail.order.id}`,
      fingerprint
    )
    const returnPath = buildSafeReturnPath('order', returnRef, {
      orderId: detail.order.id,
    })

    setSubmitting(true)
    try {
      const intent = await createOrderPaymentIntent(token, detail.order.id, {
        payment_provider: provider,
        payment_mode: paymentMode,
        currency_code: detail.order.currency_code,
        amount_cents: selectedAmountCents,
        expected_version: detail.order.version,
        idempotency_key: idempotencyKey,
        return_path: returnPath,
        ...(isOceanProvider(provider) ? { billing_address: billing } : {}),
      })

      savePaymentContext({
        intent_id: intent.id,
        intent_no: intent.intent_no,
        ref: returnRef,
        target: 'order',
        order_id: detail.order.id,
        order_no: detail.order.order_no,
        amount_cents: intent.amount_cents,
        currency_code: intent.currency_code,
        payment_provider: intent.payment_provider,
        created_at: new Date().toISOString(),
      })

      if (intent.status === 'settled') {
        clearPaymentAttempt(`order:${detail.order.id}`)
        router.push(
          `/payment/return?intent_id=${encodeURIComponent(intent.id)}&target=order&order_id=${encodeURIComponent(detail.order.id)}`
        )
        return
      }

      const redirectUrl =
        intent.session?.approval_url ?? intent.session?.checkout_url
      if (redirectUrl) {
        const safeRedirect = toSafeHttpUrl(redirectUrl)
        if (!safeRedirect) {
          throw new Error('Gateway returned an invalid checkout URL.')
        }
        window.location.assign(safeRedirect)
        return
      }

      if (intent.session?.fields) {
        submitOceanCheckoutForm(
          intent.session.fields,
          Boolean(intent.session.sandbox)
        )
        return
      }

      router.push(
        `/payment/return?intent_id=${encodeURIComponent(intent.id)}&target=order&order_id=${encodeURIComponent(detail.order.id)}`
      )
    } catch (err) {
      if (err instanceof StoreApiError) {
        if (err.status === 401) {
          clearCustomerSession()
          setToken(null)
          setEmail(null)
          setSessionNotice(
            'Your session expired before checkout started. Please sign in and try again.'
          )
          return
        }
        if (err.code === 'OCEAN_LIMIT_EXCEEDED') {
          setOceanBlocked(true)
          setProvider('paypal_ppcp')
        }
      }
      setPaymentError(describeStoreError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const order = detail?.order
  const grandTotal = order
    ? order.product_total_cents + order.shipping_fee_cents
    : 0
  const netPaid = order
    ? Math.max(0, order.paid_total_cents - order.refunded_total_cents)
    : 0
  const progressPct =
    grandTotal > 0 ? Math.min(100, Math.round((netPaid / grandTotal) * 100)) : 0
  const canPay =
    Boolean(detail && order) &&
    detail!.remaining_balance_cents > 0 &&
    order!.status !== 'cancelled' &&
    order!.status !== 'completed'

  return (
    <>
      <BrandHeader
        active="orders"
        customerEmail={email}
        onSignOut={token ? handleSignOut : undefined}
      />

      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {!authChecked ? (
          <div className="maison-card p-10 text-center">
            <p className="text-sm text-[#8C8377]">Loading studio record…</p>
          </div>
        ) : !token ? (
          <CustomerSignInCard
            onSignedIn={handleSignedIn}
            notice={sessionNotice}
          />
        ) : loading && !detail ? (
          <div className="maison-card p-10 text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E8E2D8] border-t-[#A88443] animate-spin" />
            <p className="text-sm text-[#5D564E]">
              Loading your custom piece timeline…
            </p>
          </div>
        ) : loadError || !detail || !order ? (
          <div className="mx-auto max-w-xl maison-card p-8 text-center space-y-4">
            <h1 className="font-editorial text-2xl text-[#171513]">
              Unable to Load Custom Order
            </h1>
            <p className="text-sm text-[#5D564E]">
              {loadError || 'This custom order could not be found on your account.'}
            </p>
            <div className="flex justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => void loadDetail(token)}
                className="maison-btn-secondary"
              >
                Retry
              </button>
              <Link href="/account/custom-orders" className="maison-btn-primary">
                Back to My Orders
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Link
                href="/account/custom-orders"
                className="text-xs font-medium text-[#5D564E] hover:text-[#171513]"
              >
                ← Back to My Custom Orders
              </Link>
              <button
                type="button"
                onClick={() => void loadDetail(token)}
                disabled={loading}
                className="text-xs font-medium text-[#A88443] hover:underline cursor-pointer"
              >
                {loading ? 'Refreshing…' : 'Refresh Latest Progress'}
              </button>
            </div>

            {/* Hero Order Summary */}
            <section className="maison-card p-6 sm:p-8 space-y-6">
              <div className="flex flex-col md:flex-row md:items-start justify-between gap-5">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold uppercase tracking-[0.16em] text-[#A88443] tabular-nums">
                      {order.order_no}
                    </span>
                    {order.bundle_group_no ? (
                      <span className="inline-flex items-center rounded-full bg-[#F7F1E4] px-2.5 py-0.5 text-[11px] font-medium text-[#A88443]">
                        Suite {order.bundle_group_no}
                      </span>
                    ) : null}
                    <span className="inline-flex items-center rounded-full bg-[#ECF6F2] px-2.5 py-0.5 text-[11px] font-medium text-[#1F6F54]">
                      Physical Fine Jewelry · Insured Delivery
                    </span>
                  </div>
                  <h1 className="font-editorial text-2xl sm:text-4xl text-[#171513]">
                    {order.title}
                  </h1>
                  <p className="text-xs text-[#8C8377]">
                    Studio Reference SKU: {order.sku}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-4 sm:gap-6 rounded-xl border border-[#E8E2D8] bg-[#FAF8F5] p-4 shrink-0">
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#8C8377]">
                      Total Piece
                    </p>
                    <p className="mt-1 text-base sm:text-lg font-semibold text-[#171513] tabular-nums">
                      {formatMoney(grandTotal, order.currency_code)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#8C8377]">
                      Paid to Date
                    </p>
                    <p className="mt-1 text-base sm:text-lg font-semibold text-[#1F6F54] tabular-nums">
                      {formatMoney(netPaid, order.currency_code)}
                    </p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-[0.14em] text-[#8C8377]">
                      Remaining
                    </p>
                    <p className="mt-1 text-base sm:text-lg font-semibold text-[#171513] tabular-nums">
                      {formatMoney(
                        detail.remaining_balance_cents,
                        order.currency_code
                      )}
                    </p>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-[#5D564E]">
                  <span>Overall Funding Progress</span>
                  <span className="font-medium tabular-nums">
                    {progressPct}% funded
                  </span>
                </div>
                <div className="h-2.5 w-full rounded-full bg-[#F5F1EA] overflow-hidden">
                  <div
                    className="h-full rounded-full bg-[#A88443] transition-all"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
              </div>
            </section>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Left Column: 4-Stage Timeline, Deliverables Gallery, Payment Ledger */}
              <div className="lg:col-span-7 space-y-8">
                <section className="maison-card p-6 space-y-5">
                  <div>
                    <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#A88443]">
                      Four-Stage Craftsmanship Journey
                    </p>
                    <h2 className="mt-1 font-editorial text-2xl text-[#171513]">
                      Studio Milestones &amp; Progress
                    </h2>
                  </div>
                  <StageTimeline
                    stages={detail.stages}
                    currencyCode={order.currency_code}
                    currentStage={order.current_stage}
                    stageStarted={order.stage_started}
                  />
                </section>

                {/* Deliverables Gallery */}
                <section className="maison-card p-6 space-y-5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#A88443]">
                        Complimentary Previews &amp; Inspection
                      </p>
                      <h2 className="mt-1 font-editorial text-2xl text-[#171513]">
                        Design &amp; Production Deliverables
                      </h2>
                    </div>
                    <span className="text-xs text-[#8C8377] tabular-nums">
                      {detail.artifacts.length} item
                      {detail.artifacts.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  {detail.artifacts.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[#D7CEC0] bg-[#FAF8F5] p-6 text-center space-y-1.5">
                      <p className="text-sm font-medium text-[#171513]">
                        Atelier Previews Coming Soon
                      </p>
                      <p className="text-xs text-[#8C8377]">
                        As your designer completes concept sketches, 3D CAD views, and bench inspection videos, they will appear here for your review.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {[1, 2, 3, 4].map((stageNo) => {
                        const list = artifactsByStage.get(stageNo)
                        if (!list || list.length === 0) return null
                        return (
                          <div key={stageNo} className="space-y-3">
                            <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8C8377]">
                              Stage {stageNo} Deliverables
                            </h3>
                            <div className="space-y-4">
                              {list.map((artifact) => {
                                const safeUrls = (artifact.media_urls ?? [])
                                  .map((u) => toSafeHttpUrl(u))
                                  .filter((u): u is string => u !== null)

                                return (
                                  <div
                                    key={artifact.id}
                                    className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5]/60 p-4 space-y-3"
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div>
                                        <p className="text-sm font-medium text-[#171513]">
                                          {artifact.title}
                                        </p>
                                        <p className="text-xs text-[#8C8377]">
                                          {ARTIFACT_KIND_LABELS[artifact.kind] ??
                                            'Atelier Deliverable'}
                                        </p>
                                      </div>
                                      {artifact.customer_confirmed_at ? (
                                        <span className="inline-flex items-center gap-1 rounded-full bg-[#ECF6F2] border border-[#1F6F54]/20 px-2.5 py-0.5 text-[11px] font-medium text-[#1F6F54]">
                                          <span>✓</span> Approved{' '}
                                          {formatDateTime(
                                            artifact.customer_confirmed_at
                                          )}
                                        </span>
                                      ) : (
                                        <span className="inline-flex items-center rounded-full bg-[#FEF6EB] border border-[#C4A265]/40 px-2.5 py-0.5 text-[11px] font-medium text-[#9A5B13]">
                                          Ready for Review
                                        </span>
                                      )}
                                    </div>

                                    {safeUrls.length > 0 ? (
                                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        {safeUrls.map((safeUrl, idx) => (
                                          <div
                                            key={`${artifact.id}-${idx}`}
                                            className="rounded-lg border border-[#E8E2D8] bg-white overflow-hidden"
                                          >
                                            {isVideoMediaUrl(safeUrl) ? (
                                              <video
                                                src={safeUrl}
                                                controls
                                                preload="metadata"
                                                className="w-full max-h-56 bg-black"
                                              />
                                            ) : isImageMediaUrl(safeUrl) ? (
                                              <a
                                                href={safeUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="block"
                                              >
                                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                                <img
                                                  src={safeUrl}
                                                  alt={`${artifact.title} preview ${idx + 1}`}
                                                  className="w-full h-44 object-cover hover:opacity-95 transition-opacity"
                                                />
                                              </a>
                                            ) : null}
                                            <div className="px-3 py-2 flex items-center justify-between text-xs">
                                              <span className="text-[#8C8377]">
                                                Preview {idx + 1}
                                              </span>
                                              <a
                                                href={safeUrl}
                                                target="_blank"
                                                rel="noopener noreferrer"
                                                className="font-medium text-[#A88443] hover:underline"
                                              >
                                                Open Full View ↗
                                              </a>
                                            </div>
                                          </div>
                                        ))}
                                      </div>
                                    ) : (
                                      <p className="text-xs text-[#8C8377]">
                                        No external preview links attached.
                                      </p>
                                    )}
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>

                {/* Transparent Payment Ledger & Quote Revisions */}
                <section className="maison-card p-6 space-y-5">
                  <div>
                    <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#A88443]">
                      Financial Transparency
                    </p>
                    <h2 className="mt-1 font-editorial text-2xl text-[#171513]">
                      Payment Summary &amp; History
                    </h2>
                  </div>

                  <div className="rounded-xl border border-[#E8E2D8] divide-y divide-[#E8E2D8] text-sm">
                    <div className="px-4 py-3 flex justify-between">
                      <span className="text-[#5D564E]">
                        Handcrafted Fine Jewelry Piece
                      </span>
                      <span className="font-medium text-[#171513] tabular-nums">
                        {formatMoney(
                          order.product_total_cents,
                          order.currency_code
                        )}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex justify-between">
                      <span className="text-[#5D564E]">
                        Insured Physical Delivery
                      </span>
                      <span className="font-medium text-[#171513] tabular-nums">
                        {order.shipping_fee_cents === 0
                          ? 'Complimentary'
                          : formatMoney(
                              order.shipping_fee_cents,
                              order.currency_code
                            )}
                      </span>
                    </div>
                    <div className="px-4 py-3 flex justify-between">
                      <span className="text-[#5D564E]">
                        Captured Payments to Date
                      </span>
                      <span className="font-medium text-[#1F6F54] tabular-nums">
                        {formatMoney(order.paid_total_cents, order.currency_code)}
                      </span>
                    </div>
                    {order.refunded_total_cents > 0 ? (
                      <div className="px-4 py-3 flex justify-between">
                        <span className="text-[#5D564E]">
                          Refunded Adjustments
                        </span>
                        <span className="font-medium text-[#9A5B13] tabular-nums">
                          -
                          {formatMoney(
                            order.refunded_total_cents,
                            order.currency_code
                          )}
                        </span>
                      </div>
                    ) : null}
                    <div className="px-4 py-3.5 bg-[#FAF8F5] flex justify-between font-medium">
                      <span className="text-[#171513]">Remaining Balance</span>
                      <span className="text-[#171513] tabular-nums">
                        {formatMoney(
                          detail.remaining_balance_cents,
                          order.currency_code
                        )}
                      </span>
                    </div>
                  </div>

                  {detail.payments && detail.payments.length > 0 ? (
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8C8377]">
                        Recorded Payments
                      </h3>
                      <div className="divide-y divide-[#E8E2D8] rounded-xl border border-[#E8E2D8]">
                        {detail.payments.map((tranche) => (
                          <div
                            key={tranche.id}
                            className="p-3.5 flex items-center justify-between gap-3 text-sm"
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-medium text-[#171513]">
                                  {providerLabel(tranche.provider)}
                                </span>
                                {tranche.metadata_json?.installment
                                  ?.bnpl_provider ? (
                                  <span className="inline-flex items-center rounded-full bg-[#F7F1E4] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[#A88443]">
                                    BNPL Confirmed
                                  </span>
                                ) : null}
                              </div>
                              <p className="text-xs text-[#8C8377] mt-0.5">
                                {formatDateTime(tranche.paid_at)}
                              </p>
                            </div>
                            <span className="font-semibold text-[#1F6F54] tabular-nums">
                              {formatMoney(
                                tranche.amount_cents,
                                tranche.currency_code
                              )}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {detail.quote_revisions && detail.quote_revisions.length > 0 ? (
                    <div className="space-y-2.5">
                      <h3 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8C8377]">
                        Quote Revisions
                      </h3>
                      <div className="space-y-2">
                        {detail.quote_revisions.map((rev) => (
                          <div
                            key={rev.id}
                            className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5] p-3.5 text-xs space-y-1"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-medium text-[#171513]">
                                Revision #{rev.revision_no}
                              </span>
                              <span className="text-[#8C8377]">
                                {formatDateTime(rev.created_at)}
                              </span>
                            </div>
                            <p className="text-[#5D564E]">{rev.revision_reason}</p>
                            <p className="text-[#8C8377] tabular-nums">
                              Updated piece price:{' '}
                              {formatMoney(
                                rev.previous_product_total_cents,
                                order.currency_code
                              )}{' '}
                              →{' '}
                              <strong className="text-[#171513]">
                                {formatMoney(
                                  rev.new_product_total_cents,
                                  order.currency_code
                                )}
                              </strong>
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </section>
              </div>

              {/* Right Column: Flexible Payment Top-Up Panel */}
              <aside className="lg:col-span-5 lg:sticky lg:top-28 space-y-5">
                {canPay ? (
                  <div className="maison-card p-6 space-y-6">
                    <div>
                      <p className="text-[11px] font-semibold tracking-[0.18em] uppercase text-[#A88443]">
                        Flexible Bespoke Payments
                      </p>
                      <h2 className="mt-1 font-editorial text-2xl text-[#171513]">
                        Make a Payment Toward This Piece
                      </h2>
                      <p className="mt-1 text-xs text-[#5D564E]">
                        Contribute any amount toward your next craftsmanship milestone or settle your full balance in one step.
                      </p>
                    </div>

                    <div className="space-y-2.5">
                      {nextUnmetStage &&
                      nextUnmetStage.shortfall_cents <
                        detail.remaining_balance_cents ? (
                        <button
                          type="button"
                          onClick={() => {
                            setPreset('next_milestone')
                            setOceanBlocked(false)
                            setPaymentError(null)
                          }}
                          className={`w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer ${
                            preset === 'next_milestone'
                              ? 'border-[#A88443] bg-[#F7F1E4]/50 ring-1 ring-[#A88443]'
                              : 'border-[#E8E2D8] bg-white hover:border-[#C4A265]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-[#171513]">
                              Pay Next Milestone (Stage {nextUnmetStage.stage_no})
                            </span>
                            <span className="text-sm font-semibold text-[#171513] tabular-nums">
                              {formatMoney(
                                nextUnmetStage.shortfall_cents,
                                order.currency_code
                              )}
                            </span>
                          </div>
                          <p className="text-xs text-[#5D564E] mt-0.5">
                            Completes funding target for Stage{' '}
                            {nextUnmetStage.stage_no}
                          </p>
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => {
                          setPreset('full_balance')
                          setOceanBlocked(false)
                          setPaymentError(null)
                        }}
                        className={`w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer ${
                          preset === 'full_balance'
                            ? 'border-[#A88443] bg-[#F7F1E4]/50 ring-1 ring-[#A88443]'
                            : 'border-[#E8E2D8] bg-white hover:border-[#C4A265]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-medium text-[#171513]">
                            Pay Full Remaining Balance
                          </span>
                          <span className="text-sm font-semibold text-[#171513] tabular-nums">
                            {formatMoney(
                              detail.remaining_balance_cents,
                              order.currency_code
                            )}
                          </span>
                        </div>
                        <p className="text-xs text-[#5D564E] mt-0.5">
                          Covers 100% of remaining piece &amp; insured shipping
                        </p>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setPreset('custom')
                          setOceanBlocked(false)
                          setPaymentError(null)
                        }}
                        className={`w-full text-left rounded-xl border p-3.5 transition-all cursor-pointer ${
                          preset === 'custom'
                            ? 'border-[#A88443] bg-[#F7F1E4]/50 ring-1 ring-[#A88443]'
                            : 'border-[#E8E2D8] bg-white hover:border-[#C4A265]'
                        }`}
                      >
                        <span className="text-sm font-medium text-[#171513]">
                          Custom Amount
                        </span>
                        <p className="text-xs text-[#5D564E] mt-0.5">
                          Choose any amount up to{' '}
                          {formatMoney(
                            detail.remaining_balance_cents,
                            order.currency_code
                          )}
                        </p>
                      </button>

                      {preset === 'custom' ? (
                        <div className="pt-1 space-y-1.5">
                          <label
                            htmlFor="custom-topup-amount"
                            className="block text-xs font-medium text-[#5D564E]"
                          >
                            Enter Amount ({order.currency_code.toUpperCase()})
                          </label>
                          <div className="relative">
                            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#8C8377]">
                              $
                            </span>
                            <input
                              id="custom-topup-amount"
                              type="text"
                              inputMode="decimal"
                              value={customAmountInput}
                              onChange={(e) => {
                                setCustomAmountInput(e.target.value)
                                setOceanBlocked(false)
                                setPaymentError(null)
                              }}
                              placeholder="500.00"
                              className="maison-input pl-7 tabular-nums"
                              disabled={submitting}
                            />
                          </div>
                          {customInputError ? (
                            <p className="text-xs text-[#9E2A2B]">
                              {customInputError}
                            </p>
                          ) : null}
                        </div>
                      ) : null}
                    </div>

                    <div className="border-t border-[#E8E2D8] pt-5">
                      <PaymentMethodSelector
                        selectedProvider={provider}
                        onSelectProvider={(next) => {
                          setProvider(next)
                          setPaymentError(null)
                        }}
                        oceanBlocked={oceanBlocked}
                        billingAddress={billing}
                        onChangeBillingAddress={setBilling}
                        disabled={submitting}
                      />
                    </div>

                    {paymentError ? (
                      <div
                        role="alert"
                        className="rounded-xl border border-[#9E2A2B]/25 bg-[#FDF2F2] p-3.5 text-xs sm:text-sm text-[#9E2A2B]"
                      >
                        {paymentError}
                      </div>
                    ) : null}

                    <button
                      type="button"
                      disabled={
                        submitting ||
                        !selectedAmountCents ||
                        selectedAmountCents <= 0 ||
                        Boolean(customInputError)
                      }
                      onClick={handlePayNow}
                      className="maison-btn-primary w-full py-3.5 text-base"
                    >
                      {submitting
                        ? 'Connecting to Secure Gateway…'
                        : selectedAmountCents
                          ? `Pay ${formatMoney(
                              selectedAmountCents,
                              order.currency_code
                            )} Securely`
                          : 'Enter Payment Amount'}
                    </button>
                  </div>
                ) : (
                  <div className="maison-card p-6 space-y-3">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ECF6F2] border border-[#1F6F54]/20 px-3 py-1 text-xs font-medium text-[#1F6F54]">
                      <span>✓</span>{' '}
                      {order.status === 'cancelled'
                        ? 'Order Closed'
                        : 'Fully Funded'}
                    </span>
                    <h2 className="font-editorial text-2xl text-[#171513]">
                      {order.status === 'cancelled'
                        ? 'This Order Is Cancelled'
                        : 'Balance Paid in Full'}
                    </h2>
                    <p className="text-sm text-[#5D564E] leading-relaxed">
                      {order.status === 'cancelled'
                        ? 'No further payments are needed for this order. Contact your jewelry advisor if you have any questions regarding adjustments.'
                        : 'Thank you. Your custom piece is fully funded and progressing through our master bench and insured delivery workflow.'}
                    </p>
                  </div>
                )}

                <ComplianceAssurance compact />
              </aside>
            </div>
          </div>
        )}
      </main>
    </>
  )
}
