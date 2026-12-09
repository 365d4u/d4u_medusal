'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import {
  formatCentsToInput,
  formatCountdown,
  formatDateTime,
  formatMoney,
  isCardExpired,
  parseMajorToCents,
  toSafeHttpUrl,
} from '@/lib/format'
import {
  buildSafeReturnPath,
  clearPaymentAttempt,
  createCardPaymentIntent,
  describeConflictReason,
  describeStoreError,
  fetchPaymentCard,
  getOrCreatePaymentAttempt,
  isOceanProvider,
  savePaymentContext,
  StoreApiError,
  submitOceanCheckoutForm,
  validateBillingAddress,
  type BillingAddressInput,
  type CombinedPaymentConflictItem,
  type CustomProvider,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { BrandHeader } from './BrandHeader'
import { ComplianceAssurance } from './ComplianceAssurance'
import { PaymentMethodSelector } from './PaymentMethodSelector'

interface CardCheckoutClientProps {
  token: string
}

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

function itemKindLabel(kind?: PublicPaymentCardItem['item_kind']): string {
  switch (kind) {
    case 'new_draft_deposit':
      return 'New Bespoke Commission · Initial Deposit'
    case 'active_order_balance':
      return 'In-Studio Commission · Final Balance'
    case 'active_order_installment':
      return 'In-Studio Commission · Milestone Payment'
    default:
      return 'Custom Fine Jewelry Commission'
  }
}

export function CardCheckoutClient({ token }: CardCheckoutClientProps) {
  const router = useRouter()
  const [card, setCard] = useState<PublicPaymentCard | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{
    status?: number
    message: string
  } | null>(null)

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [editedInputs, setEditedInputs] = useState<Record<string, string>>({})
  const [provider, setProvider] = useState<CustomProvider>('paypal_ppcp')
  const [billing, setBilling] = useState<BillingAddressInput>(DEFAULT_BILLING)
  const [serverOceanBlocked, setServerOceanBlocked] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<CombinedPaymentConflictItem[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())

  const hydrateSelection = useCallback((loaded: PublicPaymentCard) => {
    setSelectedIds(loaded.items.map((item) => item.custom_order_id))
    const initialInputs: Record<string, string> = {}
    for (const item of loaded.items) {
      initialInputs[item.custom_order_id] = formatCentsToInput(
        item.suggested_amount_cents
      )
    }
    setEditedInputs(initialInputs)
    setServerOceanBlocked(false)
    if (loaded.ocean_over_limit && !loaded.ocean_exempt) {
      setProvider((prev) => (isOceanProvider(prev) ? 'paypal_ppcp' : prev))
    }
  }, [])

  const loadCard = useCallback(async () => {
    setLoading(true)
    setLoadError(null)
    setSubmitError(null)
    setConflicts([])
    try {
      const data = await fetchPaymentCard(token)
      setCard(data)
      hydrateSelection(data)
    } catch (err) {
      if (err instanceof StoreApiError && err.status === 404) {
        setLoadError({
          status: 404,
          message:
            'This concierge payment card link could not be found or is no longer active.',
        })
      } else {
        setLoadError({
          status: err instanceof StoreApiError ? err.status : undefined,
          message: describeStoreError(err),
        })
      }
      setCard(null)
    } finally {
      setLoading(false)
    }
  }, [token, hydrateSelection])

  useEffect(() => {
    void loadCard()
  }, [loadCard])

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const effectiveStatus = useMemo(() => {
    if (!card) return null
    if (card.effective_status === 'open' && isCardExpired(card.expires_at, nowMs)) {
      return 'expired' as const
    }
    return card.effective_status
  }, [card, nowMs])

  const countdown = useMemo(
    () => (card?.expires_at ? formatCountdown(card.expires_at, nowMs) : null),
    [card?.expires_at, nowMs]
  )

  const oceanBlocked = Boolean(
    serverOceanBlocked || (card?.ocean_over_limit && !card?.ocean_exempt)
  )

  const computedSelection = useMemo(() => {
    if (!card) {
      return {
        totalCents: 0,
        overrides: {} as Record<string, number>,
        invalidOrderIds: {} as Record<string, string>,
      }
    }
    let totalCents = 0
    const overrides: Record<string, number> = {}
    const invalidOrderIds: Record<string, string> = {}

    for (const item of card.items) {
      if (!selectedIds.includes(item.custom_order_id)) continue
      if (item.allow_amount_edit) {
        const raw = editedInputs[item.custom_order_id] ?? ''
        const parsed = parseMajorToCents(raw)
        if (parsed === null) {
          invalidOrderIds[item.custom_order_id] =
            'Enter a valid positive amount (e.g. 500.00 or 1,250.00).'
        } else {
          totalCents += parsed
          if (parsed !== item.suggested_amount_cents) {
            overrides[item.custom_order_id] = parsed
          }
        }
      } else {
        totalCents += item.suggested_amount_cents
      }
    }
    return { totalCents, overrides, invalidOrderIds }
  }, [card, selectedIds, editedInputs])

  const toggleItem = (item: PublicPaymentCardItem) => {
    if (!item.allow_customer_deselect) return
    setSubmitError(null)
    setConflicts([])
    setSelectedIds((prev) =>
      prev.includes(item.custom_order_id)
        ? prev.filter((id) => id !== item.custom_order_id)
        : [...prev, item.custom_order_id]
    )
  }

  const handleRefreshBalances = async () => {
    if (card) {
      clearPaymentAttempt(`card:${card.card_no}`)
    }
    await loadCard()
  }

  const handleSubmitPayment = async () => {
    if (!card) return
    setSubmitError(null)
    setConflicts([])

    if (selectedIds.length === 0) {
      setSubmitError('Please select at least one bespoke piece to pay.')
      return
    }
    if (Object.keys(computedSelection.invalidOrderIds).length > 0) {
      setSubmitError('Please correct the highlighted payment amount before continuing.')
      return
    }
    if (isOceanProvider(provider)) {
      if (oceanBlocked) {
        setSubmitError(
          'Credit Card and Apple Pay are unavailable for this payment amount. Please select PayPal or PayPal Pay Later.'
        )
        return
      }
      const billingError = validateBillingAddress(billing)
      if (billingError) {
        setSubmitError(billingError)
        return
      }
    }

    const sortedSelected = [...selectedIds].sort()
    const sortedOverrides = Object.fromEntries(
      Object.entries(computedSelection.overrides).sort(([a], [b]) =>
        a.localeCompare(b)
      )
    )
    const fingerprint = JSON.stringify({
      card_no: card.card_no,
      provider,
      selected: sortedSelected,
      overrides: sortedOverrides,
    })

    const { idempotencyKey, returnRef } = getOrCreatePaymentAttempt(
      `card:${card.card_no}`,
      fingerprint
    )

    let returnPath: string
    try {
      returnPath = buildSafeReturnPath('card', returnRef, { cardToken: token })
    } catch (err) {
      setSubmitError(describeStoreError(err))
      return
    }

    setSubmitting(true)
    try {
      const paymentMode =
        provider === 'paypal_pay_in_4' ? 'installment' : 'partial'
      const intent = await createCardPaymentIntent(token, {
        payment_provider: provider,
        payment_mode: paymentMode,
        currency_code: card.currency_code,
        selected_order_ids: sortedSelected,
        ...(Object.keys(sortedOverrides).length > 0
          ? { amount_overrides_cents: sortedOverrides }
          : {}),
        idempotency_key: idempotencyKey,
        return_path: returnPath,
        ...(isOceanProvider(provider) ? { billing_address: billing } : {}),
      })

      savePaymentContext({
        intent_id: intent.id,
        intent_no: intent.intent_no,
        ref: returnRef,
        target: 'card',
        card_token: token,
        card_no: card.card_no,
        amount_cents: intent.amount_cents,
        currency_code: intent.currency_code,
        payment_provider: intent.payment_provider,
        created_at: new Date().toISOString(),
      })

      if (intent.status === 'settled') {
        router.push(
          `/payment/return?intent_id=${encodeURIComponent(intent.id)}&target=card`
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
        `/payment/return?intent_id=${encodeURIComponent(intent.id)}&target=card`
      )
    } catch (err) {
      if (err instanceof StoreApiError) {
        if (err.code === 'OCEAN_LIMIT_EXCEEDED') {
          setServerOceanBlocked(true)
          setProvider('paypal_ppcp')
        }
        if (err.code === 'COMBINED_PAYMENT_CONFLICT' && err.conflicts?.length) {
          setConflicts(err.conflicts)
        }
      }
      setSubmitError(describeStoreError(err))
    } finally {
      setSubmitting(false)
    }
  }

  const orderNoById = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of card?.items ?? []) {
      map.set(item.custom_order_id, item.custom_order_no)
    }
    return map
  }, [card])

  return (
    <>
      <BrandHeader active="checkout" />
      <main className="mx-auto w-full max-w-6xl px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        {loading ? (
          <div className="maison-card p-10 text-center space-y-3">
            <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E8E2D8] border-t-[#A88443] animate-spin" />
            <p className="font-editorial text-lg text-[#171513]">
              Preparing Your Private Payment Card…
            </p>
            <p className="text-xs text-[#8C8377]">
              Verifying latest bespoke balances with our studio.
            </p>
          </div>
        ) : loadError || !card ? (
          <div className="mx-auto max-w-xl maison-card p-8 sm:p-10 text-center space-y-5">
            <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
              Concierge Payment Card
            </p>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              {loadError?.status === 404
                ? 'Payment Card Unavailable'
                : 'Unable to Load Payment Card'}
            </h1>
            <p className="text-sm text-[#5D564E] leading-relaxed">
              {loadError?.message ||
                'Please contact your dedicated jewelry advisor for a fresh payment card link.'}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={handleRefreshBalances}
                className="maison-btn-secondary w-full sm:w-auto"
              >
                Try Again
              </button>
              <Link
                href="/account/custom-orders"
                className="maison-btn-primary w-full sm:w-auto"
              >
                View My Custom Orders
              </Link>
            </div>
          </div>
        ) : effectiveStatus === 'paid' ? (
          <div className="mx-auto max-w-2xl space-y-6">
            <div className="maison-card p-6 sm:p-10 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#E8E2D8] pb-6">
                <div>
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-[#ECF6F2] border border-[#1F6F54]/20 px-3 py-1 text-xs font-medium text-[#1F6F54]">
                    <span>✓</span> Payment Confirmed
                  </span>
                  <h1 className="mt-3 font-editorial text-2xl sm:text-3xl text-[#171513]">
                    Bespoke Payment Receipt
                  </h1>
                  <p className="mt-1 text-xs text-[#8C8377] tabular-nums">
                    Card {card.card_no}
                    {card.executed_at
                      ? ` · Settled ${formatDateTime(card.executed_at)}`
                      : ''}
                  </p>
                </div>
                <div className="sm:text-right">
                  <p className="text-[11px] uppercase tracking-[0.14em] text-[#8C8377]">
                    Total Settled
                  </p>
                  <p className="font-editorial text-3xl text-[#171513] tabular-nums mt-0.5">
                    {formatMoney(
                      card.settled_total_cents ?? card.total_amount_cents,
                      card.currency_code
                    )}
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <h2 className="text-xs font-semibold uppercase tracking-[0.14em] text-[#8C8377]">
                  Allocated Bespoke Pieces
                </h2>
                {(card.settled_items ?? []).length > 0 ? (
                  <div className="divide-y divide-[#E8E2D8] rounded-xl border border-[#E8E2D8]">
                    {(card.settled_items ?? []).map((item) => (
                      <div
                        key={item.custom_order_id}
                        className="p-4 flex items-center justify-between gap-4"
                      >
                        <div>
                          <p className="text-sm font-medium text-[#171513]">
                            {item.custom_order_no}
                          </p>
                          <p className="text-xs text-[#5D564E] mt-0.5">
                            Custom Handcrafted Fine Jewelry · Insured Physical Delivery
                          </p>
                        </div>
                        <p className="text-sm font-semibold text-[#1F6F54] tabular-nums">
                          {formatMoney(
                            item.allocated_amount_cents,
                            card.currency_code
                          )}
                        </p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-[#5D564E]">
                    Your payment has been credited to your custom order balances.
                  </p>
                )}
              </div>

              {(card.deselected_order_ids ?? []).length > 0 ? (
                <div className="rounded-xl border border-[#E8E2D8] bg-[#FAF8F5] p-4 space-y-1.5">
                  <p className="text-xs font-medium text-[#5D564E]">
                    Pieces Not Included in This Payment
                  </p>
                  <p className="text-xs text-[#8C8377]">
                    {(card.deselected_order_ids ?? [])
                      .map((id) => orderNoById.get(id) ?? id)
                      .join(', ')}{' '}
                    — these remain open on your account and can be paid anytime from My Custom Orders.
                  </p>
                </div>
              ) : null}

              <ComplianceAssurance compact />

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <Link
                  href="/account/custom-orders"
                  className="maison-btn-primary flex-1"
                >
                  Track Progress in My Custom Orders
                </Link>
                <Link href="/" className="maison-btn-secondary">
                  Studio Home
                </Link>
              </div>
            </div>
          </div>
        ) : effectiveStatus !== 'open' ? (
          <div className="mx-auto max-w-xl maison-card p-8 sm:p-10 text-center space-y-5">
            <span className="inline-flex items-center rounded-full bg-[#F5F1EA] border border-[#E8E2D8] px-3 py-1 text-xs font-medium text-[#5D564E] uppercase tracking-wider">
              {effectiveStatus === 'expired'
                ? 'Link Expired'
                : effectiveStatus === 'cancelled'
                  ? 'Card Cancelled'
                  : 'Payment Processing'}
            </span>
            <h1 className="font-editorial text-2xl sm:text-3xl text-[#171513]">
              {effectiveStatus === 'expired'
                ? 'This Payment Card Has Expired'
                : effectiveStatus === 'cancelled'
                  ? 'This Payment Card Was Cancelled'
                  : 'Payment Currently Processing'}
            </h1>
            <p className="text-sm text-[#5D564E] leading-relaxed">
              {effectiveStatus === 'expired'
                ? `Card ${card.card_no} has reached its expiration window to ensure you always see accurate bespoke balances. Please message your dedicated jewelry advisor for a freshly issued payment card.`
                : effectiveStatus === 'cancelled'
                  ? `Card ${card.card_no} is no longer active. Your jewelry advisor can send an updated card whenever you are ready.`
                  : `Card ${card.card_no} is currently being confirmed with the payment provider. Refresh in a moment to view your confirmed receipt.`}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
              <button
                type="button"
                onClick={handleRefreshBalances}
                className="maison-btn-secondary w-full sm:w-auto"
              >
                Refresh Status
              </button>
              <Link
                href="/account/custom-orders"
                className="maison-btn-primary w-full sm:w-auto"
              >
                Go to My Custom Orders
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E8E2D8] pb-6">
              <div>
                <p className="text-[11px] font-semibold tracking-[0.2em] uppercase text-[#A88443]">
                  Private Concierge Checkout · {card.card_no}
                </p>
                <h1 className="mt-2 font-editorial text-3xl sm:text-4xl text-[#171513]">
                  Review Your Bespoke Pieces
                </h1>
                <p className="mt-2 text-sm text-[#5D564E]">
                  Complete payment securely in one step. Funds apply directly to your handcrafted fine jewelry commissions.
                </p>
              </div>
              {countdown ? (
                <div className="inline-flex items-center gap-2 rounded-full border border-[#E8E2D8] bg-white px-3.5 py-1.5 text-xs text-[#5D564E] shrink-0">
                  <span className="h-2 w-2 rounded-full bg-[#A88443]" />
                  <span className="tabular-nums">{countdown}</span>
                </div>
              ) : null}
            </div>

            {conflicts.length > 0 ? (
              <div
                role="alert"
                className="rounded-xl border border-[#C4A265] bg-[#FEF6EB] p-5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h2 className="font-editorial text-lg text-[#171513]">
                      Order Balances Updated Since This Card Was Issued
                    </h2>
                    <p className="text-xs sm:text-sm text-[#7A470E] mt-0.5">
                      To protect you from overpaying, checkout was paused for the following item(s):
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRefreshBalances}
                    className="maison-btn-secondary shrink-0"
                  >
                    Refresh Latest Balances
                  </button>
                </div>
                <ul className="space-y-1.5 text-xs sm:text-sm text-[#171513] list-disc pl-5">
                  {conflicts.map((conflict, idx) => (
                    <li key={`${conflict.custom_order_id ?? 'card'}-${idx}`}>
                      {conflict.custom_order_id ? (
                        <span className="font-medium">
                          {orderNoById.get(conflict.custom_order_id) ??
                            conflict.custom_order_id}
                          :{' '}
                        </span>
                      ) : null}
                      {describeConflictReason(conflict.reason)}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
              {/* Left Column: Items & Payment Method */}
              <div className="lg:col-span-7 space-y-6">
                <section className="maison-card p-5 sm:p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-editorial text-xl text-[#171513]">
                      Selected Jewelry Pieces ({selectedIds.length} of{' '}
                      {card.items.length})
                    </h2>
                    <button
                      type="button"
                      onClick={handleRefreshBalances}
                      className="text-xs font-medium text-[#A88443] hover:underline cursor-pointer"
                    >
                      Refresh
                    </button>
                  </div>

                  <div className="space-y-3.5">
                    {card.items.map((item) => {
                      const isSelected = selectedIds.includes(item.custom_order_id)
                      const fieldError =
                        computedSelection.invalidOrderIds[item.custom_order_id]

                      return (
                        <div
                          key={item.custom_order_id}
                          className={`rounded-xl border p-4 sm:p-5 transition-colors ${
                            isSelected
                              ? 'border-[#C4A265]/70 bg-white'
                              : 'border-[#E8E2D8] bg-[#FAF8F5] opacity-75'
                          }`}
                        >
                          <div className="flex items-start gap-3.5">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={!item.allow_customer_deselect || submitting}
                              onChange={() => toggleItem(item)}
                              aria-label={`Select ${item.custom_order_no}`}
                              className="mt-1 h-4 w-4 accent-[#171513] rounded cursor-pointer disabled:cursor-not-allowed"
                            />

                            <div className="flex-1 min-w-0 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <p className="font-editorial text-base text-[#171513]">
                                    {item.label || item.custom_order_no}
                                  </p>
                                  <p className="text-xs text-[#8C8377] tabular-nums">
                                    Order {item.custom_order_no}
                                  </p>
                                </div>
                                {!item.allow_amount_edit ? (
                                  <p className="text-base font-semibold text-[#171513] tabular-nums">
                                    {formatMoney(
                                      item.suggested_amount_cents,
                                      card.currency_code
                                    )}
                                  </p>
                                ) : null}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                <span className="inline-flex items-center rounded-full bg-[#F7F1E4] px-2.5 py-0.5 text-[#A88443] font-medium">
                                  {itemKindLabel(item.item_kind)}
                                </span>
                                <span className="inline-flex items-center rounded-full bg-[#ECF6F2] px-2.5 py-0.5 text-[#1F6F54] font-medium">
                                  Insured Physical Delivery
                                </span>
                                {!item.allow_customer_deselect ? (
                                  <span className="text-[#8C8377]">
                                    Required in bundle
                                  </span>
                                ) : null}
                              </div>

                              {item.allow_amount_edit && isSelected ? (
                                <div className="pt-2 space-y-1.5">
                                  <div className="flex items-center justify-between text-xs text-[#5D564E]">
                                    <label
                                      htmlFor={`amt-${item.custom_order_id}`}
                                    >
                                      Payment Amount ({card.currency_code.toUpperCase()})
                                    </label>
                                    <span className="text-[#8C8377] tabular-nums">
                                      Suggested:{' '}
                                      {formatMoney(
                                        item.suggested_amount_cents,
                                        card.currency_code
                                      )}
                                    </span>
                                  </div>
                                  <div className="relative">
                                    <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-[#8C8377]">
                                      $
                                    </span>
                                    <input
                                      id={`amt-${item.custom_order_id}`}
                                      type="text"
                                      inputMode="decimal"
                                      value={editedInputs[item.custom_order_id] ?? ''}
                                      onChange={(e) => {
                                        setEditedInputs((prev) => ({
                                          ...prev,
                                          [item.custom_order_id]: e.target.value,
                                        }))
                                        setServerOceanBlocked(false)
                                        setSubmitError(null)
                                      }}
                                      disabled={submitting}
                                      className="maison-input pl-7 tabular-nums"
                                    />
                                  </div>
                                  {fieldError ? (
                                    <p className="text-xs text-[#9E2A2B]">
                                      {fieldError}
                                    </p>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </section>

                <section className="maison-card p-5 sm:p-6">
                  <PaymentMethodSelector
                    selectedProvider={provider}
                    onSelectProvider={(next) => {
                      setProvider(next)
                      setSubmitError(null)
                    }}
                    oceanBlocked={oceanBlocked}
                    billingAddress={billing}
                    onChangeBillingAddress={setBilling}
                    disabled={submitting}
                  />
                </section>
              </div>

              {/* Right Column: Sticky Luxury Summary */}
              <aside className="lg:col-span-5 lg:sticky lg:top-28 space-y-5">
                <div className="maison-card p-6 space-y-5">
                  <div className="flex items-center justify-between border-b border-[#E8E2D8] pb-4">
                    <h2 className="font-editorial text-xl text-[#171513]">
                      Payment Summary
                    </h2>
                    <span className="text-xs text-[#8C8377] tabular-nums">
                      {selectedIds.length} piece{selectedIds.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="space-y-2.5 text-sm">
                    <div className="flex items-center justify-between text-[#5D564E]">
                      <span>Suggested Card Total</span>
                      <span className="tabular-nums">
                        {formatMoney(
                          card.suggested_total_cents,
                          card.currency_code
                        )}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[#5D564E]">
                      <span>Design Sketches &amp; 3D Previews</span>
                      <span className="text-[#1F6F54] font-medium">
                        Complimentary
                      </span>
                    </div>
                    <div className="border-t border-[#E8E2D8] pt-3 flex items-baseline justify-between">
                      <span className="font-medium text-[#171513]">
                        Total Due Today
                      </span>
                      <span className="font-editorial text-2xl sm:text-3xl text-[#171513] tabular-nums">
                        {formatMoney(
                          computedSelection.totalCents,
                          card.currency_code
                        )}
                      </span>
                    </div>
                  </div>

                  {submitError ? (
                    <div
                      role="alert"
                      className="rounded-xl border border-[#9E2A2B]/25 bg-[#FDF2F2] p-3.5 text-xs sm:text-sm text-[#9E2A2B]"
                    >
                      {submitError}
                    </div>
                  ) : null}

                  <button
                    type="button"
                    disabled={
                      submitting ||
                      selectedIds.length === 0 ||
                      computedSelection.totalCents <= 0
                    }
                    onClick={handleSubmitPayment}
                    className="maison-btn-primary w-full py-3.5 text-base"
                  >
                    {submitting
                      ? 'Connecting to Secure Gateway…'
                      : `Pay ${formatMoney(
                          computedSelection.totalCents,
                          card.currency_code
                        )} Securely`}
                  </button>

                  <p className="text-center text-[11px] text-[#8C8377] leading-relaxed">
                    Every transaction is confirmed server-side before updating your studio milestones.
                  </p>
                </div>

                <ComplianceAssurance compact />
              </aside>
            </div>
          </div>
        )}
      </main>
    </>
  )
}
