'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { UnifiedCheckout } from './checkout/InvoiceCheckoutClient'
import {
  createAccountAddress,
  fetchAccountAddresses,
  fetchAccountSession,
  type AccountAddress,
} from '@/lib/account-api'
import {
  accountAddressToFormShape,
  canOfferSaveAddressToAccount,
  isCheckoutAddressEmpty,
  isThirdPartyPayment,
  saveAddressToAccountQuietly,
  shouldAutoPrefillSavedShipping,
  upsertSavedAccountAddress,
} from '@/lib/address-book-helpers'
import {
  SaveAddressToAccountCheckbox,
  SavedAddressQuickPicker,
} from './checkout/SavedAddressQuickPicker'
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
import { formatCentsToMajorString } from '@d4u/contracts/money'
import type {
  CardPaymentAddress,
  CardPaymentChannel,
  CardPaymentContactV1,
  CardPaymentIntentRequest,
} from '@d4u/contracts'
import { formatCountdown, formatMoney, isCardExpired } from '@/lib/format'
import {
  buildCardPaymentAttemptFingerprint,
  buildSafeReturnPath,
  checkCardPayment,
  clearCapturedReviewLock,
  clearCardPaymentAttempt,
  clearCardPaymentHandoff,
  clearPaymentContext,
  clearShippingConflictLock,
  confirmStatelessPaymentReturn,
  createCardPaymentIntent,
  describeStoreError,
  dispatchCardWallet,
  EMPTY_CARD_PAYMENT_ADDRESS,
  fetchPaymentCard,
  fetchStorePaymentPolicy,
  getOrCreateCardPaymentAttempt,
  isAllowedOceanRedirectUrl,
  isAllowedPaypalEndpoint,
  isCapturedNeedsReviewIntent,
  isFlowMilestoneItem,
  isInternalPaymentRef,
  isOceanInstallmentProvider,
  isOceanProvider,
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
  type CardRecovery,
  type CapturedReviewLock,
  type CombinedPaymentConflictItem,
  type CreateCardPaymentIntentPayload,
  type CustomProvider,
  type MemoryPaymentAttempt,
  type PaymentCardChannel,
  type PublicPaymentCard,
  type PublicPaymentCardItem,
} from '@/lib/store-api'
import { checkoutUI } from './checkout/CheckoutLayout'
import { CheckoutValidationSummaryBanner } from './checkout/CheckoutValidationUI'
import { useCheckoutValidation } from './checkout/useCheckoutValidation'
import { CardResources, type InlineCardControl } from './checkout/OceanEmbeddedPanel'
import { revealCheckoutControl } from './checkout/PaymentContactAddressForm'
import {
  detectApplePaySupport,
  normalizeCheckoutAddressDraft,
  useAccountEmailPrefill,
  useUnifiedCheckoutFlow,
} from './checkout/unified/useUnifiedCheckoutFlow'
import {
  UnifiedCheckoutLayout,
  UnifiedCheckoutLoadingState,
  UnifiedCheckoutStatusCard,
  UnifiedCheckoutSubmitArea,
  UnifiedCheckoutTermsRow,
} from './checkout/unified/UnifiedCheckoutLayout'
import { UnifiedContactAddressForm } from './checkout/unified/UnifiedContactAddressForm'
import {
  UnifiedPaymentMethodSection,
  type UnifiedPaymentOptionItem,
} from './checkout/unified/UnifiedPaymentMethodSection'
import { CardOrderSummary } from './checkout/unified/CardOrderSummary'
import { CardPaidReceiptView } from './checkout/unified/CardPaidReceiptView'
import { CardStatusBanners } from './checkout/unified/CardStatusBanners'
import { DepositOptionalBrief } from './checkout/unified/DepositOptionalBrief'
import {
  buildDepositPreviewCard,
  CARD_ADDRESS_MAX_LENGTHS,
  formatCardProviderName,
  isConfirmedCapturedCardAttempt,
  isCustomProviderValue,
  isTerminalCardState,
  PENDING_DEPOSIT_ITEM_ID,
  type ActiveEmbeddedIntent,
  type DepositCheckoutProduct,
  type PendingEmbeddedVerification,
} from './checkout/unified/card-checkout-helpers'
import {
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
} from '@/lib/checkout-validation'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { detectIosInAppBrowser } from './PaymentMethodSelector'
import {
  classifySessionInitFailureCode,
  mapValidationFieldToFailureCode,
  resolveCardOrderSource,
  resolveCardViewState,
  safeTrackPaymentAttemptFailed,
  safeTrackPaymentCardViewed,
  safeTrackPaymentMethodSelected,
  safeTrackPaymentSubmit,
  trackConfirmedPurchases,
  type PaymentAuthState,
  type PaymentOrderSource,
} from '@/lib/tracking'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

export type { DepositCheckoutProduct }

interface CardCheckoutClientProps {
  unified?: boolean
  depositHandle?: string
  token?: string
  depositProduct?: DepositCheckoutProduct
}

const EMPTY_OCEAN_FIELDS: Record<string, string> = {}

const CARD_CHANNEL_META: Record<
  PaymentCardChannel,
  { logoProvider: string; label: string; detailNote: string }
> = {
  paypal_ppcp: {
    logoProvider: 'pp_paypal_paypal',
    label: 'PayPal',
    detailNote: 'Continue to PayPal to complete your purchase.',
  },
  ocean_card: {
    logoProvider: 'pp_oceanpayment_oceanpayment',
    label: 'Debit or Credit Card Payment',
    detailNote: 'Continue to our secure card payment page to enter your card details.',
  },
  ocean_applepay: {
    logoProvider: 'pp_oceanpayment-applepay_oceanpayment',
    label: 'Apple Pay',
    detailNote: 'Pay with Apple Pay on a compatible Apple device.',
  },
  klarna: {
    logoProvider: 'pp_oceanpayment-klarna_oceanpayment',
    label: 'Pay with Klarna',
    detailNote: 'Continue to Klarna to view your payment options.',
  },
  afterpay: {
    logoProvider: 'pp_oceanpayment-afterpay_oceanpayment',
    label: 'Afterpay',
    detailNote: 'Continue to Afterpay to view your payment options.',
  },
}

export function CardCheckoutClient(props: CardCheckoutClientProps) {
  if (!props.unified) return <LegacyCardCheckoutClient {...props} />
  if (props.token) return <UnifiedCheckout token={props.token} cardTarget={{ kind: 'payment_card', token: props.token }} />
  return <UnifiedDeposit handle={props.depositHandle!} />
}

function UnifiedDeposit({ handle }: { handle: string }) {
  const [ref, setRef] = useState('')
  useEffect(() => {
    const key = 'd4u:deposit:' + handle
    let value = crypto.randomUUID() as string
    try {
      const prior = sessionStorage.getItem(key)
      if (prior && /^[a-f0-9-]{36}$/.test(prior)) value = prior
      else sessionStorage.setItem(key, value)
    } catch { /* The reference still lives through method changes in this tab. */ }
    setRef(value)
  }, [handle])
  if (!ref) return <UnifiedCheckoutLoadingState title="Loading Your Deposit…" subtitle="Preparing your secure payment." />
  return <UnifiedCheckout token={ref + '_' + handle} cardTarget={{ kind: 'self_serve_deposit', handle, deposit_ref: ref }} />
}

function LegacyCardCheckoutClient({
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
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null)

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
  const [sessionCycle, setSessionCycle] = useState(0)
  const sessionCycleRef = useRef(0)
  const cardRef = useRef<PublicPaymentCard | null>(null)
  cardRef.current = card
  const [depositBrief, setDepositBrief] = useState<SelfServeDepositBriefInput>(EMPTY_SELF_SERVE_BRIEF)
  const [depositBriefOpen, setDepositBriefOpen] = useState(false)
  const [depositBriefErrors, setDepositBriefErrors] = useState<SelfServeDepositBriefErrors>({})
  const depositAttemptKeyRef = useRef<string | null>(null)
  const depositLastSnapshotRef = useRef<SelfServeAttemptSnapshot | null>(null)
  const [shipping, setShipping] = useState<CardPaymentAddressFormState>({
    ...EMPTY_CARD_PAYMENT_ADDRESS,
  })
  const [sameAddress, setSameAddress] = useState(true)
  const [orderNotificationConsent, setOrderNotificationConsent] = useState(true)
  const [saveAddressToAccount, setSaveAddressToAccount] = useState(true)
  const [signedIn, setSignedIn] = useState(false)
  const [sessionEmail, setSessionEmail] = useState<string | null>(null)
  const [savedAddresses, setSavedAddresses] = useState<AccountAddress[]>([])
  const [addressesLoaded, setAddressesLoaded] = useState(false)
  const [depositDraftSettledCycle, setDepositDraftSettledCycle] = useState<number | null>(null)
  const draftRestoredShippingRef = useRef(false)
  const autoPrefilledScopeRef = useRef<string | null>(null)
  const [billing, setBilling] = useState<CardPaymentAddressFormState>({
    ...EMPTY_CARD_PAYMENT_ADDRESS,
  })
  const formDraftRef = useRef<CheckoutDraft>({
    email: '',
    shipping: { ...EMPTY_CARD_PAYMENT_ADDRESS },
    sameAddress: true,
    provider: 'paypal_ppcp',
    saveAddressToAccount: true,
  })
  formDraftRef.current = {
    email,
    shipping,
    sameAddress,
    orderNotificationConsent,
    saveAddressToAccount,
    ...(!sameAddress ? { billing } : {}),
    provider,
    ...(depositProduct ? { depositBrief } : {}),
  }
  const [methodFallbackNotice, setMethodFallbackNotice] = useState<string | null>(null)
  const [applePayChecked, setApplePayChecked] = useState(false)
  const [isIosInApp, setIsIosInApp] = useState(false)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})
  const resetEmailPrefillRef = useRef<() => void>(() => {})

  const [oceanProcessing, setOceanProcessing] = useState(false)
  const [verifyingEmbedded, setVerifyingEmbedded] = useState(false)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [cardEpoch, setCardEpoch] = useState(0)
  const [activeEmbeddedIntent, setActiveEmbeddedIntent] = useState<ActiveEmbeddedIntent | null>(null)
  const [pendingVerification, setPendingVerification] = useState<PendingEmbeddedVerification | null>(null)
  const [rateLimited, setRateLimited] = useState(false)
  const [inlineError, setInlineError] = useState(false)
  const [conflictedShippingIds, setConflictedShippingIds] = useState<string[]>([])
  const [unallocatedCapture, setUnallocatedCapture] = useState<CapturedReviewLock | null>(null)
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
  const wasGatewayReturnRef = useRef(false)
  const trackedOceanLimitCardRef = useRef<string | null>(null)
  const providerRef = useRef<CustomProvider>(provider)
  providerRef.current = provider
  const cardOrderSourceRef = useRef<PaymentOrderSource>('custom_card')
  const cardAuthStateRef = useRef<PaymentAuthState | undefined>(undefined)
  const conflictedShippingIdsRef = useRef<string[]>([])
  const unallocatedCaptureRef = useRef<CapturedReviewLock | null>(null)
  const selectedIdsRef = useRef<string[]>([])
  const effectiveBillingCountryRef = useRef('US')
  const handoffRef = useRef<{ token: string; payment: CardPaymentHandoff } | null>(null)
  const inMemoryAttemptsRef = useRef<Map<string, MemoryPaymentAttempt>>(new Map())
  const loadCardRef = useRef<(initial?: boolean, explicitToken?: string) => Promise<void>>(async () => {})
  const verifyEmbeddedRef = useRef<
    (previous?: PendingEmbeddedVerification, cancel?: boolean, sdkEvent?: string) => Promise<void>
  >(async () => {})
  const discardUnsubmittedRef = useRef<() => void>(() => {})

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

  const applyRestoredCardDraft = useCallback(
    (draft: CheckoutDraft): boolean => {
      if (draft.email.trim()) {
        draftRestoredRef.current = true
        setEmail(draft.email)
      }
      const restoredShipping = normalizeCheckoutAddressDraft(draft.shipping)
      if (!isCheckoutAddressEmpty(restoredShipping)) {
        draftRestoredShippingRef.current = true
      }
      const restoredBilling =
        !draft.sameAddress && draft.billing
          ? normalizeCheckoutAddressDraft(draft.billing)
          : { ...EMPTY_CARD_PAYMENT_ADDRESS }
      setShipping(restoredShipping)
      setSameAddress(draft.sameAddress)
      if (typeof draft.orderNotificationConsent === 'boolean') {
        setOrderNotificationConsent(draft.orderNotificationConsent)
      }
      if (typeof draft.saveAddressToAccount === 'boolean') {
        setSaveAddressToAccount(draft.saveAddressToAccount)
      }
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

  const hardLockedPending = isConfirmedCapturedCardAttempt(pendingVerification)
  const hardLockedPendingRef = useRef(hardLockedPending)
  hardLockedPendingRef.current = hardLockedPending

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

  const flow = useUnifiedCheckoutFlow<CustomProvider>({
    resolveDraftTarget: () => {
      const currentToken = activeTokenRef.current
      const currentDepositHandle = depositHandleRef.current
      if (currentToken) return { kind: 'card', target: currentToken }
      if (currentDepositHandle) return { kind: 'deposit', target: currentDepositHandle }
      return null
    },
    getDraftSnapshot: () => formDraftRef.current,
    canPersistDraft: () => !cardDraftBlockedRef.current,
    getEpoch: () => sessionCycleRef.current,
    canCommitDraft: (target, startCycle) =>
      mountedRef.current &&
      !cardDraftBlockedRef.current &&
      sessionCycleRef.current === startCycle &&
      (target.kind === 'card'
        ? activeTokenRef.current === target.target
        : !activeTokenRef.current && depositHandleRef.current === target.target),
    canRestoreOnPageShow: () =>
      Boolean(
        !cardDraftBlockedRef.current &&
          !hardLockedPendingRef.current &&
          !userInteractedRef.current &&
          !emailRef.current.trim()
      ),
    onRestoreDraft: (restored) => {
      formDraftHydratedRef.current = true
      applyRestoredCardDraft(restored)
    },
    onPageShowPersisted: () => {
      const currentToken = activeTokenRef.current
      const shouldReloadCard = Boolean(
        currentToken &&
          !hardLockedPendingRef.current &&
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
        setOceanProcessing(false)
        setVerifyingEmbedded(false)
        setActiveEmbeddedIntent(null)
        setPendingVerification(null)
        void loadCardRef.current(false, currentToken)
        return true
      }
      if (hardLockedPendingRef.current) return true
    },
    subscribeSessionChange: subscribePaymentSessionChanges,
    onSessionReset: () => {
      sessionCycleRef.current += 1
      submitSeqRef.current += 1
      if (activeEmbeddedRef.current?.submittedToSdk) {
        void verifyEmbeddedRef.current(undefined, false, 'session_change')
      } else {
        discardUnsubmittedRef.current()
      }
      if (!verifyingEmbeddedRef.current) inFlightRef.current = false
      emailEditedRef.current = false
      draftRestoredRef.current = false
      draftRestoredShippingRef.current = false
      autoPrefilledScopeRef.current = null
      userInteractedRef.current = false
      formDraftHydratedRef.current = false
      restoredProviderRef.current = null
      signedInEmailRef.current = null
      resetEmailPrefillRef.current()
      setSessionCycle((n) => n + 1)
      setSignedIn(false)
      setSessionEmail(null)
      setSavedAddresses([])
      setAddressesLoaded(false)
      setDepositDraftSettledCycle(null)
      setSaveAddressToAccount(true)
      setDepositBrief(EMPTY_SELF_SERVE_BRIEF)
      setDepositBriefOpen(false)
      setEmail('')
      setShipping({ ...EMPTY_CARD_PAYMENT_ADDRESS })
      setSameAddress(true)
      setOrderNotificationConsent(true)
      setBilling({ ...EMPTY_CARD_PAYMENT_ADDRESS })
      resetValidationRef.current()
      setCardEpoch((n) => n + 1)
      setMethodFallbackNotice(null)
    },
    draftWatchDeps: [
      isCardDraftBlocked,
      email,
      shipping,
      sameAddress,
      billing,
      provider,
      depositBrief,
      orderNotificationConsent,
      saveAddressToAccount,
    ],
    draftApi: {
      save: saveCheckoutDraft,
      saveKeepalive: saveCheckoutDraftKeepalive,
      restore: restoreCheckoutDraft,
      clear: clearCheckoutDraft,
      subscribeGenChanged: subscribeDraftGenChanged,
    },
  })

  const submitting = flow.isSubmitting
  const setSubmitting = flow.setIsSubmitting
  const submitError = flow.errorMessage
  const setSubmitError = flow.setErrorMessage
  const applePaySupported = flow.applePaySupported

  const clearScopedCardDraft = useCallback(
    (explicitToken?: string) => {
      flow.draft.cancelDebounce()
      flow.draft.resetDirtyState()
      const currentToken = explicitToken ?? activeTokenRef.current
      const depositHandle = depositHandleRef.current
      const dedupeKey = `${currentToken || ''}|${depositHandle || ''}`
      if (dedupeKey === '|' || clearedTerminalScopeRef.current === dedupeKey) return
      clearedTerminalScopeRef.current = dedupeKey
      if (currentToken) {
        clearCheckoutDraft({ kind: 'card', target: currentToken })
      }
      if (depositHandle) {
        clearCheckoutDraft({ kind: 'deposit', target: depositHandle })
      }
    },
    [flow.draft]
  )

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
    if (card.effective_status === 'paid' || Boolean(card.receipt)) {
      flow.setIsPaidSuccess(true)
    }
    clearScopedCardDraft(activeTokenRef.current || undefined)
  }, [
    card,
    effectiveStatus,
    unallocatedCapture,
    pendingVerification?.manual_review,
    conflictedShippingIds.length,
    clearScopedCardDraft,
    flow.setIsPaidSuccess,
  ])

  useEffect(() => {
    if (card?.effective_status === 'paid') {
      trackConfirmedPurchases?.(card.receipt?.tracking_purchases, true)
    }
  }, [card])

  useEffect(() => {
    mountedRef.current = true
    setIsIosInApp(
      typeof navigator !== 'undefined' && detectIosInAppBrowser(navigator.userAgent ?? '')
    )
    setApplePayChecked(true)
    return () => {
      mountedRef.current = false
    }
  }, [])

  const hydrateSelection = useCallback(
    (
      loaded: PublicPaymentCard,
      preserveIds?: string[],
      preferredProvider?: CustomProvider | null
    ) => {
      const validIds = loaded.items.map(paymentTargetId)
      const validSet = new Set(validIds)
      if (preserveIds && preserveIds.length > 0) {
        const preserved = preserveIds.filter((id) => validSet.has(id))
        setSelectedIds(preserved.length > 0 ? preserved : validIds)
      } else {
        setSelectedIds(validIds)
      }
      resetValidationRef.current()
      const initialChannels = resolvePaymentCardChannels({
        policy: loaded.payment_policy,
        currencyCode: loaded.currency_code,
        billingCountry: effectiveBillingCountryRef.current,
        applePaySupported: detectApplePaySupport(),
      })
      const initialFallback = resolveFallbackCardProvider(initialChannels)
      setProvider((prev) => {
        const candidate = preferredProvider ?? restoredProviderRef.current ?? prev
        if (
          !initialChannels.some((c) => c.id === candidate && !c.blocked)
        ) {
          return initialFallback ?? 'paypal_ppcp'
        }
        return candidate
      })
    },
    []
  )

  const loadCard = useCallback(
    async (_initial = false, explicitToken?: string) => {
      const currentToken = explicitToken ?? activeTokenRef.current
      if (!currentToken) return
      const payer = submitSeqRef.current
      const startSessionCycle = sessionCycleRef.current
      const seq = ++loadSeqRef.current
      activeTokenRef.current = currentToken

      const existingLock = readCapturedReviewLock(currentToken) ?? unallocatedCaptureRef.current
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
      if (existingLock) setUnallocatedCapture(existingLock)

      try {
        const handoff =
          readCardPaymentHandoff(currentToken) ??
          (handoffRef.current?.token === currentToken ? handoffRef.current.payment : null)
        wasGatewayReturnRef.current = Boolean(handoff)
        let retryAt: number | undefined
        const outcome = handoff
          ? await confirmStatelessPaymentReturn({ return_ref: handoff.ref }).catch((error) => {
              if (error instanceof StoreApiError && error.status === 429) {
                retryAt = Date.now() + (error.retryAfterSeconds ?? 60) * 1000
              }
              return null
            })
          : null
        const returnOutcome = outcome?.intent_id && outcome.intent_id !== handoff?.intentId
          ? null
          : outcome
        const snapshot = await fetchPaymentCard(currentToken)
        // A status read can lag a settled return. Never reopen a paid card.
        const data: PublicPaymentCard = returnOutcome?.status === 'settled' && returnOutcome.receipt
          ? { ...snapshot, status: 'paid', effective_status: 'paid', receipt: returnOutcome.receipt,
              settled_total_cents: returnOutcome.receipt.amount_cents, pending_attempt: undefined }
          : snapshot
        if (
          !mountedRef.current ||
          loadSeqRef.current !== seq ||
          activeTokenRef.current !== currentToken
        ) {
          return
        }
        const terminal = isTerminalCardState(data)
        const hardBlockedByPending = isConfirmedCapturedCardAttempt(data.pending_attempt)
        const hardBlockedByReturn = isConfirmedCapturedCardAttempt(returnOutcome)
        const confirmedUnpaid =
          returnOutcome?.safe_to_retry === true &&
          !terminal &&
          data.status === 'open' &&
          data.effective_status === 'open' &&
          !hardBlockedByPending &&
          !hardBlockedByReturn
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
            const applied = applyRestoredCardDraft(draft)
            if (applied && isCustomProviderValue(draft.provider)) {
              restoredProvider = draft.provider
            }
          }
        }
        setCard(data)
        if (handoff && confirmedUnpaid) {
          const loadedOrderSource =
            resolveCardOrderSource?.({
              isPendingDeposit: false,
              isSingleCustomDeposit:
                data.items.length === 1 &&
                !data.items.some(isShippingFeeBillItem) &&
                !data.items.some(isFlowMilestoneItem) &&
                (data.items[0]?.item_kind === 'new_draft_deposit' ||
                  (data.items[0]?.item_kind as string | undefined) === 'draft_deposit'),
              cardId: (data as PublicPaymentCard & { id?: string }).id,
              isShippingOnly:
                data.items.some(isShippingFeeBillItem) &&
                data.items.every(isShippingFeeBillItem),
              isMixed:
                data.items.some(isShippingFeeBillItem) &&
                data.items.some((item) => !isShippingFeeBillItem(item)),
              hasFlowMilestone: data.items.some(isFlowMilestoneItem),
            }) ?? 'custom_card'
          const returnStatus = returnOutcome?.status
          safeTrackPaymentAttemptFailed?.({
            orderSource: loadedOrderSource,
            provider: returnOutcome?.method ?? providerRef.current,
            failureStage:
              returnStatus === 'cancelled'
                ? 'gateway_cancelled'
                : returnStatus === 'failed' || (returnStatus as string) === 'expired'
                  ? 'gateway_declined'
                  : 'returned_unpaid',
            failureCode:
              returnStatus === 'cancelled'
                ? 'cancelled'
                : (returnStatus as string) === 'expired'
                  ? 'expired'
                  : returnStatus === 'failed'
                    ? 'declined'
                    : 'returned_unpaid',
            amountCents: data.total_amount_cents,
            currency: data.currency_code,
            attemptScopeKey: data.card_no ? `card:${data.card_no}` : undefined,
            ...(loadedOrderSource === 'custom_deposit'
              ? { authState: data.requires_matching_email ? 'guest' : 'member' }
              : {}),
          })
        }
        if (confirmedUnpaid && !existingLock) {
          setMethodFallbackNotice('You haven’t been charged. You can safely try again or choose another card or payment method.')
        }
        if (handoff && (confirmedUnpaid || returnOutcome?.status === 'settled')) {
          clearPaymentContext({ intent_id: handoff.intentId, ref: handoff.ref })
          clearCardPaymentHandoff(currentToken, handoff.intentId)
          clearCardPaymentAttempt(`card:${data.card_no}`, inMemoryAttemptsRef.current, {
            returnRef: handoff.attemptRef,
          })
          if (handoffRef.current?.payment.intentId === handoff.intentId) handoffRef.current = null
        }
        if (!terminal && returnOutcome?.status === 'unallocated_needs_refund') {
          const review: CapturedReviewLock = {
            message: 'Please contact us so we can help with this payment.',
            reference: data.card_no,
            intent_id: returnOutcome.intent_id ?? handoff?.intentId,
            created_at: new Date().toISOString(),
          }
          saveCapturedReviewLock(currentToken, review)
          unallocatedCaptureRef.current = review
          setUnallocatedCapture(review)
          setPendingVerification(null)
        } else if (!terminal && (hardBlockedByPending || hardBlockedByReturn)) {
          const attempt = hardBlockedByPending ? data.pending_attempt : returnOutcome
          const id =
            handoff &&
            returnOutcome?.intent_id === handoff.intentId &&
            returnOutcome.status === 'pending' &&
            returnOutcome.probe_id &&
            attempt?.intent_id === returnOutcome.probe_id
              ? handoff.intentId
              : attempt?.intent_id ?? handoff?.intentId ?? ''
          setPendingVerification({
            ...attempt,
            retryAt,
            cardToken: currentToken,
            cardNo: data.card_no,
            intentId: id,
            returnRef: handoff?.intentId === id ? handoff.ref : '',
            localAttemptRef: handoff?.intentId === id ? handoff.attemptRef : '',
            manual_review: attempt?.manual_review || !id,
          })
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

        const activeLock = readCapturedReviewLock(currentToken) ?? unallocatedCaptureRef.current
        if (activeLock) setUnallocatedCapture(activeLock)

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
    },
    [applyRestoredCardDraft, clearScopedCardDraft, hydrateSelection, setSubmitError]
  )
  loadCardRef.current = loadCard

  useEffect(() => {
    const scopeKey = token ? `token:${token}` : `deposit:${depositProduct?.id ?? ''}`
    if (initializedScopeRef.current === scopeKey) return
    initializedScopeRef.current = scopeKey
    trackedCardNoRef.current = null
    wasGatewayReturnRef.current = false
    trackedOceanLimitCardRef.current = null
    submitSeqRef.current += 1
    verifySeqRef.current += 1
    inFlightRef.current = false
    oceanProcessingRef.current = false
    verifyingEmbeddedRef.current = false
    activeEmbeddedRef.current = null
    emailEditedRef.current = false
    draftRestoredRef.current = false
    userInteractedRef.current = false
    flow.draft.resetDirtyState()
    flow.draft.cancelDebounce()
    clearedTerminalScopeRef.current = null
    formDraftHydratedRef.current = false
    restoredProviderRef.current = null
    resetEmailPrefillRef.current()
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
    resetValidationRef.current()
    setMethodFallbackNotice(null)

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
    if (nextToken) void loadCard(true, nextToken)
  }, [
    flow.draft,
    hydrateSelection,
    loadCard,
    setSubmitError,
    setSubmitting,
    token,
    depositProduct?.id,
    depositProduct?.handle,
  ])

  const depositId = depositProduct?.id ?? null
  const depositHandle = depositProduct?.handle ?? null
  const hasInitialDepositPolicy = Boolean(depositProduct?.paymentPolicy)
  useEffect(() => {
    if (token || !depositId || !depositHandle) return
    let cancelled = false
    const startSessionCycle = sessionCycleRef.current
    if (!formDraftHydratedRef.current) {
      const restorePromise = restoreCheckoutDraft?.('deposit', depositHandle)
      if (!restorePromise) {
        setDepositDraftSettledCycle(startSessionCycle)
      } else {
        void restorePromise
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
            if (cookieDraft) applyRestoredCardDraft(cookieDraft)
          })
          .catch(() => {})
          .finally(() => {
            if (!cancelled && mountedRef.current && sessionCycleRef.current === startSessionCycle) {
              setDepositDraftSettledCycle(startSessionCycle)
            }
          })
      }
    } else {
      setDepositDraftSettledCycle(startSessionCycle)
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
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [applyRestoredCardDraft, depositHandle, depositId, hasInitialDepositPolicy, hydrateSelection, token])

  useEffect(() => {
    if (!submitError) return
    if (
      !document.querySelector('[data-testid="card-open-checkout"] [aria-invalid="true"]:not(:disabled)')
    ) {
      revealCheckoutControl(document.getElementById('card-error-message'))
    }
  }, [submitError])

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const prefillScope =
    !loading &&
    !loadError &&
    Boolean(card) &&
    effectiveStatus === 'open' &&
    !unallocatedCapture &&
    !hardLockedPending
      ? `${activeToken || `deposit:${depositProduct?.id ?? ''}`}:${sessionCycle}`
      : null

  const { resetScope: resetEmailPrefill } = useAccountEmailPrefill({
    scope: prefillScope,
    fetchSession: fetchAccountSession,
    onResolvedEmail: (resolved) => {
      signedInEmailRef.current = resolved
      setSessionEmail(resolved)
      if (!resolved) {
        setSignedIn(false)
        setSavedAddresses([])
        setAddressesLoaded(true)
      }
    },
    canApply: () =>
      !emailEditedRef.current &&
      !draftRestoredRef.current &&
      !emailRef.current.trim(),
    // Older guest cards can suppress unrelated account autofill without restricting manual edits.
    acceptEmail: (accountEmail) => !cardRef.current?.requires_matching_email ||
      matchesMaskedEmail(accountEmail, cardRef.current.masked_customer_email),
    onPrefill: (accountEmail) => {
      setEmail((prev) =>
        prev.trim() || emailEditedRef.current || draftRestoredRef.current ? prev : accountEmail
      )
    },
  })
  resetEmailPrefillRef.current = resetEmailPrefill

  useEffect(() => {
    if (!prefillScope || !sessionEmail) return
    let live = true
    setSignedIn(true)
    setAddressesLoaded(false)
    void (async () => {
      try {
        if (typeof fetchAccountAddresses !== 'function') {
          if (live) {
            setSavedAddresses([])
            setAddressesLoaded(true)
          }
          return
        }
        const addrRes = await fetchAccountAddresses()
        if (!live) return
        setSavedAddresses(Array.isArray(addrRes?.addresses) ? addrRes.addresses : [])
      } catch {
        if (!live) return
        setSavedAddresses([])
      } finally {
        if (live) setAddressesLoaded(true)
      }
    })()
    return () => {
      live = false
    }
  }, [prefillScope, sessionEmail])

  const isThirdParty = isThirdPartyPayment({
    sessionEmail,
    formEmail: email,
    maskedOwnerEmail: card?.masked_customer_email,
  })
  const offerSaveAddress = canOfferSaveAddressToAccount({
    signedIn,
    sessionEmail,
    formEmail: email,
    maskedOwnerEmail: card?.masked_customer_email,
  })

  const depositDraftReady = !isPendingDeposit || depositDraftSettledCycle === sessionCycle

  useEffect(() => {
    if (!prefillScope || !addressesLoaded || !depositDraftReady) return
    if (!signedIn || savedAddresses.length === 0) return
    if (autoPrefilledScopeRef.current === prefillScope) return
    const defaultShipping = shouldAutoPrefillSavedShipping({
      savedAddresses,
      currentShipping: shipping,
      hasServerPrefill: false,
      draftRestored: draftRestoredShippingRef.current,
      userInteracted: userInteractedRef.current,
      isThirdParty,
    })
    autoPrefilledScopeRef.current = prefillScope
    if (!defaultShipping) return
    const nextShipping = accountAddressToFormShape(defaultShipping)
    setShipping(nextShipping)
    if (sameAddress) {
      effectiveBillingCountryRef.current = nextShipping.country_code.trim() || 'US'
    }
  }, [
    prefillScope,
    addressesLoaded,
    depositDraftReady,
    signedIn,
    savedAddresses,
    shipping,
    sameAddress,
    isThirdParty,
  ])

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

  const cardOrderSource =
    resolveCardOrderSource?.({
      isPendingDeposit,
      isSingleCustomDeposit: cardComposition.isSingleCustomDeposit,
      isSelfServeDepositReceipt: isSelfServeDepositReceipt(
        card?.receipt,
        (card?.deselected_order_ids ?? []).length
      ),
      cardId: (card as (PublicPaymentCard & { id?: string }) | null)?.id,
      isShippingOnly: cardComposition.isShippingOnly,
      isMixed: cardComposition.isMixed,
      hasFlowMilestone: cardComposition.hasFlowMilestone,
    }) ?? 'custom_card'
  const cardAuthState: PaymentAuthState | undefined =
    cardOrderSource === 'custom_deposit'
      ? isPendingDeposit
        ? 'guest'
        : card?.requires_matching_email
          ? 'guest'
          : 'member'
      : undefined
  cardOrderSourceRef.current = cardOrderSource
  cardAuthStateRef.current = cardAuthState

  useEffect(() => {
    if (!card) return
    const depositViewKey = depositProduct ? `deposit:${depositProduct.id}` : null
    if (depositViewKey && trackedCardNoRef.current === depositViewKey) return
    const viewKey = card.card_no || depositViewKey
    if (!viewKey || trackedCardNoRef.current === viewKey) return
    trackedCardNoRef.current = viewKey

    const stableCardRef =
      typeof (card as PublicPaymentCard & { id?: unknown }).id === 'string' &&
      (card as PublicPaymentCard & { id?: string }).id?.trim()
        ? (card as PublicPaymentCard & { id?: string }).id!.trim()
        : viewKey
    safeTrackPaymentCardViewed?.({
      kind: 'custom',
      cardRef: stableCardRef,
      cardNo: card.card_no || undefined,
      amountCents: card.total_amount_cents,
      currency: card.currency_code,
      orderSource: cardOrderSource,
      cardViewState:
        resolveCardViewState?.({
          kind: 'custom',
          status: effectiveStatus ?? card.effective_status,
          hasReceipt: Boolean(card.receipt),
          isGatewayReturn: wasGatewayReturnRef.current,
        }) ?? 'first_open',
      ...(cardAuthState ? { authState: cardAuthState } : {}),
      items: card.items.map((item) => ({
        item_id: paymentTargetId(item),
        quantity: 1,
        price_cents: item.amount_cents,
      })),
    })
  }, [card, cardAuthState, cardOrderSource, depositProduct, effectiveStatus])
  const availableChannels = useMemo(
    () =>
      resolvePaymentCardChannels({
        policy: card?.payment_policy,
        currencyCode: card?.currency_code ?? 'usd',
        billingCountry: effectiveBillingCountry,
        applePaySupported,
      }),
    [
      card?.payment_policy,
      card?.currency_code,
      effectiveBillingCountry,
      applePaySupported,
    ]
  )

  const hasSelectableProvider = useMemo(
    () => availableChannels.some((channel) => !channel.blocked),
    [availableChannels]
  )

  const selectedProviderIsAvailable = useMemo(
    () => availableChannels.some((channel) => channel.id === provider && !channel.blocked),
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

  const nextEmailError = contactValidation.emailError
  const nextShippingErrors = contactValidation.shippingErrors
  const nextBillingErrors = contactValidation.billingErrors
  const fieldError = nextEmailError || contactValidation.firstError
  const nextItemsError =
    selectedIds.length === 0 || computedSelection.totalCents <= 0
      ? cardComposition.isShippingOnly
        ? 'Select at least one shipping fee bill to continue.'
        : 'Select at least one item to continue.'
      : null
  const rawErrorMap = useMemo<Record<string, string | null>>(
    () => ({
      'card-email': nextEmailError,
      ...buildAddressErrorMap('card', 'shipping', nextShippingErrors),
      ...(sameAddress ? {} : buildAddressErrorMap('card', 'billing', nextBillingErrors)),
      'card-items': nextItemsError,
    }),
    [nextEmailError, nextShippingErrors, nextBillingErrors, sameAddress, nextItemsError]
  )

  const orderedFieldIds = useMemo(
    () => [
      'card-email',
      ...buildOrderedAddressIds('card', 'shipping'),
      ...(sameAddress ? [] : buildOrderedAddressIds('card', 'billing')),
      'card-items',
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

  const formReady =
    !fieldError &&
    Boolean(contactValidation.normalized) &&
    selectedIds.length > 0 &&
    computedSelection.totalCents > 0

  const embeddedCapabilities = useMemo(
    () =>
      resolveCardEmbeddedCapabilities({
        policy: card?.payment_policy,
        applePaySupported,
      }),
    [card?.payment_policy, applePaySupported]
  )

  const cardChannelAvailable = useMemo(
    () => availableChannels.some((channel) => channel.id === 'ocean_card' && !channel.blocked),
    [availableChannels]
  )

  const applePayChannelAvailable = useMemo(
    () => availableChannels.some((channel) => channel.id === 'ocean_applepay' && !channel.blocked),
    [availableChannels]
  )

  const embeddedCardCapable = embeddedCapabilities.cardEnabled && cardChannelAvailable
  const embeddedApplePayCapable = embeddedCapabilities.applePayEnabled && applePayChannelAvailable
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
      }),
    [provider, email, sameAddress, shipping, billing]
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
      }),
    [provider, selectedIds, computedSelection.totalCents, email, sameAddress, shipping, billing]
  )
  checkoutSnapshotRef.current = checkoutSnapshot

  const activeApplePaySession =
    activeEmbeddedIntent &&
    activeEmbeddedIntent.method === 'ApplePay' &&
    activeEmbeddedIntent.provider === 'ocean_applepay' &&
    provider === 'ocean_applepay' &&
    activeEmbeddedIntent.formSnapshot === checkoutSnapshot &&
    formReady &&
    !hardLockedPending
      ? activeEmbeddedIntent
      : null

  useEffect(() => {
    if (activeApplePaySession) {
      revealCheckoutControl(document.getElementById('card-ocean-panel'))
    }
  }, [activeApplePaySession])

  useEffect(() => {
    if (pendingVerification) {
      revealCheckoutControl(document.getElementById('card-pending-verification'))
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
  discardUnsubmittedRef.current = discardUnsubmittedEmbeddedIntent

  const saveEmbeddedHandoff = useCallback(
    (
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
    },
    []
  )

  const verifyActiveEmbeddedIntent = useCallback(
    async (previous?: PendingEmbeddedVerification, cancel = false, sdkEvent = 'completion') => {
      const active = activeEmbeddedRef.current
      const target: PendingEmbeddedVerification | null =
        previous ??
        (active && {
          cardToken: active.cardToken,
          cardNo: active.cardNo,
          intentId: active.intentId,
          returnRef: active.returnRef,
          localAttemptRef: active.localAttemptRef,
          method: active.provider,
          sdkEvent,
        })
      if (!target || verifyingEmbeddedRef.current || (cancel && target.can_request_cancel !== true)) return
      if (target.retryAt && Date.now() < target.retryAt) return
      const seq = ++verifySeqRef.current
      const loadSeq = loadSeqRef.current
      const current = () =>
        mountedRef.current &&
        verifySeqRef.current === seq &&
        activeTokenRef.current === target.cardToken
      verifyingEmbeddedRef.current = true
      inFlightRef.current = false
      activeEmbeddedRef.current = null
      setActiveEmbeddedIntent(null)
      if (target.returnRef) saveEmbeddedHandoff(target, true)
      setVerifyingEmbedded(true)
      setSubmitError(null)
      const lock = (
        details: CardRecovery & { status?: string },
        message?: string,
        retryAt?: number
      ) => {
        setPendingVerification({
          ...target,
          ...details,
          message,
          retryAt,
          retryStep: (target.retryStep ?? 0) + 1,
        })
      }
      const clearResolvedAttempt = () => {
        if (target.localAttemptRef) {
          clearCardPaymentAttempt(`card:${target.cardNo}`, inMemoryAttemptsRef.current, {
            returnRef: target.localAttemptRef,
          })
        }
        clearCardPaymentHandoff(target.cardToken, target.intentId)
        if (handoffRef.current?.payment.intentId === target.intentId) handoffRef.current = null
        if (target.returnRef) clearPaymentContext({ intent_id: target.intentId, ref: target.returnRef })
        setPendingVerification(null)
      }
      try {
        let result = await checkCardPayment(
          target.cardToken,
          target.intentId,
          cancel
            ? { cancelled: true }
            : !previous && active
              ? { sdk_event: sdkEvent, elapsed_ms: Math.max(0, Date.now() - active.startedAt) }
              : {}
        )
        if (result.intent_id && result.intent_id !== target.intentId) throw new Error('Payment changed.')
        if (!current()) {
          // Ignore superseded failures. An authoritative capture for the same
          // card still cancels any newer submission before it reaches the SDK.
          if (!mountedRef.current || loadSeq !== loadSeqRef.current ||
              activeTokenRef.current !== target.cardToken || !isConfirmedCapturedCardAttempt(result)) return
          submitSeqRef.current++
          setSubmitting(false)
          activeEmbeddedRef.current = null
          setActiveEmbeddedIntent(null)
        }
        if (
          !cancel &&
          result.status === 'pending' &&
          result.can_request_cancel === true &&
          !isConfirmedCapturedCardAttempt(previous) &&
          !isConfirmedCapturedCardAttempt(result) &&
          (result.status_classification === 'unapproved' ||
            result.status_classification === 'signed_no_order')
        ) {
          const retiredResult = await checkCardPayment(target.cardToken, target.intentId, {
            cancelled: true,
          }).catch(() => null)
          if (!current()) return
          if (retiredResult && (!retiredResult.intent_id || retiredResult.intent_id === target.intentId)) {
            result = retiredResult
          }
        }
        if (result.status === 'unallocated_needs_refund') {
          const review = {
            message: 'Please contact us so we can help with this payment.',
            reference: target.cardNo,
            intent_id: target.intentId,
            created_at: new Date().toISOString(),
          }
          saveCapturedReviewLock(target.cardToken, review)
          unallocatedCaptureRef.current = review
          setUnallocatedCapture(review)
          setPendingVerification(null)
          return
        }
        const settled = result.status === 'settled' && result.receipt
        if (settled) {
          setCard(
            (prev) =>
              prev && {
                ...prev,
                status: 'paid',
                effective_status: 'paid',
                receipt: settled,
                settled_total_cents: settled.amount_cents,
                pending_attempt: undefined,
              }
          )
          clearResolvedAttempt()
          return
        }
        if (isConfirmedCapturedCardAttempt(result) || isConfirmedCapturedCardAttempt(previous)) {
          // Subsequent probes may report only 'pending' while allocation catches up.
          lock(isConfirmedCapturedCardAttempt(result) ? result : { can_request_cancel: false })
          return
        }
        if (
          result.status === 'cancelled' &&
          result.safe_to_retry === true &&
          result.intent_id === target.intentId
        ) {
          const latest = await fetchPaymentCard(target.cardToken)
          if (!current()) return
          if (latest.card_no !== target.cardNo) throw new Error('Payment changed.')
          setCard(latest)
          if (isTerminalCardState(latest) || latest.effective_status !== 'open') {
            clearResolvedAttempt()
            return
          }
          if (isConfirmedCapturedCardAttempt(latest.pending_attempt)) {
            const next = latest.pending_attempt!
            setPendingVerification({
              ...next,
              cardToken: target.cardToken,
              cardNo: latest.card_no,
              intentId: next.intent_id ?? '',
              returnRef: '',
              localAttemptRef: '',
              manual_review: next.manual_review || !next.intent_id,
            })
            return
          }
          if (target.localAttemptRef && !emailRef.current && !target.sdkEvent) {
            const draft = await restoreCheckoutDraft?.('card', target.cardToken)
            if (!current()) return
            if (draft) {
              formDraftHydratedRef.current = true
              applyRestoredCardDraft(draft)
            }
          }
        }
        // Remount the secure input after the SDK finishes without taking payment.
        setCardEpoch((n) => n + 1)
        const currentCardForFailure = cardRef.current
        const failureScopeKey = target.cardNo ? `card:${target.cardNo}` : undefined
        if (target.sdkEvent === 'validation') {
          safeTrackPaymentAttemptFailed?.({
            orderSource: cardOrderSourceRef.current,
            provider: target.method ?? 'ocean_card',
            failureStage: 'client_validation',
            failureCode: 'incomplete_card',
            amountCents: currentCardForFailure?.total_amount_cents,
            currency: currentCardForFailure?.currency_code,
            attemptScopeKey: failureScopeKey,
            ...(cardAuthStateRef.current ? { authState: cardAuthStateRef.current } : {}),
          })
          setInlineError(true)
        } else {
          setInlineError(false)
          if (target.sdkEvent === 'wallet_closed') {
            safeTrackPaymentAttemptFailed?.({
              orderSource: cardOrderSourceRef.current,
              provider: 'ocean_applepay',
              failureStage: 'wallet_closed',
              failureCode: 'wallet_closed',
              amountCents: currentCardForFailure?.total_amount_cents,
              currency: currentCardForFailure?.currency_code,
              attemptScopeKey: failureScopeKey,
              ...(cardAuthStateRef.current ? { authState: cardAuthStateRef.current } : {}),
            })
            setSubmitError('Apple Pay sheet was closed. Choose a payment method to try again.')
          } else if (
            !cancel &&
            (target.sdkEvent === 'decline' ||
              target.sdkEvent === 'error' ||
              result.status === 'cancelled' ||
              result.status === 'failed' ||
              (result.status as string) === 'expired')
          ) {
            const isCancelled = result.status === 'cancelled' && target.sdkEvent !== 'decline'
            const isExpired = (result.status as string) === 'expired'
            safeTrackPaymentAttemptFailed?.({
              orderSource: cardOrderSourceRef.current,
              provider: target.method ?? providerRef.current,
              failureStage: isCancelled ? 'gateway_cancelled' : 'gateway_declined',
              failureCode: isCancelled ? 'cancelled' : isExpired ? 'expired' : 'declined',
              amountCents: currentCardForFailure?.total_amount_cents,
              currency: currentCardForFailure?.currency_code,
              attemptScopeKey: failureScopeKey,
              ...(cardAuthStateRef.current ? { authState: cardAuthStateRef.current } : {}),
            })
            if (
              target.sdkEvent === 'decline' ||
              result.status === 'cancelled' ||
              result.status === 'failed'
            ) {
              setSubmitError(
                'Your payment was declined or cancelled. Please check your details or choose another payment method.'
              )
            }
          }
        }
        // Keep the handoff and the same idempotency key until the server
        // confirms this specific intent can be retried.
        if (result.safe_to_retry && result.intent_id === target.intentId) clearResolvedAttempt()
        else setPendingVerification(null)
      } catch (err) {
        if (!current()) return
        if (isConfirmedCapturedCardAttempt(previous)) {
          const delay = err instanceof StoreApiError && err.status === 429 ? err.retryAfterSeconds ?? 60 : 10
          lock(
            {
              status: previous?.status,
              manual_review: previous?.manual_review,
              can_request_cancel: false,
              retry_after_seconds: delay,
            },
            'We could not refresh your payment status. Please check again in a moment.',
            err instanceof StoreApiError && err.status === 429 ? Date.now() + delay * 1000 : undefined
          )
        } else {
          setCardEpoch((n) => n + 1)
          if (target.sdkEvent === 'validation') {
            setInlineError(true)
          } else if (target.sdkEvent === 'wallet_closed') {
            setSubmitError('Apple Pay sheet was closed. Choose a payment method to try again.')
          }
          setPendingVerification(null)
        }
      } finally {
        if (current()) {
          verifyingEmbeddedRef.current = false
          setVerifyingEmbedded(false)
          if (!oceanProcessingRef.current) inFlightRef.current = false
        }
      }
    },
    [applyRestoredCardDraft, saveEmbeddedHandoff, setSubmitError]
  )
  verifyEmbeddedRef.current = verifyActiveEmbeddedIntent

  useEffect(() => {
    const until = pendingVerification?.retryAt ?? 0
    setRateLimited(until > Date.now())
    if (until <= Date.now()) return
    const timer = window.setTimeout(() => setRateLimited(false), until - Date.now())
    return () => window.clearTimeout(timer)
  }, [pendingVerification?.retryAt])

  useEffect(() => {
    const pending = pendingVerification
    if (!pending?.intentId || pending.manual_review || verifyingEmbedded || loading) return
    const step = pending.retryStep ?? 0
    const delay = Math.max(
      ((pending.retryAt ?? 0) - Date.now()) / 1000,
      pending.retry_after_seconds || 5,
      Math.min(60, 5 * 2 ** Math.min(4, step))
    )
    const check = () => {
      if (document.visibilityState === 'visible') void verifyActiveEmbeddedIntent(pending)
    }
    const timer = step < 5 ? window.setTimeout(check, delay * 1000) : undefined
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [pendingVerification, verifyingEmbedded, loading, verifyActiveEmbeddedIntent])

  const canSubmitApplePay = useCallback((attemptRef: string) => {
    const active = activeEmbeddedRef.current
    return (
      mountedRef.current &&
      !inFlightRef.current &&
      active?.method === 'ApplePay' &&
      !active.submittedToSdk &&
      active.intentId === attemptRef &&
      active.cardToken === activeTokenRef.current &&
      active.formSnapshot === checkoutSnapshotRef.current
    )
  }, [])

  const handleOceanProcessing = useCallback(
    (processing: boolean) => {
      oceanProcessingRef.current = processing
      setOceanProcessing(processing)
      if (processing) {
        inFlightRef.current = true
        if (activeEmbeddedRef.current && !activeEmbeddedRef.current.submittedToSdk) {
          activeEmbeddedRef.current = { ...activeEmbeddedRef.current, submittedToSdk: true }
          saveEmbeddedHandoff(activeEmbeddedRef.current, true)
          setActiveEmbeddedIntent(activeEmbeddedRef.current)
        }
      } else {
        inFlightRef.current = false
      }
    },
    [saveEmbeddedHandoff]
  )

  const handleGatewayRedirect = useCallback(() => {
    const active = activeEmbeddedRef.current
    if (active?.submittedToSdk && !cardDraftBlockedRef.current) {
      const redirectSessionCycle = sessionCycleRef.current
      flow.draft.cancelDebounce()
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
  }, [flow.draft, saveEmbeddedHandoff])

  const handleOceanPaymentComplete = useCallback(() => {
    void verifyActiveEmbeddedIntent()
  }, [verifyActiveEmbeddedIntent])

  const handleOceanDeclinedOrError = useCallback(
    (_message: string, options?: { clearAttempt?: boolean }) => {
      const active = activeEmbeddedRef.current
      if (!active) return
      if (active.method === 'ApplePay' && !active.submittedToSdk && !options?.clearAttempt) {
        safeTrackPaymentAttemptFailed?.({
          orderSource: cardOrderSourceRef.current,
          provider: 'ocean_applepay',
          failureStage: 'wallet_closed',
          failureCode: 'wallet_closed',
          amountCents: active.amountCents,
          currency: active.currencyCode,
          attemptScopeKey: active.cardNo ? `card:${active.cardNo}` : undefined,
          ...(cardAuthStateRef.current ? { authState: cardAuthStateRef.current } : {}),
        })
        discardUnsubmittedEmbeddedIntent()
        setSubmitError('Apple Pay sheet was closed. Choose a payment method to try again.')
        return
      }
      const isValidation = /card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty/i.test(
        _message
      )
      void verifyActiveEmbeddedIntent(
        undefined,
        false,
        options?.clearAttempt
          ? 'decline'
          : active.method === 'ApplePay'
            ? 'wallet_closed'
            : isValidation
              ? 'validation'
              : 'error'
      )
    },
    [discardUnsubmittedEmbeddedIntent, setSubmitError, verifyActiveEmbeddedIntent]
  )

  const handleSelectProvider = useCallback(
    (next: CustomProvider, meta?: { isFallback?: boolean }) => {
      if (!meta?.isFallback) {
        safeTrackPaymentMethodSelected?.({
          orderSource: cardOrderSourceRef.current,
          nextProvider: next,
          previousProvider: providerRef.current,
        })
        userInteractedRef.current = true
        flow.draft.markEdited()
        restoredProviderRef.current = next
      }
      discardUnsubmittedEmbeddedIntent()
      setProvider(next)
      setSubmitError(null)
      if (!meta?.isFallback) setMethodFallbackNotice(null)
    },
    [discardUnsubmittedEmbeddedIntent, flow.draft, setSubmitError]
  )

  // Billing-country eligibility auto-fallback (matches PaymentMethodSelector rules)
  useEffect(() => {
    if (!applePayChecked || !card) return
    const currentStillSelectable = availableChannels.some(
      (channel) => channel.id === provider && !channel.blocked
    )
    if (currentStillSelectable) return
    const fallback = resolveFallbackCardProvider(availableChannels)
    const normalizedCurrency = (card.currency_code || 'usd').trim().toUpperCase()
    const countryCode = effectiveBillingCountry.toUpperCase()
    const policy = card.payment_policy
    const installmentCountryDisqualified =
      (provider === 'klarna' || provider === 'afterpay') &&
      Boolean(policy) &&
      policy?.methods?.[provider]?.enabled === true &&
      !policy.ocean_sandbox &&
      (policy.installment_currencies ?? [])
        .map((c) => c.trim().toUpperCase())
        .includes(normalizedCurrency) &&
      !(policy.installment_countries ?? [])
        .map((c) => c.trim().toUpperCase())
        .includes(countryCode)

    if (installmentCountryDisqualified) {
      const fromLabel = formatCardProviderName(provider)
      setMethodFallbackNotice(
        fallback
          ? `${fromLabel} is only available for US billing addresses in USD. We switched your payment method to ${formatCardProviderName(fallback)}.`
          : `${fromLabel} is only available for US billing addresses in USD.`
      )
    }
    if (fallback && fallback !== provider) {
      handleSelectProvider(fallback, { isFallback: true })
    }
  }, [
    applePayChecked,
    availableChannels,
    card,
    effectiveBillingCountry,
    handleSelectProvider,
    provider,
  ])

  const editAddress = (
    kind: 'shipping' | 'billing',
    key: keyof CardPaymentAddressFormState,
    value: string
  ) => {
    userInteractedRef.current = true
    flow.draft.markEdited()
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
    const nextErrs = kind === 'shipping' ? nextCheck.shippingErrors : nextCheck.billingErrors
    update(nextAddr)
    validation.markChanged(addressFieldDomId('card', kind, key), Boolean(nextErrs[key]))
    if (key === 'country_code') {
      validation.clearFields([addressFieldDomId('card', kind, 'province')])
      const nextBillingCountry =
        (sameAddress && kind === 'shipping') || (!sameAddress && kind === 'billing')
          ? value.trim().toUpperCase()
          : effectiveBillingCountry.toUpperCase()
      if (nextBillingCountry === 'US') setMethodFallbackNotice(null)
    }
    discardUnsubmittedEmbeddedIntent()
    setSubmitError(null)
  }

  const applySavedAddress = (addr: AccountAddress) => {
    userInteractedRef.current = true
    flow.draft.markEdited()
    const nextShipping = accountAddressToFormShape(addr)
    setShipping(nextShipping)
    validation.clearFields(buildOrderedAddressIds('card', 'shipping'))
    if (sameAddress) {
      effectiveBillingCountryRef.current = nextShipping.country_code.trim() || 'US'
      if (nextShipping.country_code.trim().toUpperCase() === 'US') {
        setMethodFallbackNotice(null)
      }
    }
    discardUnsubmittedEmbeddedIntent()
    setSubmitError(null)
  }

  const itemById = useMemo(() => {
    const map = new Map<string, PublicPaymentCardItem>()
    for (const item of card?.items ?? []) map.set(paymentTargetId(item), item)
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
    if (conflicts.length === 0) return { hasRecoverable: false, hasNonRecoverable: false }
    let hasRecoverable = false
    let hasNonRecoverable = false
    for (const c of conflicts) {
      const item = c.custom_order_id ? itemById.get(c.custom_order_id) : undefined
      if (item?.allow_customer_deselect) hasRecoverable = true
      else hasNonRecoverable = true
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

  const isShippingConflictBlockingCurrentSelection = selectedConflictedShippingItems.length > 0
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
      unallocatedCapture ||
      hardLockedPending
    ) {
      return
    }
    const targetId = paymentTargetId(item)
    discardUnsubmittedEmbeddedIntent()
    setSubmitError(null)
    setConflicts((prev) => prev.filter((c) => c.custom_order_id !== targetId))
    setSelectedIds((prev) =>
      prev.includes(targetId) ? prev.filter((id) => id !== targetId) : [...prev, targetId]
    )
  }

  const handleCheckCardStatus = async () => {
    if (submitting || oceanProcessing || verifyingEmbedded || !activeTokenRef.current) return
    await loadCard(false, activeTokenRef.current)
  }

  const handleDepositBriefFieldChange = (field: SelfServeDepositBriefField, value: string) => {
    userInteractedRef.current = true
    flow.draft.markEdited()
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
      isTerminalCardState(card) ||
      inFlightRef.current ||
      activeEmbeddedRef.current?.submittedToSdk ||
      submitting ||
      oceanProcessingRef.current ||
      unallocatedCapture ||
      hardLockedPending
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
    if (!check.ok || fieldError || !contactValidation.normalized) {
      safeTrackPaymentAttemptFailed?.({
        orderSource: cardOrderSource,
        provider: currentProvider,
        failureStage: 'client_validation',
        failureCode:
          mapValidationFieldToFailureCode?.(check.issues[0]?.id ?? null) ?? 'invalid_form',
        amountCents: expectedTotalCents,
        currency: currentCard.currency_code,
        attemptScopeKey: currentCard.card_no
          ? `card:${currentCard.card_no}`
          : depositProduct
            ? `deposit:${depositProduct.id}`
            : undefined,
        ...(cardAuthState ? { authState: cardAuthState } : {}),
      })
      return
    }

    const briefValidation =
      !currentToken && depositProduct ? validateSelfServeDepositBrief(depositBrief) : null
    if (briefValidation && !briefValidation.valid) {
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'custom_deposit',
        provider: currentProvider,
        failureStage: 'client_validation',
        failureCode: 'invalid_deposit_brief',
        amountCents: expectedTotalCents,
        currency: currentCard.currency_code,
        attemptScopeKey: depositProduct ? `deposit:${depositProduct.id}` : undefined,
        authState: cardAuthState ?? 'guest',
      })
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
        revealCheckoutControl(document.getElementById(briefFieldIdMap[firstBriefField]))
      }
      return
    }
    if (briefValidation) setDepositBriefErrors({})

    if (currentSelectedIds.length === 0) return
    if (!hasSelectableProvider) {
      setSubmitError(
        'No online payment methods are currently available for this selection. Please adjust your selection or contact your jewelry advisor.'
      )
      return
    }
    if (!selectedProviderIsAvailable) {
      setSubmitError('This payment method is currently unavailable. Please choose another payment option.')
      return
    }
    if (currentProvider === 'ocean_card' && optedInOceanMode === 'embedded' && !inlineCard) {
      revealCheckoutControl(document.getElementById('card-ocean-panel'))
      return
    }

    const normalizedContact: CardPaymentContactV1 = contactValidation.normalized
    const shippingAddressPayload: CardPaymentAddress = normalizedContact.shipping_address
    const submitDraftSnapshot: CheckoutDraft = {
      email,
      shipping,
      sameAddress,
      orderNotificationConsent,
      saveAddressToAccount,
      ...(!sameAddress ? { billing } : {}),
      provider: currentProvider,
      ...(depositProduct ? { depositBrief } : {}),
    }
    flow.draft.cancelDebounce()

    setMethodFallbackNotice(null)
    // An explicit new submission owns the UI. A late verification must not
    // release its single-flight guard or reset its secure frame.
    if (verifyingEmbeddedRef.current) {
      verifySeqRef.current += 1
      verifyingEmbeddedRef.current = false
      setVerifyingEmbedded(false)
    }
    inFlightRef.current = true
    const seq = ++submitSeqRef.current
    const submitSessionCycle = sessionCycleRef.current
    setSubmitting(true)
    setConflicts([])

    let attemptScope = ''
    let returnRef = ''

    try {
      if (offerSaveAddress && saveAddressToAccount) {
        const saved = await saveAddressToAccountQuietly(shippingAddressPayload, {
          createAddress: createAccountAddress,
        })
        if (
          !mountedRef.current ||
          submitSeqRef.current !== seq ||
          sessionCycleRef.current !== submitSessionCycle
        ) {
          return
        }
        if (saved) {
          setSavedAddresses((prev) => upsertSavedAccountAddress(prev, saved))
        }
      }

      if (!currentToken && depositProduct) {
        const sanitizedBrief = briefValidation?.sanitized ?? {}
        const signedInEmail = signedInEmailRef.current
        const preferMemberEndpoint =
          Boolean(signedInEmail) &&
          signedInEmail!.trim().toLowerCase() === normalizedContact.email.trim().toLowerCase()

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
              !areSelfServeAttemptSnapshotsEqual(depositLastSnapshotRef.current, currentSnapshot))
          if (mustRotateKey) depositAttemptKeyRef.current = generateSelfServeIdempotencyKey()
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
              safeTrackPaymentAttemptFailed?.({
                orderSource: 'custom_deposit',
                provider: currentProvider,
                failureStage: 'session_init',
                failureCode: classifySessionInitFailureCode?.(guestErr) ?? 'session_error',
                amountCents: expectedTotalCents,
                currency: currentCard.currency_code,
                attemptScopeKey: depositProduct ? `deposit:${depositProduct.id}` : undefined,
                authState: 'guest',
              })
              setSubmitError(guestClassified.message)
              return
            }
          } else {
            if (!classified.preserveIdempotencyKey) {
              depositAttemptKeyRef.current = null
              depositLastSnapshotRef.current = null
            }
            safeTrackPaymentAttemptFailed?.({
              orderSource: 'custom_deposit',
              provider: currentProvider,
              failureStage: 'session_init',
              failureCode: classifySessionInitFailureCode?.(depositErr) ?? 'session_error',
              amountCents: expectedTotalCents,
              currency: currentCard.currency_code,
              attemptScopeKey: depositProduct ? `deposit:${depositProduct.id}` : undefined,
              authState: preferMemberEndpoint ? 'member' : 'guest',
            })
            setSubmitError(classified.message)
            return
          }
        }

        if (!mountedRef.current || submitSeqRef.current !== seq) return
        const verifiedDeposit = validateSelfServeDepositResponse(rawDepositResponse)
        if (!verifiedDeposit.ok) {
          safeTrackPaymentAttemptFailed?.({
            orderSource: 'custom_deposit',
            provider: currentProvider,
            failureStage: 'session_init',
            failureCode: 'session_error',
            amountCents: expectedTotalCents,
            currency: currentCard.currency_code,
            attemptScopeKey: depositProduct ? `deposit:${depositProduct.id}` : undefined,
            authState: preferMemberEndpoint ? 'member' : 'guest',
          })
          setSubmitError(
            'We received an unexpected checkout response. No payment was charged — please try again.'
          )
          return
        }

        const issuedCardToken = verifiedDeposit.data.card_token
        await saveCheckoutDraft(
          'card',
          issuedCardToken,
          submitDraftSnapshot,
          () =>
            mountedRef.current &&
            submitSeqRef.current === seq &&
            sessionCycleRef.current === submitSessionCycle
        )
        if (
          !mountedRef.current ||
          submitSeqRef.current !== seq ||
          sessionCycleRef.current !== submitSessionCycle
        ) {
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

        if (
          !mountedRef.current ||
          submitSeqRef.current !== seq ||
          sessionCycleRef.current !== submitSessionCycle
        ) {
          return
        }

        const loadedSelectedIds = loadedCard.items.map(paymentTargetId)
        activeTokenRef.current = issuedCardToken
        setIssuedToken(issuedCardToken)
        setCard(loadedCard)
        setSelectedIds(loadedSelectedIds)
        try {
          window.history.replaceState(window.history.state, '', verifiedDeposit.payPath)
        } catch {
          // Ignore restricted history APIs in embedded WebViews.
        }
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
          loadedCard.currency_code.toLowerCase() !== depositProduct.currencyCode.toLowerCase()
        ) {
          setSubmitError(
            'The deposit amount was updated. Please review the new total and click Pay again to continue.'
          )
          return
        }

        const loadedEmbedded = resolveCardEmbeddedCapabilities({
          policy: loadedCard.payment_policy,
          applePaySupported,
        })
        optedInOceanMode =
          currentProvider === 'ocean_card' && loadedEmbedded.cardEnabled && Boolean(inlineCard)
            ? 'embedded'
            : currentProvider === 'ocean_applepay' && loadedEmbedded.applePayEnabled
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
        })
      }

      if (!currentToken) {
        setSubmitError('Unable to prepare your deposit checkout right now. Please try again.')
        return
      }

      const submitOrderSource =
        resolveCardOrderSource?.({
          isPendingDeposit: false,
          isSingleCustomDeposit:
            Boolean(depositProduct) ||
            (currentCard.items.length === 1 &&
              !currentCard.items.some(isShippingFeeBillItem) &&
              !currentCard.items.some(isFlowMilestoneItem) &&
              (currentCard.items[0]?.item_kind === 'new_draft_deposit' ||
                (currentCard.items[0]?.item_kind as string | undefined) === 'draft_deposit')),
          cardId: (currentCard as PublicPaymentCard & { id?: string }).id,
          isShippingOnly:
            currentCard.items.some(isShippingFeeBillItem) &&
            currentCard.items.every(isShippingFeeBillItem),
          isMixed:
            currentCard.items.some(isShippingFeeBillItem) &&
            currentCard.items.some((item) => !isShippingFeeBillItem(item)),
          hasFlowMilestone: currentCard.items.some(isFlowMilestoneItem),
        }) ?? 'custom_card'
      const submitAuthState: PaymentAuthState | undefined =
        submitOrderSource === 'custom_deposit'
          ? currentCard.requires_matching_email
            ? 'guest'
            : depositProduct
              ? signedInEmailRef.current &&
                signedInEmailRef.current.trim().toLowerCase() ===
                  normalizedContact.email.trim().toLowerCase()
                ? 'member'
                : 'guest'
              : 'member'
          : undefined
      safeTrackPaymentSubmit?.({
        kind: 'custom',
        orderSource: submitOrderSource,
        provider: currentProvider,
        amountCents: expectedTotalCents,
        currency: currentCard.currency_code,
        attemptScopeKey: currentCard.card_no
          ? `card:${currentCard.card_no}`
          : depositProduct
            ? `deposit:${depositProduct.id}`
            : undefined,
        carryOverAttemptScopeKey: depositProduct ? `deposit:${depositProduct.id}` : undefined,
        ...(submitAuthState ? { authState: submitAuthState } : {}),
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
        returnPath = buildSafeReturnPath('card', undefined, { cardToken: currentToken })
      } catch (err) {
        setSubmitError(describeStoreError(err))
        return
      }

      const intentPayload: CreateCardPaymentIntentPayload &
        Pick<CardPaymentIntentRequest, 'contact_version' | 'email' | 'same_address' | 'shipping_address'> = {
        contact_version: 1,
        email: normalizedContact.email,
        same_address: normalizedContact.same_address,
        shipping_address: shippingAddressPayload,
        ...(normalizedContact.same_address ? {} : { billing_address: normalizedContact.billing_address }),
        payment_provider: currentProvider as CardPaymentChannel,
        ...(optedInOceanMode === 'embedded' && currentProvider === 'ocean_card'
          ? { ocean_card_mode: 'embedded' as const }
          : {}),
        ...(optedInOceanMode === 'embedded' && currentProvider === 'ocean_applepay'
          ? { ocean_applepay_mode: 'embedded' as const, defer_wallet: true as const }
          : {}),
        terms_accepted: true as const,
        payment_mode: isOceanInstallmentProvider(currentProvider) ? 'installment' : 'partial',
        currency_code: currentCard.currency_code,
        selected_order_ids: sortedSelected,
        idempotency_key: idempotencyKey,
        return_path: returnPath,
        order_notification_consent: orderNotificationConsent,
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

      if (
        intent.status === 'expired' ||
        intent.status === 'cancelled' ||
        intent.status === 'failed' ||
        (intent.status === 'pending_gateway' && !intent.session && !intent.ocean_session)
      ) {
        await verifyActiveEmbeddedIntent({
          cardToken: currentToken,
          cardNo: currentCard.card_no,
          intentId: intent.id,
          returnRef: intent.return_ref?.trim() || '',
          localAttemptRef: returnRef,
          method: currentProvider,
        })
        return
      }

      const effectiveRef = intent.return_ref?.trim() || returnRef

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
        // Safe to ignore in restricted social WebViews.
      }

      if (isCapturedNeedsReviewIntent(intent)) {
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

      if (intent.status === 'settled' || intent.status === 'captured_pending_allocation') {
        window.location.assign(`/pay/return?ref=${encodeURIComponent(effectiveRef)}&target=card`)
        return
      }

      if (intent.status === 'pending_gateway') {
        const openProviderCheckout = async (navigate: () => void) => {
          const currentGuard = () =>
            mountedRef.current &&
            submitSeqRef.current === seq &&
            activeTokenRef.current === currentToken &&
            sessionCycleRef.current === submitSessionCycle &&
            !cardDraftBlockedRef.current
          await flow.draft.persistNow(submitDraftSnapshot, currentGuard, undefined, {
            kind: 'card',
            target: currentToken,
          })
          if (!currentGuard()) return
          const handoff = intent.return_ref && {
            ref: effectiveRef,
            intentId: intent.id,
            attemptRef: returnRef,
          }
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
            throw new Error('Blocked unverified Oceanpayment redirect URL from payment session.')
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
              setSubmitError('Your payment details changed. Please review your details and try again.')
              return
            }
            if (
              optedInOceanMode !== 'embedded' ||
              !intent.id ||
              !intent.return_ref?.trim() ||
              !intent.intent_no ||
              intent.payment_provider !== currentProvider ||
              session.method !== method ||
              fields.methods !== method ||
              intent.amount_cents !== expectedTotalCents ||
              intent.currency_code.toLowerCase() !== currentCard.currency_code.toLowerCase() ||
              fields.order_amount !== formatCentsToMajorString(expectedTotalCents) ||
              fields.order_currency !== currentCard.currency_code.toUpperCase() ||
              fields.order_number !== intent.intent_no
            ) {
              setSubmitError('Unable to verify the secure payment session. Please refresh and try again.')
              return
            }
            if (sandbox !== embeddedSandbox) {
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
              deferred: session.deferred,
              startedAt,
              submittedToSdk: !isWallet,
            }
            const stillValidEmbedded = () =>
              mountedRef.current &&
              submitSeqRef.current === seq &&
              activeTokenRef.current === currentToken &&
              sessionCycleRef.current === submitSessionCycle &&
              !cardDraftBlockedRef.current
            await flow.draft.persistNow(submitDraftSnapshot, stillValidEmbedded, undefined, {
              kind: 'card',
              target: currentToken,
            })
            if (!stillValidEmbedded()) return
            saveEmbeddedHandoff(active, active.submittedToSdk)
            activeEmbeddedRef.current = active
            setActiveEmbeddedIntent(active)
            if (!isWallet && !inlineCard?.submit(fields, sandbox)) {
              safeTrackPaymentAttemptFailed?.({
                orderSource: submitOrderSource,
                provider: currentProvider,
                failureStage: 'session_init',
                failureCode: 'session_error',
                amountCents: expectedTotalCents,
                currency: currentCard.currency_code,
                attemptScopeKey: currentCard.card_no ? `card:${currentCard.card_no}` : undefined,
                ...(submitAuthState ? { authState: submitAuthState } : {}),
              })
              setInlineError(true)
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
              (typeof session.sandbox === 'boolean' ? resolveOceanCheckoutUrl(session.sandbox) : '')
            if (actionUrl) {
              const { fields } = session
              await openProviderCheckout(() =>
                submitOceanCheckoutForm(fields, { mode: 'hosted', actionUrl })
              )
              return
            }
          }
        } else {
          const approvalUrl = session?.approval_url
          if (approvalUrl) {
            if (!isAllowedPaypalEndpoint(approvalUrl)) {
              throw new Error('Blocked unverified PayPal checkout URL from payment session.')
            }
            await openProviderCheckout(() => window.location.assign(approvalUrl))
            return
          }
        }
      }

      setSubmitError('Your checkout session is not ready yet. Please wait a moment and click Pay again.')
    } catch (err) {
      if (
        !mountedRef.current ||
        submitSeqRef.current !== seq ||
        activeTokenRef.current !== currentToken
      ) {
        return
      }
      const catchOrderSource = cardOrderSourceRef.current
      const catchAuthState = cardAuthStateRef.current
      const catchScopeKey = currentCard.card_no
        ? `card:${currentCard.card_no}`
        : depositProduct
          ? `deposit:${depositProduct.id}`
          : undefined
      if (err instanceof StoreApiError) {
        if (err.code === 'PAYMENT_PENDING') {
          await loadCard(false, currentToken)
          if (mountedRef.current && activeTokenRef.current === currentToken && submitSeqRef.current === seq) {
            setSubmitError('We’re checking your previous payment. Please try again shortly.')
          }
          return
        }
        if (err.code !== 'UNALLOCATED_NEEDS_REFUND') {
          safeTrackPaymentAttemptFailed?.({
            orderSource: catchOrderSource,
            provider: currentProvider,
            failureStage: 'session_init',
            failureCode: classifySessionInitFailureCode?.(err) ?? 'session_error',
            amountCents: expectedTotalCents,
            currency: currentCard.currency_code,
            attemptScopeKey: catchScopeKey,
            ...(catchAuthState ? { authState: catchAuthState } : {}),
          })
        }
        if (err.code === 'SHIPPING_BILL_NOT_PAYABLE') {
          const selectedShippingIds = currentCard.items
            .filter(
              (item) =>
                isShippingFeeBillItem(item) && currentSelectedIds.includes(paymentTargetId(item))
            )
            .map(paymentTargetId)
          const mergedConflictedIds = Array.from(
            new Set([...conflictedShippingIdsRef.current, ...selectedShippingIds])
          ).sort()
          saveShippingConflictLock(currentToken, {
            conflictedShippingIds: mergedConflictedIds,
            created_at: new Date().toISOString(),
          })
          conflictedShippingIdsRef.current = mergedConflictedIds
          setConflictedShippingIds(mergedConflictedIds)
        }
        if (err.code === 'UNALLOCATED_NEEDS_REFUND') {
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
          clearCardPaymentAttempt(attemptScope, inMemoryAttemptsRef.current, { returnRef })
        }
        if (err.code === 'COMBINED_PAYMENT_CONFLICT' && err.conflicts?.length) {
          setConflicts(err.conflicts)
        }
      } else {
        safeTrackPaymentAttemptFailed?.({
          orderSource: catchOrderSource,
          provider: currentProvider,
          failureStage: 'session_init',
          failureCode: classifySessionInitFailureCode(err),
          amountCents: expectedTotalCents,
          currency: currentCard.currency_code,
          attemptScopeKey: catchScopeKey,
          ...(catchAuthState ? { authState: catchAuthState } : {}),
        })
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
    isSelfServeDepositReceipt(card?.receipt, (card?.deselected_order_ids ?? []).length)

  if (loading) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutLoadingState
          title="Preparing Your Payment Card…"
          subtitle="Loading your custom jewelry details from 365D4U Studio."
        />
      </PageContainer>
    )
  }

  if (loadError || !card) {
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          eyebrow="Concierge Payment Card"
          title={
            loadError?.status === 404
              ? 'Payment Card Unavailable'
              : 'Unable to Load Payment Card'
          }
          body={
            loadError?.message ||
            'Please contact your 365D4U jewelry advisor for a fresh payment card link.'
          }
          actions={
            <>
              <Button variant="secondary" onClick={handleCheckCardStatus} className="w-full sm:w-auto">
                Try Again
              </Button>
              <ButtonLink href="/account/products" variant="primary" className="w-full sm:w-auto">
                View My Custom Orders
              </ButtonLink>
            </>
          }
        />
      </PageContainer>
    )
  }

  if (unallocatedCapture) {
    const publicUnallocatedRef = !isInternalPaymentRef(unallocatedCapture.reference)
      ? unallocatedCapture.reference
      : null
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          testId="card-unallocated-capture"
          badge={{ label: 'Payment Captured · Support Assistance', variant: 'warning' }}
          title="Payment Captured — Please Do Not Pay Again"
          body={unallocatedCapture.message}
          details={
            <div className="rounded-xl border border-[#E5E5E5] bg-[#F6F6F6] p-4 space-y-1 text-xs text-[#595959]">
              {publicUnallocatedRef ? (
                <p>
                  Reference:{' '}
                  <span className="font-semibold text-[#0B0B0B] tabular-nums">
                    {publicUnallocatedRef}
                  </span>
                </p>
              ) : null}
              <p>
                Support:{' '}
                <a
                  href={`${SITE_CONTACT_CONFIG.email.href}?subject=${encodeURIComponent(publicUnallocatedRef ? `Payment Reference ${publicUnallocatedRef}` : 'Payment Support Request')}`}
                  className="font-semibold text-[#0B0B0B] underline underline-offset-4"
                >
                  {SITE_CONTACT_CONFIG.email.displayValue}
                </a>
              </p>
            </div>
          }
          actions={
            <>
              <ButtonLink href="/contact" variant="primary" className="w-full sm:w-auto">
                Contact Support
              </ButtonLink>
              <Button variant="secondary" onClick={handleCheckCardStatus} className="w-full sm:w-auto">
                Refresh Card Status
              </Button>
            </>
          }
        />
      </PageContainer>
    )
  }

  if (effectiveStatus === 'paid' || Boolean(card.receipt)) {
    return (
      <PageContainer
        maskSensitiveContent
        width={isSelfServePaidView ? 'narrow' : 'default'}
        className={isSelfServePaidView ? undefined : checkoutUI.page}
      >
        <CardPaidReceiptView
          card={card}
          itemById={itemById}
          hasShipping={cardComposition.hasShipping}
        />
      </PageContainer>
    )
  }

  if (effectiveStatus !== 'open') {
    const cardLabel = !isInternalPaymentRef(card.card_no)
      ? `Card ${card.card_no}`
      : 'This payment card'
    return (
      <PageContainer maskSensitiveContent className={checkoutUI.page}>
        <UnifiedCheckoutStatusCard
          badge={{
            label:
              effectiveStatus === 'expired'
                ? 'Link Expired'
                : effectiveStatus === 'cancelled'
                  ? 'Card Cancelled'
                  : 'Payment Processing',
            variant: 'neutral',
          }}
          title={
            effectiveStatus === 'expired'
              ? 'This Payment Card Has Expired'
              : effectiveStatus === 'cancelled'
                ? 'This Payment Card Was Cancelled'
                : 'Payment Currently Processing'
          }
          body={
            effectiveStatus === 'expired'
              ? `${cardLabel} has reached its expiration window to ensure accurate balances. Please contact your 365D4U advisor at ${SITE_CONTACT_CONFIG.email.displayValue} for a freshly issued link.`
              : effectiveStatus === 'cancelled'
                ? `${cardLabel} is no longer active. Your 365D4U advisor can send an updated link whenever you are ready.`
                : `${cardLabel} is currently being confirmed. Refresh in a moment to view your receipt.`
          }
          actions={
            <>
              <Button variant="secondary" onClick={handleCheckCardStatus} className="w-full sm:w-auto">
                Check Card Status
              </Button>
              <ButtonLink href="/account/products" variant="primary" className="w-full sm:w-auto">
                Go to My Custom Orders
              </ButtonLink>
            </>
          }
        />
      </PageContainer>
    )
  }

  const formBusy =
    submitting ||
    Boolean(activeEmbeddedIntent?.submittedToSdk) ||
    oceanProcessing ||
    hardLockedPending
  const canSubmitPayment =
    !formBusy &&
    !isShippingConflictBlockingCurrentSelection &&
    hasSelectableProvider &&
    selectedProviderIsAvailable &&
    (!embeddedCardSelected || !formReady || Boolean(inlineCard))
  const channelPayLabel =
    provider === 'ocean_card'
      ? embeddedCardSelected && formReady && !inlineCard
        ? 'Loading card form…'
        : 'Pay Securely'
      : provider === 'paypal_ppcp' || provider === 'paypal_pay_in_4'
        ? 'Proceed to PayPal'
        : provider === 'ocean_applepay'
          ? 'Continue with Apple Pay'
          : provider === 'klarna'
            ? 'Continue to Klarna'
            : provider === 'afterpay'
              ? 'Continue to Afterpay'
              : 'Pay Securely'
  const primaryPayLabel = oceanProcessing
    ? 'Processing Secure Payment…'
    : submitting
      ? 'Connecting to Secure Gateway…'
      : isShippingConflictBlockingCurrentSelection
        ? allConflictedShippingMandatory
          ? 'Replacement Card Required'
          : 'Update Selection to Continue'
        : channelPayLabel

  const applePayHosted = card.payment_policy ? card.payment_policy.applepay_hosted : true
  const hideApplePayForIosIab =
    applePayChecked && !applePayHosted && !applePaySupported && isIosInApp

  const unifiedMethods: UnifiedPaymentOptionItem[] = availableChannels.map((channel) => ({
    id: channel.id,
    label:
      card.payment_policy?.labels?.[channel.id]?.trim() ||
      CARD_CHANNEL_META[channel.id].label,
    logoProvider: CARD_CHANNEL_META[channel.id].logoProvider,
    isCard: channel.id === 'ocean_card',
    isApplePay: channel.id === 'ocean_applepay',
    available: !channel.blocked,
    radioTestId: `card-payment-method-${channel.id}`,
    detailNote: CARD_CHANNEL_META[channel.id].detailNote,
  }))

  const pageTitle = cardComposition.isShippingOnly
    ? cardComposition.allShippingUpgrades
      ? 'Review Your Logistics Upgrade'
      : 'Review Your Shipping Fee'
    : cardComposition.isMixed
      ? 'Review Your Order & Shipping'
      : cardComposition.isSingleCustomDeposit
        ? 'Custom Deposit'
        : 'Review Your Order'

  const handleFormSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void handleSubmitPayment()
  }

  return (
    <UnifiedCheckoutLayout
      testId="card-open-checkout"
      title={pageTitle}
      titleDetail={
        card.masked_customer_email ? <>Order for {card.masked_customer_email}</> : undefined
      }
      titleAccessory={
        countdown ? (
          <Badge variant="neutral" className="shrink-0 py-1 px-3">
            <span className="h-1.5 w-1.5 rounded-full bg-[#0B0B0B]" />
            <span className="tabular-nums">{countdown}</span>
          </Badge>
        ) : undefined
      }
      headSlot={
        embeddedCardCapable && !hardLockedPending && !isShippingConflictBlockingCurrentSelection ? (
          <CardResources sandbox={embeddedSandbox} />
        ) : null
      }
      banners={
        <CardStatusBanners
          isShippingConflictBlockingCurrentSelection={isShippingConflictBlockingCurrentSelection}
          allConflictedShippingMandatory={allConflictedShippingMandatory}
          submitting={submitting}
          onCheckCardStatus={handleCheckCardStatus}
          conflicts={conflicts}
          conflictSummary={conflictSummary}
          itemById={itemById}
          pendingVerification={pendingVerification}
          verifyingEmbedded={verifyingEmbedded}
          rateLimited={rateLimited}
          onVerifyPending={(pending, cancel) => void verifyActiveEmbeddedIntent(pending, cancel)}
        />
      }
      summary={
        <CardOrderSummary
          card={card}
          selectedIds={selectedIds}
          formBusy={formBusy}
          cardComposition={cardComposition}
          computedSelection={computedSelection}
          conflictByOrderId={conflictByOrderId}
          conflictedShippingIds={conflictedShippingIds}
          isShippingConflictBlockingCurrentSelection={isShippingConflictBlockingCurrentSelection}
          visibleItemsError={visibleItemsError}
          onToggleItem={toggleItem}
        />
      }
      summaryFirst
    >
      <form
        ref={formRef}
        data-testid="card-checkout-form"
        className="min-w-0 space-y-8 order-2 lg:order-none lg:col-start-1 lg:row-start-1"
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

        <UnifiedContactAddressForm
          mode="payment"
          idPrefix="card"
          sameAddressId="card-same-billing-address"
          email={email}
          emailError={visibleEmailError}
          onEmailChange={(value) => {
            emailEditedRef.current = true
            userInteractedRef.current = true
            flow.draft.markEdited()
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
          onEmailBlur={(value) => validation.markBlurred('card-email', value)}
          orderNotificationConsent={orderNotificationConsent}
          onOrderNotificationConsentChange={(checked) => {
            userInteractedRef.current = true
            flow.draft.markEdited()
            setOrderNotificationConsent(checked)
          }}
          shippingTopSlot={
            signedIn && savedAddresses.length > 0 ? (
              <SavedAddressQuickPicker
                addresses={savedAddresses}
                currentAddress={shipping}
                disabled={formBusy}
                onSelect={applySavedAddress}
              />
            ) : null
          }
          shipping={shipping}
          shippingErrors={visibleShippingErrors}
          onShippingChange={(key, value) => editAddress('shipping', key, value)}
          onShippingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('card', 'shipping', key), value)
          }
          sameAddress={sameAddress}
          onSameAddressChange={(checked) => {
            userInteractedRef.current = true
            flow.draft.markEdited()
            discardUnsubmittedEmbeddedIntent()
            setSameAddress(checked)
            if (checked) {
              validation.clearFields(buildOrderedAddressIds('card', 'billing'))
            }
            setSubmitError(null)
            const nextBillingCountry = (checked ? shipping.country_code : billing.country_code)
              .trim()
              .toUpperCase()
            if (nextBillingCountry === 'US') setMethodFallbackNotice(null)
          }}
          afterShippingToggleSlot={
            offerSaveAddress ? (
              <SaveAddressToAccountCheckbox
                id="card-save-address"
                checked={saveAddressToAccount}
                disabled={formBusy}
                onChange={(checked) => {
                  userInteractedRef.current = true
                  flow.draft.markEdited()
                  setSaveAddressToAccount(checked)
                }}
              />
            ) : null
          }
          billing={billing}
          billingErrors={visibleBillingErrors}
          onBillingChange={(key, value) => editAddress('billing', key, value)}
          onBillingBlur={(key, value) =>
            validation.markBlurred(addressFieldDomId('card', 'billing', key), value)
          }
          disabled={formBusy}
          postalRequiredMode="us_ca"
          emailMaxLength={100}
          fieldMaxLengths={CARD_ADDRESS_MAX_LENGTHS}
        />

        {isPendingDeposit ? (
          <DepositOptionalBrief
            open={depositBriefOpen}
            onToggle={setDepositBriefOpen}
            brief={depositBrief}
            errors={depositBriefErrors}
            disabled={formBusy}
            onChange={handleDepositBriefFieldChange}
          />
        ) : null}

        <UnifiedPaymentMethodSection
          sectionId="card-payment-methods"
          variant="button-radio"
          radioName="card_payment_method"
          methods={unifiedMethods}
          selectedId={provider}
          onSelect={(id) => handleSelectProvider(id as CustomProvider)}
          disabled={formBusy}
          fallbackNotice={methodFallbackNotice}
          fallbackNoticeTestId="card-method-fallback-notice"
          emptyNotice={
            <Alert variant="warning" title="Online Payment Unavailable">
              No online payment methods are currently available for this selection. Please adjust
              your selection or contact your jewelry advisor.
            </Alert>
          }
          oceanEmbedded={{
            panelId: 'card-ocean-panel',
            card: {
              enabled: embeddedCardCapable,
              panelKey: cardEpoch,
              attemptRef: `custom-card-${cardFrameScopeRef.current}-${cardEpoch}`,
              sandbox: embeddedSandbox,
              fields: EMPTY_OCEAN_FIELDS,
              inlineErrorMessage: inlineError
                ? 'Please check your card number, expiry date and security code.'
                : null,
              blockedMessage:
                embeddedCardCapable &&
                (hardLockedPending || isShippingConflictBlockingCurrentSelection)
                  ? 'Please resolve the notice above before entering your card.'
                  : null,
              fallbackCopy:
                'Continue to our secure card payment page to enter your card details.',
              onInlineCardChange: setInlineCard,
              onBeforeDispatchError: () => {
                setInlineError(true)
                safeTrackPaymentAttemptFailed?.({
                  orderSource: cardOrderSourceRef.current,
                  provider: 'ocean_card',
                  failureStage: 'client_validation',
                  failureCode: 'incomplete_card',
                  amountCents: cardRef.current?.total_amount_cents,
                  currency: cardRef.current?.currency_code,
                  attemptScopeKey: cardRef.current?.card_no
                    ? `card:${cardRef.current.card_no}`
                    : depositProduct
                      ? `deposit:${depositProduct.id}`
                      : undefined,
                  ...(cardAuthStateRef.current ? { authState: cardAuthStateRef.current } : {}),
                })
              },
              onGatewayRedirect: handleGatewayRedirect,
              onProcessingChange: handleOceanProcessing,
              onDeclinedOrError: handleOceanDeclinedOrError,
              onPaymentComplete: handleOceanPaymentComplete,
            },
            applePay: activeApplePaySession
              ? {
                  attemptRef: activeApplePaySession.intentId,
                  sandbox: activeApplePaySession.sandbox,
                  fields: activeApplePaySession.fields,
                  canSubmitApplePay,
                  walletSignature: activeApplePaySession.deferred
                    ? () =>
                        dispatchCardWallet(
                          activeTokenRef.current,
                          activeApplePaySession.intentId,
                          activeApplePaySession.returnRef
                        )
                    : undefined,
                  onGatewayRedirect: handleGatewayRedirect,
                  onDeclinedOrError: handleOceanDeclinedOrError,
                  onProcessingChange: handleOceanProcessing,
                  onPaymentComplete: handleOceanPaymentComplete,
                }
              : null,
          }}
          afterMethodsSlot={
            hideApplePayForIosIab ? (
              <p className="text-xs text-[#737373] leading-relaxed px-1">
                Prefer Apple Pay? Open this link in Safari via the menu above.
              </p>
            ) : null
          }
        />

        <UnifiedCheckoutSubmitArea
          terms={<UnifiedCheckoutTermsRow id="card-terms" />}
          errorAlert={
            submitError ? (
              <div id="card-error-message" tabIndex={-1} className="outline-none">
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
            ) : null
          }
          showValidationSummary={validation.showSummary}
          validationIssues={validation.visibleIssues}
          onJumpToFirstError={validation.jumpToFirst}
          validationSummaryTestId="card-validation-summary-bottom"
          primaryButton={
            <Button
              type="submit"
              variant="primary"
              size="lg"
              fullWidth
              loading={submitting || oceanProcessing}
              disabled={!canSubmitPayment}
              className={checkoutUI.action}
              data-checkout-submit="true"
              data-testid="card-pay-button"
            >
              {primaryPayLabel}
            </Button>
          }
        />
      </form>
    </UnifiedCheckoutLayout>
  )
}
