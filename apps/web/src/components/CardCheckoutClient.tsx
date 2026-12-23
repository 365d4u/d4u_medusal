'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { fetchAccountSession } from '@/lib/account-api'
import {
  clearCheckoutDraft,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  subscribeDraftGenChanged,
  type CheckoutDraft,
} from '@/lib/checkout-draft'
import { deriveDepositCardPolicy, matchesMaskedEmail } from '@/lib/deposit-checkout-policy'
import {
  areSelfServeAttemptSnapshotsEqual,
  classifySelfServeDepositError,
  createSelfServeDepositCheckout,
  EMPTY_SELF_SERVE_BRIEF,
  generateSelfServeIdempotencyKey,
  validateSelfServeDepositBrief,
  validateSelfServeDepositResponse,
  type SelfServeAttemptSnapshot,
  type SelfServeDepositBriefErrors,
  type SelfServeDepositBriefField,
  type SelfServeDepositBriefInput,
} from '@/lib/self-serve-deposit'
import { Lock, Truck } from 'lucide-react'
import { formatCentsToMajorString } from '@d4u/contracts/money'
import type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentContactV1,
  CardPaymentIntentRequest,
} from '@d4u/contracts'
import {
  formatCountdown,
  formatDateTime,
  formatMoney,
  isCardExpired,
} from '@/lib/format'
import { toSafeImageUrl } from '@/lib/media-url'
import {
  buildCardPaymentAttemptFingerprint,
  buildSafeReturnPath,
  checkCardPayment,
  dispatchCardWallet,
  confirmStatelessPaymentReturn,
  type CardRecovery,
  clearCapturedReviewLock,
  clearCardPaymentAttempt,
  clearCardPaymentHandoff,
  clearPaymentContext,
  clearShippingConflictLock,
  createCardPaymentIntent,
  describeConflictReason,
  describeStoreError,
  EMPTY_CARD_PAYMENT_ADDRESS,
  fetchPaymentCard,
  fetchStorePaymentPolicy,
  formatPaymentCardItemKind,
  formatPaymentMethodLabel,
  formatShippingFeeBillBadge,
  formatShippingMethodTransition,
  getOrCreateCardPaymentAttempt,
  isAllowedOceanRedirectUrl,
  isAllowedPaypalEndpoint,
  isCapturedNeedsReviewIntent,
  isFlowMilestoneItem,
  isInternalCustomOrderNo,
  isOceanInstallmentProvider,
  isOceanProvider,
  isPaymentCardOceanAllowed,
  isSelfServeDepositReceipt,
  isShippingFeeBillItem,
  isShippingUpgrade,
  paymentTargetId,
  readCapturedReviewLock,
  readCardPaymentHandoff,
  readShippingConflictLock,
  resolveCardEmbeddedCapabilities,
  resolveFallbackCardProvider,
  resolveOceanCheckoutUrl,
  resolvePaymentCardChannels,
  resolvePaymentCardItemReference,
  resolvePaymentCardItemTitle,
  saveCapturedReviewLock,
  saveCardPaymentHandoff,
  savePaymentContext,
  saveShippingConflictLock,
  shouldClearCardAttemptOnConflict,
  StoreApiError,
  submitOceanCheckoutForm,
  subscribePaymentSessionChanges,
  validateCardPaymentContact,
  type CardOceanMode,
  type CardPaymentAddressFormState,
  type CardPaymentHandoff,
  type CapturedReviewLock,
  type CombinedPaymentConflictItem,
  type CreateCardPaymentIntentPayload,
  type CustomProvider,
  type MemoryPaymentAttempt,
  type PaymentCardChannel,
  type PaymentCardPolicy,
  type PaymentCardReceiptItem,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { CheckoutTitle, checkoutUI } from './checkout/CheckoutLayout'
import {
  CheckoutFieldErrorText,
  CheckoutValidationSummaryBanner,
} from './checkout/CheckoutValidationUI'
import { useCheckoutValidation } from './checkout/useCheckoutValidation'
import { InstallmentBadge } from './checkout/InstallmentBadge'
import {
  CardResources,
  OceanEmbeddedPanel,
  type InlineCardControl,
} from './checkout/OceanEmbeddedPanel'
import {
  PaymentContactAddressForm,
  revealCheckoutControl,
  type PaymentAddressFieldMaxLengths,
} from './checkout/PaymentContactAddressForm'
import {
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
} from '@/lib/checkout-validation'
import styles from './invoice/OrderPay.module.css'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { MoneyText } from '@/components/ui/MoneyText'
import { SelfServeOrderConfirmedCard } from './checkout/SelfServeOrderConfirmedCard'
import { ComplianceAssurance } from './ComplianceAssurance'
import {
  detectApplePaySupport,
  PaymentMethodSelector,
  type PaymentMethodFallbackInfo,
} from './PaymentMethodSelector'
import { trackAddPaymentInfo, trackConfirmedPurchases, trackPaymentCardViewed } from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export interface DepositCheckoutProduct {
  id: string
  handle: string
  title: string
  thumbnail: string | null
  depositCents: number
  estimatedTotalMinCents: number | null
  estimatedTotalMaxCents: number | null
  currencyCode: string
  paymentPolicy?: PaymentCardPolicy
}

interface CardCheckoutClientProps {
  token?: string
  depositProduct?: DepositCheckoutProduct
}

const PENDING_DEPOSIT_ITEM_ID = '__pending_deposit__'

function buildDepositPreviewCard(
  product: DepositCheckoutProduct,
  policyOverride?: PaymentCardPolicy | null
): PublicPaymentCard {
  const policy = policyOverride ?? product.paymentPolicy
  const oceanOverLimit = !isPaymentCardOceanAllowed({
    amountCents: product.depositCents,
    currencyCode: product.currencyCode,
    oceanExempt: false,
    policy,
  })
  return {
    card_no: '',
    status: 'open',
    effective_status: 'open',
    currency_code: product.currencyCode,
    total_amount_cents: product.depositCents,
    suggested_total_cents: product.depositCents,
    expires_at: null,
    ocean_over_limit: oceanOverLimit,
    ocean_exempt: false,
    payment_policy: policy,
    receipt: null,
    items: [
      {
        item_type: 'custom_order',
        custom_order_id: PENDING_DEPOSIT_ITEM_ID,
        custom_order_no: '',
        label: product.title,
        ...(product.thumbnail ? { thumbnail: product.thumbnail } : {}),
        item_kind: 'new_draft_deposit',
        target_type: 'custom_draft',
        amount_cents: product.depositCents,
        suggested_amount_cents: product.depositCents,
        allow_customer_deselect: false,
      },
    ],
  }
}

const CARD_ADDRESS_MAX_LENGTHS: PaymentAddressFieldMaxLengths = {
  first_name: 200,
  last_name: 200,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 200,
  postal_code: 200,
  phone: 200,
}

const EMPTY_OCEAN_FIELDS: Record<string, string> = {}

interface ActiveEmbeddedIntent {
  cardToken: string
  cardNo: string
  intentId: string
  intentNo: string
  returnRef: string
  localAttemptRef: string
  provider: 'ocean_card' | 'ocean_applepay'
  method: 'Credit Card' | 'ApplePay'
  sandbox: boolean
  amountCents: number
  currencyCode: string
  formSnapshot: string
  fields: Record<string, string>
  deferred?: boolean
  startedAt: number
  submittedToSdk: boolean
}

interface PendingEmbeddedVerification extends CardRecovery {
  cardToken: string
  cardNo: string
  intentId: string
  returnRef: string
  localAttemptRef: string
  message?: string
  sdkEvent?: string
  retryStep?: number
  retryAt?: number
}

function formatCardProviderName(id: CustomProvider | null): string {
  switch (id) {
    case 'paypal_ppcp':
    case 'paypal_pay_in_4':
      return 'PayPal'
    case 'ocean_card':
      return 'Debit or Credit Card Payment'
    case 'ocean_applepay':
      return 'Apple Pay'
    case 'klarna':
      return 'Klarna'
    case 'afterpay':
      return 'Afterpay'
    default:
      return 'another payment method'
  }
}

const CARD_PROVIDER_SET: ReadonlySet<string> = new Set([
  'paypal_ppcp',
  'paypal_pay_in_4',
  'ocean_card',
  'ocean_applepay',
  'klarna',
  'afterpay',
])

function isCustomProviderValue(value: unknown): value is CustomProvider {
  return typeof value === 'string' && CARD_PROVIDER_SET.has(value)
}

function normalizeCardAddressDraft(
  addr?: Partial<CardPaymentAddressFormState> | null
): CardPaymentAddressFormState {
  return {
    first_name: addr?.first_name ?? '',
    last_name: addr?.last_name ?? '',
    address_1: addr?.address_1 ?? '',
    address_2: addr?.address_2 ?? '',
    city: addr?.city ?? '',
    province: addr?.province ?? '',
    postal_code: addr?.postal_code ?? '',
    country_code: (addr?.country_code || 'US').toUpperCase(),
    phone: addr?.phone ?? '',
  }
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

export function CardCheckoutClient({
  token,
  depositProduct,
}: CardCheckoutClientProps) {
  const [issuedToken, setIssuedToken] = useState<string | null>(null)
  const activeToken = token ?? issuedToken ?? ''
  const isPendingDeposit = Boolean(depositProduct && !activeToken)

  const [card, setCard] = useState<PublicPaymentCard | null>(() =>
    !token && depositProduct ? buildDepositPreviewCard(depositProduct) : null
  )
  const [loading, setLoading] = useState(() => Boolean(token || !depositProduct))
  const [loadError, setLoadError] = useState<{
    status?: number
    message: string
  } | null>(null)

  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    !token && depositProduct ? [PENDING_DEPOSIT_ITEM_ID] : []
  )
  const [provider, setProvider] = useState<CustomProvider>(() => {
    if (!token && depositProduct) {
      const preview = buildDepositPreviewCard(depositProduct)
      const initialChannels = resolvePaymentCardChannels({
        policy: preview.payment_policy,
        currencyCode: preview.currency_code,
        billingCountry: 'US',
        oceanBlocked: preview.ocean_over_limit,
        applePaySupported: false,
      })
      return resolveFallbackCardProvider(initialChannels) ?? 'paypal_ppcp'
    }
    return 'paypal_ppcp'
  })
  const [email, setEmail] = useState('')
  const emailRef = useRef(email)
  emailRef.current = email
  const emailEditedRef = useRef(false)
  const draftRestoredRef = useRef(false)
  const userInteractedRef = useRef(false)
  const draftEditVersionRef = useRef(0)
  const draftConfirmedVersionRef = useRef(0)
  const draftLeaveFlushedVersionRef = useRef(0)
  const markDraftEdited = useCallback(() => {
    draftEditVersionRef.current += 1
    return draftEditVersionRef.current
  }, [])
  const hasUnconfirmedDraftEdits = useCallback(
    () => draftEditVersionRef.current > draftConfirmedVersionRef.current,
    []
  )
  const confirmDraftVersion = useCallback((version: number) => {
    if (version > draftConfirmedVersionRef.current) {
      draftConfirmedVersionRef.current = version
    }
  }, [])
  const resetDraftDirtyState = useCallback(() => {
    draftEditVersionRef.current = 0
    draftConfirmedVersionRef.current = 0
    draftLeaveFlushedVersionRef.current = 0
  }, [])
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cardDraftBlockedRef = useRef(false)
  const clearedTerminalScopeRef = useRef<string | null>(null)
  const formDraftHydratedRef = useRef(false)
  const restoredProviderRef = useRef<CustomProvider | null>(null)
  const initializedScopeRef = useRef<string | null>(null)
  const depositHandleRef = useRef<string | null>(depositProduct?.handle ?? null)
  depositHandleRef.current = depositProduct?.handle ?? null
  const depositProductRef = useRef<DepositCheckoutProduct | undefined>(depositProduct)
  depositProductRef.current = depositProduct
  const signedInEmailRef = useRef<string | null>(null)
  const prefilledScopeRef = useRef<string | null>(null)
  const [sessionCycle, setSessionCycle] = useState(0)
  const sessionCycleRef = useRef(0)
  const cardRef = useRef<PublicPaymentCard | null>(null)
  cardRef.current = card
  const [depositBrief, setDepositBrief] = useState<SelfServeDepositBriefInput>(
    EMPTY_SELF_SERVE_BRIEF
  )
  const [depositBriefOpen, setDepositBriefOpen] = useState(false)
  const [depositBriefErrors, setDepositBriefErrors] =
    useState<SelfServeDepositBriefErrors>({})
  const depositAttemptKeyRef = useRef<string | null>(null)
  const depositLastSnapshotRef = useRef<SelfServeAttemptSnapshot | null>(null)
  const [shipping, setShipping] = useState<CardPaymentAddressFormState>({
    ...EMPTY_CARD_PAYMENT_ADDRESS,
  })
  const [sameAddress, setSameAddress] = useState(true)
  const [billing, setBilling] = useState<CardPaymentAddressFormState>({
    ...EMPTY_CARD_PAYMENT_ADDRESS,
  })
  const formDraftRef = useRef<CheckoutDraft>({
    email: '',
    shipping: { ...EMPTY_CARD_PAYMENT_ADDRESS },
    sameAddress: true,
    provider: 'paypal_ppcp',
  })
  formDraftRef.current = {
    email,
    shipping,
    sameAddress,
    ...(!sameAddress ? { billing } : {}),
    provider,
    ...(depositProduct ? { depositBrief } : {}),
  }
  const [termsAccepted, setTermsAccepted] = useState(true)
  const [methodFallbackNotice, setMethodFallbackNotice] = useState<
    string | null
  >(null)
  const [serverOceanBlocked, setServerOceanBlocked] = useState(false)
  const [applePaySupported, setApplePaySupported] = useState(false)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})

  const [submitting, setSubmitting] = useState(false)
  const [oceanProcessing, setOceanProcessing] = useState(false)
  const [verifyingEmbedded, setVerifyingEmbedded] = useState(false)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [cardEpoch, setCardEpoch] = useState(0)
  const [activeEmbeddedIntent, setActiveEmbeddedIntent] =
    useState<ActiveEmbeddedIntent | null>(null)
  const [pendingVerification, setPendingVerification] =
    useState<PendingEmbeddedVerification | null>(null)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [rateLimited,setRateLimited] = useState(false)
  const [inlineError,setInlineError] = useState(false)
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
  const verifySeqRef = useRef(0)
  const inFlightRef = useRef(false)
  const oceanProcessingRef = useRef(false)
  const verifyingEmbeddedRef = useRef(false)
  const activeEmbeddedRef = useRef<ActiveEmbeddedIntent | null>(null)
  const checkoutSnapshotRef = useRef('')
  const contactSnapshotRef = useRef('')
  const activeTokenRef = useRef(activeToken)
  const cardFrameScopeRef = useRef(
    token ? `token:${token}` : `deposit:${depositProduct?.id ?? 'direct'}`
  )
  const trackedCardNoRef = useRef<string | null>(null)
  const conflictedShippingIdsRef = useRef<string[]>([])
  const unallocatedCaptureRef = useRef<CapturedReviewLock | null>(null)
  const selectedIdsRef = useRef<string[]>([])
  const effectiveBillingCountryRef = useRef('US')
  const handoffRef = useRef<{ token: string; payment: CardPaymentHandoff } | null>(null)
  const inMemoryAttemptsRef = useRef<Map<string, MemoryPaymentAttempt>>(
    new Map()
  )

  const effectiveBillingCountry =
    (sameAddress ? shipping.country_code : billing.country_code).trim() || 'US'

  useEffect(() => {
    effectiveBillingCountryRef.current = effectiveBillingCountry
  }, [effectiveBillingCountry])

  useEffect(() => {
    conflictedShippingIdsRef.current = conflictedShippingIds
  }, [conflictedShippingIds])

  useEffect(() => {
    unallocatedCaptureRef.current = unallocatedCapture
  }, [unallocatedCapture])

  useEffect(() => {
    selectedIdsRef.current = selectedIds
  }, [selectedIds])

  const cancelDraftDebounce = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
  }, [])

  // P2-3: Deduplicate terminal/blocked draft clearing per card token + deposit handle
  // so loadCard() + reactive effect never send duplicate `clear` requests on paid cards.
  const clearScopedCardDraft = useCallback((explicitToken?: string) => {
    cancelDraftDebounce()
    resetDraftDirtyState()
    const currentToken = explicitToken ?? activeTokenRef.current
    const depositHandle = depositHandleRef.current
    const dedupeKey = `${currentToken || ''}|${depositHandle || ''}`
    if (dedupeKey === '|' || clearedTerminalScopeRef.current === dedupeKey) {
      return
    }
    clearedTerminalScopeRef.current = dedupeKey
    if (currentToken) {
      clearCheckoutDraft({ kind: 'card', target: currentToken })
    }
    if (depositHandle) {
      clearCheckoutDraft({ kind: 'deposit', target: depositHandle })
    }
  }, [cancelDraftDebounce, resetDraftDirtyState])

  const applyRestoredCardDraft = useCallback(
    (draft: CheckoutDraft, cardData?: PublicPaymentCard | null): boolean => {
      if (cardData?.requires_matching_email) {
        const draftEmail = draft.email.trim()
        if (!draftEmail || !matchesMaskedEmail(draftEmail, cardData.masked_customer_email)) {
          // Restricted card: isolate the entire draft so mismatched shipping, billing,
          // provider, or notes are never partially restored (P1-3).
          return false
        }
      }
      if (draft.email.trim()) {
        draftRestoredRef.current = true
        setEmail(draft.email)
      }
      const restoredShipping = normalizeCardAddressDraft(draft.shipping)
      const restoredBilling =
        !draft.sameAddress && draft.billing
          ? normalizeCardAddressDraft(draft.billing)
          : { ...EMPTY_CARD_PAYMENT_ADDRESS }
      setShipping(restoredShipping)
      setSameAddress(draft.sameAddress)
      setBilling(restoredBilling)
      effectiveBillingCountryRef.current =
        (draft.sameAddress ? restoredShipping.country_code : restoredBilling.country_code).trim() ||
        'US'
      if (draft.depositBrief && !activeTokenRef.current) {
        setDepositBrief(draft.depositBrief)
        if (
          draft.depositBrief.metal_preference.trim() ||
          draft.depositBrief.size_note.trim() ||
          draft.depositBrief.preferred_contact.trim() ||
          draft.depositBrief.notes.trim()
        ) {
          setDepositBriefOpen(true)
        }
      }
      if (isCustomProviderValue(draft.provider)) {
        restoredProviderRef.current = draft.provider
        setProvider(draft.provider)
      }
      return true
    },
    []
  )

  const effectiveStatus = useMemo(() => {
    if (!card) return null
    if (card.effective_status === 'open' && isCardExpired(card.expires_at, nowMs)) {
      return 'expired' as const
    }
    return card.effective_status
  }, [card, nowMs])

  const isCardDraftBlocked = Boolean(
    !card ||
      loading ||
      Boolean(loadError) ||
      isTerminalCardState(card) ||
      effectiveStatus !== 'open' ||
      Boolean(unallocatedCapture) ||
      Boolean(pendingVerification?.manual_review) ||
      conflictedShippingIds.length > 0
  )
  cardDraftBlockedRef.current = isCardDraftBlocked

  useEffect(() => {
    if (!card) return
    const shouldClear =
      isTerminalCardState(card) ||
      effectiveStatus !== 'open' ||
      Boolean(unallocatedCapture) ||
      Boolean(pendingVerification?.manual_review) ||
      conflictedShippingIds.length > 0
    if (!shouldClear) {
      clearedTerminalScopeRef.current = null
      return
    }
    clearScopedCardDraft(activeTokenRef.current || undefined)
  }, [
    card,
    effectiveStatus,
    unallocatedCapture,
    pendingVerification?.manual_review,
    conflictedShippingIds.length,
    clearScopedCardDraft,
  ])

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
    (loaded: PublicPaymentCard, preserveIds?: string[], preferredProvider?: CustomProvider | null) => {
      const validIds = loaded.items.map(paymentTargetId)
      const validSet = new Set(validIds)
      if (preserveIds && preserveIds.length > 0) {
        const preserved = preserveIds.filter((id) => validSet.has(id))
        setSelectedIds(preserved.length > 0 ? preserved : validIds)
      } else {
        setSelectedIds(validIds)
      }
      setServerOceanBlocked(false)
      resetValidationRef.current()
      const policyOceanBlocked = !isPaymentCardOceanAllowed({
        amountCents: loaded.total_amount_cents,
        currencyCode: loaded.currency_code,
        oceanExempt: loaded.ocean_exempt,
        policy: loaded.payment_policy,
      })
      const initialChannels = resolvePaymentCardChannels({
        policy: loaded.payment_policy,
        currencyCode: loaded.currency_code,
        billingCountry: effectiveBillingCountryRef.current,
        oceanBlocked: policyOceanBlocked,
        applePaySupported: detectApplePaySupport(),
      })
      const initialFallback = resolveFallbackCardProvider(initialChannels)
      setProvider((prev) => {
        const candidate = preferredProvider ?? restoredProviderRef.current ?? prev
        if (
          (loaded.ocean_over_limit && !loaded.ocean_exempt && isOceanProvider(candidate)) ||
          !initialChannels.some((c) => c.id === candidate && !c.blocked)
        ) {
          return initialFallback ?? 'paypal_ppcp'
        }
        return candidate
      })
    },
    []
  )

  const loadCard = useCallback(async (initial = false, explicitToken?: string) => {
    const currentToken = explicitToken ?? activeTokenRef.current
    if (!currentToken) return
    const payer = submitSeqRef.current
    const startSessionCycle = sessionCycleRef.current
    const seq = ++loadSeqRef.current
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
    setPendingVerification(null)
    activeEmbeddedRef.current = null
    setActiveEmbeddedIntent(null)
    setConflicts([])
    resetValidationRef.current()
    if (existingLock) {
      setUnallocatedCapture(existingLock)
    }

    try {
      const handoff = readCardPaymentHandoff(currentToken) ??
        (handoffRef.current?.token === currentToken ? handoffRef.current.payment : null)
      let retryAt: number | undefined
      const returnOutcome = handoff
        ? await confirmStatelessPaymentReturn({return_ref:handoff.ref}).catch(error => {
            if (error instanceof StoreApiError && error.status === 429)
              retryAt = Date.now()+(error.retryAfterSeconds ?? 60)*1000
            return null
          })
        : null
      const data = await fetchPaymentCard(currentToken)
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
      const terminal = isTerminalCardState(data)
      const isBlockingPendingAttempt = (
        attempt?: { manual_review?: boolean; status_classification?: string } | null
      ) =>
        Boolean(
          attempt &&
            (attempt.manual_review === true ||
              attempt.status_classification === 'in_flight_or_authorized')
        )
      const hardBlockedByPending = isBlockingPendingAttempt(data.pending_attempt)
      const hardBlockedByReturn = Boolean(
        handoff &&
          returnOutcome &&
          returnOutcome.status !== 'settled' &&
          returnOutcome.safe_to_retry !== true &&
          isBlockingPendingAttempt(returnOutcome)
      )
      const confirmedUnpaid =
        !terminal &&
        data.status === 'open' &&
        data.effective_status === 'open' &&
        !hardBlockedByPending &&
        !hardBlockedByReturn
      // Restore unpaid draft once without destroying it, and clear immediately on terminal/expired/blocked states.
      const cardAlreadyExpired =
        data.effective_status === 'open' && isCardExpired(data.expires_at, Date.now())
      let restoredProvider: CustomProvider | null = null
      if (
        terminal ||
        cardAlreadyExpired ||
        existingLock ||
        data.effective_status !== 'open' ||
        persistedShippingConflict.length ||
        data.pending_attempt?.manual_review
      ) {
        clearScopedCardDraft(currentToken)
      } else if (
        !formDraftHydratedRef.current &&
        !userInteractedRef.current &&
        payer === submitSeqRef.current &&
        sessionCycleRef.current === startSessionCycle &&
        data.status === 'open' &&
        data.effective_status === 'open'
      ) {
        const draft = (await restoreCheckoutDraft?.('card', currentToken)) ?? null
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeTokenRef.current !== currentToken
        ) {
          return
        }
        formDraftHydratedRef.current = true
        if (
          draft &&
          !userInteractedRef.current &&
          payer === submitSeqRef.current &&
          sessionCycleRef.current === startSessionCycle
        ) {
          const applied = applyRestoredCardDraft(draft, data)
          if (applied && isCustomProviderValue(draft.provider)) {
            restoredProvider = draft.provider
          }
        }
      }
      setCard(data)
      if (handoff && (confirmedUnpaid || returnOutcome?.status === 'settled')) {
        clearPaymentContext({ intent_id: handoff.intentId, ref: handoff.ref })
        clearCardPaymentHandoff(currentToken, handoff.intentId)
        clearCardPaymentAttempt(`card:${data.card_no}`, inMemoryAttemptsRef.current, { returnRef: handoff.attemptRef })
        if (handoffRef.current?.payment.intentId === handoff.intentId) handoffRef.current = null
      }
      if (!terminal && (hardBlockedByPending || hardBlockedByReturn)) {
        const attempt = hardBlockedByPending ? data.pending_attempt : returnOutcome
        const id = handoff && returnOutcome?.intent_id === handoff.intentId && returnOutcome.status === 'pending'
          && returnOutcome.probe_id && attempt?.intent_id === returnOutcome.probe_id
          ? handoff.intentId : attempt?.intent_id ?? handoff?.intentId ?? ''
        setPendingVerification({ ...attempt, retryAt,cardToken:currentToken,cardNo:data.card_no,intentId:id,
          returnRef:handoff?.intentId === id ? handoff.ref : '',
          localAttemptRef:handoff?.intentId === id ? handoff.attemptRef : '',
          manual_review:attempt?.manual_review || !id })
      }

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
          hydrateSelection(data, priorSelectedIds, restoredProvider)
        } else {
          clearShippingConflictLock(currentToken)
          setConflictedShippingIds([])
          conflictedShippingIdsRef.current = []
          hydrateSelection(data, undefined, restoredProvider)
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
        clearScopedCardDraft(currentToken)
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
  }, [applyRestoredCardDraft, clearScopedCardDraft, hydrateSelection])

  useEffect(() => {
    const scopeKey = token ? `token:${token}` : `deposit:${depositProduct?.id ?? ''}`
    if (initializedScopeRef.current === scopeKey) return
    initializedScopeRef.current = scopeKey
    submitSeqRef.current += 1
    verifySeqRef.current += 1
    inFlightRef.current = false
    oceanProcessingRef.current = false
    verifyingEmbeddedRef.current = false
    activeEmbeddedRef.current = null
    emailEditedRef.current = false
    draftRestoredRef.current = false
    userInteractedRef.current = false
    resetDraftDirtyState()
    cancelDraftDebounce()
    clearedTerminalScopeRef.current = null
    formDraftHydratedRef.current = false
    restoredProviderRef.current = null
    prefilledScopeRef.current = null
    depositAttemptKeyRef.current = null
    depositLastSnapshotRef.current = null
    setIssuedToken(null)
    setSubmitting(false)
    setOceanProcessing(false)
    setVerifyingEmbedded(false)
    setInlineCard(null)
    setActiveEmbeddedIntent(null)
    setPendingVerification(null)
    setConflicts([])
    setSubmitError(null)
    setDepositBrief(EMPTY_SELF_SERVE_BRIEF)
    setDepositBriefOpen(false)
    setDepositBriefErrors({})
    setEmail('')
    setShipping({ ...EMPTY_CARD_PAYMENT_ADDRESS })
    setSameAddress(true)
    setBilling({ ...EMPTY_CARD_PAYMENT_ADDRESS })
    setTermsAccepted(true)
    resetValidationRef.current()
    setMethodFallbackNotice(null)
    setServerOceanBlocked(false)

    if (!token && depositProduct) {
      activeTokenRef.current = ''
      cardFrameScopeRef.current = `deposit:${depositProduct.id}`
      setConflictedShippingIds([])
      conflictedShippingIdsRef.current = []
      setUnallocatedCapture(null)
      unallocatedCaptureRef.current = null
      const preview = buildDepositPreviewCard(depositProduct)
      setCard(preview)
      setLoading(false)
      setLoadError(null)
      hydrateSelection(preview)
      return
    }

    const nextToken = token ?? ''
    activeTokenRef.current = nextToken
    cardFrameScopeRef.current = `token:${nextToken}`
    setCard(null)
    const persistedShippingIds = nextToken
      ? readShippingConflictLock(nextToken)?.conflictedShippingIds ?? []
      : []
    setConflictedShippingIds(persistedShippingIds)
    conflictedShippingIdsRef.current = persistedShippingIds
    const persistedLock = nextToken ? readCapturedReviewLock(nextToken) : null
    setUnallocatedCapture(persistedLock)
    unallocatedCaptureRef.current = persistedLock
    if (nextToken) {
      void loadCard(true, nextToken)
    }
  }, [applyRestoredCardDraft, cancelDraftDebounce, loadCard, resetDraftDirtyState, token, depositProduct?.id, depositProduct?.handle, hydrateSelection])

  // Dedicated async deposit policy + encrypted HttpOnly Cookie restore keyed by primitive handle/id.
  const depositId = depositProduct?.id ?? null
  const depositHandle = depositProduct?.handle ?? null
  const hasInitialDepositPolicy = Boolean(depositProduct?.paymentPolicy)
  useEffect(() => {
    if (token || !depositId || !depositHandle) return
    let cancelled = false
    const startSessionCycle = sessionCycleRef.current
    if (!formDraftHydratedRef.current) {
      void restoreCheckoutDraft?.('deposit', depositHandle)
        .then((cookieDraft) => {
          if (
            cancelled ||
            !mountedRef.current ||
            activeTokenRef.current ||
            userInteractedRef.current ||
            formDraftHydratedRef.current ||
            sessionCycleRef.current !== startSessionCycle ||
            cardDraftBlockedRef.current
          ) {
            return
          }
          formDraftHydratedRef.current = true
          if (cookieDraft) {
            applyRestoredCardDraft(cookieDraft, cardRef.current)
          }
        })
        .catch(() => {
          // Non-blocking fallback.
        })
    }
    if (!hasInitialDepositPolicy) {
      void fetchStorePaymentPolicy()
        .then((raw) => deriveDepositCardPolicy(raw))
        .then((fetchedPolicy) => {
          const currentProduct = depositProductRef.current
          if (
            cancelled ||
            !mountedRef.current ||
            activeTokenRef.current ||
            !fetchedPolicy ||
            !currentProduct
          ) {
            return
          }
          const updated = buildDepositPreviewCard(currentProduct, fetchedPolicy)
          setCard(updated)
          hydrateSelection(updated)
        })
        .catch(() => {
          // Non-blocking fallback; user can reload if policy could not be fetched.
        })
    }
    return () => {
      cancelled = true
    }
  }, [applyRestoredCardDraft, depositHandle, depositId, hasInitialDepositPolicy, hydrateSelection, token])

  // Debounced encrypted HttpOnly Cookie persistence ONLY on real user edits (P1-6, P2-1).
  useEffect(() => {
    if (isCardDraftBlocked || !hasUnconfirmedDraftEdits()) return
    const currentToken = activeTokenRef.current
    const currentDepositHandle = depositHandleRef.current
    const saveKind = currentToken ? ('card' as const) : currentDepositHandle ? ('deposit' as const) : null
    const saveTarget = currentToken || currentDepositHandle || ''
    if (!saveKind || !saveTarget) return
    const saveSessionCycle = sessionCycleRef.current
    cancelDraftDebounce()
    debounceTimerRef.current = setTimeout(() => {
      debounceTimerRef.current = null
      if (
        !mountedRef.current ||
        cardDraftBlockedRef.current ||
        !hasUnconfirmedDraftEdits() ||
        sessionCycleRef.current !== saveSessionCycle ||
        (saveKind === 'card' ? activeTokenRef.current !== saveTarget : Boolean(activeTokenRef.current) || depositHandleRef.current !== saveTarget)
      ) {
        return
      }
      const saveVersion = draftEditVersionRef.current
      void saveCheckoutDraft?.(
        saveKind,
        saveTarget,
        formDraftRef.current,
        () =>
          mountedRef.current &&
          !cardDraftBlockedRef.current &&
          sessionCycleRef.current === saveSessionCycle &&
          (saveKind === 'card'
            ? activeTokenRef.current === saveTarget
            : !activeTokenRef.current && depositHandleRef.current === saveTarget)
      ).then((ok) => {
        if (ok && mountedRef.current && sessionCycleRef.current === saveSessionCycle) {
          confirmDraftVersion(saveVersion)
        }
      })
    }, 220)
    return () => cancelDraftDebounce()
  }, [
    cancelDraftDebounce,
    confirmDraftVersion,
    hasUnconfirmedDraftEdits,
    isCardDraftBlocked,
    email,
    shipping,
    sameAddress,
    billing,
    provider,
    depositBrief,
  ])

  // Keepalive flush on pagehide / visibilitychange(hidden) ONLY when unconfirmed edits exist (P1-4, P1-6, P2-1).
  // Deduplicate by `draftEditVersionRef` so back-to-back visibilitychange(hidden) + pagehide emit strictly 1 request.
  useEffect(() => {
    const flushNow = () => {
      if (cardDraftBlockedRef.current || !hasUnconfirmedDraftEdits()) return
      const currentVersion = draftEditVersionRef.current
      if (currentVersion <= draftLeaveFlushedVersionRef.current) return
      const currentToken = activeTokenRef.current
      const currentDepositHandle = depositHandleRef.current
      const saveKind = currentToken ? ('card' as const) : currentDepositHandle ? ('deposit' as const) : null
      const saveTarget = currentToken || currentDepositHandle || ''
      if (!saveKind || !saveTarget) return
      draftLeaveFlushedVersionRef.current = currentVersion
      const saveSessionCycle = sessionCycleRef.current
      cancelDraftDebounce()
      saveCheckoutDraftKeepalive?.(
        saveKind,
        saveTarget,
        formDraftRef.current,
        () =>
          mountedRef.current &&
          !cardDraftBlockedRef.current &&
          sessionCycleRef.current === saveSessionCycle &&
          (saveKind === 'card'
            ? activeTokenRef.current === saveTarget
            : !activeTokenRef.current && depositHandleRef.current === saveTarget)
      )
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushNow()
      } else if (document.visibilityState === 'visible') {
        draftLeaveFlushedVersionRef.current = 0
      }
    }
    window.addEventListener('pagehide', flushNow)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', flushNow)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [cancelDraftDebounce, hasUnconfirmedDraftEdits])

  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      const currentToken = activeTokenRef.current
      const currentDepositHandle = depositHandleRef.current
      const shouldReloadCard = Boolean(
        currentToken &&
          !pendingVerification &&
          (readCardPaymentHandoff(currentToken) ||
            handoffRef.current?.token === currentToken ||
            inFlightRef.current ||
            activeEmbeddedRef.current)
      )
      if (shouldReloadCard && currentToken) {
        submitSeqRef.current += 1
        verifySeqRef.current += 1
        inFlightRef.current = false
        oceanProcessingRef.current = false
        verifyingEmbeddedRef.current = false
        activeEmbeddedRef.current = null
        setSubmitting(false)
        setOceanProcessing(false)
        setVerifyingEmbedded(false)
        setActiveEmbeddedIntent(null)
        setPendingVerification(null)
        void loadCard(false, currentToken)
        return
      }
      if (cardDraftBlockedRef.current || pendingVerification) return
      const saveKind = currentToken ? ('card' as const) : currentDepositHandle ? ('deposit' as const) : null
      const saveTarget = currentToken || currentDepositHandle || ''
      if (!saveKind || !saveTarget) return
      const currentSessionCycle = sessionCycleRef.current
      if (hasUnconfirmedDraftEdits()) {
        cancelDraftDebounce()
        saveCheckoutDraftKeepalive?.(
          saveKind,
          saveTarget,
          formDraftRef.current,
          () =>
            mountedRef.current &&
            !cardDraftBlockedRef.current &&
            sessionCycleRef.current === currentSessionCycle
        )
      } else if (!userInteractedRef.current && !emailRef.current.trim()) {
        // Always pass current cardData so requires_matching_email mask check runs on pageshow too (P1-3).
        void restoreCheckoutDraft?.(saveKind, saveTarget).then((restored) => {
          const latestCard = cardRef.current
          if (
            !restored ||
            !mountedRef.current ||
            cardDraftBlockedRef.current ||
            userInteractedRef.current ||
            sessionCycleRef.current !== currentSessionCycle ||
            (saveKind === 'card' && activeTokenRef.current !== saveTarget)
          ) {
            return
          }
          formDraftHydratedRef.current = true
          applyRestoredCardDraft(restored, latestCard)
        })
      }
    }
    window.addEventListener('pageshow', onPageShow)
    return () => window.removeEventListener('pageshow', onPageShow)
  }, [applyRestoredCardDraft, cancelDraftDebounce, hasUnconfirmedDraftEdits, loadCard, pendingVerification])

  useEffect(() => {
    if (!submitError) return
    if (
      !document.querySelector(
        '[data-testid="card-open-checkout"] [aria-invalid="true"]:not(:disabled)'
      )
    ) {
      revealCheckoutControl(document.getElementById('card-error-message'))
    }
  }, [submitError])

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  // Lightweight read-only check of the browser's own login session via fetchAccountSession()
  // to auto-prefill the billing email input for signed-in shoppers.
  // Backend /store/payment-cards/* stays 100% token-authenticated with zero customer cookies/JWT.
  const prefillScope =
    !loading &&
    !loadError &&
    Boolean(card) &&
    effectiveStatus === 'open' &&
    !unallocatedCapture &&
    !pendingVerification
      ? `${activeToken || `deposit:${depositProduct?.id ?? ''}`}:${sessionCycle}`
      : null

  useEffect(() => {
    if (!prefillScope || !card) return
    if (prefilledScopeRef.current === prefillScope) return
    prefilledScopeRef.current = prefillScope
    let cancelled = false
    const currentScope = prefillScope
    const requiresMatch = Boolean(card.requires_matching_email)
    const maskedOwnerEmail = card.masked_customer_email

    void fetchAccountSession()
      .then((session) => {
        if (
          cancelled ||
          !mountedRef.current ||
          prefilledScopeRef.current !== currentScope
        ) {
          return
        }
        if (!session.authenticated || !session.customer?.email) {
          signedInEmailRef.current = null
          return
        }
        const accountEmail = session.customer.email.trim()
        if (!accountEmail) {
          signedInEmailRef.current = null
          return
        }
        signedInEmailRef.current = accountEmail
        if (
          emailEditedRef.current ||
          draftRestoredRef.current ||
          emailRef.current.trim()
        ) {
          return
        }
        if (requiresMatch && !matchesMaskedEmail(accountEmail, maskedOwnerEmail)) {
          return
        }
        setEmail((prev) =>
          prev.trim() || emailEditedRef.current || draftRestoredRef.current
            ? prev
            : accountEmail
        )
      })
      .catch(() => {
        // Session lookup failure must never block or disrupt card checkout.
      })

    return () => {
      cancelled = true
    }
  }, [prefillScope, card])

  const countdown = useMemo(
    () => (card?.expires_at ? formatCountdown(card.expires_at, nowMs) : null),
    [card?.expires_at, nowMs]
  )

  const cardComposition = useMemo(() => {
    const items = card?.items ?? []
    const shippingItems = items.filter(isShippingFeeBillItem)
    const flowMilestoneItems = items.filter(isFlowMilestoneItem)
    const hasShipping = shippingItems.length > 0
    const hasFlowMilestone = flowMilestoneItems.length > 0
    const hasCustom = items.length > shippingItems.length
    const allShippingUpgrades =
      hasShipping && shippingItems.every((item) => isShippingUpgrade(item))
    const isSingleCustomDeposit =
      items.length === 1 &&
      !hasShipping &&
      !hasFlowMilestone &&
      (items[0]?.item_kind === 'new_draft_deposit' ||
        (items[0]?.item_kind as string | undefined) === 'draft_deposit')
    return {
      hasShipping,
      hasFlowMilestone,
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
        billingCountry: effectiveBillingCountry,
        oceanBlocked: effectiveOceanBlocked,
        applePaySupported,
      }),
    [
      card?.payment_policy,
      card?.currency_code,
      effectiveBillingCountry,
      effectiveOceanBlocked,
      applePaySupported,
    ]
  )

  const hasSelectableProvider = useMemo(
    () => availableChannels.some((channel) => !channel.blocked),
    [availableChannels]
  )

  const selectedProviderIsAvailable = useMemo(
    () =>
      availableChannels.some(
        (channel) => channel.id === provider && !channel.blocked
      ),
    [availableChannels, provider]
  )

  const contactValidation = useMemo(
    () =>
      validateCardPaymentContact(
        {
          email,
          same_address: sameAddress,
          shipping_address: shipping,
          billing_address: billing,
        },
        provider
      ),
    [email, sameAddress, shipping, billing, provider]
  )

  const depositEmail = email.trim().toLowerCase()
  const depositEmailHelp = 'Use the same email you entered for your deposit. To change it, start again from the product page.'
  // Only the mask is public. The server checks the complete address before creating an intent.
  const depositEmailMismatch = card?.requires_matching_email &&
    depositEmail[0] + '***' + depositEmail.slice(depositEmail.lastIndexOf('@')) !== card.masked_customer_email
  const nextEmailError = contactValidation.emailError || (depositEmailMismatch ? depositEmailHelp : null)
  const nextShippingErrors = contactValidation.shippingErrors
  const nextBillingErrors = contactValidation.billingErrors
  const fieldError = nextEmailError || contactValidation.firstError
  const nextItemsError =
    selectedIds.length === 0 || computedSelection.totalCents <= 0
      ? cardComposition.isShippingOnly
        ? 'Select at least one shipping fee bill to continue.'
        : 'Select at least one item to continue.'
      : null
  const nextTermsError = !termsAccepted
    ? 'Please accept the terms and refund policy to continue.'
    : null

  const rawErrorMap = useMemo<Record<string, string | null>>(
    () => ({
      'card-email': nextEmailError,
      ...buildAddressErrorMap('card', 'shipping', nextShippingErrors),
      ...(sameAddress ? {} : buildAddressErrorMap('card', 'billing', nextBillingErrors)),
      'card-items': nextItemsError,
      'card-terms': nextTermsError,
    }),
    [
      nextEmailError,
      nextShippingErrors,
      nextBillingErrors,
      sameAddress,
      nextItemsError,
      nextTermsError,
    ]
  )

  const orderedFieldIds = useMemo(
    () => [
      'card-email',
      ...buildOrderedAddressIds('card', 'shipping'),
      ...(sameAddress ? [] : buildOrderedAddressIds('card', 'billing')),
      'card-items',
      'card-terms',
    ],
    [sameAddress]
  )

  const validation = useCheckoutValidation(rawErrorMap, orderedFieldIds)
  resetValidationRef.current = validation.reset

  const visibleEmailError = validation.visibleErrors['card-email'] ?? null
  const visibleShippingErrors = useMemo(
    () => pickAddressVisibleErrors('card', 'shipping', validation.visibleErrors),
    [validation.visibleErrors]
  )
  const visibleBillingErrors = useMemo(
    () =>
      sameAddress
        ? {}
        : pickAddressVisibleErrors('card', 'billing', validation.visibleErrors),
    [sameAddress, validation.visibleErrors]
  )
  const visibleItemsError = validation.visibleErrors['card-items'] ?? null
  const visibleTermsError = validation.visibleErrors['card-terms'] ?? null

  const formReady =
    !fieldError &&
    Boolean(contactValidation.normalized) &&
    termsAccepted &&
    selectedIds.length > 0 &&
    computedSelection.totalCents > 0

  const embeddedCapabilities = useMemo(
    () =>
      resolveCardEmbeddedCapabilities({
        policy: card?.payment_policy,
        oceanBlocked: effectiveOceanBlocked,
        applePaySupported,
      }),
    [card?.payment_policy, effectiveOceanBlocked, applePaySupported]
  )

  const cardChannelAvailable = useMemo(
    () =>
      availableChannels.some(
        (channel) => channel.id === 'ocean_card' && !channel.blocked
      ),
    [availableChannels]
  )

  const applePayChannelAvailable = useMemo(
    () =>
      availableChannels.some(
        (channel) => channel.id === 'ocean_applepay' && !channel.blocked
      ),
    [availableChannels]
  )

  const embeddedCardCapable =
    embeddedCapabilities.cardEnabled && cardChannelAvailable
  const embeddedApplePayCapable =
    embeddedCapabilities.applePayEnabled && applePayChannelAvailable
  const embeddedSandbox = embeddedCapabilities.sandbox
  const embeddedCardSelected = provider === 'ocean_card' && embeddedCardCapable

  const contactSnapshot = useMemo(
    () =>
      JSON.stringify({
        provider,
        email: email.trim().toLowerCase(),
        sameAddress,
        shipping,
        billing: sameAddress ? null : billing,
        termsAccepted,
      }),
    [provider, email, sameAddress, shipping, billing, termsAccepted]
  )
  contactSnapshotRef.current = contactSnapshot

  const checkoutSnapshot = useMemo(
    () =>
      JSON.stringify({
        provider,
        selectedIds: [...selectedIds].sort(),
        totalCents: computedSelection.totalCents,
        email: email.trim().toLowerCase(),
        sameAddress,
        shipping,
        billing: sameAddress ? null : billing,
        termsAccepted,
      }),
    [
      provider,
      selectedIds,
      computedSelection.totalCents,
      email,
      sameAddress,
      shipping,
      billing,
      termsAccepted,
    ]
  )
  checkoutSnapshotRef.current = checkoutSnapshot

  const activeApplePaySession =
    activeEmbeddedIntent &&
    activeEmbeddedIntent.method === 'ApplePay' &&
    activeEmbeddedIntent.provider === 'ocean_applepay' &&
    provider === 'ocean_applepay' &&
    activeEmbeddedIntent.formSnapshot === checkoutSnapshot &&
    formReady &&
    !pendingVerification
      ? activeEmbeddedIntent
      : null

  useEffect(() => {
    if (activeApplePaySession) {
      revealCheckoutControl(document.getElementById('card-ocean-panel'))
    }
  }, [activeApplePaySession])

  useEffect(() => {
    if (pendingVerification) {
      revealCheckoutControl(
        document.getElementById('card-pending-verification')
      )
    }
  }, [pendingVerification])

  const discardUnsubmittedEmbeddedIntent = useCallback(() => {
    const active = activeEmbeddedRef.current
    if (!active || active.submittedToSdk) return
    clearCardPaymentHandoff(active.cardToken, active.intentId)
    clearPaymentContext({ intent_id: active.intentId, ref: active.returnRef })
    if (handoffRef.current?.payment.intentId === active.intentId) {
      handoffRef.current = null
    }
    activeEmbeddedRef.current = null
    setActiveEmbeddedIntent(null)
  }, [])

  const saveEmbeddedHandoff = useCallback((
    target: Pick<ActiveEmbeddedIntent, 'cardToken' | 'returnRef' | 'intentId' | 'localAttemptRef'>,
    verificationOnly: boolean
  ) => {
    const payment: CardPaymentHandoff = {
      ref: target.returnRef,
      intentId: target.intentId,
      attemptRef: target.localAttemptRef,
      ...(verificationOnly && { verificationOnly: true }),
    }
    handoffRef.current = { token: target.cardToken, payment }
    saveCardPaymentHandoff(target.cardToken, payment)
  }, [])

  const verifyActiveEmbeddedIntent = useCallback(async (
    previous?: PendingEmbeddedVerification, cancel = false, sdkEvent = 'completion'
  ) => {
    const active = activeEmbeddedRef.current
    const target: PendingEmbeddedVerification | null = previous ?? (active && {
      cardToken:active.cardToken, cardNo:active.cardNo, intentId:active.intentId,
      returnRef:active.returnRef, localAttemptRef:active.localAttemptRef, method:active.provider,
      sdkEvent,
    })
    if (!target || verifyingEmbeddedRef.current || (cancel && target.can_request_cancel !== true)) return
    if (target.retryAt && Date.now() < target.retryAt) return
    const seq = ++verifySeqRef.current
    const current = () => mountedRef.current && verifySeqRef.current === seq &&
      activeTokenRef.current === target.cardToken
    verifyingEmbeddedRef.current = true
    inFlightRef.current = true
    activeEmbeddedRef.current = null
    setActiveEmbeddedIntent(null)
    if (target.returnRef) saveEmbeddedHandoff(target,true)
    setVerifyingEmbedded(true)
    setSubmitError(null)
    const lock = (details: CardRecovery, message?: string, retryAt?:number) => {
      setPendingVerification({ ...target, ...details, message, retryAt, retryStep:(target.retryStep ?? 0)+1 })
    }
    try {
      let result = await checkCardPayment(target.cardToken,target.intentId,
        cancel ? {cancelled:true} : !previous && active
          ? {sdk_event:sdkEvent,elapsed_ms:Math.max(0,Date.now()-active.startedAt)} : {})
      if (!current()) return
      if (result.intent_id && result.intent_id !== target.intentId) throw new Error('Payment changed.')
      // If a read-only check confirms the intent is unapproved or signed_no_order with zero authorization,
      // retire it immediately instead of trapping the shopper in a yellow pending banner.
      if (!cancel && result.status === 'pending' && result.can_request_cancel === true &&
          !result.manual_review &&
          (result.status_classification === 'unapproved' || result.status_classification === 'signed_no_order')) {
        const retiredResult = await checkCardPayment(target.cardToken, target.intentId, { cancelled: true })
        if (!current()) return
        if (!retiredResult.intent_id || retiredResult.intent_id === target.intentId) {
          result = retiredResult
        }
      }
      if (result.status === 'unallocated_needs_refund') {
        const review = {message:'Please contact us so we can help with this payment.', reference:target.cardNo,
          intent_id:target.intentId, created_at:new Date().toISOString()}
        saveCapturedReviewLock(target.cardToken,review)
        unallocatedCaptureRef.current = review
        setUnallocatedCapture(review)
        setPendingVerification(null)
        return
      }
      const settled = result.status === 'settled' && result.receipt
      if (!settled && !(result.status === 'cancelled' && result.safe_to_retry === true && result.intent_id === target.intentId)) {
        lock(result)
        return
      }
      if (settled) {
        setCard(prev => prev && {...prev, status:'paid',effective_status:'paid',receipt:settled,
          settled_total_cents:settled.amount_cents,pending_attempt:undefined})
      } else {
        const latest = await fetchPaymentCard(target.cardToken)
        if (!current()) return
        setCard(latest)
        if (isTerminalCardState(latest)) { setPendingVerification(null); return }
        if (latest.effective_status !== 'open') { lock({can_request_cancel:false}); return }
        if (latest.pending_attempt) {
          const next = latest.pending_attempt
          setPendingVerification({...next,cardToken:target.cardToken,cardNo:latest.card_no,
            intentId:next.intent_id ?? '',returnRef:'',localAttemptRef:'',manual_review:next.manual_review || !next.intent_id})
          return
        }
        if (latest.card_no !== target.cardNo || latest.status !== 'open' || latest.receipt) throw new Error('Payment changed.')
        if (target.localAttemptRef && !emailRef.current && !target.sdkEvent) {
          const draft = await restoreCheckoutDraft?.('card', target.cardToken)
          if (!current()) return
          if (draft) {
            formDraftHydratedRef.current = true
            applyRestoredCardDraft(draft, latest)
          }
        }
        setCardEpoch(n => n+1)
        setInlineError(false)
        if (!cancel) setSubmitError('Your payment was declined or cancelled. Please check your details or choose another payment method.')
      }
      if (target.localAttemptRef) clearCardPaymentAttempt(`card:${target.cardNo}`,inMemoryAttemptsRef.current,{returnRef:target.localAttemptRef})
      clearCardPaymentHandoff(target.cardToken,target.intentId)
      if (handoffRef.current?.payment.intentId === target.intentId) handoffRef.current = null
      if (target.returnRef) clearPaymentContext({intent_id:target.intentId,ref:target.returnRef})
      setPendingVerification(null)
    } catch (err) {
      if (!current()) return
      const delay = err instanceof StoreApiError && err.status === 429 ? err.retryAfterSeconds ?? 60 : 10
      lock({can_request_cancel:false,retry_after_seconds:delay},
        'We could not verify your payment. Please do not submit a second payment. Check again in a moment.',
        err instanceof StoreApiError && err.status === 429 ? Date.now()+delay*1000 : undefined)
    } finally {
      if (current()) {
        verifyingEmbeddedRef.current = false
        setVerifyingEmbedded(false)
        if (!oceanProcessingRef.current) inFlightRef.current = false
      }
    }
  },[applyRestoredCardDraft, saveEmbeddedHandoff])

  useEffect(() => {
    const until = pendingVerification?.retryAt ?? 0
    setRateLimited(until > Date.now())
    if (until <= Date.now()) return
    const timer = window.setTimeout(() => setRateLimited(false),until-Date.now())
    return () => window.clearTimeout(timer)
  },[pendingVerification?.retryAt])

  useEffect(() => {
    const pending = pendingVerification
    if (!pending?.intentId || pending.manual_review || verifyingEmbedded || loading) return
    const step = pending.retryStep ?? 0
    const delay = Math.max(((pending.retryAt ?? 0)-Date.now())/1000,pending.retry_after_seconds || 5, Math.min(60, 5 * 2 ** Math.min(4,step)))
    const check = () => {
      if (document.visibilityState === 'visible') void verifyActiveEmbeddedIntent(pending)
    }
    const timer = step < 5 ? window.setTimeout(check,delay*1000) : undefined
    document.addEventListener('visibilitychange',check)
    window.addEventListener('pageshow',check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange',check)
      window.removeEventListener('pageshow',check)
    }
  },[pendingVerification,verifyingEmbedded,loading,verifyActiveEmbeddedIntent])

  const resetStaleSessionForm = useCallback(() => {
    // A new account or pure-HTTP logout (X-D4U-Draft-Gen-Changed) must never inherit an old payer's form.
    sessionCycleRef.current += 1
    cancelDraftDebounce()
    resetDraftDirtyState()
    submitSeqRef.current += 1
    setSubmitting(false)
    if (activeEmbeddedRef.current?.submittedToSdk) {
      void verifyActiveEmbeddedIntent(undefined,false,'session_change')
    } else {
      discardUnsubmittedEmbeddedIntent()
    }
    if (!verifyingEmbeddedRef.current) inFlightRef.current = false
    emailEditedRef.current = false
    draftRestoredRef.current = false
    userInteractedRef.current = false
    formDraftHydratedRef.current = false
    restoredProviderRef.current = null
    signedInEmailRef.current = null
    prefilledScopeRef.current = null
    setSessionCycle((n) => n + 1)
    setDepositBrief(EMPTY_SELF_SERVE_BRIEF)
    setDepositBriefOpen(false)
    setEmail('')
    setShipping({ ...EMPTY_CARD_PAYMENT_ADDRESS })
    setSameAddress(true)
    setBilling({ ...EMPTY_CARD_PAYMENT_ADDRESS })
    resetValidationRef.current()
    setCardEpoch((n) => n + 1)
    setMethodFallbackNotice(null)
  }, [cancelDraftDebounce, discardUnsubmittedEmbeddedIntent, resetDraftDirtyState, verifyActiveEmbeddedIntent])

  useEffect(() => {
    const unsubSession = subscribePaymentSessionChanges(resetStaleSessionForm)
    const unsubGen = subscribeDraftGenChanged?.(resetStaleSessionForm)
    return () => {
      unsubSession()
      unsubGen?.()
    }
  }, [resetStaleSessionForm])

  const canSubmitApplePay = useCallback((attemptRef: string) => {
    const active = activeEmbeddedRef.current
    return mountedRef.current && !inFlightRef.current &&
      active?.method === 'ApplePay' && !active.submittedToSdk &&
      active.intentId === attemptRef && active.cardToken === activeTokenRef.current &&
      active.formSnapshot === checkoutSnapshotRef.current
  }, [])

  const handleOceanProcessing = useCallback((processing: boolean) => {
    oceanProcessingRef.current = processing
    setOceanProcessing(processing)
    if (processing) {
      inFlightRef.current = true
      if (activeEmbeddedRef.current && !activeEmbeddedRef.current.submittedToSdk) {
        activeEmbeddedRef.current = {
          ...activeEmbeddedRef.current,
          submittedToSdk: true,
        }
        saveEmbeddedHandoff(activeEmbeddedRef.current, true)
        setActiveEmbeddedIntent(activeEmbeddedRef.current)
      }
    } else if (!verifyingEmbeddedRef.current) {
      inFlightRef.current = false
    }
  }, [saveEmbeddedHandoff])

  const handleGatewayRedirect = useCallback(() => {
    // Only the allowlisted 3DS navigation enters the existing exit/recovery flow.
    const active = activeEmbeddedRef.current
    if (active?.submittedToSdk && !cardDraftBlockedRef.current) {
      const redirectSessionCycle = sessionCycleRef.current
      cancelDraftDebounce()
      saveCheckoutDraftKeepalive?.(
        'card',
        active.cardToken,
        formDraftRef.current,
        () =>
          mountedRef.current &&
          activeTokenRef.current === active.cardToken &&
          sessionCycleRef.current === redirectSessionCycle &&
          !cardDraftBlockedRef.current
      )
      saveEmbeddedHandoff(active, false)
    }
  }, [cancelDraftDebounce, saveEmbeddedHandoff])

  const handleOceanPaymentComplete = useCallback(() => {
    void verifyActiveEmbeddedIntent()
  }, [verifyActiveEmbeddedIntent])

  const handleOceanDeclinedOrError = useCallback(
    (_message: string, options?: { clearAttempt?: boolean }) => {
      const active = activeEmbeddedRef.current
      if (!active) return
      if (
        active.method === 'ApplePay' &&
        !active.submittedToSdk &&
        !options?.clearAttempt
      ) {
        discardUnsubmittedEmbeddedIntent()
        setSubmitError(
          'Apple Pay sheet was closed. Choose a payment method to try again.'
        )
        return
      }
      const validation = /card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty/i.test(_message)
      void verifyActiveEmbeddedIntent(undefined,false,options?.clearAttempt ? 'decline' :
        active.method === 'ApplePay' ? 'wallet_closed' : options?.clearAttempt ? 'decline' : validation ? 'validation' : 'error')
    },
    [discardUnsubmittedEmbeddedIntent, verifyActiveEmbeddedIntent]
  )

  const oceanAdvisory = useMemo(() => {
    if (!card || effectiveOceanBlocked) return null
    if (!card.ocean_over_limit || card.ocean_exempt) return null
    return 'This payment card was prepared above the typical single-transaction limit for Credit Card and Apple Pay. PayPal is recommended; if you deselect an optional item, card eligibility is verified live at checkout.'
  }, [card, effectiveOceanBlocked])

  const handleSelectProvider = useCallback(
    (next: CustomProvider, meta?: { isFallback?: boolean }) => {
      if (!meta?.isFallback) {
        userInteractedRef.current = true
        markDraftEdited()
        restoredProviderRef.current = next
      }
      discardUnsubmittedEmbeddedIntent()
      setProvider(next)
      setSubmitError(null)
      if (!meta?.isFallback) {
        setMethodFallbackNotice(null)
      }
    },
    [discardUnsubmittedEmbeddedIntent, markDraftEdited]
  )

  const handleMethodFallback = useCallback((info: PaymentMethodFallbackInfo) => {
    if (info.reason !== 'billing_country') return
    const fromLabel = formatCardProviderName(info.from)
    setMethodFallbackNotice(
      info.to
        ? `${fromLabel} is only available for US billing addresses in USD. We switched your payment method to ${formatCardProviderName(info.to)}.`
        : `${fromLabel} is only available for US billing addresses in USD.`
    )
  }, [])

  const editAddress = (
    kind: 'shipping' | 'billing',
    key: keyof CardPaymentAddressFormState,
    value: string
  ) => {
    userInteractedRef.current = true
    markDraftEdited()
    const update = kind === 'shipping' ? setShipping : setBilling
    const currentAddr = kind === 'shipping' ? shipping : billing
    const nextAddr: CardPaymentAddressFormState = {
      ...currentAddr,
      [key]: value,
      ...(key === 'country_code' ? { province: '' } : {}),
    }
    const nextCheck = validateCardPaymentContact(
      {
        email,
        same_address: sameAddress,
        shipping_address: kind === 'shipping' ? nextAddr : shipping,
        billing_address: kind === 'billing' ? nextAddr : billing,
      },
      provider
    )
    const nextErrs =
      kind === 'shipping'
        ? nextCheck.shippingErrors
        : nextCheck.billingErrors
    update(nextAddr)
    validation.markChanged(
      addressFieldDomId('card', kind, key),
      Boolean(nextErrs[key])
    )
    if (key === 'country_code') {
      validation.clearFields([addressFieldDomId('card', kind, 'province')])
      const nextBillingCountry =
        (sameAddress && kind === 'shipping') ||
        (!sameAddress && kind === 'billing')
          ? value.trim().toUpperCase()
          : effectiveBillingCountry.toUpperCase()
      if (nextBillingCountry === 'US') {
        setMethodFallbackNotice(null)
      }
    }
    discardUnsubmittedEmbeddedIntent()
    setSubmitError(null)
  }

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
    if (
      !item.allow_customer_deselect ||
      submitting ||
      oceanProcessing ||
      verifyingEmbedded ||
      unallocatedCapture ||
      Boolean(pendingVerification)
    ) {
      return
    }
    const targetId = paymentTargetId(item)
    discardUnsubmittedEmbeddedIntent()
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
    if (submitting || oceanProcessing || verifyingEmbedded) return
    if (!activeTokenRef.current) return
    await loadCard(false, activeTokenRef.current)
  }

  const handleDepositBriefFieldChange = (
    field: SelfServeDepositBriefField,
    value: string
  ) => {
    userInteractedRef.current = true
    markDraftEdited()
    setDepositBrief((prev) => ({ ...prev, [field]: value }))
    setDepositBriefErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
    setSubmitError(null)
  }

  const handleSubmitPayment = async () => {
    if (
      !card ||
      inFlightRef.current ||
      activeEmbeddedRef.current?.submittedToSdk ||
      submitting ||
      oceanProcessingRef.current ||
      verifyingEmbeddedRef.current ||
      unallocatedCapture ||
      pendingVerification
    ) {
      return
    }
    if (isShippingConflictBlockingCurrentSelection) return
    if (activeApplePaySession) {
      revealCheckoutControl(document.getElementById('card-ocean-panel'))
      return
    }
    let currentCard = card
    let currentToken = activeTokenRef.current
    const currentProvider = provider
    let currentSelectedIds = [...selectedIds]
    let submitSnapshot = checkoutSnapshotRef.current
    const submitContactSnapshot = contactSnapshotRef.current
    let expectedTotalCents = computedSelection.totalCents
    let optedInOceanMode: CardOceanMode | undefined =
      currentProvider === 'ocean_card' && embeddedCardCapable
        ? 'embedded'
        : currentProvider === 'ocean_applepay' && embeddedApplePayCapable
          ? 'embedded'
          : undefined

    setSubmitError(null)

    const check = validation.validateOnSubmit()
    if (!check.ok || fieldError || !contactValidation.normalized || !termsAccepted) {
      return
    }

    const briefValidation =
      !currentToken && depositProduct
        ? validateSelfServeDepositBrief(depositBrief)
        : null
    if (briefValidation && !briefValidation.valid) {
      setDepositBriefErrors(briefValidation.errors)
      const firstBriefField = (
        ['metal_preference', 'size_note', 'preferred_contact', 'notes'] as const
      ).find((key) => Boolean(briefValidation.errors[key]))
      const briefFieldIdMap: Record<SelfServeDepositBriefField, string> = {
        metal_preference: 'deposit-brief-metal',
        size_note: 'deposit-brief-size',
        preferred_contact: 'deposit-brief-contact',
        notes: 'deposit-brief-notes',
      }
      if (firstBriefField) {
        revealCheckoutControl(
          document.getElementById(briefFieldIdMap[firstBriefField])
        )
      }
      return
    }
    if (briefValidation) {
      setDepositBriefErrors({})
    }

    if (currentToken) {
      const staleHandoff = readCardPaymentHandoff(currentToken)
      if (staleHandoff) {
        clearCardPaymentHandoff(currentToken, staleHandoff.intentId)
        if (handoffRef.current?.token === currentToken) handoffRef.current = null
      }
    }

    if (currentSelectedIds.length === 0) {
      return
    }
    if (!hasSelectableProvider) {
      setSubmitError(
        'No online payment methods are currently available for this selection. Please adjust your selection or contact your jewelry advisor.'
      )
      return
    }
    if (!selectedProviderIsAvailable) {
      setSubmitError(
        'This payment method is currently unavailable. Please choose another payment option.'
      )
      return
    }
    if (isOceanProvider(currentProvider) && effectiveOceanBlocked) {
      setSubmitError(
        'Card, Apple Pay, and installment options are unavailable for this total. Please select PayPal or adjust your selection.'
      )
      return
    }
    if (
      currentProvider === 'ocean_card' &&
      optedInOceanMode === 'embedded' &&
      !inlineCard
    ) {
      revealCheckoutControl(document.getElementById('card-ocean-panel'))
      return
    }

    const normalizedContact: CardPaymentContactV1 = contactValidation.normalized
    const shippingAddressPayload: CardPaymentAddress =
      normalizedContact.shipping_address
    const submitDraftSnapshot: CheckoutDraft = {
      email,
      shipping,
      sameAddress,
      ...(!sameAddress ? { billing } : {}),
      provider: currentProvider,
      ...(depositProduct ? { depositBrief } : {}),
    }
    cancelDraftDebounce()

    inFlightRef.current = true
    const seq = ++submitSeqRef.current
    const submitSessionCycle = sessionCycleRef.current
    setSubmitting(true)
    setConflicts([])

    let attemptScope = ''
    let returnRef = ''

    try {
      // Lazy self-serve deposit issuance: create the deposit card only after
      // the customer enters valid contact/delivery details and clicks Pay.
      if (!currentToken && depositProduct) {
        const sanitizedBrief = briefValidation?.sanitized ?? {}
        const signedInEmail = signedInEmailRef.current
        const preferMemberEndpoint =
          Boolean(signedInEmail) &&
          signedInEmail!.trim().toLowerCase() ===
            normalizedContact.email.trim().toLowerCase()

        const issueDepositCard = async (asMember: boolean) => {
          const guestEmail = asMember ? undefined : normalizedContact.email
          const currentSnapshot: SelfServeAttemptSnapshot = {
            productId: depositProduct.id,
            guestEmail,
            sanitizedBrief,
          }
          const mustRotateKey =
            !depositAttemptKeyRef.current ||
            (depositLastSnapshotRef.current !== null &&
              !areSelfServeAttemptSnapshotsEqual(
                depositLastSnapshotRef.current,
                currentSnapshot
              ))
          if (mustRotateKey) {
            depositAttemptKeyRef.current = generateSelfServeIdempotencyKey()
          }
          const depositKey = depositAttemptKeyRef.current!
          depositLastSnapshotRef.current = currentSnapshot
          return createSelfServeDepositCheckout({
            productId: depositProduct.id,
            idempotencyKey: depositKey,
            guestEmail,
            brief: sanitizedBrief,
          })
        }

        let rawDepositResponse
        try {
          rawDepositResponse = await issueDepositCard(preferMemberEndpoint)
        } catch (depositErr) {
          if (!mountedRef.current || submitSeqRef.current !== seq) return
          const classified = classifySelfServeDepositError(depositErr)
          if (preferMemberEndpoint && classified.kind === 'unauthenticated') {
            signedInEmailRef.current = null
            depositAttemptKeyRef.current = null
            depositLastSnapshotRef.current = null
            try {
              rawDepositResponse = await issueDepositCard(false)
            } catch (guestErr) {
              if (!mountedRef.current || submitSeqRef.current !== seq) return
              const guestClassified = classifySelfServeDepositError(guestErr)
              if (!guestClassified.preserveIdempotencyKey) {
                depositAttemptKeyRef.current = null
                depositLastSnapshotRef.current = null
              }
              setSubmitError(guestClassified.message)
              return
            }
          } else {
            if (!classified.preserveIdempotencyKey) {
              depositAttemptKeyRef.current = null
              depositLastSnapshotRef.current = null
            }
            setSubmitError(classified.message)
            return
          }
        }

        if (!mountedRef.current || submitSeqRef.current !== seq) return

        const verifiedDeposit =
          validateSelfServeDepositResponse(rawDepositResponse)
        if (!verifiedDeposit.ok) {
          setSubmitError(
            'We received an unexpected checkout response. No payment was charged — please try again.'
          )
          return
        }

        const issuedCardToken = verifiedDeposit.data.card_token
        // Persist the full encrypted form draft into the newly issued card_token scope
        // BEFORE fetchPaymentCard / replaceState / gateway redirect so reload/return on
        // /pay/[issuedCardToken] recovers 100% of fields.
        await saveCheckoutDraft(
          'card',
          issuedCardToken,
          submitDraftSnapshot,
          () =>
            mountedRef.current &&
            submitSeqRef.current === seq &&
            sessionCycleRef.current === submitSessionCycle
        )
        if (!mountedRef.current || submitSeqRef.current !== seq || sessionCycleRef.current !== submitSessionCycle) {
          return
        }
        let loadedCard: PublicPaymentCard
        try {
          loadedCard = await fetchPaymentCard(issuedCardToken)
        } catch (loadErr) {
          if (!mountedRef.current || submitSeqRef.current !== seq) return
          if (loadErr instanceof StoreApiError && loadErr.status === 404) {
            clearScopedCardDraft(issuedCardToken)
          }
          setSubmitError(describeStoreError(loadErr))
          return
        }

        if (!mountedRef.current || submitSeqRef.current !== seq || sessionCycleRef.current !== submitSessionCycle) {
          return
        }

        const loadedSelectedIds = loadedCard.items.map(paymentTargetId)
        activeTokenRef.current = issuedCardToken
        setIssuedToken(issuedCardToken)
        setCard(loadedCard)
        setSelectedIds(loadedSelectedIds)
        try {
          window.history.replaceState(
            window.history.state,
            '',
            verifiedDeposit.payPath
          )
        } catch {
          // Ignore restricted history APIs in embedded WebViews.
        }
        // Once migrated onto /pay/[issuedCardToken], retire the public deposit handle index
        // so revisiting /pay/deposit/[handle] in the same tab never shows previous payer PII (P0-1).
        clearCheckoutDraft({ kind: 'deposit', target: depositProduct.handle })

        if (
          isTerminalCardState(loadedCard) ||
          loadedCard.effective_status !== 'open' ||
          isCardExpired(loadedCard.expires_at, Date.now())
        ) {
          clearScopedCardDraft(issuedCardToken)
          return
        }

        if (
          loadedCard.total_amount_cents !== depositProduct.depositCents ||
          loadedCard.currency_code.toLowerCase() !==
            depositProduct.currencyCode.toLowerCase()
        ) {
          setSubmitError(
            'The deposit amount was updated. Please review the new total and click Pay again to continue.'
          )
          return
        }

        const loadedOceanBlocked = !isPaymentCardOceanAllowed({
          amountCents: loadedCard.total_amount_cents,
          currencyCode: loadedCard.currency_code,
          oceanExempt: loadedCard.ocean_exempt,
          policy: loadedCard.payment_policy,
        })
        if (isOceanProvider(currentProvider) && loadedOceanBlocked) {
          setServerOceanBlocked(true)
          setProvider('paypal_ppcp')
          setSubmitError(
            'Card, Apple Pay, and installment options are unavailable for this total. Please select PayPal to continue.'
          )
          return
        }

        const loadedEmbedded = resolveCardEmbeddedCapabilities({
          policy: loadedCard.payment_policy,
          oceanBlocked: loadedOceanBlocked,
          applePaySupported,
        })
        optedInOceanMode =
          currentProvider === 'ocean_card' &&
          loadedEmbedded.cardEnabled &&
          Boolean(inlineCard)
            ? 'embedded'
            : currentProvider === 'ocean_applepay' &&
                loadedEmbedded.applePayEnabled
              ? 'embedded'
              : undefined

        const loadedItemsTotalCents = loadedCard.items.reduce(
          (sum, item) => sum + (item.amount_cents ?? item.suggested_amount_cents),
          0
        )
        currentCard = loadedCard
        currentToken = issuedCardToken
        currentSelectedIds = loadedSelectedIds
        expectedTotalCents = loadedItemsTotalCents || loadedCard.total_amount_cents
        submitSnapshot = JSON.stringify({
          provider: currentProvider,
          selectedIds: [...loadedSelectedIds].sort(),
          totalCents: expectedTotalCents,
          email: email.trim().toLowerCase(),
          sameAddress,
          shipping,
          billing: sameAddress ? null : billing,
          termsAccepted,
        })
      }

      if (!currentToken) {
        setSubmitError(
          'Unable to prepare your deposit checkout right now. Please try again.'
        )
        return
      }

      trackAddPaymentInfo?.({
        kind: 'custom',
        amountCents: expectedTotalCents,
        currency: currentCard.currency_code,
      })
      const sortedSelected = [...currentSelectedIds].sort()
      const fingerprint = buildCardPaymentAttemptFingerprint({
        cardNo: currentCard.card_no,
        cardToken: currentToken,
        provider: currentProvider,
        oceanMode: optedInOceanMode,
        selectedOrderIds: sortedSelected,
        contact: normalizedContact,
      })

      attemptScope = `card:${currentCard.card_no}`
      let idempotencyKey: string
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

      const intentPayload: CreateCardPaymentIntentPayload &
        Pick<
          CardPaymentIntentRequest,
          'contact_version' | 'email' | 'same_address' | 'shipping_address'
        > = {
        contact_version: 1,
        email: normalizedContact.email,
        same_address: normalizedContact.same_address,
        shipping_address: shippingAddressPayload,
        ...(normalizedContact.same_address
          ? {}
          : { billing_address: normalizedContact.billing_address }),
        payment_provider: currentProvider as CardPaymentChannel,
        ...(optedInOceanMode === 'embedded' && currentProvider === 'ocean_card'
          ? { ocean_card_mode: 'embedded' as const }
          : {}),
        ...(optedInOceanMode === 'embedded' &&
        currentProvider === 'ocean_applepay'
          ? { ocean_applepay_mode: 'embedded' as const, defer_wallet:true as const }
          : {}),
        ...(termsAccepted ? { terms_accepted: true as const } : {}),
        payment_mode: isOceanInstallmentProvider(currentProvider)
          ? 'installment'
          : 'partial',
        currency_code: currentCard.currency_code,
        selected_order_ids: sortedSelected,
        idempotency_key: idempotencyKey,
        return_path: returnPath,
      }
      const startedAt = Date.now()
      setInlineError(false)
      const intent = await createCardPaymentIntent(currentToken, intentPayload)

      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }

      // A replay may return a consumed or withheld session. Apply the same
      // authoritative check and fresh-card gate as the recovery panel.
      if (intent.status === 'expired' || intent.status === 'cancelled' || intent.status === 'failed' ||
          (intent.status === 'pending_gateway' && !intent.session && !intent.ocean_session)) {
        await verifyActiveEmbeddedIntent({
          cardToken:currentToken,cardNo:currentCard.card_no,intentId:intent.id,
          returnRef:intent.return_ref?.trim() || '',localAttemptRef:returnRef,method:currentProvider,
        })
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
        const openProviderCheckout = async (navigate: () => void) => {
          const current = () =>
            mountedRef.current &&
            submitSeqRef.current === seq &&
            activeTokenRef.current === currentToken &&
            sessionCycleRef.current === submitSessionCycle &&
            !cardDraftBlockedRef.current
          cancelDraftDebounce()
          const saveVersion = draftEditVersionRef.current
          const saved = await saveCheckoutDraft('card', currentToken, submitDraftSnapshot, current)
          if (saved && current()) confirmDraftVersion(saveVersion)
          if (!current()) return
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
        const session = intent.session ?? intent.ocean_session
        if (session?.kind === 'ocean_redirect') {
          const approvalUrl = session.approval_url
          if (!isAllowedOceanRedirectUrl(approvalUrl)) {
            throw new Error(
              'Blocked unverified Oceanpayment redirect URL from payment session.'
            )
          }
          await openProviderCheckout(() => window.location.assign(approvalUrl))
          return
        }
        if (isOceanProvider(intent.payment_provider)) {
          if (session?.mode === 'embedded' && session.fields) {
            const { fields, sandbox } = session
            const isWallet = currentProvider === 'ocean_applepay'
            const method = isWallet ? 'ApplePay' : 'Credit Card'
            if (contactSnapshotRef.current !== submitContactSnapshot) {
              setSubmitError(
                'Your payment details changed. Please review your details and try again.'
              )
              return
            }

            // Compare the actual SDK payload as well as the enclosing intent. Both
            // methods must match the environment in which this checkout was prepared.
            if (
              optedInOceanMode !== 'embedded' ||
              !intent.id || !intent.return_ref?.trim() || !intent.intent_no ||
              intent.payment_provider !== currentProvider ||
              session.method !== method || fields.methods !== method ||
              intent.amount_cents !== expectedTotalCents ||
              intent.currency_code.toLowerCase() !== currentCard.currency_code.toLowerCase() ||
              fields.order_amount !== formatCentsToMajorString(expectedTotalCents) ||
              fields.order_currency !== currentCard.currency_code.toUpperCase() ||
              fields.order_number !== intent.intent_no
            ) {
              setSubmitError(
                'Unable to verify the secure payment session. Please refresh and try again.'
              )
              return
            }
            if (sandbox !== embeddedSandbox) {
              // The pinned SDK keeps its origin in a page global. Only a full reload
              // can reliably switch environments without stale frames or responses.
              setSubmitError(
                'The secure payment configuration changed. Please reload this page and review your details.'
              )
              return
            }

            const active: ActiveEmbeddedIntent = {
              cardToken: currentToken,
              cardNo: currentCard.card_no,
              intentId: intent.id,
              intentNo: intent.intent_no,
              returnRef: effectiveRef,
              localAttemptRef: returnRef,
              provider: isWallet ? 'ocean_applepay' : 'ocean_card',
              method,
              sandbox,
              amountCents: intent.amount_cents,
              currencyCode: intent.currency_code,
              formSnapshot: submitSnapshot,
              fields,
              deferred:session.deferred,
              startedAt,
              submittedToSdk: !isWallet,
            }
            const stillValidEmbedded = () =>
              mountedRef.current &&
              submitSeqRef.current === seq &&
              activeTokenRef.current === currentToken &&
              sessionCycleRef.current === submitSessionCycle &&
              !cardDraftBlockedRef.current
            cancelDraftDebounce()
            const saveVersion = draftEditVersionRef.current
            const saved = await saveCheckoutDraft('card', currentToken, submitDraftSnapshot, stillValidEmbedded)
            if (saved && stillValidEmbedded()) confirmDraftVersion(saveVersion)
            if (!stillValidEmbedded()) return
            saveEmbeddedHandoff(active, active.submittedToSdk)
            activeEmbeddedRef.current = active
            setActiveEmbeddedIntent(active)
            if (!isWallet && !inlineCard?.submit(fields, sandbox)) {
              setInlineError(true)
              // The control refused the dispatch before calling the SDK.
              activeEmbeddedRef.current = { ...active, submittedToSdk: false }
              discardUnsubmittedEmbeddedIntent()
              setSubmitError(
                'The secure card form changed. Please reload this page and review your details.'
              )
            }
            return
          }

          if (session?.mode === 'hosted' && session.fields) {
            const actionUrl =
              session.action_url ||
              (typeof session.sandbox === 'boolean'
                ? resolveOceanCheckoutUrl(session.sandbox)
                : '')
            if (actionUrl) {
              const { fields } = session
              await openProviderCheckout(() =>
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
            await openProviderCheckout(() => window.location.assign(approvalUrl))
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
        if (err.code === 'DEPOSIT_EMAIL_MISMATCH') {
          setSubmitError(depositEmailHelp)
          return
        }
        if (err.code === 'PAYMENT_PENDING') { await loadCard(false, currentToken); return }
        if (err.code === 'OCEAN_LIMIT_EXCEEDED') {
          setServerOceanBlocked(true)
          setProvider('paypal_ppcp')
        }
        if (err.code === 'SHIPPING_BILL_NOT_PAYABLE') {
          const selectedShippingIds = currentCard.items
            .filter(
              (item) =>
                isShippingFeeBillItem(item) &&
                currentSelectedIds.includes(paymentTargetId(item))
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
        if (attemptScope && returnRef && shouldClearCardAttemptOnConflict(err)) {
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
        if (!oceanProcessingRef.current && !verifyingEmbeddedRef.current) {
          inFlightRef.current = false
        }
      }
    }
  }

  const isSelfServePaidView =
    !loading &&
    !loadError &&
    Boolean(card) &&
    !unallocatedCapture &&
    (effectiveStatus === 'paid' || Boolean(card?.receipt)) &&
    isSelfServeDepositReceipt(
      card?.receipt,
      (card?.deselected_order_ids ?? []).length
    )

  return (
    <PageContainer
      maskSensitiveContent
      width={isSelfServePaidView ? 'narrow' : 'default'}
      className={isSelfServePaidView ? undefined : checkoutUI.page}
    >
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
              href="/account/products"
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
          const paidSubtitle = [
            /^(?:CC_)?[0-9a-f-]{32,}$/i.test(card.card_no) ? null : `Card ${card.card_no}`,
            paidAt ? `Paid ${formatDateTime(paidAt)}` : null,
          ].filter(Boolean).join(' · ')
          const maskedEmail =
            paidReceipt?.masked_customer_email || card.masked_customer_email || null
          const paymentMethodLabel = paidReceipt?.payment_method
            ? formatPaymentMethodLabel(paidReceipt.payment_method)
            : null

          if (
            paidReceipt &&
            isSelfServeDepositReceipt(
              paidReceipt,
              (card.deselected_order_ids ?? []).length
            )
          ) {
            return (
              <SelfServeOrderConfirmedCard
                receipt={paidReceipt}
                variant="reopen"
                testId="card-paid-receipt"
                totalTestId="card-receipt-settled-total"
                fallbackAmountCents={paidAmountCents}
                fallbackCurrencyCode={paidCurrency}
                fallbackPaidAt={paidAt}
                fallbackMaskedEmail={maskedEmail}
              />
            )
          }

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
                  if (isFlowMilestoneItem(item)) {
                    const matchedItem = itemById.get(item.progress_link_item_id)
                    return {
                      item_type: 'flow_order_milestone' as const,
                      progress_link_item_id: item.progress_link_item_id,
                      staging_id: item.staging_id,
                      flow_product_no: item.flow_product_no,
                      focus_stage: item.focus_stage,
                      milestone_label: item.milestone_label,
                      order_no: item.flow_product_no,
                      title: matchedItem
                        ? resolvePaymentCardItemTitle(matchedItem)
                        : item.milestone_label
                          ? `${item.flow_product_no} · ${item.milestone_label}`
                          : item.flow_product_no,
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
                    {paidSubtitle ? (
                      <p className="mt-1 text-xs text-[#595959] tabular-nums">
                        {paidSubtitle}
                      </p>
                    ) : null}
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
                            className="p-4 flex items-start justify-between gap-4 bg-[#F7F6F3]"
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
                        ) : isFlowMilestoneItem(item) ? (
                          (() => {
                            const matchedFlow = itemById.get(item.progress_link_item_id)
                            const receiptThumb =
                              matchedFlow && isFlowMilestoneItem(matchedFlow)
                                ? toSafeImageUrl(matchedFlow.thumbnail_url)
                                : null
                            return (
                              <div
                                key={`${item.progress_link_item_id}-${idx}`}
                                className="p-4 flex items-center justify-between gap-4"
                                data-testid={`receipt-flow-item-${item.progress_link_item_id}`}
                              >
                                <div className="flex items-center gap-3 min-w-0">
                                  {receiptThumb ? (
                                    <img
                                      loading="lazy"
                                      decoding="async"
                                      src={receiptThumb}
                                      alt=""
                                      width={48}
                                      height={48}
                                      referrerPolicy="no-referrer"
                                      className="size-12 shrink-0 rounded-lg border border-[#E5E2DC] object-cover"
                                    />
                                  ) : null}
                                  <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                      <p className="text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                                        {item.title || item.flow_product_no}
                                      </p>
                                      {item.milestone_label ? (
                                        <Badge variant="neutral">
                                          {item.milestone_label}
                                        </Badge>
                                      ) : null}
                                    </div>
                                    <p className="text-xs text-[#595959] tabular-nums">
                                      Order {item.flow_product_no || item.order_no} · Insured Physical Delivery
                                    </p>
                                  </div>
                                </div>
                                <p className="text-sm font-semibold text-[#15803D] shrink-0 tabular-nums">
                                  <MoneyText
                                    cents={item.amount_cents}
                                    currencyCode={paidCurrency}
                                  />
                                </p>
                              </div>
                            )
                          })()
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
                          if (isFlowMilestoneItem(matched)) {
                            return `Order ${matched.flow_product_no}`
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
                        : '/account/products'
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
              href="/account/products"
              variant="primary"
              className="w-full sm:w-auto"
            >
              Go to My Custom Orders
            </ButtonLink>
          </div>
        </Card>
      ) : (
        (() => {
          const oceanSelected = isOceanProvider(provider)
          const formBusy =
            submitting ||
            Boolean(activeEmbeddedIntent?.submittedToSdk) ||
            oceanProcessing ||
            verifyingEmbedded ||
            Boolean(pendingVerification)
          const canSubmitPayment =
            !formBusy &&
            !isShippingConflictBlockingCurrentSelection &&
            hasSelectableProvider &&
            selectedProviderIsAvailable &&
            (!embeddedCardSelected || !formReady || Boolean(inlineCard))
          const primaryPayLabel = verifyingEmbedded
            ? 'Verifying Payment…'
            : oceanProcessing
              ? 'Processing Secure Payment…'
              : submitting
                ? 'Connecting to Secure Gateway…'
                : isShippingConflictBlockingCurrentSelection
                  ? allConflictedShippingMandatory
                    ? 'Replacement Card Required'
                    : 'Update Selection to Continue'
                  : embeddedCardSelected && formReady && !inlineCard
                    ? 'Loading card form…'
                    : `Pay ${formatMoney(
                        computedSelection.totalCents,
                        card.currency_code
                      )} Securely`
          const summarySubcopy =
            selectedIds.length === 0
              ? 'Select at least one item above to continue.'
              : computedSelection.selectedCustomCount === 0 &&
                  computedSelection.selectedShippingCount > 0
                ? 'Covers shipping & delivery arrangements only.'
                : computedSelection.selectedCustomCount > 0 &&
                    computedSelection.selectedShippingCount > 0
                  ? 'Custom piece amount is 100% credited toward your custom piece · Shipping fee covers delivery arrangements only.'
                  : '100% credited toward your custom piece · Insured worldwide delivery.'
          const shippingOnlySelection =
            computedSelection.selectedCustomCount === 0 &&
            computedSelection.selectedShippingCount > 0
          const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
            event.preventDefault()
            void handleSubmitPayment()
          }
          const renderSelectedPaymentDetail = (
            methodId: PaymentCardChannel
          ) => {
            if (methodId === 'ocean_card') {
              return (
                <div id="card-ocean-panel" tabIndex={-1}>
                  <div className={styles.brands}>
                    <InstallmentBadge provider="pp_oceanpayment_oceanpayment" />
                  </div>
                  {inlineError && <p role="alert" className="text-sm text-red-700">
                    Please check your card number, expiry date and security code.
                  </p>}
                  {embeddedCardCapable ? (
                    pendingVerification ||
                    isShippingConflictBlockingCurrentSelection ? (
                      <p>
                        Please resolve the notice above before entering your
                        card.
                      </p>
                    ) : (
                      <OceanEmbeddedPanel
                        key={cardEpoch}
                        attemptRef={`custom-card-${cardFrameScopeRef.current}-${cardEpoch}`}
                        method="Credit Card"
                        sandbox={embeddedSandbox}
                        fields={EMPTY_OCEAN_FIELDS}
                        onInlineCardChange={setInlineCard}
                        onBeforeDispatchError={() => setInlineError(true)}
                        onGatewayRedirect={handleGatewayRedirect}
                        onProcessingChange={handleOceanProcessing}
                        onDeclinedOrError={handleOceanDeclinedOrError}
                        onPaymentComplete={handleOceanPaymentComplete}
                      />
                    )
                  ) : (
                    <p>
                      Continue to our secure card payment page to enter your
                      card details.
                    </p>
                  )}
                </div>
              )
            }
            if (methodId === 'ocean_applepay') {
              if (activeApplePaySession) {
                return (
                  <div id="card-ocean-panel" tabIndex={-1}>
                    <OceanEmbeddedPanel
                      attemptRef={activeApplePaySession.intentId}
                      method="ApplePay"
                      sandbox={activeApplePaySession.sandbox}
                      fields={activeApplePaySession.fields}
                      canSubmitApplePay={canSubmitApplePay}
                      walletSignature={activeApplePaySession.deferred ? () => dispatchCardWallet(
                        activeTokenRef.current,activeApplePaySession.intentId,activeApplePaySession.returnRef
                      ) : undefined}
                      onGatewayRedirect={handleGatewayRedirect}
                      onDeclinedOrError={handleOceanDeclinedOrError}
                      onProcessingChange={handleOceanProcessing}
                      onPaymentComplete={handleOceanPaymentComplete}
                    />
                  </div>
                )
              }
              return <p>Pay with Apple Pay on a compatible Apple device.</p>
            }
            if (methodId === 'paypal_ppcp') {
              return <p>Pay via PayPal.</p>
            }
            if (methodId === 'klarna') {
              return <p>Continue with Klarna to view your payment options.</p>
            }
            return <p>Continue with Afterpay to view your payment options.</p>
          }

          return (
            <div className="space-y-8 pb-8 lg:pb-0" data-testid="card-open-checkout">
              {embeddedCardCapable &&
              !pendingVerification &&
              !isShippingConflictBlockingCurrentSelection ? (
                <CardResources sandbox={embeddedSandbox} />
              ) : null}
              <CheckoutTitle
                detail={
                  card.masked_customer_email && (
                    <>Order for {card.masked_customer_email}</>
                  )
                }
                accessory={
                  countdown && (
                    <Badge variant="neutral" className="shrink-0 py-1 px-3">
                      <span className="h-1.5 w-1.5 rounded-full bg-[#0B0B0B]" />
                      <span className="tabular-nums">{countdown}</span>
                    </Badge>
                  )
                }
              >
                {cardComposition.isShippingOnly
                  ? cardComposition.allShippingUpgrades
                    ? 'Review Your Logistics Upgrade'
                    : 'Review Your Shipping Fee'
                  : cardComposition.isMixed
                    ? 'Review Your Order & Shipping'
                    : cardComposition.isSingleCustomDeposit
                      ? 'Custom Deposit'
                      : 'Review Your Order'}
              </CheckoutTitle>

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
                    {conflictSummary.hasRecoverable &&
                    !conflictSummary.hasNonRecoverable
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

              {pendingVerification ? (
                <div
                  id="card-pending-verification"
                  tabIndex={-1}
                  className="outline-none"
                  data-testid="card-pending-verification"
                >
                  <Alert
                    variant="warning"
                    title={pendingVerification.manual_review ? 'We need to check your payment' : 'Payment Confirmation Pending'}
                    action={pendingVerification.manual_review ? (
                      <a className="underline" href={`mailto:${SITE_CONTACT_CONFIG.email.displayValue}`}>Contact us</a>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        <Button variant="primary" size="sm" loading={verifyingEmbedded} disabled={verifyingEmbedded || rateLimited}
                          onClick={() => void verifyActiveEmbeddedIntent(pendingVerification)}
                          data-testid="card-verify-payment-button">Check Payment Status</Button>
                        {pendingVerification.can_request_cancel === true && (
                          <Button variant="secondary" size="sm" disabled={verifyingEmbedded || rateLimited}
                            onClick={() => void verifyActiveEmbeddedIntent(pendingVerification,true)}
                            data-testid="card-cancel-payment-button">Cancel &amp; Choose Another Payment Method</Button>
                        )}
                      </div>
                    )}
                  >
                    {pendingVerification.method && <strong>{formatCardProviderName(pendingVerification.method)}. </strong>}
                    {pendingVerification.manual_review
                      ? 'Please do not pay again. Contact our team so we can check your payment.'
                      : pendingVerification.message || (pendingVerification.sdkEvent === 'validation'
                        ? 'Please check your card details. We need to confirm whether the payment went through before you try again.'
                        : 'Your bank or payment provider is still confirming this payment. Please do not pay again.')}
                  </Alert>
                </div>
              ) : null}

              <div className={checkoutUI.columns}>
                {/* Right Column on desktop (sticky), top on mobile — 1:1 DOM order with /payit */}
                <aside
                  data-testid="card-order-summary"
                  className="min-w-0 lg:col-start-2 lg:row-start-1 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-5"
                >
                  <div className={checkoutUI.summary}>
                    <div className="flex items-center justify-between gap-2">
                      <h2 className={checkoutUI.summaryTitle}>Order summary</h2>
                      <span className="text-xs text-[#737373] tabular-nums">
                        {card.items.length > 1
                          ? `${selectedIds.length} of ${card.items.length} selected`
                          : cardComposition.isShippingOnly
                            ? `${selectedIds.length} shipping bill${selectedIds.length === 1 ? '' : 's'}`
                            : `${selectedIds.length} piece${selectedIds.length === 1 ? '' : 's'}`}
                      </span>
                    </div>

                    <div
                      id="card-items"
                      tabIndex={-1}
                      aria-invalid={visibleItemsError ? true : undefined}
                      aria-describedby={visibleItemsError ? 'card-items-error' : undefined}
                      className={`space-y-3 min-w-0 scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0 ${
                        visibleItemsError
                          ? 'rounded-lg border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] p-2.5'
                          : ''
                      }`}
                    >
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
                          const methodDisplay =
                            formatShippingMethodTransition(item)
                          const isShippingRowConflicted =
                            isShippingConflictBlockingCurrentSelection &&
                            conflictedShippingIds.includes(targetId)

                          return (
                            <div
                              key={targetId}
                              data-testid={`card-item-${targetId}`}
                              data-item-type="shipping_fee_bill"
                              className={`rounded-lg border p-3.5 sm:p-4 transition-colors min-w-0 ${
                                itemConflict || isShippingRowConflicted
                                  ? 'border-[#B45309] bg-[#FFFBEB]'
                                  : isSelected
                                    ? 'border-[#E5E2DC] bg-white'
                                    : 'border-[#E5E2DC] bg-[#F7F6F3] opacity-75'
                              }`}
                            >
                              <div className="flex items-start gap-3">
                                {showCheckbox ? (
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    disabled={
                                      !item.allow_customer_deselect || formBusy
                                    }
                                    onChange={() => toggleItem(item)}
                                    aria-label={`Select ${shippingBadge} ${item.bill_no} for Order #${item.source_order_no}`}
                                    className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                                  />
                                ) : null}

                                <div className="flex-1 min-w-0 space-y-2.5">
                                  <div className="flex items-start justify-between gap-2.5">
                                    <div className="min-w-0 flex-1 space-y-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge
                                          variant={upgrade ? 'dark' : 'neutral'}
                                        >
                                          <Truck
                                            className="h-3 w-3"
                                            aria-hidden="true"
                                          />
                                          {shippingBadge}
                                        </Badge>
                                        <span className="text-[11px] text-[#737373]">
                                          Separate delivery charge · not a jewelry
                                          charge
                                        </span>
                                      </div>
                                      <p className="text-sm font-semibold text-[#0B0B0B] break-words [overflow-wrap:anywhere]">
                                        {resolvePaymentCardItemTitle(item)}
                                      </p>
                                    </div>
                                    <p className="text-sm sm:text-base font-bold text-[#0B0B0B] tabular-nums shrink-0">
                                      <MoneyText
                                        cents={lockedAmountCents}
                                        currencyCode={card.currency_code}
                                      />
                                    </p>
                                  </div>

                                  <div className="rounded-lg border border-[#E5E2DC] bg-[#F7F6F3] px-3 py-2 space-y-0.5 min-w-0">
                                    <p className="text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                                      {upgrade
                                        ? 'Requested Delivery Upgrade'
                                        : 'Shipping Method'}
                                    </p>
                                    <p className="text-xs font-semibold text-[#111111] break-words [overflow-wrap:anywhere]">
                                      {methodDisplay}
                                    </p>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#595959] tabular-nums min-w-0 max-w-full">
                                    <span className="min-w-0 max-w-full font-medium text-[#111111] break-words [overflow-wrap:anywhere]">
                                      Order #{item.source_order_no}
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className="text-[#D4D4D4]"
                                    >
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

                        if (isFlowMilestoneItem(item)) {
                          const flowThumbnail = toSafeImageUrl(item.thumbnail_url)
                          const milestoneBadge =
                            item.milestone_label ||
                            formatPaymentCardItemKind(item.item_kind)
                          return (
                            <div
                              key={targetId}
                              data-testid={`card-item-${targetId}`}
                              data-item-type="flow_order_milestone"
                              className={`rounded-lg border p-3.5 sm:p-4 transition-colors min-w-0 ${
                                itemConflict
                                  ? 'border-[#B45309] bg-[#FFFBEB]'
                                  : 'border-[#E5E2DC] bg-white'
                              }`}
                            >
                              <div className="flex items-start gap-3">
                                {showCheckbox ? (
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    disabled
                                    onChange={() => {}}
                                    aria-label={`Locked milestone item ${item.flow_product_no}`}
                                    className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-not-allowed opacity-70 shrink-0"
                                  />
                                ) : null}

                                {flowThumbnail ? (
                                  <img
                                    loading="lazy"
                                    decoding="async"
                                    key={flowThumbnail}
                                    src={flowThumbnail}
                                    alt=""
                                    width={64}
                                    height={64}
                                    referrerPolicy="no-referrer"
                                    onError={(event) => {
                                      event.currentTarget.hidden = true
                                    }}
                                    className="size-12 sm:size-14 shrink-0 rounded-lg border border-[#E5E2DC] object-cover"
                                  />
                                ) : null}

                                <div className="flex-1 min-w-0 space-y-1.5">
                                  <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-2.5 gap-y-1">
                                    <div className="min-w-[min(100%,7rem)] sm:min-w-0 flex-1 space-y-1">
                                      <p className="text-sm font-semibold text-[#0B0B0B] [overflow-wrap:anywhere]">
                                        {resolvePaymentCardItemTitle(item)}
                                      </p>
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <Badge variant="neutral">
                                          {milestoneBadge}
                                        </Badge>
                                        <span className="inline-flex items-center gap-1 text-[11px] text-[#595959]">
                                          <Lock
                                            className="h-3 w-3"
                                            aria-hidden="true"
                                          />
                                          Locked
                                        </span>
                                      </div>
                                      <p className="text-xs text-[#737373] tabular-nums">
                                        Order {item.flow_product_no}
                                      </p>
                                    </div>
                                    <p className="text-sm sm:text-base font-bold text-[#0B0B0B] tabular-nums shrink-0">
                                      <MoneyText
                                        cents={lockedAmountCents}
                                        currencyCode={card.currency_code}
                                      />
                                    </p>
                                  </div>

                                  {itemConflict ? (
                                    <p className="text-xs font-medium text-[#B45309]">
                                      {describeConflictReason(itemConflict.reason)}{' '}
                                      Contact your advisor for an updated payment link.
                                    </p>
                                  ) : null}
                                </div>
                              </div>
                            </div>
                          )
                        }

                        const thumbnail =
                          item.item_kind === 'new_draft_deposit'
                            ? toSafeImageUrl(item.thumbnail, {
                                allowQuery: true,
                              })
                            : null
                        return (
                          <div
                            key={targetId}
                            data-testid={`card-item-${targetId}`}
                            data-item-type="custom_order"
                            className={`rounded-lg border p-3.5 sm:p-4 transition-colors min-w-0 ${
                              itemConflict
                                ? 'border-[#B45309] bg-[#FFFBEB]'
                                : isSelected
                                  ? 'border-[#E5E2DC] bg-white'
                                  : 'border-[#E5E2DC] bg-[#F7F6F3] opacity-75'
                            }`}
                          >
                            <div className="flex items-start gap-3">
                              {showCheckbox ? (
                                <input
                                  type="checkbox"
                                  checked={isSelected}
                                  disabled={
                                    !item.allow_customer_deselect || formBusy
                                  }
                                  onChange={() => toggleItem(item)}
                                  aria-label={`Select ${item.custom_order_no}`}
                                  className="mt-1 h-4 w-4 accent-[#0B0B0B] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                                />
                              ) : null}

                              {thumbnail && (
                                <img
                                  loading="lazy"
                                  decoding="async"
                                  key={thumbnail}
                                  src={thumbnail}
                                  alt=""
                                  width={64}
                                  height={64}
                                  referrerPolicy="no-referrer"
                                  onError={(event) => {
                                    event.currentTarget.hidden = true
                                  }}
                                  className="size-12 sm:size-14 shrink-0 rounded-lg border border-[#E5E2DC] object-cover"
                                />
                              )}
                              <div className="flex-1 min-w-0 space-y-1.5">
                                <div className="flex flex-wrap sm:flex-nowrap items-start justify-between gap-x-2.5 gap-y-1">
                                  <div className="min-w-[min(100%,7rem)] sm:min-w-0 flex-1 space-y-0.5">
                                    <p className="text-sm font-semibold text-[#0B0B0B] [overflow-wrap:anywhere]">
                                      {resolvePaymentCardItemTitle(item)}
                                    </p>
                                    <p className="text-xs text-[#595959]">
                                      {formatPaymentCardItemKind(item.item_kind)}
                                    </p>
                                    {!isInternalCustomOrderNo(
                                      item.custom_order_no
                                    ) ? (
                                      <p className="text-xs text-[#737373] tabular-nums">
                                        Order {item.custom_order_no}
                                      </p>
                                    ) : null}
                                  </div>
                                  <p className="text-sm sm:text-base font-bold text-[#0B0B0B] tabular-nums shrink-0">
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
                      <CheckoutFieldErrorText
                        id="card-items-error"
                        message={visibleItemsError}
                      />
                    </div>

                    <div className="space-y-2.5 text-sm border-t border-[#E5E5E5] pt-4">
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
                      {shippingOnlySelection ? (
                        <div className="flex items-center justify-between text-[#595959]">
                          <span>Applies To</span>
                          <span className="font-medium text-[#111111]">
                            Shipping &amp; Delivery Only
                          </span>
                        </div>
                      ) : null}
                      <div className="border-t border-[#E5E5E5] pt-3 flex items-baseline justify-between gap-2">
                        <span className="font-semibold text-[#0B0B0B]">
                          Total Due Today
                        </span>
                        <span
                          className={checkoutUI.total}
                          data-testid="card-summary-total"
                        >
                          <MoneyText
                            cents={computedSelection.totalCents}
                            currencyCode={card.currency_code}
                          />
                        </span>
                      </div>
                    </div>

                    <p
                      className="text-center text-[11px] text-[#737373] leading-relaxed"
                      data-testid="card-summary-subcopy"
                    >
                      {summarySubcopy}
                    </p>
                  </div>
                </aside>

                {/* Left Column on desktop, below summary on mobile — 1:1 sequence with /payit */}
                <form
                  ref={formRef}
                  data-testid="card-checkout-form"
                  className="min-w-0 space-y-8 lg:col-start-1 lg:row-start-1"
                  noValidate
                  onSubmit={handleFormSubmit}
                >
                  {validation.showSummary ? (
                    <CheckoutValidationSummaryBanner
                      issues={validation.visibleIssues}
                      onJumpToFirst={validation.jumpToFirst}
                      testId="card-validation-summary"
                    />
                  ) : null}
                  <PaymentContactAddressForm
                    idPrefix="card"
                    email={email}
                    emailError={visibleEmailError}
                    onEmailChange={(value) => {
                      emailEditedRef.current = true
                      userInteractedRef.current = true
                      markDraftEdited()
                      discardUnsubmittedEmbeddedIntent()
                      setEmail(value)
                      const nextCheck = validateCardPaymentContact(
                        {
                          email: value,
                          same_address: sameAddress,
                          shipping_address: shipping,
                          billing_address: billing,
                        },
                        provider
                      )
                      validation.markChanged('card-email', Boolean(nextCheck.emailError))
                      setSubmitError(null)
                    }}
                    onEmailBlur={(value) =>
                      validation.markBlurred('card-email', value)
                    }
                    shipping={shipping}
                    shippingErrors={visibleShippingErrors}
                    onShippingChange={(key, value) =>
                      editAddress('shipping', key, value)
                    }
                    onShippingBlur={(key, value) =>
                      validation.markBlurred(
                        addressFieldDomId('card', 'shipping', key),
                        value
                      )
                    }
                    sameAddress={sameAddress}
                    onSameAddressChange={(checked) => {
                      userInteractedRef.current = true
                      markDraftEdited()
                      discardUnsubmittedEmbeddedIntent()
                      setSameAddress(checked)
                      if (checked) {
                        validation.clearFields(
                          buildOrderedAddressIds('card', 'billing')
                        )
                      }
                      setSubmitError(null)
                      const nextBillingCountry = (
                        checked ? shipping.country_code : billing.country_code
                      )
                        .trim()
                        .toUpperCase()
                      if (nextBillingCountry === 'US') {
                        setMethodFallbackNotice(null)
                      }
                    }}
                    billing={billing}
                    billingErrors={visibleBillingErrors}
                    onBillingChange={(key, value) =>
                      editAddress('billing', key, value)
                    }
                    onBillingBlur={(key, value) =>
                      validation.markBlurred(
                        addressFieldDomId('card', 'billing', key),
                        value
                      )
                    }
                    disabled={formBusy}
                    postalRequiredMode={oceanSelected ? 'always' : 'us_ca'}
                    emailMaxLength={254}
                    fieldMaxLengths={CARD_ADDRESS_MAX_LENGTHS}
                  />

                  {isPendingDeposit ? (
                    <details
                      data-testid="deposit-optional-brief"
                      open={depositBriefOpen}
                      onToggle={(event) => {
                        setDepositBriefOpen(event.currentTarget.open)
                      }}
                      className="rounded-xl border border-[#E5E2DC] bg-[#F7F6F3] px-4 py-3"
                    >
                      <summary className="cursor-pointer select-none text-sm font-medium text-[#111111]">
                        Add custom design notes (optional)
                      </summary>
                      <div className="mt-3 space-y-3 pt-2 border-t border-[#E5E2DC]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div className="space-y-1">
                            <label
                              htmlFor="deposit-brief-metal"
                              className="block text-xs font-medium text-[#333333]"
                            >
                              Metal preference
                            </label>
                            <input
                              id="deposit-brief-metal"
                              name="metal_preference"
                              type="text"
                              value={depositBrief.metal_preference}
                              disabled={formBusy}
                              onChange={(e) =>
                                handleDepositBriefFieldChange(
                                  'metal_preference',
                                  e.target.value
                                )
                              }
                              placeholder="e.g. 14K Yellow Gold, 925 Silver"
                              aria-invalid={Boolean(
                                depositBriefErrors.metal_preference
                              )}
                              className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
                            />
                            {depositBriefErrors.metal_preference ? (
                              <p
                                role="alert"
                                data-testid="self-serve-error-metal_preference"
                                className="m-0 text-xs font-medium text-[#B91C1C]"
                              >
                                {depositBriefErrors.metal_preference}
                              </p>
                            ) : null}
                          </div>
                          <div className="space-y-1">
                            <label
                              htmlFor="deposit-brief-size"
                              className="block text-xs font-medium text-[#333333]"
                            >
                              Size / Length
                            </label>
                            <input
                              id="deposit-brief-size"
                              name="size_note"
                              type="text"
                              value={depositBrief.size_note}
                              disabled={formBusy}
                              onChange={(e) =>
                                handleDepositBriefFieldChange(
                                  'size_note',
                                  e.target.value
                                )
                              }
                              placeholder="e.g. Ring size 9, 20 in chain"
                              aria-invalid={Boolean(depositBriefErrors.size_note)}
                              className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
                            />
                            {depositBriefErrors.size_note ? (
                              <p
                                role="alert"
                                data-testid="self-serve-error-size_note"
                                className="m-0 text-xs font-medium text-[#B91C1C]"
                              >
                                {depositBriefErrors.size_note}
                              </p>
                            ) : null}
                          </div>
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="deposit-brief-contact"
                            className="block text-xs font-medium text-[#333333]"
                          >
                            Preferred contact
                          </label>
                          <input
                            id="deposit-brief-contact"
                            name="preferred_contact"
                            type="text"
                            value={depositBrief.preferred_contact}
                            disabled={formBusy}
                            onChange={(e) =>
                              handleDepositBriefFieldChange(
                                'preferred_contact',
                                e.target.value
                              )
                            }
                            placeholder="e.g. Text message, WhatsApp, or Email"
                            aria-invalid={Boolean(
                              depositBriefErrors.preferred_contact
                            )}
                            className="w-full h-10 rounded-lg border border-[#D4D2CC] bg-white px-3 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none disabled:bg-[#F7F6F3]"
                          />
                          {depositBriefErrors.preferred_contact ? (
                            <p
                              role="alert"
                              data-testid="self-serve-error-preferred_contact"
                              className="m-0 text-xs font-medium text-[#B91C1C]"
                            >
                              {depositBriefErrors.preferred_contact}
                            </p>
                          ) : null}
                        </div>
                        <div className="space-y-1">
                          <label
                            htmlFor="deposit-brief-notes"
                            className="block text-xs font-medium text-[#333333]"
                          >
                            Design notes
                          </label>
                          <textarea
                            id="deposit-brief-notes"
                            name="notes"
                            rows={3}
                            value={depositBrief.notes}
                            disabled={formBusy}
                            onChange={(e) =>
                              handleDepositBriefFieldChange('notes', e.target.value)
                            }
                            placeholder="Share custom letters, logo details, stone choices, or inspiration (optional)"
                            aria-invalid={Boolean(depositBriefErrors.notes)}
                            className="w-full rounded-lg border border-[#D4D2CC] bg-white px-3 py-2 text-sm text-[#111111] placeholder:text-[#737373] focus:border-[#0B0B0B] focus:outline-none resize-y disabled:bg-[#F7F6F3]"
                          />
                          {depositBriefErrors.notes ? (
                            <p
                              role="alert"
                              data-testid="self-serve-error-notes"
                              className="m-0 text-xs font-medium text-[#B91C1C]"
                            >
                              {depositBriefErrors.notes}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    </details>
                  ) : null}

                  <section id="card-payment-methods" className="space-y-4">
                    <PaymentMethodSelector
                      checkout
                      hideBillingForm
                      selectedProvider={provider}
                      onSelectProvider={handleSelectProvider}
                      onMethodFallback={handleMethodFallback}
                      fallbackNotice={methodFallbackNotice}
                      paymentPolicy={card.payment_policy}
                      currencyCode={card.currency_code}
                      billingCountry={effectiveBillingCountry}
                      oceanBlocked={effectiveOceanBlocked}
                      oceanAdvisory={oceanAdvisory}
                      renderSelectedDetail={renderSelectedPaymentDetail}
                      disabled={formBusy}
                    />
                  </section>

                  <div className="space-y-5">
                    <div className="space-y-1">
                      <label className={styles.terms}>
                        <input
                          id="card-terms"
                          data-testid="card-terms"
                          type="checkbox"
                          required
                          checked={termsAccepted}
                          disabled={formBusy}
                          aria-required="true"
                          aria-invalid={visibleTermsError ? true : undefined}
                          aria-describedby={
                            visibleTermsError ? 'card-terms-error' : undefined
                          }
                          className="scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0"
                          onChange={(event) => {
                            discardUnsubmittedEmbeddedIntent()
                            const checked = event.target.checked
                            setTermsAccepted(checked)
                            validation.markChanged('card-terms', !checked)
                            setSubmitError(null)
                          }}
                        />
                        <span>
                          By proceeding with your purchase, you agree to our{' '}
                          <Link href="/terms-conditions" target="_blank">
                            Terms and Conditions
                          </Link>
                          ,{' '}
                          <Link href="/privacy-policy" target="_blank">
                            Privacy Policy
                          </Link>{' '}
                          and{' '}
                          <Link href="/refund_returns" target="_blank">
                            Refund &amp; Warranty
                          </Link>
                        </span>
                      </label>
                      {visibleTermsError ? (
                        <div className="pl-7">
                          <CheckoutFieldErrorText
                            id="card-terms-error"
                            message={visibleTermsError}
                          />
                        </div>
                      ) : null}
                    </div>

                    {submitError ? (
                      <div
                        id="card-error-message"
                        tabIndex={-1}
                        className="outline-none"
                      >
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
                      </div>
                    ) : null}

                    {validation.showSummary ? (
                      <CheckoutValidationSummaryBanner
                        issues={validation.visibleIssues}
                        onJumpToFirst={validation.jumpToFirst}
                        testId="card-validation-summary-bottom"
                        announce={false}
                      />
                    ) : null}

                    <Button
                      type="submit"
                      variant="primary"
                      size="lg"
                      fullWidth
                      loading={
                        submitting || oceanProcessing || verifyingEmbedded
                      }
                      disabled={!canSubmitPayment}
                      className={checkoutUI.action}
                      data-checkout-submit="true"
                      data-testid="card-pay-button"
                    >
                      {primaryPayLabel}
                    </Button>
                  </div>
                </form>
              </div>
            </div>
          )
        })()
      )}
    </PageContainer>
  )
}
