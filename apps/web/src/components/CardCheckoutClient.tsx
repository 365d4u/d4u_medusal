'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  formatCentsToInput,
  formatCountdown,
  formatDateTime,
  formatMoney,
  getCurrencySymbol,
  isCardExpired,
  parseMajorToCents,
} from '@/lib/format'
import {
  buildSafeReturnPath,
  clearPaymentAttempt,
  createCardPaymentIntent,
  createClientReturnRef,
  describeConflictReason,
  describeStoreError,
  fetchPaymentCard,
  formatPaymentCardItemKind,
  formatPaymentMethodLabel,
  getOrCreatePaymentAttempt,
  hashBillingAddress,
  isAllowedPaypalEndpoint,
  isOceanProvider,
  resolvePaymentCardItemTitle,
  savePaymentContext,
  SESSION_CHANGE_EVENT,
  StoreApiError,
  submitOceanCheckoutForm,
  validateBillingAddressFields,
  type BillingAddressInput,
  type BillingValidationErrors,
  type CombinedPaymentConflictItem,
  type CustomProvider,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input } from '@/components/ui/Input'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import { PaymentMethodSelector } from './PaymentMethodSelector'

interface CardCheckoutClientProps {
  token: string
}

const DEFAULT_BILLING: BillingAddressInput = {
  first_name: '',
  last_name: '',
  email: '',
  address_1: '',
  address_2: '',
  phone: '',
  country_code: 'US',
  city: '',
  province: '',
  postal_code: '',
}

export function CardCheckoutClient({ token }: CardCheckoutClientProps) {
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
  const [billingErrors, setBillingErrors] = useState<BillingValidationErrors>({})
  const [serverOceanBlocked, setServerOceanBlocked] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<CombinedPaymentConflictItem[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const submitSeqRef = useRef(0)
  const activeTokenRef = useRef(token)
  const memoryAttemptRef = useRef<{
    fingerprint: string
    idempotencyKey: string
    returnRef: string
  } | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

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
    setBillingErrors({})
    if (loaded.ocean_over_limit && !loaded.ocean_exempt) {
      setProvider((prev) => (isOceanProvider(prev) ? 'paypal_ppcp' : prev))
    }
  }, [])

  const loadCard = useCallback(async () => {
    const seq = ++loadSeqRef.current
    const currentToken = token
    activeTokenRef.current = currentToken

    setLoading(true)
    setLoadError(null)
    setSubmitError(null)
    setConflicts([])
    setBillingErrors({})

    try {
      const data = await fetchPaymentCard(currentToken)
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
      setCard(data)
      hydrateSelection(data)
    } catch (err) {
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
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
      if (mountedRef.current && loadSeqRef.current === seq) {
        setLoading(false)
      }
    }
  }, [token, hydrateSelection])

  useEffect(() => {
    submitSeqRef.current += 1
    setSubmitting(false)
    setCard(null)
    setConflicts([])
    setSubmitError(null)
    setBilling({ ...DEFAULT_BILLING })
    setBillingErrors({})
    setServerOceanBlocked(false)
    void loadCard()
  }, [loadCard])

  useEffect(() => {
    const handleSessionChange = () => {
      // Clear entered billing PII immediately on global sign-out or account switch.
      setBilling({ ...DEFAULT_BILLING })
      setBillingErrors({})
    }
    window.addEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    return () => {
      window.removeEventListener(SESSION_CHANGE_EVENT, handleSessionChange)
    }
  }, [])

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

  const oceanAdvisory = useMemo(() => {
    if (!card || serverOceanBlocked) return null
    if (!card.ocean_over_limit || card.ocean_exempt) return null
    return 'This payment card was prepared above the typical single-transaction limit for Credit Card and Apple Pay. PayPal is recommended; if you deselect an item or adjust an amount, card eligibility is verified live at checkout.'
  }, [card, serverOceanBlocked])

  const itemById = useMemo(() => {
    const map = new Map<string, PublicPaymentCardItem>()
    for (const item of card?.items ?? []) {
      map.set(item.custom_order_id, item)
    }
    return map
  }, [card])

  const conflictByOrderId = useMemo(() => {
    const map = new Map<string, CombinedPaymentConflictItem>()
    for (const c of conflicts) {
      if (c.custom_order_id) map.set(c.custom_order_id, c)
    }
    return map
  }, [conflicts])

  const conflictSummary = useMemo(() => {
    if (conflicts.length === 0) {
      return { hasRecoverable: false, hasNonRecoverable: false }
    }
    let hasRecoverable = false
    let hasNonRecoverable = false
    for (const c of conflicts) {
      const item = c.custom_order_id ? itemById.get(c.custom_order_id) : undefined
      const canAdjustAmount =
        Boolean(item?.allow_amount_edit) &&
        c.reason === 'AMOUNT_EXCEEDS_REMAINING_BALANCE'
      const canDeselect = Boolean(item?.allow_customer_deselect)
      if (canAdjustAmount || canDeselect) {
        hasRecoverable = true
      } else {
        hasNonRecoverable = true
      }
    }
    return { hasRecoverable, hasNonRecoverable }
  }, [conflicts, itemById])

  const toggleItem = (item: PublicPaymentCardItem) => {
    if (!item.allow_customer_deselect || submitting) return
    setSubmitError(null)
    setServerOceanBlocked(false)
    setConflicts((prev) =>
      prev.filter((c) => c.custom_order_id !== item.custom_order_id)
    )
    setSelectedIds((prev) =>
      prev.includes(item.custom_order_id)
        ? prev.filter((id) => id !== item.custom_order_id)
        : [...prev, item.custom_order_id]
    )
  }

  const handleCheckCardStatus = async () => {
    if (submitting) return
    await loadCard()
  }

  const handleSubmitPayment = async () => {
    if (!card || submitting) return
    const currentCard = card
    const currentToken = token
    const currentProvider = provider
    const currentBilling = { ...billing }
    const currentSelectedIds = [...selectedIds]
    const currentOverrides = { ...computedSelection.overrides }

    setSubmitError(null)
    setBillingErrors({})

    if (currentSelectedIds.length === 0) {
      setSubmitError('Please select at least one custom piece to pay.')
      return
    }
    if (Object.keys(computedSelection.invalidOrderIds).length > 0) {
      setSubmitError('Please correct the highlighted payment amount before continuing.')
      return
    }
    if (isOceanProvider(currentProvider)) {
      if (serverOceanBlocked) {
        setSubmitError(
          'Credit Card and Apple Pay are unavailable for this total. Please select PayPal or adjust your selection.'
        )
        return
      }
      const fieldErrors = validateBillingAddressFields(currentBilling, {
        requireEmail: true,
      })
      if (Object.keys(fieldErrors).length > 0) {
        setBillingErrors(fieldErrors)
        setSubmitError(
          Object.values(fieldErrors)[0] ?? 'Please review your billing details.'
        )
        return
      }
    }

    const sortedSelected = [...currentSelectedIds].sort()
    const sortedOverrides = Object.fromEntries(
      Object.entries(currentOverrides).sort(([a], [b]) => a.localeCompare(b))
    )
    const fingerprint = JSON.stringify({
      card_no: currentCard.card_no,
      provider: currentProvider,
      selected: sortedSelected,
      overrides: sortedOverrides,
      ...(isOceanProvider(currentProvider)
        ? { billing_hash: hashBillingAddress(currentBilling) }
        : {}),
    })

    let idempotencyKey: string
    let returnRef: string
    let returnPath: string
    try {
      try {
        const attempt = getOrCreatePaymentAttempt(
          `card:${currentCard.card_no}`,
          fingerprint
        )
        idempotencyKey = attempt.idempotencyKey
        returnRef = attempt.returnRef
      } catch {
        // Fallback cleanly when a social in-app WebView blocks sessionStorage:
        // stateless /pay/return verification relies on the server-issued return_ref.
        if (memoryAttemptRef.current?.fingerprint === fingerprint) {
          idempotencyKey = memoryAttemptRef.current.idempotencyKey
          returnRef = memoryAttemptRef.current.returnRef
        } else {
          const freshRef = createClientReturnRef()
          const freshKey = `d4u_web_${freshRef.replace(/^ref_/, '')}`
          memoryAttemptRef.current = {
            fingerprint,
            idempotencyKey: freshKey,
            returnRef: freshRef,
          }
          idempotencyKey = freshKey
          returnRef = freshRef
        }
      }
      returnPath = buildSafeReturnPath('card', undefined, {
        cardToken: currentToken,
      })
    } catch (err) {
      setSubmitError(describeStoreError(err))
      return
    }

    const seq = ++submitSeqRef.current
    setSubmitting(true)
    setConflicts([])

    try {
      const intent = await createCardPaymentIntent(currentToken, {
        payment_provider: currentProvider,
        payment_mode: 'partial',
        currency_code: currentCard.currency_code,
        selected_order_ids: sortedSelected,
        ...(Object.keys(sortedOverrides).length > 0
          ? { amount_overrides_cents: sortedOverrides }
          : {}),
        idempotency_key: idempotencyKey,
        return_path: returnPath,
        ...(isOceanProvider(currentProvider)
          ? { billing_address: currentBilling }
          : {}),
      })

      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }

      if (
        intent.status === 'expired' ||
        intent.status === 'cancelled' ||
        intent.status === 'failed'
      ) {
        clearPaymentAttempt(`card:${currentCard.card_no}`, { returnRef })
        if (memoryAttemptRef.current?.returnRef === returnRef) {
          memoryAttemptRef.current = null
        }
        setSubmitError(
          'Your previous checkout session expired before completion. Please click Pay again to start a fresh secure session.'
        )
        return
      }

      const effectiveRef = intent.return_ref?.trim() || returnRef

      // Best-effort local context for same-tab return convenience; stateless /pay/return works without it.
      try {
        savePaymentContext({
          intent_id: intent.id,
          intent_no: intent.intent_no,
          ref: effectiveRef,
          attempt_ref: returnRef,
          target: 'card',
          card_token: currentToken,
          card_no: currentCard.card_no,
          amount_cents: intent.amount_cents,
          currency_code: intent.currency_code,
          payment_provider: intent.payment_provider,
          created_at: new Date().toISOString(),
        })
      } catch {
        // Safe to ignore in restricted social WebViews; server return_ref handles verification.
      }

      if (
        intent.status === 'settled' ||
        intent.status === 'captured_pending_allocation' ||
        intent.status === 'unallocated_needs_refund'
      ) {
        window.location.assign(
          `/pay/return?ref=${encodeURIComponent(effectiveRef)}&target=card`
        )
        return
      }

      if (intent.status === 'pending_gateway') {
        if (isOceanProvider(intent.payment_provider)) {
          if (
            intent.session?.mode === 'hosted' &&
            intent.session.action_url &&
            intent.session.fields
          ) {
            submitOceanCheckoutForm(intent.session.fields, {
              mode: intent.session.mode,
              actionUrl: intent.session.action_url,
            })
            return
          }
        } else {
          const approvalUrl = intent.session?.approval_url
          if (approvalUrl) {
            if (!isAllowedPaypalEndpoint(approvalUrl)) {
              throw new Error(
                'Blocked unverified PayPal checkout URL from payment session.'
              )
            }
            window.location.assign(approvalUrl)
            return
          }
        }
      }

      setSubmitError(
        'Your checkout session is not ready yet. Please wait a moment and click Pay again.'
      )
    } catch (err) {
      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
      if (err instanceof StoreApiError) {
        if (err.code === 'OCEAN_LIMIT_EXCEEDED') {
          setServerOceanBlocked(true)
          setProvider('paypal_ppcp')
        }
        if (err.code === 'COMBINED_PAYMENT_CONFLICT' && err.conflicts?.length) {
          clearPaymentAttempt(`card:${currentCard.card_no}`, { returnRef })
          setConflicts(err.conflicts)
        }
      }
      setSubmitError(describeStoreError(err))
    } finally {
      if (mountedRef.current && submitSeqRef.current === seq) {
        setSubmitting(false)
      }
    }
  }

  const currencySymbol = getCurrencySymbol(card?.currency_code)

  return (
    <PageContainer>
      {loading ? (
        <Card padding="lg" className="text-center space-y-3">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-[#E5E5E5] border-t-[#0B0B0B] animate-spin" />
          <p className="text-base font-semibold text-[#0B0B0B]">
            Preparing Your Payment Card…
          </p>
          <p className="text-xs text-[#737373]">
            Loading your custom jewelry details from 365D4U Studio.
          </p>
        </Card>
      ) : loadError || !card ? (
        <Card padding="lg" className="mx-auto max-w-xl text-center space-y-5">
          <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
            Concierge Payment Card
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            {loadError?.status === 404
              ? 'Payment Card Unavailable'
              : 'Unable to Load Payment Card'}
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            {loadError?.message ||
              'Please contact your 365D4U jewelry advisor for a fresh payment card link.'}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Button
              variant="secondary"
              onClick={handleCheckCardStatus}
              className="w-full sm:w-auto"
            >
              Try Again
            </Button>
            <ButtonLink
              href="/account/custom-orders"
              variant="primary"
              className="w-full sm:w-auto"
            >
              View My Custom Orders
            </ButtonLink>
          </div>
        </Card>
      ) : effectiveStatus === 'paid' || Boolean(card.receipt) ? (
        (() => {
          const paidReceipt = card.receipt ?? null
          const paidAmountCents =
            paidReceipt?.amount_cents ??
            card.settled_total_cents ??
            card.total_amount_cents
          const paidCurrency = paidReceipt?.currency_code ?? card.currency_code
          const paidAt = paidReceipt?.paid_at ?? card.executed_at ?? null
          const maskedEmail =
            paidReceipt?.masked_customer_email || card.masked_customer_email || null
          const paymentMethodLabel = paidReceipt?.payment_method
            ? formatPaymentMethodLabel(paidReceipt.payment_method)
            : null
          const receiptItems =
            paidReceipt && paidReceipt.items.length > 0
              ? paidReceipt.items
              : (card.settled_items ?? []).map((item) => {
                  const matchedItem = itemById.get(item.custom_order_id)
                  return {
                    order_no: item.custom_order_no,
                    title: matchedItem
                      ? resolvePaymentCardItemTitle(matchedItem)
                      : item.custom_order_no,
                    amount_cents: item.allocated_amount_cents,
                  }
                })

          return (
            <div className="mx-auto max-w-2xl space-y-6">
              <Card padding="lg" className="space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-[#E5E5E5] pb-6">
                  <div>
                    <Badge variant="success">✓ Paid · Payment Receipt</Badge>
                    <h1 className="mt-3 text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
                      Payment Confirmed
                    </h1>
                    <p className="mt-1 text-xs text-[#595959] tabular-nums">
                      Card {card.card_no}
                      {paidAt ? ` · Paid ${formatDateTime(paidAt)}` : ''}
                    </p>
                    {paymentMethodLabel || maskedEmail ? (
                      <p className="mt-1 text-xs text-[#737373]">
                        {paymentMethodLabel ? `Method: ${paymentMethodLabel}` : ''}
                        {paymentMethodLabel && maskedEmail ? ' · ' : ''}
                        {maskedEmail ? `Order for ${maskedEmail}` : ''}
                      </p>
                    ) : null}
                  </div>
                  <div className="sm:text-right">
                    <p className="text-[11px] uppercase tracking-[0.1em] text-[#737373]">
                      Total Settled
                    </p>
                    <p className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] mt-0.5">
                      <MoneyText
                        cents={paidAmountCents}
                        currencyCode={paidCurrency}
                      />
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                    Settled Jewelry Pieces
                  </h2>
                  {receiptItems.length > 0 ? (
                    <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
                      {receiptItems.map((item, idx) => (
                        <div
                          key={`${item.order_no}-${idx}`}
                          className="p-4 flex items-center justify-between gap-4"
                        >
                          <div className="min-w-0 space-y-1">
                            <p className="text-sm font-semibold text-[#0B0B0B]">
                              {item.title || item.order_no}
                            </p>
                            <p className="text-xs text-[#595959] tabular-nums">
                              Order {item.order_no} · Insured Physical Delivery
                            </p>
                          </div>
                          <p className="text-sm font-semibold text-[#15803D] shrink-0">
                            <MoneyText
                              cents={item.amount_cents}
                              currencyCode={paidCurrency}
                            />
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-sm text-[#595959]">
                      This payment card has already been paid and credited to the associated fine jewelry order(s).
                    </p>
                  )}
                </div>

                {(card.deselected_order_ids ?? []).length > 0 ? (
                  <Card tone="subtle" padding="sm" className="space-y-1">
                    <p className="text-xs font-semibold text-[#111111]">
                      Pieces Not Included in This Payment
                    </p>
                    <p className="text-xs text-[#595959]">
                      {(card.deselected_order_ids ?? [])
                        .map((id) => itemById.get(id)?.custom_order_no ?? id)
                        .join(', ')}{' '}
                      — these remain open on the order owner&apos;s account.
                    </p>
                  </Card>
                ) : null}

                {maskedEmail ? (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-xs sm:text-sm text-[#595959] leading-relaxed">
                    Order updates belong to{' '}
                    <span className="font-semibold text-[#0B0B0B]">{maskedEmail}</span>.
                    Sign in with the order owner&apos;s email to track 4-stage progress &amp; 3D approvals.
                  </div>
                ) : null}

                <ComplianceAssurance compact />

                <div className="flex flex-col sm:flex-row gap-3 pt-2">
                  <ButtonLink
                    href="/account/custom-orders"
                    variant="primary"
                    className="flex-1"
                  >
                    Track Progress in My Custom Orders
                  </ButtonLink>
                  <ButtonLink href="/" variant="secondary">
                    Studio Home
                  </ButtonLink>
                </div>
              </Card>
            </div>
          )
        })()
      ) : effectiveStatus !== 'open' ? (
        <Card padding="lg" className="mx-auto max-w-xl text-center space-y-5">
          <Badge variant="neutral">
            {effectiveStatus === 'expired'
              ? 'Link Expired'
              : effectiveStatus === 'cancelled'
                ? 'Card Cancelled'
                : 'Payment Processing'}
          </Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            {effectiveStatus === 'expired'
              ? 'This Payment Card Has Expired'
              : effectiveStatus === 'cancelled'
                ? 'This Payment Card Was Cancelled'
                : 'Payment Currently Processing'}
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            {effectiveStatus === 'expired'
              ? `Card ${card.card_no} has reached its expiration window to ensure accurate balances. Please contact your 365D4U advisor at support@custom365d.com for a freshly issued link.`
              : effectiveStatus === 'cancelled'
                ? `Card ${card.card_no} is no longer active. Your 365D4U advisor can send an updated link whenever you are ready.`
                : `Card ${card.card_no} is currently being confirmed with the payment provider. Refresh in a moment to view your receipt.`}
          </p>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-2">
            <Button
              variant="secondary"
              onClick={handleCheckCardStatus}
              className="w-full sm:w-auto"
            >
              Check Card Status
            </Button>
            <ButtonLink
              href="/account/custom-orders"
              variant="primary"
              className="w-full sm:w-auto"
            >
              Go to My Custom Orders
            </ButtonLink>
          </div>
        </Card>
      ) : (
        <div className="space-y-8 pb-24 lg:pb-0">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#E5E5E5] pb-6">
            <div>
              <p className="text-[11px] font-semibold tracking-[0.16em] uppercase text-[#595959]">
                Private Concierge Checkout · {card.card_no}
              </p>
              <h1 className="mt-2 text-3xl sm:text-4xl font-bold text-[#0B0B0B]">
                Review Your Custom Pieces
              </h1>
              {card.masked_customer_email ? (
                <p className="mt-2 text-xs font-medium text-[#111111]">
                  Order for{' '}
                  <span className="rounded-full border border-[#E5E5E5] bg-[#F6F6F6] px-2.5 py-0.5 font-mono text-[11px]">
                    {card.masked_customer_email}
                  </span>
                </p>
              ) : null}
              <p className="mt-2 text-sm text-[#595959]">
                Complete payment securely in one step. Funds apply directly toward your handcrafted fine jewelry commissions.
              </p>
            </div>
            {countdown ? (
              <Badge variant="neutral" className="shrink-0 py-1 px-3">
                <span className="h-1.5 w-1.5 rounded-full bg-[#0B0B0B]" />
                <span className="tabular-nums">{countdown}</span>
              </Badge>
            ) : null}
          </div>

          {conflicts.length > 0 ? (
            <Alert
              variant="warning"
              title="Some Order Details Changed Since This Card Was Issued"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCheckCardStatus}
                  disabled={submitting}
                >
                  Check Card Status
                </Button>
              }
            >
              <p className="mb-2">
                {conflictSummary.hasRecoverable && !conflictSummary.hasNonRecoverable
                  ? 'You can uncheck or adjust the highlighted piece(s) below and continue paying the remaining items.'
                  : conflictSummary.hasRecoverable
                    ? 'You may uncheck optional affected pieces below, or contact your jewelry advisor at support@custom365d.com for an updated payment card.'
                    : 'Because an issued payment card snapshot cannot be edited for locked balances, please contact your jewelry advisor at support@custom365d.com for a freshly issued payment card link.'}
              </p>
              <ul className="space-y-1 text-xs sm:text-sm text-[#111111] list-disc pl-5">
                {conflicts.map((conflict, idx) => {
                  const item = conflict.custom_order_id
                    ? itemById.get(conflict.custom_order_id)
                    : undefined
                  return (
                    <li key={`${conflict.custom_order_id ?? 'card'}-${idx}`}>
                      {conflict.custom_order_id ? (
                        <span className="font-semibold">
                          {item?.custom_order_no ?? conflict.custom_order_id}:{' '}
                        </span>
                      ) : null}
                      {describeConflictReason(conflict.reason)}
                    </li>
                  )
                })}
              </ul>
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Column: Items & Payment Method */}
            <div className="lg:col-span-7 space-y-6">
              <Card padding="md" className="space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Selected Jewelry Pieces ({selectedIds.length} of{' '}
                    {card.items.length})
                  </h2>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleCheckCardStatus}
                    className="text-xs font-medium text-[#595959] hover:text-[#0B0B0B] underline underline-offset-4 disabled:opacity-45 cursor-pointer"
                  >
                    Refresh Status
                  </button>
                </div>

                <div className="space-y-3.5">
                  {card.items.map((item) => {
                    const isSelected = selectedIds.includes(item.custom_order_id)
                    const fieldError =
                      computedSelection.invalidOrderIds[item.custom_order_id]
                    const itemConflict = conflictByOrderId.get(item.custom_order_id)

                    return (
                      <div
                        key={item.custom_order_id}
                        className={`rounded-xl border p-4 sm:p-5 transition-colors ${
                          itemConflict
                            ? 'border-[#B45309] bg-[#FFFBEB]/50'
                            : isSelected
                              ? 'border-[#0B0B0B]/30 bg-white'
                              : 'border-[#E5E5E5] bg-[#F6F6F6] opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-3.5">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={!item.allow_customer_deselect || submitting}
                            onChange={() => toggleItem(item)}
                            aria-label={`Select ${item.custom_order_no}`}
                            className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed"
                          />

                          <div className="flex-1 min-w-0 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <p className="text-sm sm:text-base font-semibold text-[#0B0B0B]">
                                  {resolvePaymentCardItemTitle(item)}
                                </p>
                                <p className="text-xs text-[#737373] tabular-nums">
                                  Order {item.custom_order_no}
                                </p>
                              </div>
                              {!item.allow_amount_edit ? (
                                <p className="text-base font-bold text-[#0B0B0B]">
                                  <MoneyText
                                    cents={item.suggested_amount_cents}
                                    currencyCode={card.currency_code}
                                  />
                                </p>
                              ) : null}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <Badge variant="neutral">
                                {formatPaymentCardItemKind(item.item_kind)}
                              </Badge>
                              <Badge variant="success">
                                Insured Physical Delivery
                              </Badge>
                              {!item.allow_customer_deselect ? (
                                <span className="text-[11px] text-[#737373]">
                                  Required in card
                                </span>
                              ) : null}
                            </div>

                            {itemConflict ? (
                              <p className="text-xs font-medium text-[#B45309]">
                                {describeConflictReason(itemConflict.reason)}
                                {item.allow_customer_deselect
                                  ? ' You may uncheck this item to proceed with the remaining pieces.'
                                  : item.allow_amount_edit &&
                                      itemConflict.reason ===
                                        'AMOUNT_EXCEEDS_REMAINING_BALANCE'
                                    ? ' Please lower the entered amount below.'
                                    : ' Contact your advisor for an updated payment card.'}
                              </p>
                            ) : null}

                            {item.allow_amount_edit && isSelected ? (
                              <div className="pt-1 space-y-1.5">
                                <div className="flex items-center justify-between text-xs text-[#595959]">
                                  <label
                                    htmlFor={`amt-${item.custom_order_id}`}
                                    className="font-medium text-[#111111]"
                                  >
                                    Payment Amount ({card.currency_code.toUpperCase()})
                                  </label>
                                  <span className="text-[#737373]">
                                    Suggested:{' '}
                                    <MoneyText
                                      cents={item.suggested_amount_cents}
                                      currencyCode={card.currency_code}
                                    />
                                  </span>
                                </div>
                                <Input
                                  id={`amt-${item.custom_order_id}`}
                                  type="text"
                                  inputMode="decimal"
                                  prefixText={currencySymbol}
                                  value={editedInputs[item.custom_order_id] ?? ''}
                                  onChange={(e) => {
                                    setEditedInputs((prev) => ({
                                      ...prev,
                                      [item.custom_order_id]: e.target.value,
                                    }))
                                    setServerOceanBlocked(false)
                                    setSubmitError(null)
                                    setConflicts((prev) =>
                                      prev.filter(
                                        (c) =>
                                          c.custom_order_id !== item.custom_order_id
                                      )
                                    )
                                  }}
                                  disabled={submitting}
                                  error={fieldError}
                                  className="tabular-nums"
                                />
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Card>

              <Card padding="md">
                <PaymentMethodSelector
                  selectedProvider={provider}
                  onSelectProvider={(next) => {
                    setProvider(next)
                    setSubmitError(null)
                    setBillingErrors({})
                  }}
                  oceanBlocked={serverOceanBlocked}
                  oceanAdvisory={oceanAdvisory}
                  billingAddress={billing}
                  onChangeBillingAddress={(next) => {
                    setBilling(next)
                    if (Object.keys(billingErrors).length > 0) {
                      setBillingErrors({})
                    }
                  }}
                  billingErrors={billingErrors}
                  requireBillingEmail
                  disabled={submitting}
                />
              </Card>
            </div>

            {/* Right Column: Sticky Payment Summary */}
            <aside className="lg:col-span-5 lg:sticky lg:top-28 space-y-5">
              <Card padding="md" className="space-y-5">
                <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Payment Summary
                  </h2>
                  <span className="text-xs text-[#737373] tabular-nums">
                    {selectedIds.length} piece{selectedIds.length === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="space-y-2.5 text-sm">
                  <div className="flex items-center justify-between text-[#595959]">
                    <span>Suggested Card Total</span>
                    <MoneyText
                      cents={card.suggested_total_cents}
                      currencyCode={card.currency_code}
                    />
                  </div>
                  <div className="flex items-center justify-between text-[#595959]">
                    <span>Design Sketches &amp; 3D Previews</span>
                    <span className="text-[#15803D] font-medium">
                      Complimentary
                    </span>
                  </div>
                  <div className="border-t border-[#E5E5E5] pt-3 flex items-baseline justify-between">
                    <span className="font-semibold text-[#0B0B0B]">
                      Total Due Today
                    </span>
                    <span className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
                      <MoneyText
                        cents={computedSelection.totalCents}
                        currencyCode={card.currency_code}
                      />
                    </span>
                  </div>
                </div>

                {submitError ? <Alert variant="danger">{submitError}</Alert> : null}

                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={submitting}
                  disabled={
                    selectedIds.length === 0 || computedSelection.totalCents <= 0
                  }
                  onClick={handleSubmitPayment}
                >
                  {submitting
                    ? 'Connecting to Secure Gateway…'
                    : `Pay ${formatMoney(
                        computedSelection.totalCents,
                        card.currency_code
                      )} Securely`}
                </Button>

                <p className="text-center text-[11px] text-[#737373] leading-relaxed">
                  Every payment is verified directly with your payment provider before updating your studio milestones.
                </p>
              </Card>

              <ComplianceAssurance compact />
            </aside>
          </div>

          {/* Mobile Sticky Bottom Pay Bar */}
          <div className="lg:hidden fixed inset-x-0 bottom-0 z-20 border-t border-[#E5E5E5] bg-white/95 backdrop-blur-md px-4 py-3 shadow-[0_-4px_20px_rgba(0,0,0,0.06)]">
            <div className="mx-auto max-w-6xl flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-[#737373]">
                  Total Due Today
                </p>
                <p className="text-lg font-bold text-[#0B0B0B] tabular-nums">
                  <MoneyText
                    cents={computedSelection.totalCents}
                    currencyCode={card.currency_code}
                  />
                </p>
              </div>
              <Button
                variant="primary"
                size="md"
                loading={submitting}
                disabled={
                  selectedIds.length === 0 || computedSelection.totalCents <= 0
                }
                onClick={handleSubmitPayment}
                className="shrink-0 min-w-[170px]"
              >
                {submitting
                  ? 'Connecting…'
                  : `Pay ${formatMoney(
                      computedSelection.totalCents,
                      card.currency_code
                    )}`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </PageContainer>
  )
}
