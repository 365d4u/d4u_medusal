'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Truck } from 'lucide-react'
import {
  formatCountdown,
  formatDateTime,
  formatMoney,
  isCardExpired,
} from '@/lib/format'
import { toSafeImageUrl } from '@/lib/media-url'
import {
  buildSafeReturnPath,
  clearCapturedReviewLock,
  clearCardPaymentAttempt,
  clearCardPaymentHandoff,
  clearPaymentContext,
  clearShippingConflictLock,
  createCardPaymentIntent,
  describeConflictReason,
  describeStoreError,
  fetchPaymentCard,
  formatPaymentCardItemKind,
  formatPaymentMethodLabel,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  getOrCreateCardPaymentAttempt,
  hashBillingAddress,
  isAllowedOceanRedirectUrl,
  isAllowedPaypalEndpoint,
  isCapturedNeedsReviewIntent,
  isInternalCustomOrderNo,
  isOceanInstallmentProvider,
  isOceanProvider,
  isPaymentCardOceanAllowed,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  readCapturedReviewLock,
  readCardPaymentHandoff,
  readShippingConflictLock,
  resolveFallbackCardProvider,
  resolveOceanCheckoutUrl,
  resolvePaymentCardChannels,
  runStatelessReturnCheck,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  saveCapturedReviewLock,
  saveCardPaymentHandoff,
  savePaymentContext,
  saveShippingConflictLock,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  submitOceanCheckoutForm,
  subscribeSessionChanges,
  validateBillingAddressFields,
  type BillingAddressInput,
  type BillingValidationErrors,
  type CardPaymentHandoff,
  type CapturedReviewLock,
  type CombinedPaymentConflictItem,
  type CustomProvider,
  type MemoryPaymentAttempt,
  type PaymentCardReceiptItem,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { ComplianceAssurance } from './ComplianceAssurance'
import {
  detectApplePaySupport,
  PaymentMethodSelector,
} from './PaymentMethodSelector'
import { trackAddPaymentInfo, trackConfirmedPurchases, trackPaymentCardViewed } from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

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

function isTerminalCardState(data: PublicPaymentCard): boolean {
  return (
    data.effective_status === 'paid' ||
    Boolean(data.receipt) ||
    data.effective_status === 'cancelled' ||
    data.effective_status === 'expired' ||
    (data.effective_status === 'open' && isCardExpired(data.expires_at))
  )
}

export function CardCheckoutClient({ token }: CardCheckoutClientProps) {
  const [card, setCard] = useState<PublicPaymentCard | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{
    status?: number
    message: string
  } | null>(null)

  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [provider, setProvider] = useState<CustomProvider>('paypal_ppcp')
  const [billing, setBilling] = useState<BillingAddressInput>(DEFAULT_BILLING)
  const [billingErrors, setBillingErrors] = useState<BillingValidationErrors>({})
  const [serverOceanBlocked, setServerOceanBlocked] = useState(false)
  const [applePaySupported, setApplePaySupported] = useState(false)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [pendingReturnMessage, setPendingReturnMessage] = useState<string | null>(null)
  const [conflictedShippingIds, setConflictedShippingIds] = useState<string[]>(
    []
  )
  const [unallocatedCapture, setUnallocatedCapture] =
    useState<CapturedReviewLock | null>(null)
  const [conflicts, setConflicts] = useState<CombinedPaymentConflictItem[]>([])
  const [nowMs, setNowMs] = useState(() => Date.now())

  const mountedRef = useRef(true)
  const loadSeqRef = useRef(0)
  const submitSeqRef = useRef(0)
  const activeTokenRef = useRef(token)
  const trackedCardNoRef = useRef<string | null>(null)
  const conflictedShippingIdsRef = useRef<string[]>([])
  const unallocatedCaptureRef = useRef<CapturedReviewLock | null>(null)
  const selectedIdsRef = useRef<string[]>([])
  const handoffRef = useRef<{ token: string; payment: CardPaymentHandoff } | null>(null)
  const inMemoryAttemptsRef = useRef<Map<string, MemoryPaymentAttempt>>(
    new Map()
  )

  useEffect(() => {
    conflictedShippingIdsRef.current = conflictedShippingIds
  }, [conflictedShippingIds])

  useEffect(() => {
    unallocatedCaptureRef.current = unallocatedCapture
  }, [unallocatedCapture])

  useEffect(() => {
    selectedIdsRef.current = selectedIds
  }, [selectedIds])

  useEffect(() => {
    if (card?.effective_status === 'paid') trackConfirmedPurchases?.(card.receipt?.tracking_purchases, true)
    if (!card || !card.card_no) return
    if (trackedCardNoRef.current === card.card_no) return
    trackedCardNoRef.current = card.card_no

    // Read-only telemetry: NEVER overwrite CRM source_locked attribution and NEVER send email/token.
    // P2-01: Prefer stable non-secret card.id when exposed by backend DTO, falling back to public card_no.
    const stableCardRef =
      typeof (card as PublicPaymentCard & { id?: unknown }).id === 'string' &&
      (card as PublicPaymentCard & { id?: string }).id?.trim()
        ? (card as PublicPaymentCard & { id?: string }).id!.trim()
        : card.card_no
    trackPaymentCardViewed?.({
      kind: 'custom',
      cardRef: stableCardRef,
      cardNo: card.card_no,
      amountCents: card.total_amount_cents,
      currency: card.currency_code,
      items: card.items.map((item) => ({
        item_id: paymentTargetId(item),
        quantity: 1,
        price_cents: item.amount_cents,
      })),
    })
  }, [card])

  useEffect(() => {
    mountedRef.current = true
    setApplePaySupported(detectApplePaySupport())
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hydrateSelection = useCallback(
    (loaded: PublicPaymentCard, preserveIds?: string[]) => {
      const validIds = loaded.items.map(paymentTargetId)
      const validSet = new Set(validIds)
      if (preserveIds && preserveIds.length > 0) {
        const preserved = preserveIds.filter((id) => validSet.has(id))
        setSelectedIds(preserved.length > 0 ? preserved : validIds)
      } else {
        setSelectedIds(validIds)
      }
      setServerOceanBlocked(false)
      setBillingErrors({})
      const policyOceanBlocked = !isPaymentCardOceanAllowed({
        amountCents: loaded.total_amount_cents,
        currencyCode: loaded.currency_code,
        oceanExempt: loaded.ocean_exempt,
        policy: loaded.payment_policy,
      })
      const initialChannels = resolvePaymentCardChannels({
        policy: loaded.payment_policy,
        currencyCode: loaded.currency_code,
        billingCountry: 'US',
        oceanBlocked: policyOceanBlocked,
        applePaySupported: detectApplePaySupport(),
      })
      const initialFallback = resolveFallbackCardProvider(initialChannels)
      setProvider((prev) => {
        if (
          (loaded.ocean_over_limit && !loaded.ocean_exempt && isOceanProvider(prev)) ||
          !initialChannels.some((c) => c.id === prev && !c.blocked)
        ) {
          return initialFallback ?? 'paypal_ppcp'
        }
        return prev
      })
    },
    []
  )

  const loadCard = useCallback(async () => {
    const seq = ++loadSeqRef.current
    const currentToken = token
    activeTokenRef.current = currentToken

    const existingLock =
      readCapturedReviewLock(currentToken) ?? unallocatedCaptureRef.current
    const persistedShippingConflict =
      readShippingConflictLock(currentToken)?.conflictedShippingIds ??
      conflictedShippingIdsRef.current
    const priorSelectedIds = selectedIdsRef.current

    setLoading(true)
    setLoadError(null)
    setSubmitError(null)
    setConflicts([])
    setBillingErrors({})
    if (existingLock) {
      setUnallocatedCapture(existingLock)
    }

    try {
      const handoff = readCardPaymentHandoff(currentToken) ??
        (handoffRef.current?.token === currentToken ? handoffRef.current.payment : null)
      const returnOutcome = handoff ? await runStatelessReturnCheck({
        returnRef: handoff.ref,
        isExplicitlyCancelled: true,
      }) : null
      const data = await fetchPaymentCard(currentToken)
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
      setCard(data)

      const terminal = isTerminalCardState(data)
      const confirmedUnpaid = returnOutcome?.kind === 'cancelled' || returnOutcome?.kind === 'refunded'
      if (handoff && (terminal || confirmedUnpaid)) {
        clearPaymentContext({ intent_id: handoff.intentId, ref: handoff.ref })
        clearCardPaymentHandoff(currentToken, handoff.intentId)
        clearCardPaymentAttempt(`card:${data.card_no}`, inMemoryAttemptsRef.current, { returnRef: handoff.attemptRef })
        if (handoffRef.current?.payment.intentId === handoff.intentId) handoffRef.current = null
      }
      setPendingReturnMessage(returnOutcome && !terminal && !confirmedUnpaid
        ? ('message' in returnOutcome ? returnOutcome.message : 'Please refresh to verify your previous payment.')
        : null)

      if (terminal) {
        clearCapturedReviewLock(currentToken)
        setUnallocatedCapture(null)
        unallocatedCaptureRef.current = null
        clearShippingConflictLock(currentToken)
        setConflictedShippingIds([])
        conflictedShippingIdsRef.current = []
        hydrateSelection(data)
        return
      }

      // Preserve any captured-needs-review lock while the card is still open/processing.
      const activeLock =
        readCapturedReviewLock(currentToken) ?? unallocatedCaptureRef.current
      if (activeLock) {
        setUnallocatedCapture(activeLock)
      }

      // Preserve shipping-bill ID-level conflict lock across Refresh and full reload
      // whenever the card is still open and any conflicted shipping bill IDs remain on the card.
      if (data.effective_status !== 'open') {
        clearShippingConflictLock(currentToken)
        setConflictedShippingIds([])
        conflictedShippingIdsRef.current = []
        hydrateSelection(data)
      } else {
        const presentShippingIds = new Set(
          data.items.filter(isShippingFeeBillItem).map(paymentTargetId)
        )
        const activeConflictedIds = persistedShippingConflict.filter((id) =>
          presentShippingIds.has(id)
        )
        if (activeConflictedIds.length > 0) {
          saveShippingConflictLock(currentToken, {
            conflictedShippingIds: activeConflictedIds,
            created_at: new Date().toISOString(),
          })
          setConflictedShippingIds(activeConflictedIds)
          conflictedShippingIdsRef.current = activeConflictedIds
          hydrateSelection(data, priorSelectedIds)
        } else {
          clearShippingConflictLock(currentToken)
          setConflictedShippingIds([])
          conflictedShippingIdsRef.current = []
          hydrateSelection(data)
        }
      }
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
    const persistedShippingIds =
      readShippingConflictLock(token)?.conflictedShippingIds ?? []
    setConflictedShippingIds(persistedShippingIds)
    conflictedShippingIdsRef.current = persistedShippingIds
    const persistedLock = readCapturedReviewLock(token)
    setUnallocatedCapture(persistedLock)
    unallocatedCaptureRef.current = persistedLock
    setBilling({ ...DEFAULT_BILLING })
    setBillingErrors({})
    setServerOceanBlocked(false)
    void loadCard()
  }, [loadCard, token])

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted || (!readCardPaymentHandoff(token) && handoffRef.current?.token !== token)) return
      setSubmitting(false)
      void loadCard()
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [loadCard, token])

  useEffect(() => {
    return subscribeSessionChanges(() => {
      // Clear entered billing PII immediately on global sign-out or account switch (same-tab or cross-tab).
      setBilling({ ...DEFAULT_BILLING })
      setBillingErrors({})
    })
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

  const cardComposition = useMemo(() => {
    const items = card?.items ?? []
    const shippingItems = items.filter(isShippingFeeBillItem)
    const hasShipping = shippingItems.length > 0
    const hasCustom = items.length > shippingItems.length
    const allShippingUpgrades =
      hasShipping && shippingItems.every((item) => isShippingUpgrade(item))
    const isSingleCustomDeposit =
      items.length === 1 &&
      !hasShipping &&
      (items[0]?.item_kind === 'new_draft_deposit' ||
        (items[0]?.item_kind as string | undefined) === 'draft_deposit')
    return {
      hasShipping,
      hasCustom,
      isShippingOnly: hasShipping && !hasCustom,
      isMixed: hasShipping && hasCustom,
      allShippingUpgrades,
      isSingleCustomDeposit,
    }
  }, [card])

  const computedSelection = useMemo(() => {
    if (!card) {
      return {
        totalCents: 0,
        customTotalCents: 0,
        shippingTotalCents: 0,
        selectedCustomCount: 0,
        selectedShippingCount: 0,
      }
    }
    let totalCents = 0
    let customTotalCents = 0
    let shippingTotalCents = 0
    let selectedCustomCount = 0
    let selectedShippingCount = 0
    for (const item of card.items) {
      const targetId = paymentTargetId(item)
      if (!selectedIds.includes(targetId)) continue
      const amount = item.amount_cents ?? item.suggested_amount_cents
      totalCents += amount
      if (isShippingFeeBillItem(item)) {
        shippingTotalCents += amount
        selectedShippingCount += 1
      } else {
        customTotalCents += amount
        selectedCustomCount += 1
      }
    }
    return {
      totalCents,
      customTotalCents,
      shippingTotalCents,
      selectedCustomCount,
      selectedShippingCount,
    }
  }, [card, selectedIds])

  const policyOceanBlocked = useMemo(() => {
    if (!card) return false
    return !isPaymentCardOceanAllowed({
      amountCents: computedSelection.totalCents,
      currencyCode: card.currency_code,
      oceanExempt: card.ocean_exempt,
      policy: card.payment_policy,
    })
  }, [card, computedSelection.totalCents])

  const effectiveOceanBlocked = serverOceanBlocked || policyOceanBlocked

  const availableChannels = useMemo(
    () =>
      resolvePaymentCardChannels({
        policy: card?.payment_policy,
        currencyCode: card?.currency_code ?? 'usd',
        billingCountry: billing.country_code,
        oceanBlocked: effectiveOceanBlocked,
        applePaySupported,
      }),
    [
      card?.payment_policy,
      card?.currency_code,
      billing.country_code,
      effectiveOceanBlocked,
      applePaySupported,
    ]
  )

  const hasSelectableProvider = useMemo(
    () => availableChannels.some((channel) => !channel.blocked),
    [availableChannels]
  )

  const oceanAdvisory = useMemo(() => {
    if (!card || effectiveOceanBlocked) return null
    if (!card.ocean_over_limit || card.ocean_exempt) return null
    return 'This payment card was prepared above the typical single-transaction limit for Credit Card and Apple Pay. PayPal is recommended; if you deselect an optional item, card eligibility is verified live at checkout.'
  }, [card, effectiveOceanBlocked])

  const handleSelectProvider = useCallback((next: CustomProvider) => {
    setProvider(next)
    setSubmitError(null)
    setBillingErrors({})
  }, [])

  const itemById = useMemo(() => {
    const map = new Map<string, PublicPaymentCardItem>()
    for (const item of card?.items ?? []) {
      map.set(paymentTargetId(item), item)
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
      const canDeselect = Boolean(item?.allow_customer_deselect)
      if (canDeselect) {
        hasRecoverable = true
      } else {
        hasNonRecoverable = true
      }
    }
    return { hasRecoverable, hasNonRecoverable }
  }, [conflicts, itemById])

  const selectedConflictedShippingItems = useMemo(() => {
    if (conflictedShippingIds.length === 0 || !card) return []
    const conflictedSet = new Set(conflictedShippingIds)
    const selectedSet = new Set(selectedIds)
    return card.items.filter((item) => {
      if (!isShippingFeeBillItem(item)) return false
      const targetId = paymentTargetId(item)
      return conflictedSet.has(targetId) && selectedSet.has(targetId)
    })
  }, [conflictedShippingIds, card, selectedIds])

  const isShippingConflictBlockingCurrentSelection =
    selectedConflictedShippingItems.length > 0

  const hasOptionalConflictedShipping = selectedConflictedShippingItems.some(
    (item) => item.allow_customer_deselect
  )
  const allConflictedShippingMandatory =
    selectedConflictedShippingItems.length > 0 && !hasOptionalConflictedShipping

  const toggleItem = (item: PublicPaymentCardItem) => {
    if (!item.allow_customer_deselect || submitting || unallocatedCapture) return
    const targetId = paymentTargetId(item)
    setSubmitError(null)
    setServerOceanBlocked(false)
    setConflicts((prev) => prev.filter((c) => c.custom_order_id !== targetId))
    setSelectedIds((prev) =>
      prev.includes(targetId)
        ? prev.filter((id) => id !== targetId)
        : [...prev, targetId]
    )
  }

  const handleCheckCardStatus = async () => {
    if (submitting) return
    await loadCard()
  }

  const handleSubmitPayment = async () => {
    if (!card || submitting || unallocatedCapture || pendingReturnMessage) return
    if (isShippingConflictBlockingCurrentSelection) return
    if (readCardPaymentHandoff(token) || handoffRef.current?.token === token) {
      await loadCard()
      return
    }
    const currentCard = card
    const currentToken = token
    const currentProvider = provider
    const currentBilling = { ...billing }
    const currentSelectedIds = [...selectedIds]

    setSubmitError(null)
    setBillingErrors({})

    if (currentSelectedIds.length === 0) {
      setSubmitError(
        cardComposition.isShippingOnly
          ? 'Please select at least one shipping fee bill to pay.'
          : cardComposition.isMixed
            ? 'Please select at least one item to pay.'
            : 'Please select at least one custom piece to pay.'
      )
      return
    }
    if (!hasSelectableProvider) {
      setSubmitError(
        'No online payment methods are currently available for this selection. Please adjust your selection or contact your jewelry advisor.'
      )
      return
    }
    if (
      !availableChannels.some(
        (channel) => channel.id === currentProvider && !channel.blocked
      )
    ) {
      setSubmitError(
        'This payment method is currently unavailable. Please choose another payment option.'
      )
      return
    }
    if (isOceanProvider(currentProvider)) {
      if (effectiveOceanBlocked) {
        setSubmitError(
          'Card, Apple Pay, and installment options are unavailable for this total. Please select PayPal or adjust your selection.'
        )
        return
      }
      const fieldErrors = validateBillingAddressFields(currentBilling, {
        requireEmail: true,
        requireCityAndPostal: true,
      })
      if (Object.keys(fieldErrors).length > 0) {
        setBillingErrors(fieldErrors)
        setSubmitError(
          Object.values(fieldErrors)[0] ?? 'Please review your billing details.'
        )
        return
      }
    }

    trackAddPaymentInfo?.({
      kind: 'custom', amountCents: computedSelection.totalCents, currency: currentCard.currency_code,
    })
    const sortedSelected = [...currentSelectedIds].sort()
    const fingerprint = JSON.stringify({
      card_no: currentCard.card_no,
      provider: currentProvider,
      selected: sortedSelected,
      ...(isOceanProvider(currentProvider)
        ? { billing_hash: hashBillingAddress(currentBilling) }
        : {}),
    })

    const attemptScope = `card:${currentCard.card_no}`
    let idempotencyKey: string
    let returnRef: string
    let returnPath: string
    try {
      const attempt = getOrCreateCardPaymentAttempt(
        attemptScope,
        fingerprint,
        inMemoryAttemptsRef.current
      )
      idempotencyKey = attempt.idempotencyKey
      returnRef = attempt.returnRef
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
        payment_mode: isOceanInstallmentProvider(currentProvider)
          ? 'installment'
          : 'partial',
        currency_code: currentCard.currency_code,
        selected_order_ids: sortedSelected,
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
        clearCardPaymentAttempt(attemptScope, inMemoryAttemptsRef.current, {
          returnRef,
        })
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

      if (isCapturedNeedsReviewIntent(intent)) {
        // Payment was captured and requires refund/support review: lock this card token locally,
        // keep idempotency intact, and NEVER redirect into a retryable failure flow.
        const lock: CapturedReviewLock = {
          message: describeStoreError(
            new StoreApiError(409, 'UNALLOCATED_NEEDS_REFUND', 'Unallocated'),
            { phase: 'capture' }
          ),
          reference: currentCard.card_no,
          intent_id: intent.id,
          created_at: new Date().toISOString(),
        }
        saveCapturedReviewLock(currentToken, lock)
        unallocatedCaptureRef.current = lock
        setUnallocatedCapture(lock)
        return
      }

      if (
        intent.status === 'settled' ||
        intent.status === 'captured_pending_allocation'
      ) {
        window.location.assign(
          `/pay/return?ref=${encodeURIComponent(effectiveRef)}&target=card`
        )
        return
      }

      if (intent.status === 'pending_gateway') {
        const openProviderCheckout = (navigate: () => void) => {
          const handoff = intent.return_ref && { ref: effectiveRef, intentId: intent.id, attemptRef: returnRef }
          if (handoff) {
            handoffRef.current = { token: currentToken, payment: handoff }
            saveCardPaymentHandoff(currentToken, handoff)
          }
          try {
            navigate()
          } catch (error) {
            clearCardPaymentHandoff(currentToken, intent.id)
            if (handoffRef.current?.payment.intentId === intent.id) handoffRef.current = null
            throw error
          }
        }
        const session = intent.session
        if (session?.kind === 'ocean_redirect') {
          const approvalUrl = session.approval_url
          if (!isAllowedOceanRedirectUrl(approvalUrl)) {
            throw new Error(
              'Blocked unverified Oceanpayment redirect URL from payment session.'
            )
          }
          openProviderCheckout(() => window.location.assign(approvalUrl))
          return
        }
        if (isOceanProvider(intent.payment_provider)) {
          if (session?.mode === 'hosted' && session.fields) {
            const actionUrl =
              session.action_url ||
              (typeof session.sandbox === 'boolean'
                ? resolveOceanCheckoutUrl(session.sandbox)
                : '')
            if (actionUrl) {
              const { fields } = session
              openProviderCheckout(() =>
                submitOceanCheckoutForm(fields, {
                  mode: 'hosted',
                  actionUrl,
                })
              )
              return
            }
          }
        } else {
          const approvalUrl = session?.approval_url
          if (approvalUrl) {
            if (!isAllowedPaypalEndpoint(approvalUrl)) {
              throw new Error(
                'Blocked unverified PayPal checkout URL from payment session.'
              )
            }
            openProviderCheckout(() => window.location.assign(approvalUrl))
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
        if (err.code === 'SHIPPING_BILL_NOT_PAYABLE') {
          const selectedShippingIds = currentCard.items
            .filter(
              (item) =>
                isShippingFeeBillItem(item) &&
                sortedSelected.includes(paymentTargetId(item))
            )
            .map(paymentTargetId)
          const mergedConflictedIds = Array.from(
            new Set([
              ...conflictedShippingIdsRef.current,
              ...selectedShippingIds,
            ])
          ).sort()
          saveShippingConflictLock(currentToken, {
            conflictedShippingIds: mergedConflictedIds,
            created_at: new Date().toISOString(),
          })
          conflictedShippingIdsRef.current = mergedConflictedIds
          setConflictedShippingIds(mergedConflictedIds)
        }
        if (err.code === 'UNALLOCATED_NEEDS_REFUND') {
          // NEVER clear idempotency; persist lock across Refresh & selection changes.
          const lock: CapturedReviewLock = {
            message: describeStoreError(err, { phase: 'capture' }),
            reference: currentCard.card_no,
            created_at: new Date().toISOString(),
          }
          saveCapturedReviewLock(currentToken, lock)
          unallocatedCaptureRef.current = lock
          setUnallocatedCapture(lock)
          return
        }
        if (shouldClearCardAttemptOnConflict(err)) {
          clearCardPaymentAttempt(attemptScope, inMemoryAttemptsRef.current, {
            returnRef,
          })
        }
        if (err.code === 'COMBINED_PAYMENT_CONFLICT' && err.conflicts?.length) {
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

  return (
    <PageContainer maskSensitiveContent>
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
      ) : unallocatedCapture ? (
        <Card
          padding="lg"
          className="mx-auto max-w-xl text-center space-y-5"
          data-testid="card-unallocated-capture"
        >
          <Badge variant="warning">Payment Captured · Support Assistance</Badge>
          <h1 className="text-2xl sm:text-3xl font-bold text-[#0B0B0B]">
            Payment Captured — Please Do Not Pay Again
          </h1>
          <p className="text-sm text-[#595959] leading-relaxed">
            {unallocatedCapture.message}
          </p>
          <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 space-y-1 text-xs text-[#595959]">
            <p>
              Reference:{' '}
              <span className="font-semibold text-[#0B0B0B] tabular-nums">
                {unallocatedCapture.reference}
              </span>
            </p>
            <p>
              Support:{' '}
              <a
                href={`${SITE_CONTACT_CONFIG.email.href}?subject=${encodeURIComponent(`Payment Reference ${unallocatedCapture.reference}`)}`}
                className="font-semibold text-[#0B0B0B] underline underline-offset-4"
              >
                {SITE_CONTACT_CONFIG.email.displayValue}
              </a>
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
            <Button
              variant="secondary"
              onClick={handleCheckCardStatus}
              className="w-full sm:w-auto"
            >
              Refresh Card Status
            </Button>
          </div>
        </Card>
      ) : effectiveStatus === 'paid' || Boolean(card.receipt) ? (
        (() => {
          const paidReceipt = card.receipt ?? null
          const paidAmountCents =
            card.settled_total_cents ??
            paidReceipt?.amount_cents ??
            card.total_amount_cents
          const paidCurrency = paidReceipt?.currency_code ?? card.currency_code
          const paidAt = paidReceipt?.paid_at ?? card.executed_at ?? null
          const maskedEmail =
            paidReceipt?.masked_customer_email || card.masked_customer_email || null
          const paymentMethodLabel = paidReceipt?.payment_method
            ? formatPaymentMethodLabel(paidReceipt.payment_method)
            : null
          const receiptItems: PaymentCardReceiptItem[] =
            paidReceipt && paidReceipt.items.length > 0
              ? paidReceipt.items
              : (card.settled_items ?? []).map((item) => {
                  if (isShippingFeeBillItem(item)) {
                    const matchedItem = itemById.get(item.shipping_fee_bill_id)
                    return {
                      item_type: 'shipping_fee_bill' as const,
                      shipping_fee_bill_id: item.shipping_fee_bill_id,
                      bill_no: item.bill_no,
                      source_order_type: item.source_order_type,
                      source_order_id: item.source_order_id,
                      source_order_no: item.source_order_no,
                      original_shipping_method: item.original_shipping_method,
                      requested_shipping_method: item.requested_shipping_method,
                      order_no: item.bill_no,
                      title: matchedItem
                        ? resolvePaymentCardItemTitle(matchedItem)
                        : `${formatShippingFeeBillBadge(item)} · ${item.requested_shipping_method}`,
                      amount_cents: item.allocated_amount_cents,
                    }
                  }
                  const matchedItem = itemById.get(item.custom_order_id)
                  return {
                    item_type: 'custom_order' as const,
                    order_no: item.custom_order_no,
                    title: matchedItem
                      ? resolvePaymentCardItemTitle(matchedItem)
                      : item.custom_order_no,
                    amount_cents: item.allocated_amount_cents,
                  }
                })
          const receiptHasShipping = receiptItems.some(isShippingFeeBillItem)
          const receiptHasCustom = receiptItems.some(
            (item) => !isShippingFeeBillItem(item)
          )
          const settledHeading =
            receiptHasShipping && !receiptHasCustom
              ? 'Settled Shipping Fee'
              : receiptHasShipping && receiptHasCustom
                ? 'Settled Items'
                : 'Settled Jewelry Pieces'

          return (
            <div
              className="mx-auto max-w-2xl space-y-6 min-w-0"
              data-testid="card-paid-receipt"
            >
              <Card padding="lg" className="space-y-6 min-w-0 overflow-hidden">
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
                    <p
                      className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] mt-0.5 tabular-nums"
                      data-testid="card-receipt-settled-total"
                    >
                      <MoneyText
                        cents={paidAmountCents}
                        currencyCode={paidCurrency}
                      />
                    </p>
                  </div>
                </div>

                <div className="space-y-3">
                  <h2 className="text-xs font-semibold uppercase tracking-[0.12em] text-[#595959]">
                    {settledHeading}
                  </h2>
                  {receiptItems.length > 0 ? (
                    <div className="divide-y divide-[#E5E5E5] rounded-xl border border-[#E5E5E5]">
                      {receiptItems.map((item, idx) =>
                        isShippingFeeBillItem(item) ? (
                          <div
                            key={`${item.bill_no}-${idx}`}
                            className="p-4 flex items-start justify-between gap-4 bg-[#F6F6F6]/60"
                            data-testid={`receipt-shipping-item-${item.bill_no}`}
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
                              <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
                                Order #{item.source_order_no} · Bill {item.bill_no}
                              </p>
                            </div>
                            <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                              <MoneyText
                                cents={item.amount_cents}
                                currencyCode={paidCurrency}
                              />
                            </p>
                          </div>
                        ) : (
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
                            <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                              <MoneyText
                                cents={item.amount_cents}
                                currencyCode={paidCurrency}
                              />
                            </p>
                          </div>
                        )
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-[#595959]">
                      This payment card has already been paid and recorded.
                    </p>
                  )}
                </div>

                {(card.deselected_order_ids ?? []).length > 0 ? (
                  <Card
                    tone="subtle"
                    padding="sm"
                    className="space-y-1"
                    data-testid="card-receipt-deselected"
                  >
                    <p className="text-xs font-semibold text-[#111111]">
                      {cardComposition.hasShipping
                        ? 'Items Not Included in This Payment'
                        : 'Pieces Not Included in This Payment'}
                    </p>
                    <p className="text-xs text-[#595959] tabular-nums break-words [overflow-wrap:anywhere]">
                      {(card.deselected_order_ids ?? [])
                        .map((id) => {
                          const matched = itemById.get(id)
                          if (!matched) return id
                          if (isShippingFeeBillItem(matched)) {
                            return `${formatShippingFeeBillBadge(matched)} ${matched.bill_no} (Order #${matched.source_order_no})`
                          }
                          return `Order ${matched.custom_order_no}`
                        })
                        .join(', ')}{' '}
                      — these deselected items remain unpaid.
                    </p>
                  </Card>
                ) : null}

                {maskedEmail ? (
                  <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 text-xs sm:text-sm text-[#595959] leading-relaxed">
                    Order updates belong to{' '}
                    <span className="font-semibold text-[#0B0B0B]">{maskedEmail}</span>.
                    {receiptHasShipping && !receiptHasCustom
                      ? ' Your delivery update has been recorded on your shipping fee bill; sign in with the order owner\u2019s email to view your orders.'
                      : ' Sign in with the order owner\u2019s email to track 4-stage progress & 3D approvals.'}
                  </div>
                ) : null}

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
                        : '/account/custom-orders'
                    }
                    variant="primary"
                    className="flex-1"
                  >
                    {receiptHasShipping && !receiptHasCustom
                      ? 'View My Orders'
                      : 'Track Progress in My Custom Orders'}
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
              ? `Card ${card.card_no} has reached its expiration window to ensure accurate balances. Please contact your 365D4U advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for a freshly issued link.`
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
              <h1 className="text-3xl sm:text-4xl font-bold text-[#0B0B0B]">
                {cardComposition.isShippingOnly
                  ? cardComposition.allShippingUpgrades
                    ? 'Review Your Logistics Upgrade'
                    : 'Review Your Shipping Fee'
                  : cardComposition.isMixed
                    ? 'Review Your Order & Shipping'
                    : cardComposition.isSingleCustomDeposit
                      ? 'Custom Deposit'
                      : 'Review Your Order'}
              </h1>
              {card.masked_customer_email ? (
                <p className="mt-2 text-xs font-medium text-[#111111]">
                  Order for{' '}
                  <span className="rounded-full border border-[#E5E5E5] bg-[#F6F6F6] px-2.5 py-0.5 font-mono text-[11px]">
                    {card.masked_customer_email}
                  </span>
                </p>
              ) : null}
            </div>
            {countdown ? (
              <Badge variant="neutral" className="shrink-0 py-1 px-3">
                <span className="h-1.5 w-1.5 rounded-full bg-[#0B0B0B]" />
                <span className="tabular-nums">{countdown}</span>
              </Badge>
            ) : null}
          </div>

          {isShippingConflictBlockingCurrentSelection ? (
            <Alert
              variant="warning"
              title="Shipping Fee Bill No Longer Payable"
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={handleCheckCardStatus}
                  disabled={submitting}
                  data-testid="refresh-shipping-bill-card"
                >
                  Refresh Card
                </Button>
              }
            >
              <p data-testid="shipping-bill-conflict-message">
                {allConflictedShippingMandatory
                  ? `This shipping fee bill is no longer payable — it may have already been settled or updated. Because this shipping fee bill is required on this payment card, please contact your concierge at ${SITE_CONTACT_CONFIG.email.displayValue} for a replacement payment card.`
                  : `This shipping fee bill is no longer payable — it may have already been settled or updated. You may uncheck the optional shipping fee item below to pay the remaining items, or contact ${SITE_CONTACT_CONFIG.email.displayValue} for a replacement payment card.`}
              </p>
            </Alert>
          ) : null}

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
                  ? 'You can uncheck the highlighted optional item(s) below and continue paying the remaining items.'
                  : conflictSummary.hasRecoverable
                    ? `You may uncheck optional affected items below, or contact your jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for an updated payment card.`
                    : `Because amounts on an issued payment card cannot be changed after issue, please contact your jewelry advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for an updated payment link.`}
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
                          {item
                            ? resolvePaymentCardItemReference(item)
                            : conflict.custom_order_id}
                          :{' '}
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
            <div className="lg:col-span-7 min-w-0 space-y-6">
              <Card padding="md" className="space-y-4 min-w-0 overflow-hidden">
                <div className="flex items-center justify-between">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    {card.items.length <= 1
                      ? cardComposition.isShippingOnly
                        ? 'Shipping Fee'
                        : 'Your Piece'
                      : `Selected Items (${selectedIds.length} of ${card.items.length})`}
                  </h2>
                </div>

                <div className="space-y-3.5">
                  {card.items.map((item) => {
                    const targetId = paymentTargetId(item)
                    const isSelected = selectedIds.includes(targetId)
                    const itemConflict = conflictByOrderId.get(targetId)
                    const isShipping = isShippingFeeBillItem(item)
                    const showCheckbox =
                      card.items.length > 1 || item.allow_customer_deselect
                    const lockedAmountCents =
                      item.amount_cents ?? item.suggested_amount_cents

                    if (isShipping) {
                      const shippingBadge = formatShippingFeeBillBadge(item)
                      const upgrade = isShippingUpgrade(item)
                      const methodDisplay = formatShippingMethodTransition(item)

                      const isShippingRowConflicted =
                        isShippingConflictBlockingCurrentSelection &&
                        conflictedShippingIds.includes(targetId)

                      return (
                        <div
                          key={targetId}
                          data-testid={`card-item-${targetId}`}
                          data-item-type="shipping_fee_bill"
                          className={`rounded-xl border p-4 sm:p-5 transition-colors ${
                            itemConflict || isShippingRowConflicted
                              ? 'border-[#B45309] bg-[#FFFBEB]/50'
                              : isSelected
                                ? 'border-[#0B0B0B]/30 bg-white'
                                : 'border-[#E5E5E5] bg-[#F6F6F6] opacity-75'
                          }`}
                        >
                          <div className="flex items-start gap-3.5">
                            {showCheckbox ? (
                              <input
                                type="checkbox"
                                checked={isSelected}
                                disabled={!item.allow_customer_deselect || submitting}
                                onChange={() => toggleItem(item)}
                                aria-label={`Select ${shippingBadge} ${item.bill_no} for Order #${item.source_order_no}`}
                                className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                              />
                            ) : null}

                            <div className="flex-1 min-w-0 space-y-3">
                              <div className="flex items-start justify-between gap-3">
                                <div className="min-w-0 flex-1 space-y-1">
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Badge variant={upgrade ? 'dark' : 'neutral'}>
                                      <Truck className="h-3 w-3" aria-hidden="true" />
                                      {shippingBadge}
                                    </Badge>
                                    <span className="text-[11px] text-[#737373]">
                                      Separate delivery charge · not a jewelry charge
                                    </span>
                                  </div>
                                  <p className="text-sm sm:text-base font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                                    {resolvePaymentCardItemTitle(item)}
                                  </p>
                                </div>
                                <p className="text-base font-bold text-[#0B0B0B] tabular-nums shrink-0">
                                  <MoneyText
                                    cents={lockedAmountCents}
                                    currencyCode={card.currency_code}
                                  />
                                </p>
                              </div>

                              <div className="rounded-lg border border-[#E5E5E5] bg-[#F6F6F6] px-3.5 py-2.5 space-y-1 min-w-0">
                                <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                                  {upgrade ? 'Requested Delivery Upgrade' : 'Shipping Method'}
                                </p>
                                <p className="text-xs sm:text-sm font-semibold text-[#111111] break-words [overflow-wrap:anywhere]">
                                  {methodDisplay}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#595959] tabular-nums min-w-0 max-w-full">
                                <span className="min-w-0 max-w-full font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                                  Order #{item.source_order_no}
                                </span>
                                <span aria-hidden="true" className="text-[#D4D4D4]">
                                  ·
                                </span>
                                <span className="min-w-0 max-w-full break-words [overflow-wrap:anywhere]">
                                  Bill {item.bill_no}
                                </span>
                              </div>

                              {itemConflict ? (
                                <p className="text-xs font-medium text-[#B45309]">
                                  {describeConflictReason(itemConflict.reason)}
                                  {item.allow_customer_deselect
                                    ? ' You may uncheck this item to proceed with the remaining items.'
                                    : ' Contact your advisor for an updated payment card.'}
                                </p>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      )
                    }

                    const thumbnail = item.item_kind === 'new_draft_deposit' ? toSafeImageUrl(item.thumbnail, { allowQuery: true }) : null
                    return (
                      <div
                        key={targetId}
                        data-testid={`card-item-${targetId}`}
                        data-item-type="custom_order"
                        className={`rounded-xl border p-4 sm:p-5 transition-colors ${
                          itemConflict
                            ? 'border-[#B45309] bg-[#FFFBEB]/50'
                            : isSelected
                              ? 'border-[#0B0B0B]/30 bg-white'
                              : 'border-[#E5E5E5] bg-[#F6F6F6] opacity-75'
                        }`}
                      >
                        <div className="flex items-start gap-3.5">
                          {showCheckbox ? (
                            <input
                              type="checkbox"
                              checked={isSelected}
                              disabled={!item.allow_customer_deselect || submitting}
                              onChange={() => toggleItem(item)}
                              aria-label={`Select ${item.custom_order_no}`}
                              className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                            />
                          ) : null}

                          {thumbnail && (
                            <img
                              key={thumbnail}
                              src={thumbnail}
                              alt=""
                              width={64}
                              height={64}
                              referrerPolicy="no-referrer"
                              onError={(event) => { event.currentTarget.hidden = true }}
                              className="size-12 sm:size-16 shrink-0 rounded-lg border border-[#E5E5E5] object-cover"
                            />
                          )}
                          <div className="flex-1 min-w-0 space-y-2">
                            <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-3 gap-y-1">
                              <div className="min-w-[min(100%,7rem)] sm:min-w-0 flex-1 space-y-1">
                                <p className="text-sm sm:text-base font-semibold text-[#0B0B0B] [overflow-wrap:anywhere]">
                                  {resolvePaymentCardItemTitle(item)}
                                </p>
                                <p className="text-xs text-[#595959]">
                                  {formatPaymentCardItemKind(item.item_kind)}
                                </p>
                                {!isInternalCustomOrderNo(item.custom_order_no) ? (
                                  <p className="text-xs text-[#737373] tabular-nums">
                                    Order {item.custom_order_no}
                                  </p>
                                ) : null}
                              </div>
                              <p className="text-base font-bold text-[#0B0B0B] tabular-nums shrink-0">
                                <MoneyText
                                  cents={lockedAmountCents}
                                  currencyCode={card.currency_code}
                                />
                              </p>
                            </div>

                            {itemConflict ? (
                              <p className="text-xs font-medium text-[#B45309]">
                                {describeConflictReason(itemConflict.reason)}
                                {item.allow_customer_deselect
                                  ? ' You may uncheck this item to proceed with the remaining pieces.'
                                  : ' Contact your advisor for an updated payment card.'}
                              </p>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </Card>

              <Card padding="md">
                {pendingReturnMessage ? (
                  <div className="mb-4">
                    <Alert
                      variant="warning"
                      title="Previous Payment"
                      action={
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={handleCheckCardStatus}
                          disabled={submitting}
                        >
                          Refresh Status
                        </Button>
                      }
                    >
                      {pendingReturnMessage}
                    </Alert>
                  </div>
                ) : null}
                <PaymentMethodSelector
                  selectedProvider={provider}
                  onSelectProvider={handleSelectProvider}
                  paymentPolicy={card.payment_policy}
                  currencyCode={card.currency_code}
                  oceanBlocked={effectiveOceanBlocked}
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
                  requireCityAndPostal
                  disabled={submitting || Boolean(pendingReturnMessage)}
                />
              </Card>
            </div>

            {/* Right Column: Sticky Payment Summary */}
            <aside className="lg:col-span-5 min-w-0 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-5">
              <Card padding="md" className="space-y-5">
                <div className="flex items-center justify-between border-b border-[#E5E5E5] pb-4">
                  <h2 className="text-lg font-bold text-[#0B0B0B]">
                    Payment Summary
                  </h2>
                  <span className="text-xs text-[#737373] tabular-nums">
                    {cardComposition.isMixed
                      ? `${selectedIds.length} item${selectedIds.length === 1 ? '' : 's'}`
                      : cardComposition.isShippingOnly
                        ? `${selectedIds.length} shipping bill${selectedIds.length === 1 ? '' : 's'}`
                        : `${selectedIds.length} piece${selectedIds.length === 1 ? '' : 's'}`}
                  </span>
                </div>

                <div className="space-y-2.5 text-sm">
                  {cardComposition.isMixed ? (
                    <>
                      <div className="flex items-center justify-between text-[#595959]">
                        <span>
                          Custom Jewelry ({computedSelection.selectedCustomCount})
                        </span>
                        <MoneyText
                          cents={computedSelection.customTotalCents}
                          currencyCode={card.currency_code}
                        />
                      </div>
                      <div className="flex items-center justify-between text-[#595959]">
                        <span>
                          {cardComposition.allShippingUpgrades
                            ? 'Logistics Upgrade'
                            : 'Shipping Fee'}{' '}
                          ({computedSelection.selectedShippingCount})
                        </span>
                        <MoneyText
                          cents={computedSelection.shippingTotalCents}
                          currencyCode={card.currency_code}
                        />
                      </div>
                    </>
                  ) : (
                    <div className="flex items-center justify-between text-[#595959]">
                      <span>
                        {cardComposition.isShippingOnly
                          ? cardComposition.allShippingUpgrades
                            ? 'Logistics Upgrade Subtotal'
                            : 'Shipping Fee Subtotal'
                          : 'Subtotal'}
                      </span>
                      <MoneyText
                        cents={computedSelection.totalCents}
                        currencyCode={card.currency_code}
                      />
                    </div>
                  )}
                  {cardComposition.isShippingOnly ? (
                    <div className="flex items-center justify-between text-[#595959]">
                      <span>Applies To</span>
                      <span className="font-medium text-[#111111]">
                        Shipping &amp; Delivery Only
                      </span>
                    </div>
                  ) : null}
                  <div className="border-t border-[#E5E5E5] pt-3 flex items-baseline justify-between">
                    <span className="font-semibold text-[#0B0B0B]">
                      Total Due Today
                    </span>
                    <span
                      className="text-2xl sm:text-3xl font-bold text-[#0B0B0B] tabular-nums"
                      data-testid="card-summary-total"
                    >
                      <MoneyText
                        cents={computedSelection.totalCents}
                        currencyCode={card.currency_code}
                      />
                    </span>
                  </div>
                </div>

                {submitError ? (
                  <Alert
                    variant="danger"
                    action={
                      isShippingConflictBlockingCurrentSelection ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={handleCheckCardStatus}
                          disabled={submitting}
                        >
                          Refresh Card
                        </Button>
                      ) : undefined
                    }
                  >
                    {submitError}
                  </Alert>
                ) : null}

                <Button
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={submitting}
                  disabled={
                    Boolean(pendingReturnMessage) ||
                    selectedIds.length === 0 ||
                    computedSelection.totalCents <= 0 ||
                    isShippingConflictBlockingCurrentSelection ||
                    !hasSelectableProvider
                  }
                  onClick={handleSubmitPayment}
                  data-testid="card-pay-button"
                >
                  {submitting
                    ? 'Connecting to Secure Gateway…'
                    : isShippingConflictBlockingCurrentSelection
                      ? allConflictedShippingMandatory
                        ? 'Replacement Card Required'
                        : 'Update Selection to Continue'
                      : `Pay ${formatMoney(
                          computedSelection.totalCents,
                          card.currency_code
                        )} Securely`}
                </Button>

                <p className="text-center text-[11px] text-[#737373] leading-relaxed">
                  {cardComposition.isShippingOnly
                    ? 'Covers shipping & delivery arrangements only.'
                    : '100% credited toward your custom piece · Insured worldwide delivery.'}
                </p>
              </Card>
            </aside>
          </div>

          {/* Mobile Sticky Bottom Pay Bar */}
          <div className="lg:hidden fixed inset-x-0 bottom-0 z-20 border-t border-[#E5E5E5] bg-white px-4 py-3 shadow-[0_-4px_20px_rgba(0,0,0,0.06)]">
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
                  Boolean(pendingReturnMessage) ||
                  selectedIds.length === 0 ||
                  computedSelection.totalCents <= 0 ||
                  isShippingConflictBlockingCurrentSelection ||
                  !hasSelectableProvider
                }
                onClick={handleSubmitPayment}
                className="shrink-0 min-w-[170px]"
              >
                {submitting
                  ? 'Connecting…'
                  : isShippingConflictBlockingCurrentSelection
                    ? allConflictedShippingMandatory
                      ? 'Unavailable'
                      : 'Update Selection'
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
