'use client'

import { useUnifiedPaymentFlow } from './unified/useUnifiedPaymentFlow'
import { PaymentProgress } from './unified/UnifiedPaymentReturnClient'
import { failedPayment, type PaymentView } from '@/lib/unified-payment'
import { embeddedCheckoutReturn } from '@/lib/checkout-return'

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
} from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { installmentMarket, installmentMethod, installmentUrl } from '@/lib/installments'
import { ShoppingBag } from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { checkoutUI } from './CheckoutLayout'
import {
  CheckoutFieldErrorText,
  CheckoutValidationSummaryBanner,
} from './CheckoutValidationUI'
import { useCheckoutValidation } from './useCheckoutValidation'
import {
  mergeCheckoutAddressWithDraft,
  useUnifiedCheckoutFlow,
} from './unified/useUnifiedCheckoutFlow'
import {
  UnifiedCheckoutLayout,
  UnifiedCheckoutSubmitArea,
  UnifiedCheckoutTermsRow,
} from './unified/UnifiedCheckoutLayout'
import { UnifiedContactAddressForm } from './unified/UnifiedContactAddressForm'
import {
  UnifiedPaymentMethodSection,
  type UnifiedPaymentOptionItem,
} from './unified/UnifiedPaymentMethodSection'
import { CartOrderSummary } from './unified/CartOrderSummary'
import {
  SaveAddressToAccountCheckbox,
  SavedAddressQuickPicker,
} from './SavedAddressQuickPicker'
import {
  accountAddressToCartForm,
  isCheckoutAddressEmpty,
  shouldAutoPrefillSavedBilling,
  shouldAutoPrefillSavedShipping,
  upsertSavedAccountAddress,
} from '@/lib/address-book-helpers'
import { useCart } from '@/components/cart/CartProvider'
import { CardResources, type InlineCardControl } from './OceanEmbeddedPanel'
import {
  createAccountAddress,
  fetchAccountAddresses,
  fetchAccountSession,
  type AccountAddress,
} from '@/lib/account-api'
import { readBrowserAttribution } from '@/lib/attribution'
import {
  bindCartToAccount,
  cancelCheckoutPayment,
  checkoutAddressErrors,
  checkoutEmailError,
  clearCart,
  createCheckoutPayment,
  createKlarnaHandoff,
  describeCheckoutError,
  fetchCheckoutPaymentMethods,
  fetchCheckoutReceipt,
  fetchCheckoutStatus,
  hasFreeDelivery,
  isSafePayPalRedirectUrl,
  isValidCheckoutReturnRef,
  prepareCheckoutPayment,
  quoteCheckoutDelivery,
  saveCheckoutAddress,
  selectCheckoutShippingOption,
  type PublicCheckoutAttemptView,
  type StorefrontCartAddress,
  type StorefrontCartView,
  type StorefrontPaymentMethodsResponse,
  type StorefrontProviderId,
} from '@/lib/cart-api'
import { COUNTRY_OPTIONS } from '@/lib/countries'
import {
  clearCheckoutDraft,
  clearCheckoutDraftsByKind,
  getStoredDraftGenTag,
  restoreCheckoutDraft,
  saveCheckoutDraft,
  saveCheckoutDraftKeepalive,
  subscribeDraftGenChanged,
  verifyCheckoutDraftGeneration,
  type CheckoutDraft,
} from '@/lib/checkout-draft'
import {
  ADDRESS_FIELD_ORDER,
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  normalizeCheckoutPhoneToE164,
  pickAddressVisibleErrors,
  sanitizeCardFrameMessage,
  scrollAndFocusField,
} from '@/lib/checkout-validation'
import { formatMajorDecimalCurrency, parseMajorToCents } from '@/lib/format'
import {
  classifyCardFrameFailure,
  classifySessionInitFailureCode,
  mapValidationFieldToFailureCode,
  safeTrackPaymentAttemptFailed,
  safeTrackPaymentMethodSelected,
  safeTrackPaymentSubmit,
  syncAttributionToBackend,
  trackAddShippingInfo,
  trackBeginCheckout,
} from '@/lib/tracking'
import {
  notifyCartSynced,
  submitHostedApplePay,
  StoreApiError,
  subscribeSessionChanges,
} from '@/lib/store-api'
import { SITE_CONTACT_CONFIG } from '@/content/pages/contact-config'

interface AddressFormState {
  first_name: string
  last_name: string
  company: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  country_code: string
  phone: string
}

const EMPTY_ADDRESS: AddressFormState = {
  first_name: '',
  last_name: '',
  company: '',
  address_1: '',
  address_2: '',
  city: '',
  province: '',
  postal_code: '',
  country_code: 'US',
  phone: '',
}

const EMPTY_OCEAN_FIELDS: Record<string, string> = {}

const STOREFRONT_PROVIDER_SET: ReadonlySet<string> = new Set([
  'pp_paypal_paypal',
  'pp_oceanpayment_oceanpayment',
  'pp_oceanpayment-applepay_oceanpayment',
  'pp_oceanpayment-klarna_oceanpayment',
  'pp_oceanpayment-afterpay_oceanpayment',
])

function isStorefrontProviderValue(value: unknown): value is StorefrontProviderId {
  return typeof value === 'string' && STOREFRONT_PROVIDER_SET.has(value)
}

type KlarnaReturn = {
  state: 'returning' | 'unconfirmed'
  attempt_ref: string
  cart_id: string
  provider_id: 'pp_oceanpayment-klarna_oceanpayment'
  klarna_approved?: never
  afterpay_approved?: never
}

function toAddressForm(addr?: StorefrontCartAddress | null): AddressFormState {
  if (!addr) return { ...EMPTY_ADDRESS }
  return {
    first_name: addr.first_name || '',
    last_name: addr.last_name || '',
    company: addr.company || '',
    address_1: addr.address_1 || '',
    address_2: addr.address_2 || '',
    city: addr.city || '',
    province: addr.province || '',
    postal_code: addr.postal_code || '',
    country_code: (addr.country_code || '').toUpperCase(),
    phone: addr.phone || '',
  }
}

function buildShippingAddressKey(addr?: StorefrontCartAddress | null): string {
  if (!addr) return ''
  return [
    addr.first_name ?? '',
    addr.last_name ?? '',
    addr.address_1 ?? '',
    addr.address_2 ?? '',
    addr.city ?? '',
    addr.province ?? '',
    addr.postal_code ?? '',
    (addr.country_code ?? '').toUpperCase(),
    addr.phone ?? '',
  ].join('|')
}

function addressesDiffer(
  a?: StorefrontCartAddress | null,
  b?: StorefrontCartAddress | null
): boolean {
  if (!a || !b) return false
  return (
    a.first_name !== b.first_name ||
    a.last_name !== b.last_name ||
    a.address_1 !== b.address_1 ||
    a.address_2 !== b.address_2 ||
    a.city !== b.city ||
    a.province !== b.province ||
    a.postal_code !== b.postal_code ||
    a.country_code !== b.country_code ||
    a.phone !== b.phone
  )
}

function paymentConfirmed(attempt: PublicCheckoutAttemptView) {
  return Boolean(
    (attempt.state === 'completed' && attempt.order) ||
    attempt.state === 'captured_order_pending' ||
    attempt.klarna_approved || attempt.afterpay_approved
  )
}

function clearReturnRefQueryParam() {
  if (typeof window === 'undefined') return
  try {
    const current = new URL(window.location.href)
    if (!current.searchParams.has('return_ref')) return
    current.searchParams.delete('return_ref')
    const nextUrl = current.pathname + current.search + current.hash
    window.history.replaceState(window.history.state, '', nextUrl)
  } catch {
    // Ignore history API restrictions in embedded webviews.
  }
}

const channels = {
  pp_paypal_paypal: 'paypal',
  pp_oceanpayment_oceanpayment: 'ocean_card',
  'pp_oceanpayment-applepay_oceanpayment': 'applepay_hosted',
  'pp_oceanpayment-klarna_oceanpayment': 'klarna',
  'pp_oceanpayment-afterpay_oceanpayment': 'afterpay',
} as const

export function UnifiedCartCheckoutClient() {
  const { cart } = useCart()
  const cartMetaRef = useRef(cart)
  cartMetaRef.current = cart
  const payment = useUnifiedPaymentFlow(
    { version: 1, target: { kind: 'cart', cart_id: cart?.id ?? '' } },
    {
      onSubmitError: ({ channel, error, view }) => {
        const currentCart = cartMetaRef.current
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'standard',
          provider: channel,
          failureStage: view?.status === 'failed' && view.error?.code === 'PAYMENT_FAILED'
            ? 'gateway_declined'
            : 'session_init',
          failureCode: view?.status === 'failed' && view.error?.code === 'PAYMENT_FAILED'
            ? 'declined'
            : classifySessionInitFailureCode?.(error) ?? 'session_error',
          amountCents: currentCart
            ? parseMajorToCents(currentCart.total, { allowZero: true })
            : undefined,
          currency: currentCart?.currency_code,
          attemptScopeKey: currentCart ? `cart:${currentCart.id}` : undefined,
        })
      },
    }
  )
  return <CheckoutPageClient unified={payment} />
}

export function CheckoutPageClient({ unified }: { unified?: ReturnType<typeof useUnifiedPaymentFlow> } = {}) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const {
    cart,
    cartConfirmedSeq = 0,
    cartSignalVersion = 0,
    getCartSignalVersion,
    loading: cartLoading,
    mutating: cartMutating,
    refreshCart,
    getSessionEpoch,
    beginCartWrite,
    setCartDirect,
    clearCartLocal,
    applyPromo,
    removePromo,
  } = useCart()

  const rawReturnRefParam = searchParams.get('return_ref')?.trim() || null
  const returnRefParam = isValidCheckoutReturnRef(rawReturnRefParam) ? rawReturnRefParam : null

  const [signedIn, setSignedIn] = useState(false)
  const [sessionRevokedBanner, setSessionRevokedBanner] = useState(false)
  const [accountTransientError, setAccountTransientError] = useState<string | null>(null)
  const [ownershipConflictError, setOwnershipConflictError] = useState<string | null>(null)
  const [resettingBag, setResettingBag] = useState(false)
  const [savedAddresses, setSavedAddresses] = useState<AccountAddress[]>([])
  const [saveAddressToAccount, setSaveAddressToAccount] = useState(true)
  const [draftRestoreSettledCartId, setDraftRestoreSettledCartId] = useState<string | null>(null)
  const draftRestoredShippingRef = useRef(false)
  const autoPrefilledCartKeyRef = useRef<string | null>(null)

  const [email, setEmail] = useState('')
  const [shipping, setShipping] = useState<AddressFormState>({ ...EMPTY_ADDRESS })
  const [billing, setBilling] = useState<AddressFormState>({ ...EMPTY_ADDRESS })
  const [sameAsShipping, setSameAsShipping] = useState(true)
  const [note, setNote] = useState('')
  const [includeNote, setIncludeNote] = useState(false)
  const [orderNotificationConsent, setOrderNotificationConsent] = useState(true)
  const [addressSaving, setAddressSaving] = useState(false)
  const submitInFlight = useRef(false)
  const [addressSavedMessage, setAddressSavedMessage] = useState<string | null>(null)
  const [addressError, setAddressError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})

  const [shippingError, setShippingError] = useState<string | null>(null)
  const [shippingLoading, setShippingLoading] = useState(false)

  const [paymentPolicy, setPaymentPolicy] =
    useState<StorefrontPaymentMethodsResponse | null>(null)
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(true)
  const [selectedProvider, setSelectedProvider] =
    useState<StorefrontProviderId | null>(null)
  const selectedProviderRef = useRef<StorefrontProviderId | null>(null)
  selectedProviderRef.current = selectedProvider
  const [pendingRecoveryHint, setPendingRecoveryHint] = useState(false)
  const [klarnaHandoff] = useState(createKlarnaHandoff)
  const queuedKlarnaReturn = useRef<KlarnaReturn | null>(null)
  const [cancelledKlarnaCart, setCancelledKlarnaCart] = useState<string | null>(null)
  const [pendingAttempt, setPendingAttempt] = useState<PublicCheckoutAttemptView | KlarnaReturn | null>(null)
  const [recoveryAction, setRecoveryAction] = useState<'resume' | 'check' | 'cancel' | null>(null)
  const recoveryRead = useRef(0)
  const pending = pendingAttempt && pendingAttempt.cart_id === cart?.id ? pendingAttempt : null
  const returningKlarna = pending?.state === 'returning' ? pending : null
  const [rollback, setRollback] = useState<{ cart_id: string; view: PaymentView } | null>(null)
  const projected = rollback && rollback.cart_id === cart?.id ? rollback.view : null
  const payment = unified ? unified.current : projected
  const protectedPayment = payment && !payment.safe_to_retry ? payment : null
  const hardLockedPending = !!protectedPayment || Boolean(
    pending &&
      (pending.klarna_approved ||
        pending.afterpay_approved ||
        pending.state === 'completed' ||
        pending.state === 'captured_order_pending')
  )
  const recovering = recoveryAction !== null
  const [activeAttempt, setActiveAttempt] =
    useState<PublicCheckoutAttemptView | null>(null)
  const activeAttemptRef = useRef<PublicCheckoutAttemptView | null>(null)
  activeAttemptRef.current = activeAttempt
  const [legacyInline, setLegacyInline] = useState<InlineCardControl | null>(null)
  const inlineCard = unified ? unified.inlineCard : legacyInline
  const setInlineCard = unified?.setInlineCard ?? setLegacyInline
  const [cardSdkFailed, setCardSdkFailed] = useState(false)
  const [returnNoticeDismissed, setReturnNoticeDismissed] = useState(false)
  const [sdkSubmitting, setSdkSubmitting] = useState(false)
  const sentCardRef = useRef<string | null>(null)

  const [promoCode, setPromoCode] = useState('')
  const [promoFeedback, setPromoFeedback] = useState<{
    kind: 'success' | 'error'
    text: string
  } | null>(null)

  const [confirmedGuestCartKey, setConfirmedGuestCartKey] = useState<string | null>(null)
  const [sessionEmail, setSessionEmail] = useState<string | null>(null)
  const sessionEmailRef = useRef<string | null>(null)
  sessionEmailRef.current = sessionEmail
  const [accountIdentityState, setAccountIdentityState] = useState<
    'unknown' | 'guest' | 'signed_in'
  >('unknown')
  const [cartBindSuccessKey, setCartBindSuccessKey] = useState<string | null>(null)
  const identityVersionRef = useRef(0)
  const [identityCycle, setIdentityCycle] = useState(0)
  const identityCycleRef = useRef(0)
  identityCycleRef.current = identityCycle
  const latestCartConfirmedSeqRef = useRef(cartConfirmedSeq)
  latestCartConfirmedSeqRef.current = cartConfirmedSeq
  const mountCartConfirmedSeqRef = useRef(cartConfirmedSeq)
  const beginCheckoutTrackedCycleRef = useRef<number | null>(null)

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const emitBeginCheckoutOnce = useCallback(
    (activeCart: StorefrontCartView | null, cycle: number) => {
      if (!activeCart || !activeCart.id || activeCart.items.length === 0) return
      if (beginCheckoutTrackedCycleRef.current === cycle) return
      beginCheckoutTrackedCycleRef.current = cycle

      void syncAttributionToBackend?.({ cartId: activeCart.id })

      const items = activeCart.items.map((item) => {
        const unitCents = parseMajorToCents(item.unit_price, { allowZero: true })
        return {
          item_id: item.variant_id || item.id,
          quantity: Math.max(1, item.quantity),
          ...(item.variant_sku ? { sku: item.variant_sku } : {}),
          ...(unitCents !== null && unitCents >= 0 ? { price_cents: unitCents } : {}),
        }
      })
      const totalCents = parseMajorToCents(activeCart.total, { allowZero: true })
      trackBeginCheckout?.({
        cartId: activeCart.id,
        items,
        totalCents: totalCents !== null && totalCents >= 0 ? totalCents : null,
        currency: activeCart.currency_code,
      })
    },
    []
  )

  useEffect(() => {
    if (cartConfirmedSeq > mountCartConfirmedSeqRef.current && cart?.id) {
      mountCartConfirmedSeqRef.current = cartConfirmedSeq
      setConfirmedGuestCartKey(`${identityCycle}:${cart.id}`)
    }
  }, [cartConfirmedSeq, cart?.id, identityCycle])

  const readyForTelemetry =
    !!cart?.id &&
    ((accountIdentityState === 'guest' &&
      confirmedGuestCartKey === `${identityCycle}:${cart.id}`) ||
      (accountIdentityState === 'signed_in' &&
        cartBindSuccessKey === `${identityCycle}:${cart.id}`))
  useEffect(() => {
    if (!readyForTelemetry) return
    emitBeginCheckoutOnce(cart, identityCycle)
  }, [readyForTelemetry, identityCycle, cart, emitBeginCheckoutOnce])

  const sessionChanged = useCallback(
    (epoch: number, identityVersion?: number) =>
      !mountedRef.current ||
      getSessionEpoch() !== epoch ||
      (identityVersion !== undefined &&
        identityVersionRef.current !== identityVersion),
    [getSessionEpoch]
  )

  const emailEditedRef = useRef(false)
  const draftRestoredRef = useRef(false)
  const userInteractedRef = useRef(false)
  const submitOpSeqRef = useRef(0)
  const cartSignalVersionRef = useRef(cartSignalVersion)
  cartSignalVersionRef.current = cartSignalVersion
  const getCurrentCartSignalVersion = useCallback(
    () => getCartSignalVersion?.() ?? cartSignalVersionRef.current,
    [getCartSignalVersion]
  )
  const latestAttemptRef = useRef<string | null>(null)
  const supersededAttemptRefs = useRef<Set<string>>(new Set())
  const recordActiveAttemptRef = useCallback((nextRef: string | null) => {
    const prev = latestAttemptRef.current
    if (prev && prev !== nextRef) {
      supersededAttemptRefs.current.add(prev)
    }
    latestAttemptRef.current = nextRef
  }, [])
  const ownershipConflictRef = useRef(false)
  ownershipConflictRef.current = Boolean(ownershipConflictError)
  const sessionRevokedRef = useRef(false)
  sessionRevokedRef.current = sessionRevokedBanner
  const providerManuallySelectedRef = useRef(false)
  const restoredProviderRef = useRef<StorefrontProviderId | null>(null)
  const initializedFormCartIdRef = useRef<string | null>(null)
  const cookieFallbackCartIdRef = useRef<string | null>(null)
  const latestCartRef = useRef<StorefrontCartView | null>(cart)
  latestCartRef.current = cart
  const autoBoundCartIdRef = useRef<string | null>(null)
  const autoBindInFlightCartIdRef = useRef<string | null>(null)
  const formDraftRef = useRef<CheckoutDraft>({
    email: '',
    shipping: { ...EMPTY_ADDRESS },
    sameAddress: true,
    orderNote: '',
    includeNote: false,
    orderNotificationConsent: true,
    saveAddressToAccount: true,
  })
  formDraftRef.current = {
    email,
    shipping,
    sameAddress: sameAsShipping,
    ...(!sameAsShipping ? { billing } : {}),
    ...(selectedProvider ? { provider: selectedProvider } : {}),
    orderNote: note,
    includeNote,
    orderNotificationConsent,
    saveAddressToAccount,
  }

  const applyRestoredCartDraft = useCallback(
    (draft: CheckoutDraft, activeCart: StorefrontCartView) => {
      const serverShipping = toAddressForm(activeCart.shipping_address)
      const serverBilling = toAddressForm(activeCart.billing_address)
      const resolvedEmail = draft.email?.trim() || activeCart.email || sessionEmailRef.current || ''
      if (draft.email?.trim()) {
        draftRestoredRef.current = true
      }
      if (!isCheckoutAddressEmpty(draft.shipping)) {
        draftRestoredShippingRef.current = true
      }
      setEmail(resolvedEmail)
      setShipping(mergeCheckoutAddressWithDraft(serverShipping, draft.shipping))
      setSameAsShipping(draft.sameAddress)
      if (!draft.sameAddress) {
        setBilling(mergeCheckoutAddressWithDraft(serverBilling, draft.billing))
      } else {
        setBilling({ ...EMPTY_ADDRESS })
      }
      const restoredNote = draft.orderNote ?? ''
      setIncludeNote(
        typeof draft.includeNote === 'boolean'
          ? draft.includeNote
          : Boolean(restoredNote.trim())
      )
      setNote(restoredNote)
      if (typeof draft.orderNotificationConsent === 'boolean') {
        setOrderNotificationConsent(draft.orderNotificationConsent)
      }
      if (typeof draft.saveAddressToAccount === 'boolean') {
        setSaveAddressToAccount(draft.saveAddressToAccount)
      }
      if (!providerManuallySelectedRef.current && isStorefrontProviderValue(draft.provider)) {
        restoredProviderRef.current = draft.provider
        setSelectedProvider(draft.provider)
      }
    },
    []
  )

  const claimKlarnaReturnRef = useRef<(persisted?: boolean) => void>(() => {})
  const flowEpochTagRef = useRef({ epoch: 0, identityVersion: 0 })

  const flow = useUnifiedCheckoutFlow<StorefrontProviderId>({
    resolveDraftTarget: () => {
      const id = latestCartRef.current?.id
      return id ? { kind: 'cart', target: id } : null
    },
    getDraftSnapshot: () => formDraftRef.current,
    canPersistDraft: () => {
      const currentCart = latestCartRef.current
      return Boolean(
        currentCart?.id &&
          initializedFormCartIdRef.current === currentCart.id &&
          !ownershipConflictRef.current &&
          !sessionRevokedRef.current
      )
    },
    getEpoch: () => {
      const epoch = getSessionEpoch()
      const identityVersion = identityVersionRef.current
      flowEpochTagRef.current = { epoch, identityVersion }
      return epoch * 1_000_000 + identityVersion
    },
    canCommitDraft: (target, startComposite) => {
      const startEpoch = Math.floor(startComposite / 1_000_000)
      const startIdentityVersion = startComposite % 1_000_000
      return (
        !sessionChanged(startEpoch, startIdentityVersion) &&
        latestCartRef.current?.id === target.target &&
        initializedFormCartIdRef.current === target.target &&
        !ownershipConflictRef.current &&
        !sessionRevokedRef.current
      )
    },
    canRestoreOnPageShow: () =>
      Boolean(
        !userInteractedRef.current &&
          !formDraftRef.current.email.trim() &&
          latestCartRef.current?.id &&
          initializedFormCartIdRef.current === latestCartRef.current.id
      ),
    onRestoreDraft: (restored) => {
      const latestCart = latestCartRef.current
      if (!latestCart) return
      applyRestoredCartDraft(restored, latestCart)
    },
    onPageShowPersisted: () => {
      if (unified) { setSdkSubmitting(false); return }
      if (activeAttemptRef.current) {
        setPendingAttempt(activeAttemptRef.current)
        setActiveAttempt(null)
      }
      setSdkSubmitting(false)
      setRecoveryAction(null)
      setPendingRecoveryHint(true)
      claimKlarnaReturnRef.current(true)
    },
    draftWatchDeps: [
      cart?.id,
      email,
      shipping,
      billing,
      sameAsShipping,
      note,
      includeNote,
      orderNotificationConsent,
      saveAddressToAccount,
      selectedProvider,
      ownershipConflictError,
      sessionRevokedBanner,
    ],
    draftApi: {
      save: saveCheckoutDraft,
      saveKeepalive: saveCheckoutDraftKeepalive,
      restore: restoreCheckoutDraft,
      clear: clearCheckoutDraft,
      subscribeGenChanged: subscribeDraftGenChanged,
    },
  })

  const [returnBanner, setReturnBanner] = useState<string | null>(null)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const changed = params.get('payment_changed') === '1'
    const failed = params.get('payment_failed') === '1'
    if (!changed && !failed) return
    setReturnBanner(changed
      ? 'Your shopping bag changed. Review the delivery address and total before continuing.'
      : failedPayment)
    params.delete('payment_changed')
    params.delete('payment_failed')
    const query = params.toString()
    window.history.replaceState(null, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash)
  }, [])
  const paymentSubmitting = flow.isSubmitting || !!unified?.busy
  const setPaymentSubmitting = flow.setIsSubmitting
  const paymentError = unified?.error || flow.errorMessage || (returnNoticeDismissed ? null : returnBanner)
  const clearUnifiedError = unified?.setError
  const setPaymentError = useCallback(
    (next: string | null) => {
      flow.setErrorMessage(next)
      if (!next) {
        clearUnifiedError?.('')
        setReturnBanner(null)
      }
    },
    [flow.setErrorMessage, clearUnifiedError]
  )
  const applePaySupported = flow.applePaySupported

  const clearCheckoutIdentityState = useCallback(
    (options?: { skipServerClear?: boolean }) => {
      identityVersionRef.current += 1
      submitOpSeqRef.current += 1
      latestAttemptRef.current = null
      supersededAttemptRefs.current.clear()
      flow.draft.cancelDebounce()
      flow.draft.resetDirtyState()
      if (!options?.skipServerClear) {
        clearCheckoutDraft?.()
      }
      klarnaHandoff.take()
      setSignedIn(false)
      setSessionEmail(null)
      setAccountIdentityState('unknown')
      setConfirmedGuestCartKey(null)
      setCartBindSuccessKey(null)
      mountCartConfirmedSeqRef.current = latestCartConfirmedSeqRef.current
      beginCheckoutTrackedCycleRef.current = null
      setSavedAddresses([])
      setSaveAddressToAccount(true)
      setDraftRestoreSettledCartId(null)
      draftRestoredShippingRef.current = false
      autoPrefilledCartKeyRef.current = null
      setAccountTransientError(null)
      setOwnershipConflictError(null)
      setResettingBag(false)
      setEmail('')
      setIncludeNote(false)
      setOrderNotificationConsent(true)
      setNote('')
      setShipping({ ...EMPTY_ADDRESS })
      setBilling({ ...EMPTY_ADDRESS })
      setSameAsShipping(true)
      setAddressSaving(false)
      setAddressSavedMessage(null)
      setAddressError(null)
      resetValidationRef.current()
      setShippingError(null)
      setShippingLoading(false)
      setSelectedProvider(null)
      setPaymentSubmitting(false)
      setSdkSubmitting(false)
      sentCardRef.current = null
      setPaymentError(null)
      setPendingRecoveryHint(false)
      recoveryRead.current++
      queuedKlarnaReturn.current = null
      setCancelledKlarnaCart(null)
      setPendingAttempt(null)
      setRecoveryAction(null)
      setActiveAttempt(null)
      setPromoCode('')
      setPromoFeedback(null)
      submitInFlight.current = false
      emailEditedRef.current = false
      draftRestoredRef.current = false
      userInteractedRef.current = false
      providerManuallySelectedRef.current = false
      restoredProviderRef.current = null
      initializedFormCartIdRef.current = null
      cookieFallbackCartIdRef.current = null
      autoBoundCartIdRef.current = null
      autoBindInFlightCartIdRef.current = null
    },
    [flow.draft, klarnaHandoff, setPaymentError, setPaymentSubmitting]
  )

  const handleSessionRevoked = useCallback(() => {
    clearCheckoutIdentityState()
    setSessionRevokedBanner(true)
    clearCartLocal()
  }, [clearCartLocal, clearCheckoutIdentityState])

  useEffect(() => {
    const unsubscribeSession = subscribeSessionChanges(() => {
      if (!mountedRef.current) return
      clearCheckoutIdentityState()
      setSessionRevokedBanner(false)
      setIdentityCycle((prev) => prev + 1)
    })
    const unsubscribeGen = subscribeDraftGenChanged?.(() => {
      if (!mountedRef.current) return
      clearCheckoutIdentityState({ skipServerClear: true })
      clearCartLocal()
      setSessionRevokedBanner(false)
      setIdentityCycle((prev) => prev + 1)
      void refreshCart()
    })
    return () => {
      unsubscribeSession()
      unsubscribeGen?.()
    }
  }, [clearCartLocal, clearCheckoutIdentityState, refreshCart])

  const handleStartFreshBag = useCallback(async () => {
    if (resettingBag) return
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    const activeCartId = cart?.id
    setResettingBag(true)
    try {
      await clearCart()
    } catch {
      // Clear local state regardless so shopper can immediately start fresh
    } finally {
      if (sessionChanged(epoch, identityVersion)) return
      setResettingBag(false)
      latestAttemptRef.current = null
      supersededAttemptRefs.current.clear()
      if (activeCartId) {
        clearCheckoutDraft?.({ kind: 'cart', target: activeCartId })
      } else {
        clearCheckoutDraftsByKind?.('cart')
      }
      clearCartLocal()
      setOwnershipConflictError(null)
      setPaymentError(null)
      setActiveAttempt(null)
      router.push('/shop')
    }
  }, [beginCartWrite, cart?.id, clearCartLocal, resettingBag, router, sessionChanged, setPaymentError])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      setPaymentMethodsLoading(true)
      try {
        const pm = await fetchCheckoutPaymentMethods()
        if (cancelled) return
        setPaymentPolicy(pm)
      } catch (err) {
        if (!cancelled) setPaymentError(describeCheckoutError(err))
      } finally {
        if (!cancelled) setPaymentMethodsLoading(false)
      }
    })()

    return () => {
      cancelled = true
    }
  }, [setPaymentError])

  useEffect(() => {
    let active = true
    const identityVersion = identityVersionRef.current
    const epoch = getSessionEpoch()
    void Promise.resolve(refreshCart()).then((freshCart) => {
      if (
        !active ||
        !mountedRef.current ||
        identityVersionRef.current !== identityVersion ||
        getSessionEpoch() !== epoch
      ) {
        return
      }
      if (freshCart && freshCart.id) {
        setConfirmedGuestCartKey(`${identityCycleRef.current}:${freshCart.id}`)
      }
    })
    return () => {
      active = false
    }
  }, [refreshCart, getSessionEpoch])

  useEffect(() => {
    let cancelled = false
    const identityVersion = identityVersionRef.current
    const epoch = getSessionEpoch()
    setAccountIdentityState('unknown')
    setCartBindSuccessKey(null)
    const isStale = () =>
      cancelled ||
      !mountedRef.current ||
      identityVersionRef.current !== identityVersion ||
      getSessionEpoch() !== epoch

    void (async () => {
      const [addrOutcome, sessionOutcome] = await Promise.allSettled([
        fetchAccountAddresses(),
        typeof fetchAccountSession === 'function'
          ? fetchAccountSession()
          : Promise.resolve({ authenticated: false, customer: null }),
      ])
      if (isStale()) return

      const resolvedSessionEmail =
        sessionOutcome.status === 'fulfilled' &&
        sessionOutcome.value.authenticated &&
        sessionOutcome.value.customer?.email?.trim()
          ? sessionOutcome.value.customer.email.trim()
          : null

      if (resolvedSessionEmail) {
        setSessionEmail(resolvedSessionEmail)
      }

      if (addrOutcome.status === 'fulfilled') {
        setSignedIn(true)
        setAccountIdentityState('signed_in')
        setSessionRevokedBanner(false)
        setAccountTransientError(null)
        setSavedAddresses(addrOutcome.value.addresses ?? [])
        return
      }

      const err = addrOutcome.reason
      if (err instanceof StoreApiError) {
        if (err.status === 401 && err.code === 'SESSION_REVOKED') {
          setSessionEmail(null)
          setAccountIdentityState('unknown')
          handleSessionRevoked()
          return
        }
        if (err.status === 401) {
          if (resolvedSessionEmail) {
            setSignedIn(true)
            setAccountIdentityState('signed_in')
            setSavedAddresses([])
            return
          }
          setSessionEmail(null)
          setSignedIn(false)
          setAccountIdentityState('guest')
          setSavedAddresses([])
          return
        }
        if (err.status >= 500) {
          if (resolvedSessionEmail) {
            setSignedIn(true)
            setAccountIdentityState('signed_in')
          } else {
            setAccountIdentityState('unknown')
          }
          setAccountTransientError(
            'Unable to load saved account addresses right now. You can continue below or refresh.'
          )
          return
        }
      }
      if (resolvedSessionEmail) {
        setSignedIn(true)
        setAccountIdentityState('signed_in')
      } else {
        setAccountIdentityState('unknown')
      }
      setAccountTransientError(
        'Unable to verify account status right now. You can refresh or continue below.'
      )
    })()
    return () => {
      cancelled = true
    }
  }, [identityCycle, getSessionEpoch, handleSessionRevoked])

  // Idempotent authenticated cart binding on /checkout mount/sign-in.
  useEffect(() => {
    if (!signedIn || !cart?.id) return
    const targetCartId = cart.id
    if (
      autoBoundCartIdRef.current === targetCartId ||
      autoBindInFlightCartIdRef.current === targetCartId
    ) {
      return
    }
    let cancelled = false
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    autoBindInFlightCartIdRef.current = targetCartId

    void (async () => {
      try {
        const bound = await bindCartToAccount()
        if (cancelled || sessionChanged(epoch, identityVersion)) return
        const resolvedCartId = bound.cart?.id ?? targetCartId
        autoBoundCartIdRef.current = resolvedCartId
        setCartDirect(bound.cart, epoch)
        setCartBindSuccessKey(`${identityCycle}:${resolvedCartId}`)
        notifyCartSynced()
      } catch (err) {
        if (cancelled || sessionChanged(epoch, identityVersion)) return
        if (err instanceof StoreApiError) {
          if (err.code === 'CART_OWNERSHIP_CONFLICT') {
            autoBoundCartIdRef.current = targetCartId
            setOwnershipConflictError(describeCheckoutError(err))
            return
          }
          if (err.status === 401 && err.code === 'SESSION_REVOKED') {
            autoBoundCartIdRef.current = targetCartId
            handleSessionRevoked()
            return
          }
        }
        // Transient 5xx / network error: leave autoBoundCartIdRef unset for payment-time retry.
      } finally {
        if (!cancelled && autoBindInFlightCartIdRef.current === targetCartId) {
          autoBindInFlightCartIdRef.current = null
        }
      }
    })()
    return () => {
      cancelled = true
      autoBindInFlightCartIdRef.current = null
    }
  }, [signedIn, cart?.id, identityCycle, beginCartWrite, sessionChanged, setCartDirect, handleSessionRevoked])

  // Populate address form cleanly whenever cart identity changes.
  useEffect(() => {
    if (!cart) return
    if (initializedFormCartIdRef.current === cart.id) {
      const fallbackEmail =
        (signedIn && cartBindSuccessKey === `${identityCycle}:${cart.id}` && cart.email) ||
        sessionEmail ||
        ''
      if (signedIn && fallbackEmail && !emailEditedRef.current && !draftRestoredRef.current) {
        setEmail((previous) => previous || fallbackEmail)
      }
      return
    }
    const targetCartId = cart.id
    flow.draft.cancelDebounce()
    latestAttemptRef.current = null
    supersededAttemptRefs.current.clear()
    emailEditedRef.current = false
    draftRestoredRef.current = false
    draftRestoredShippingRef.current = false
    autoPrefilledCartKeyRef.current = null
    userInteractedRef.current = false
    flow.draft.resetDirtyState()
    providerManuallySelectedRef.current = false
    restoredProviderRef.current = null
    initializedFormCartIdRef.current = targetCartId
    cookieFallbackCartIdRef.current = null
    setDraftRestoreSettledCartId(null)
    setSelectedProvider(null)
    resetValidationRef.current()
    setShippingError(null)

    setEmail(cart.email || sessionEmailRef.current || '')
    setIncludeNote(false)
    setOrderNotificationConsent(true)
    setSaveAddressToAccount(true)
    setNote('')
    setShipping(toAddressForm(cart.shipping_address))
    if (cart.billing_address && addressesDiffer(cart.shipping_address, cart.billing_address)) {
      setSameAsShipping(false)
      setBilling(toAddressForm(cart.billing_address))
    } else {
      setSameAsShipping(true)
      setBilling({ ...EMPTY_ADDRESS })
    }
  }, [cart, cartBindSuccessKey, flow.draft, identityCycle, sessionEmail, signedIn])

  const activeCartId = cart?.id ?? null
  useEffect(() => {
    if (!activeCartId) return
    if (cookieFallbackCartIdRef.current === activeCartId) return
    cookieFallbackCartIdRef.current = activeCartId
    const identityVersion = identityVersionRef.current
    const epoch = getSessionEpoch()
    let cancelled = false
    const restorePromise = restoreCheckoutDraft?.('cart', activeCartId)
    if (!restorePromise) {
      setDraftRestoreSettledCartId(activeCartId)
      return
    }
    void restorePromise
      .then((cookieDraft) => {
        const currentCart = latestCartRef.current
        if (
          cancelled ||
          sessionChanged(epoch, identityVersion) ||
          initializedFormCartIdRef.current !== activeCartId
        ) {
          return
        }
        if (
          !userInteractedRef.current &&
          cookieDraft &&
          currentCart &&
          currentCart.id === activeCartId
        ) {
          applyRestoredCartDraft(cookieDraft, currentCart)
        }
        setDraftRestoreSettledCartId(activeCartId)
      })
      .catch(() => {
        if (!cancelled && !sessionChanged(epoch, identityVersion)) {
          setDraftRestoreSettledCartId(activeCartId)
        }
      })
    return () => {
      cancelled = true
    }
  }, [activeCartId, applyRestoredCartDraft, getSessionEpoch, identityCycle, sessionChanged])

  const countryList = useMemo(() => {
    if (cart?.region_countries && cart.region_countries.length > 0) {
      return cart.region_countries
    }
    return COUNTRY_OPTIONS.map((c) => ({ iso_2: c.code, display_name: c.name }))
  }, [cart?.region_countries])

  const validationProvider = (hardLockedPending ? pending?.provider_id : null) ?? selectedProvider
  const isOceanSelected =
    validationProvider !== null && validationProvider !== 'pp_paypal_paypal'
  const deliveryReady =
    !!cart && hasFreeDelivery(cart, shipping) && !shippingError && !shippingLoading
  const validateDetails = (ocean: boolean) => {
    const shippingErrors = checkoutAddressErrors(shipping, countryList, { ocean, kind: 'shipping' })
    const billingErrors = sameAsShipping
      ? {}
      : checkoutAddressErrors(billing, countryList, { ocean, kind: 'billing' })
    return {
      shippingHasRawError: Object.keys(shippingErrors).length > 0,
      billingHasRawError: Object.keys(billingErrors).length > 0,
      rawErrorMap: {
        'checkout-email': checkoutEmailError(email, { ocean }),
        ...buildAddressErrorMap('', 'shipping', shippingErrors),
        ...buildAddressErrorMap('', 'billing', billingErrors),
        'checkout-delivery': deliveryReady
          ? null
          : shippingError || 'Complete your address to confirm free insured delivery.',
      },
    }
  }
  const { rawErrorMap, shippingHasRawError, billingHasRawError } = validateDetails(isOceanSelected)

  const orderedFieldIds = useMemo(
    () => [
      'checkout-email',
      ...buildOrderedAddressIds('', 'shipping'),
      ...(sameAsShipping ? [] : buildOrderedAddressIds('', 'billing')),
      'checkout-delivery',
    ],
    [sameAsShipping]
  )

  const validation = useCheckoutValidation(rawErrorMap, orderedFieldIds)
  resetValidationRef.current = validation.reset

  const visibleEmailError = validation.visibleErrors['checkout-email'] ?? null
  const visibleShippingErrors = useMemo(
    () => pickAddressVisibleErrors('', 'shipping', validation.visibleErrors),
    [validation.visibleErrors]
  )
  const visibleBillingErrors = useMemo(
    () =>
      sameAsShipping
        ? {}
        : pickAddressVisibleErrors('', 'billing', validation.visibleErrors),
    [sameAsShipping, validation.visibleErrors]
  )
  const visibleDeliveryError = validation.visibleErrors['checkout-delivery'] ?? null

  const formReady =
    validation.allIssues.length === 0 &&
    !ownershipConflictError &&
    initializedFormCartIdRef.current === cart?.id

  const { country_code, province, postal_code, city } = shipping
  const destination = useMemo(
    () => ({ country_code, province, postal_code, city }),
    [country_code, province, postal_code, city]
  )
  const canQuote =
    !!country_code &&
    !!city.trim() &&
    (!['US', 'CA'].includes(country_code) || !!(province.trim() && postal_code.trim()))
  const needsDelivery = !!cart?.items.length && canQuote && !hasFreeDelivery(cart, destination)
  const deliveryPaused =
    cartLoading ||
    cartMutating ||
    addressSaving ||
    paymentSubmitting ||
    sdkSubmitting ||
    recovering ||
    hardLockedPending ||
    !!ownershipConflictError
  useEffect(() => {
    if (readyForTelemetry && cart && canQuote && deliveryReady && !deliveryPaused) {
      trackAddShippingInfo?.(cart.id, cart.items, cart.shipping_methods)
    }
  }, [readyForTelemetry, cart, canQuote, deliveryReady, deliveryPaused])

  useEffect(() => {
    if (!needsDelivery || deliveryPaused || shippingError || !cart) return
    let stopped = false
    const timer = setTimeout(async () => {
      const epoch = beginCartWrite()
      const identity = identityVersionRef.current
      const stale = () => stopped || sessionChanged(epoch, identity)
      setShippingLoading(true)
      try {
        const result = await quoteCheckoutDelivery(cart, destination)
        if (stale()) return
        const free = result.shipping_options.find((o) => o.is_free && Number(o.amount) === 0)
        if (!free || result.cart.id !== cart.id) {
          setShippingError('Free shipping is unavailable for this address. Check your address or contact us.')
          return
        }
        const selected = hasFreeDelivery(result.cart, destination, free.id)
          ? result
          : await selectCheckoutShippingOption(free.id)
        if (stale()) return
        if (selected.cart.id !== cart.id || !hasFreeDelivery(selected.cart, destination, free.id)) {
          setShippingError('We could not confirm free shipping. Check your address and retry.')
          return
        }
        setCartDirect(selected.cart, epoch)
      } catch (error) {
        if (stale()) return
        if (error instanceof StoreApiError && error.code === 'SESSION_REVOKED') handleSessionRevoked()
        else setShippingError(describeCheckoutError(error))
      } finally {
        if (!stale()) setShippingLoading(false)
      }
    }, 400)
    return () => {
      stopped = true
      clearTimeout(timer)
      setShippingLoading(false)
    }
  }, [needsDelivery, deliveryPaused, shippingError, cart, destination, beginCartWrite, sessionChanged, setCartDirect, handleSessionRevoked])

  const billingCountry = (sameAsShipping ? shipping : billing).country_code
  const enabledPaymentMethods = useMemo(() => {
    if (!paymentPolicy) return []
    const order = [
      'pp_paypal_paypal',
      'pp_oceanpayment_oceanpayment',
      'pp_oceanpayment-applepay_oceanpayment',
      'pp_oceanpayment-klarna_oceanpayment',
      'pp_oceanpayment-afterpay_oceanpayment',
    ]
    return paymentPolicy.methods
      .filter((method) => {
        if (!method.enabled) return false
        if (installmentMethod(method.id)) {
          return installmentMarket(billingCountry, cart?.currency_code)
        }
        if (method.id === 'pp_oceanpayment-applepay_oceanpayment') {
          return paymentPolicy.applepay_enabled && (paymentPolicy.applepay_hosted || applePaySupported)
        }
        return true
      })
      .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
  }, [paymentPolicy, applePaySupported, billingCountry, cart?.currency_code])

  useEffect(() => {
    if (enabledPaymentMethods.length === 0) return
    const restored = restoredProviderRef.current
    if (
      !providerManuallySelectedRef.current &&
      restored &&
      enabledPaymentMethods.some((m) => m.id === restored)
    ) {
      if (selectedProvider !== restored) {
        setSelectedProvider(restored)
      }
      return
    }
    const currentStillValid = enabledPaymentMethods.some((m) => m.id === selectedProvider)
    if (!currentStillValid) {
      const firstAvailable =
        enabledPaymentMethods.find(
          (m) => applePaySupported || m.id !== 'pp_oceanpayment-applepay_oceanpayment'
        ) ?? enabledPaymentMethods[0]
      setSelectedProvider(firstAvailable.id)
    }
  }, [enabledPaymentMethods, selectedProvider, applePaySupported])

  const applySavedAddress = (addr: AccountAddress) => {
    userInteractedRef.current = true
    flow.draft.markEdited()
    const allowedSet = new Set(countryList.map((c) => c.iso_2.toUpperCase()))
    setShipping(accountAddressToCartForm(addr, allowedSet))
    validation.clearFields(buildOrderedAddressIds('', 'shipping'))
    setAddressSavedMessage(null)
    setAddressError(null)
    setShippingError(null)
  }

  // Auto-prefill default shipping address for signed-in shoppers when cart & draft shipping are empty.
  useEffect(() => {
    if (!signedIn || !cart?.id) return
    if (
      initializedFormCartIdRef.current !== cart.id ||
      draftRestoreSettledCartId !== cart.id
    ) {
      return
    }
    const scopeKey = `${identityCycle}:${cart.id}`
    if (autoPrefilledCartKeyRef.current === scopeKey) return
    if (savedAddresses.length === 0) return
    const defaultShipping = shouldAutoPrefillSavedShipping({
      savedAddresses,
      currentShipping: shipping,
      hasServerPrefill: !isCheckoutAddressEmpty(toAddressForm(cart.shipping_address)),
      draftRestored: draftRestoredShippingRef.current,
      userInteracted: userInteractedRef.current,
      isThirdParty: false,
    })
    autoPrefilledCartKeyRef.current = scopeKey
    if (!defaultShipping) return
    const allowedSet = new Set(countryList.map((c) => c.iso_2.toUpperCase()))
    setShipping(accountAddressToCartForm(defaultShipping, allowedSet))
    setShippingError(null)
  }, [
    signedIn,
    savedAddresses,
    cart,
    identityCycle,
    draftRestoreSettledCartId,
    countryList,
    shipping,
  ])

  const restoreAttempt = useCallback(
    (attempt: PublicCheckoutAttemptView, fromReturn = false) => {
      const currentCart = latestCartRef.current
      if (currentCart ? attempt.cart_id !== currentCart.id : !fromReturn) return
      // A confirmed payment takes precedence even when a shopper has just
      // started another submission while the status request was in flight.
      if (paymentConfirmed(attempt)) {
        submitOpSeqRef.current++
        setPaymentError(null)
      }
      setPendingRecoveryHint(false)
      if (attempt.state === 'completed' && attempt.order) {
        flow.setIsPaidSuccess(true)
        recordActiveAttemptRef(attempt.attempt_ref)
        clearCheckoutDraft?.({ kind: 'cart', target: attempt.cart_id })
        setPendingAttempt(attempt)
        router.replace('/checkout/success')
      } else if (attempt.state === 'captured_order_pending') {
        recordActiveAttemptRef(attempt.attempt_ref)
        setPendingAttempt(attempt)
        router.replace('/checkout/return?ref=' + encodeURIComponent(attempt.attempt_ref))
      } else if (attempt.klarna_approved || attempt.afterpay_approved) {
        recordActiveAttemptRef(attempt.attempt_ref)
        setActiveAttempt(null)
        setPendingAttempt(attempt)
      } else {
        // A background read can finish right after a failed submission.
        // Only a confirmed resolution of this attempt clears its notice.
        if (attempt.safe_to_retry) {
          sentCardRef.current = null
          if (latestAttemptRef.current === attempt.attempt_ref) setPaymentError(null)
        }
        recordActiveAttemptRef(attempt.safe_to_retry ? null : attempt.attempt_ref)
        setPendingAttempt(null)
        setActiveAttempt(null)
      }
    },
    [flow.setIsPaidSuccess, recordActiveAttemptRef, router, setPaymentError]
  )

  const claimKlarnaReturn = useCallback(
    (persisted = false) => {
      if (unified) return
      const marker = klarnaHandoff.take()
      if (!marker) return
      if (
        !persisted &&
        window.opener &&
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'navigate'
      ) {
        return
      }
      recoveryRead.current++
      queuedKlarnaReturn.current = {
        state: 'returning',
        cart_id: marker.cartId,
        attempt_ref: marker.attemptRef,
        provider_id: marker.provider,
      }
      setPendingAttempt(queuedKlarnaReturn.current)
      setPaymentError(null)
    },
    [klarnaHandoff, setPaymentError]
  )
  claimKlarnaReturnRef.current = claimKlarnaReturn
  useEffect(() => {
    claimKlarnaReturn()
  }, [claimKlarnaReturn])

  useEffect(() => {
    if (!returningKlarna) {
      if (cart?.id && pendingAttempt?.state === 'returning') {
        queuedKlarnaReturn.current = null
        setPendingAttempt(null)
      }
      return
    }
    const original = returningKlarna
    const seq = ++recoveryRead.current
    let stopped = false
    const current = () => !stopped && seq === recoveryRead.current
    const matches = (attempt: PublicCheckoutAttemptView) =>
      attempt.cart_id === original.cart_id &&
      attempt.attempt_ref === original.attempt_ref &&
      attempt.provider_id === original.provider_id
    const canCancel = (attempt: PublicCheckoutAttemptView) =>
      matches(attempt) &&
      attempt.safe_to_retry === false &&
      !attempt.klarna_approved &&
      (attempt.state === 'awaiting_provider' || attempt.state === 'expired')

    const reset = async () => {
      let latest = await fetchCheckoutStatus()
      if (!current()) return
      if (canCancel(latest) && queuedKlarnaReturn.current === original) {
        queuedKlarnaReturn.current = null
        try {
          latest = await cancelCheckoutPayment(original.attempt_ref, original.provider_id)
          if (!matches(latest)) throw new Error('Checkout attempt changed')
        } catch {
          if (!current()) return
          latest = await fetchCheckoutStatus()
        }
      }
      if (!current()) return
      queuedKlarnaReturn.current = null
      if (
        latest.cart_id !== original.cart_id ||
        canCancel(latest) ||
        (latest.safe_to_retry === true && !matches(latest))
      ) {
        throw new Error('Cancellation unconfirmed')
      }
      if (latest.safe_to_retry === true && !latest.klarna_approved) {
        setCancelledKlarnaCart(original.cart_id)
      }
      restoreAttempt(latest)
    }
    void reset().catch(() => {
      if (!current()) return
      queuedKlarnaReturn.current = null
      setPaymentError('We’re checking your previous payment. Please try again shortly.')
      supersededAttemptRefs.current.add(original.attempt_ref)
      if (latestAttemptRef.current === original.attempt_ref) {
        latestAttemptRef.current = null
      }
      setPendingRecoveryHint(false)
      setPendingAttempt(null)
    })
    return () => {
      stopped = true
    }
  }, [cart?.id, pendingAttempt, returningKlarna, restoreAttempt])

  const hasDelivery = !!cart?.shipping_methods.length
  const pendingRef = pending?.attempt_ref
  useEffect(() => {
    if (unified || returnRefParam) return
    if (
      typeof document === 'undefined' ||
      !cart?.id ||
      (!hasDelivery && !pendingRecoveryHint && !pendingRef) ||
      paymentSubmitting ||
      addressSaving ||
      activeAttempt ||
      recovering ||
      returningKlarna
    ) {
      return
    }
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      if (queuedKlarnaReturn.current?.cart_id === cart.id) return
      const seq = ++recoveryRead.current
      const epoch = getSessionEpoch()
      const identity = identityVersionRef.current
      try {
        const attempt = await fetchCheckoutStatus(pendingRef)
        if (attempt.cart_id !== cart.id) throw new Error('Checkout bag changed')
        const status = (attempt as { unified?: PaymentView }).unified
        if (!stopped && seq === recoveryRead.current && !sessionChanged(epoch, identity)) {
          setRollback(status ? { cart_id: cart.id, view: status } : null)
        }
        if (status) return
        if (seq === recoveryRead.current && !sessionChanged(epoch, identity) &&
            (!stopped || (submitInFlight.current && paymentConfirmed(attempt)))) {
          restoreAttempt(attempt)
        }
      } catch (error) {
        if (!stopped && seq === recoveryRead.current && !sessionChanged(epoch, identity) &&
            error instanceof StoreApiError && error.status === 404) setRollback(null)
        // A new bag may have no bound attempt. Report an actual failed lookup.
        if (!stopped && seq === recoveryRead.current && !sessionChanged(epoch, identity) &&
            error instanceof StoreApiError && error.code === 'PAYPAL_EVIDENCE_UNAVAILABLE') {
          setPaymentError(describeCheckoutError(error))
        }
      }
      if (!stopped && (pendingRef || projected)) timer = setTimeout(read, projected ? 5000 : 12000)
    }
    const resume = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer)
        void read()
      }
    }
    if (pendingRef && !pendingRecoveryHint) timer = setTimeout(read, 12000)
    else if (pendingRecoveryHint || cancelledKlarnaCart !== cart.id) void read()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [
    cart?.id,
    hasDelivery,
    getSessionEpoch,
    sessionChanged,
    returnRefParam,
    !!unified,
    projected?.ref,
    pendingRef,
    pendingRecoveryHint,
    addressSaving,
    activeAttempt,
    paymentSubmitting,
    recovering,
    restoreAttempt,
    cancelledKlarnaCart,
    returningKlarna,
  ])

  // One read for this exact return. Do not start the ordinary recovery read
  // concurrently or replay a provider action when the shopper returns.
  useEffect(() => {
    if (!returnRefParam) return
    let stopped = false
    const epoch = getSessionEpoch()
    const identity = identityVersionRef.current
    const current = () => !stopped && !sessionChanged(epoch, identity)
    void (async () => {
      try {
        const attempt = await fetchCheckoutStatus(returnRefParam)
        if (!current()) return
        const status = (attempt as { unified?: PaymentView }).unified
        if (status) {
          setRollback({ cart_id: attempt.cart_id, view: status })
          clearReturnRefQueryParam()
          return
        }
        if (attempt.attempt_ref === returnRefParam && paymentConfirmed(attempt) &&
            (!latestCartRef.current || attempt.cart_id === latestCartRef.current.id)) {
          restoreAttempt(attempt, true)
          if (attempt.state === 'completed' || attempt.state === 'captured_order_pending') return
        }
      } catch {
        if (!current()) return
        const receipt = await fetchCheckoutReceipt().catch(() => null)
        if (!current()) return
        if (receipt?.order?.attempt_ref === returnRefParam &&
            (!latestCartRef.current || receipt.order.cart_id === latestCartRef.current.id)) {
          submitOpSeqRef.current++
          flow.setIsPaidSuccess(true)
          router.replace('/checkout/success')
          return
        }
      }
      clearReturnRefQueryParam()
    })()
    return () => { stopped = true }
  }, [flow.setIsPaidSuccess, getSessionEpoch, restoreAttempt, returnRefParam, router, sessionChanged])

  useEffect(() => {
    if (typeof document !== 'undefined' && (paymentError || pendingRecoveryHint || activeAttempt || returningKlarna)) {
      document
        .getElementById(activeAttempt ? 'checkout-secure-form' : 'checkout-payment-notice')
        ?.scrollIntoView({ block: 'center' })
    }
  }, [activeAttempt, paymentError, pendingRecoveryHint, returningKlarna])

  type CheckoutActionGuard = {
    epoch: number
    identityVersion: number
    cartSignalVersion: number
    cartId: string
    cartRevision: string
    cartTotal: string
    cartCurrency: string
    opSeq: number
    attemptRef?: string
    isCurrent?: () => boolean
  }

  const isGuardCurrent = useCallback(
    (guard: CheckoutActionGuard) => {
      if (
        sessionChanged(guard.epoch, guard.identityVersion) ||
        getCurrentCartSignalVersion() !== guard.cartSignalVersion ||
        ownershipConflictRef.current ||
        sessionRevokedRef.current ||
        submitOpSeqRef.current !== guard.opSeq
      ) {
        return false
      }
      if (
        guard.attemptRef !== undefined &&
        latestAttemptRef.current !== null &&
        latestAttemptRef.current !== guard.attemptRef
      ) {
        return false
      }
      const currentCart = latestCartRef.current
      if (
        !currentCart ||
        currentCart.id !== guard.cartId ||
        currentCart.cart_revision !== guard.cartRevision ||
        currentCart.total !== guard.cartTotal ||
        currentCart.currency_code !== guard.cartCurrency
      ) {
        return false
      }
      return !guard.isCurrent || guard.isCurrent()
    },
    [getCurrentCartSignalVersion, sessionChanged]
  )

  const verifyPreNavigationFreshness = async (
    attempt: PublicCheckoutAttemptView,
    guard: CheckoutActionGuard,
    preSaveGenTag: string | null
  ): Promise<boolean> => {
    if (!isGuardCurrent(guard) || latestAttemptRef.current !== attempt.attempt_ref) {
      return false
    }
    const genTagToVerify = getStoredDraftGenTag?.('cart', attempt.cart_id) ?? preSaveGenTag
    const genPromise = genTagToVerify
      ? verifyCheckoutDraftGeneration?.(genTagToVerify) ?? Promise.resolve(true)
      : Promise.resolve(true)
    const statusPromise = fetchCheckoutStatus()
      .then((latest) => ({ ok: true as const, latest }))
      .catch((err) => ({ ok: false as const, err }))

    const [genOk, statusOutcome] = await Promise.all([genPromise, statusPromise])
    if (!genOk) return false
    if (statusOutcome.ok) {
      const latest = statusOutcome.latest
      if (
        latest.state === 'completed' ||
        latest.state === 'captured_order_pending' ||
        latest.klarna_approved ||
        latest.afterpay_approved
      ) {
        recordActiveAttemptRef(latest.attempt_ref)
        restoreAttempt(latest)
        return false
      }
      if (latest.attempt_ref === attempt.attempt_ref) {
        if (
          latest.cart_id !== attempt.cart_id ||
          latest.cart_revision !== attempt.cart_revision ||
          latest.provider_id !== attempt.provider_id ||
          latest.state !== 'awaiting_provider' ||
          latest.safe_to_retry === true
        ) {
          recordActiveAttemptRef(latest.safe_to_retry ? null : latest.attempt_ref)
          restoreAttempt(latest)
          return false
        }
      } else if (!supersededAttemptRefs.current.has(latest.attempt_ref)) {
        recordActiveAttemptRef(latest.safe_to_retry ? null : latest.attempt_ref)
        if (latest.cart_id === guard.cartId) {
          restoreAttempt(latest)
        }
        return false
      }
    } else if (statusOutcome.err instanceof StoreApiError) {
      if (statusOutcome.err.status === 401 && statusOutcome.err.code === 'SESSION_REVOKED') {
        handleSessionRevoked()
        return false
      }
      if (
        statusOutcome.err.code === 'ATTEMPT_NOT_FOUND' ||
        statusOutcome.err.code === 'CHECKOUT_SESSION_MISSING'
      ) {
        recordActiveAttemptRef(null)
        return false
      }
    }
    return isGuardCurrent(guard) && latestAttemptRef.current === attempt.attempt_ref
  }

  const continueAttempt = async (
    attempt: PublicCheckoutAttemptView,
    expected: string,
    guard: CheckoutActionGuard
  ) => {
    const action = attempt.action
    if (attempt.state !== 'awaiting_provider' || !action || attempt.provider_id !== expected) {
      throw new Error('Unexpected payment session')
    }
    if (
      attempt.cart_id !== guard.cartId ||
      attempt.cart_revision !== guard.cartRevision ||
      (guard.attemptRef !== undefined && attempt.attempt_ref !== guard.attemptRef)
    ) {
      if (action.kind === 'ocean_redirect' && action.method === 'Klarna') klarnaHandoff.take()
      return
    }
    const redirectDraft: CheckoutDraft = {
      ...formDraftRef.current,
      ...(isStorefrontProviderValue(expected) ? { provider: expected } : {}),
    }
    const isDraftStillCurrent = () =>
      !sessionChanged(guard.epoch, guard.identityVersion) &&
      latestCartRef.current?.id === guard.cartId &&
      !ownershipConflictRef.current &&
      !sessionRevokedRef.current
    const persistBeforeRedirect = async (): Promise<boolean> => {
      flow.draft.cancelDebounce()
      if (!isGuardCurrent(guard) || latestAttemptRef.current !== attempt.attempt_ref) {
        if (action.kind === 'ocean_redirect' && action.method === 'Klarna') klarnaHandoff.take()
        return false
      }
      const preSaveGenTag = getStoredDraftGenTag?.('cart', attempt.cart_id) ?? null
      let genChanged = false
      await flow.draft.persistNow(
        redirectDraft,
        isDraftStillCurrent,
        {
          onGenChanged: () => {
            genChanged = true
          },
        },
        { kind: 'cart', target: attempt.cart_id }
      )
      if (genChanged || !(await verifyPreNavigationFreshness(attempt, guard, preSaveGenTag))) {
        if (action.kind === 'ocean_redirect' && action.method === 'Klarna') klarnaHandoff.take()
        return false
      }
      return true
    }
    if (action.kind === 'paypal_redirect') {
      if (expected !== 'pp_paypal_paypal' || !isSafePayPalRedirectUrl(action.approval_url)) {
        throw new Error('Invalid PayPal session')
      }
      if (!(await persistBeforeRedirect())) return
      window.location.assign(action.approval_url)
      return
    }
    if (action.sandbox !== paymentPolicy?.ocean_sandbox) throw new Error('Unexpected payment environment')
    if (action.kind === 'ocean_redirect') {
      if (installmentMethod(expected) !== action.method || !installmentUrl(action.approval_url, action.sandbox)) {
        throw new Error('Invalid installment session')
      }
      if (!(await persistBeforeRedirect())) return
      if (action.method === 'Klarna') {
        setPendingAttempt(attempt)
        klarnaHandoff.save(attempt.attempt_ref, attempt.cart_id)
      }
      try {
        window.location.assign(action.approval_url)
      } catch (error) {
        if (action.method === 'Klarna') klarnaHandoff.take()
        throw error
      }
      return
    }
    const expectedProvider =
      action.method === 'ApplePay'
        ? 'pp_oceanpayment-applepay_oceanpayment'
        : 'pp_oceanpayment_oceanpayment'
    if (expected !== expectedProvider) throw new Error('Unexpected provider')
    if (action.kind === 'ocean_hosted') {
      if (action.method !== 'ApplePay') throw new Error('Unexpected Apple Pay provider')
      if (!(await persistBeforeRedirect())) return
      submitHostedApplePay(action.fields, action.sandbox)
      return
    }
    if (!(await persistBeforeRedirect())) return
    setPendingAttempt(null)
    setSelectedProvider(expectedProvider)
    setActiveAttempt(attempt)
  }

  const recover = async (action: 'resume' | 'check' | 'cancel', next?: StorefrontProviderId) => {
    const original = pending ?? activeAttempt
    if (!cart || recovering || paymentSubmitting || sdkSubmitting) return
    if (!original) return
    if (
      action === 'resume' &&
      (processing ||
        !formReady ||
        !enabledPaymentMethods.some((m) => m.id === original.provider_id) ||
        !validation.validateOnSubmit().ok)
    ) {
      return
    }
    const seq = ++recoveryRead.current
    const opSeq = ++submitOpSeqRef.current
    const epoch = getSessionEpoch()
    const identityVersion = identityVersionRef.current
    const guard: CheckoutActionGuard = {
      epoch,
      identityVersion,
      cartSignalVersion: getCurrentCartSignalVersion(),
      cartId: cart.id,
      cartRevision: cart.cart_revision,
      cartTotal: cart.total,
      cartCurrency: cart.currency_code,
      opSeq,
      attemptRef: original.attempt_ref,
      isCurrent: () => seq === recoveryRead.current,
    }
    recordActiveAttemptRef(original.attempt_ref)
    setRecoveryAction(action)
    setPaymentError(null)
    try {
      const latest =
        action === 'cancel'
          ? await cancelCheckoutPayment(original.attempt_ref, original.provider_id)
          : await fetchCheckoutStatus(original.attempt_ref)
      if (
        !isGuardCurrent(guard) ||
        latest.attempt_ref !== original.attempt_ref ||
        latest.cart_id !== cart.id ||
        latest.provider_id !== original.provider_id
      ) {
        return
      }
      restoreAttempt(latest)
      if (action === 'cancel' && latest.safe_to_retry && next) setSelectedProvider(next)
      if (
        action === 'resume' &&
        !latest.safe_to_retry &&
        latest.state === 'awaiting_provider' &&
        latest.cart_revision === cart.cart_revision &&
        latest.action
      ) {
        await continueAttempt(latest, original.provider_id, guard)
      }
    } catch (err) {
      if (!isGuardCurrent(guard)) return
      if (err instanceof StoreApiError && (err.code === 'CHECKOUT_SESSION_MISSING' || err.code === 'ATTEMPT_NOT_FOUND')) {
        try {
          const current = await fetchCheckoutStatus()
          if (!isGuardCurrent(guard)) return
          if (current.cart_id === cart.id && current.attempt_ref === original.attempt_ref) {
            restoreAttempt(current)
            if (current.safe_to_retry || current.state === 'completed' || current.state === 'captured_order_pending') {
              return
            }
          }
        } catch {
          // No verified result. Keep the payment locked.
        }
        if (isGuardCurrent(guard)) {
          setPaymentError(
            'We could not confirm this payment. Refresh checkout to check again. If you already paid, do not pay again.'
          )
        }
      } else {
        if (action === 'cancel' && activeAttempt) {
          setActiveAttempt(null)
          setPendingAttempt(original)
        }
        setPaymentError(describeCheckoutError(err))
      }
    } finally {
      if (seq === recoveryRead.current && !sessionChanged(epoch, identityVersion)) setRecoveryAction(null)
    }
  }

  const submitCard = async (attempt: PublicCheckoutAttemptView, guard: CheckoutActionGuard) => {
    const action = attempt.action
    if (
      action?.kind !== 'ocean_embedded' ||
      action.method !== 'Credit Card' ||
      action.sandbox !== paymentPolicy?.ocean_sandbox
    ) {
      throw new Error('Invalid card session')
    }
    if (
      attempt.cart_id !== guard.cartId ||
      attempt.cart_revision !== guard.cartRevision ||
      (guard.attemptRef !== undefined && attempt.attempt_ref !== guard.attemptRef)
    ) {
      return
    }
    if (sentCardRef.current === attempt.attempt_ref) {
      restoreAttempt(attempt)
      return
    }
    const cardDraft: CheckoutDraft = {
      ...formDraftRef.current,
      provider: 'pp_oceanpayment_oceanpayment',
    }
    flow.draft.cancelDebounce()
    if (!isGuardCurrent(guard) || latestAttemptRef.current !== attempt.attempt_ref) return
    const isDraftStillCurrent = () =>
      !sessionChanged(guard.epoch, guard.identityVersion) &&
      latestCartRef.current?.id === guard.cartId &&
      !ownershipConflictRef.current &&
      !sessionRevokedRef.current
    const preSaveGenTag = getStoredDraftGenTag?.('cart', attempt.cart_id) ?? null
    let genChanged = false
    await flow.draft.persistNow(
      cardDraft,
      isDraftStillCurrent,
      {
        onGenChanged: () => {
          genChanged = true
        },
      },
      { kind: 'cart', target: attempt.cart_id }
    )
    if (genChanged || !(await verifyPreNavigationFreshness(attempt, guard, preSaveGenTag))) return
    if (sentCardRef.current === attempt.attempt_ref) {
      restoreAttempt(attempt)
      return
    }
    sentCardRef.current = attempt.attempt_ref
    setActiveAttempt(attempt)
    if (!inlineCard?.submit(action.fields, action.sandbox)) {
      sentCardRef.current = null
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'standard',
        provider: 'pp_oceanpayment_oceanpayment',
        failureStage: 'session_init',
        failureCode: 'session_error',
        amountCents: parseMajorToCents(guard.cartTotal, { allowZero: true }),
        currency: guard.cartCurrency,
        attemptScopeKey: `cart:${guard.cartId}`,
      })
      setPaymentError('The secure card form changed. Please review your details and try again.')
    }
  }

  const handleCheckoutSubmit = async () => {
    if (
      !cart ||
      processing ||
      submitInFlight.current ||
      paymentMethodsLoading ||
      hardLockedPending ||
      ownershipConflictError
    ) {
      return
    }
    const provider = selectedProvider
    if (!provider || !enabledPaymentMethods.some((m) => m.id === provider)) return
    const check = validation.validateOnSubmit()
    if (!check.ok || initializedFormCartIdRef.current !== cart.id) {
      if (!check.ok) {
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'standard',
          provider,
          failureStage: 'client_validation',
          failureCode: mapValidationFieldToFailureCode?.(check.issues[0]?.id) ?? 'invalid_form',
          amountCents: parseMajorToCents(cart.total, { allowZero: true }),
          currency: cart.currency_code,
          attemptScopeKey: `cart:${cart.id}`,
        })
      }
      return
    }
    flow.draft.cancelDebounce()
    if (activeAttempt) {
      if (
        activeAttempt.provider_id === provider &&
        provider === 'pp_oceanpayment_oceanpayment' &&
        activeAttempt.cart_revision === cart.cart_revision &&
        inlineCard
      ) {
        const opSeq = ++submitOpSeqRef.current
        recordActiveAttemptRef(activeAttempt.attempt_ref)
        setPaymentError(null)
        safeTrackPaymentSubmit?.({
          orderSource: 'standard',
          provider,
          amountCents: parseMajorToCents(cart.total, { allowZero: true }),
          currency: cart.currency_code,
          attemptScopeKey: `cart:${cart.id}`,
        })
        await submitCard(activeAttempt, {
          epoch: getSessionEpoch(),
          identityVersion: identityVersionRef.current,
          cartSignalVersion: getCurrentCartSignalVersion(),
          cartId: cart.id,
          cartRevision: cart.cart_revision,
          cartTotal: cart.total,
          cartCurrency: cart.currency_code,
          opSeq,
          attemptRef: activeAttempt.attempt_ref,
        })
      }
      return
    }
    if (provider === 'pp_oceanpayment_oceanpayment' && !inlineCard) {
      const panel = document.getElementById('checkout-secure-form')
      const reloadBtn = panel?.querySelector<HTMLButtonElement>('[data-ocean-reload="true"]')
      reloadBtn?.click()
      unified?.setError('')
      setReturnNoticeDismissed(true)
      setPaymentError(
        reloadBtn
          ? 'Reloading the secure card form. Please try again in a moment or choose another payment method.'
          : 'The secure card form is still loading. Please wait a moment or choose another payment method.'
      )
      scrollAndFocusField('checkout-secure-form')
      return
    }
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    const opSeq = ++submitOpSeqRef.current
    submitInFlight.current = true
    setCancelledKlarnaCart(null)
    setAddressSaving(true)
    setAddressError(null)
    setAddressSavedMessage(null)
    setShippingError(null)
    setReturnNoticeDismissed(true)
    unified?.setError('')
    setPaymentError(null)
    setActiveAttempt(null)

    try {
      const normalizedShippingPhone = normalizeCheckoutPhoneToE164(
        shipping.phone,
        shipping.country_code
      )
      const normalizedBillingPhone = normalizeCheckoutPhoneToE164(
        billing.phone,
        billing.country_code
      )
      const res = await saveCheckoutAddress({
        email: email.trim(),
        order_note: includeNote ? note : '',
        order_notification_consent: orderNotificationConsent,
        shipping_address: { ...shipping, phone: normalizedShippingPhone },
        same_as_shipping: sameAsShipping,
        ...(sameAsShipping ? {} : { billing_address: { ...billing, phone: normalizedBillingPhone } }),
        attribution: readBrowserAttribution(),
      })
      if (sessionChanged(epoch, identityVersion)) return
      const free = res.shipping_options.find((o) => o.is_free && Number(o.amount) === 0)
      const autoSelectId =
        free && !res.cart.shipping_methods.some((m) => m.shipping_option_id === free.id) ? free.id : null
      let readyCart = res.cart
      setAddressSavedMessage(null)

      if (signedIn && saveAddressToAccount && typeof createAccountAddress === 'function') {
        try {
          const created = await createAccountAddress({
            first_name: shipping.first_name,
            last_name: shipping.last_name,
            company: shipping.company || undefined,
            address_1: shipping.address_1,
            address_2: shipping.address_2 || undefined,
            city: shipping.city,
            province: shipping.province || undefined,
            postal_code: shipping.postal_code || undefined,
            country_code: shipping.country_code,
            phone: normalizedShippingPhone,
          })
          if (sessionChanged(epoch, identityVersion)) return
          if (created?.address) {
            setSavedAddresses((prev) => upsertSavedAccountAddress(prev, created.address))
          }
        } catch (saveAddrErr) {
          if (sessionChanged(epoch, identityVersion)) return
          if (saveAddrErr instanceof StoreApiError && saveAddrErr.status === 401 && saveAddrErr.code === 'SESSION_REVOKED') {
            handleSessionRevoked()
            return
          }
          setAddressSavedMessage('Address saved for this order. We could not save it to your account.')
        }
      }

      const selectionStale = () => sessionChanged(epoch, identityVersion)
      if (autoSelectId && !selectionStale()) {
        try {
          const shipSelected = await selectCheckoutShippingOption(autoSelectId)
          if (selectionStale()) return
          readyCart = shipSelected.cart
        } catch (shipErr) {
          if (selectionStale()) return
          if (shipErr instanceof StoreApiError && shipErr.status === 401 && shipErr.code === 'SESSION_REVOKED') {
            handleSessionRevoked()
            return
          }
          setCartDirect(res.cart, epoch)
          setShippingError(describeCheckoutError(shipErr))
          return
        }
      }
      if (selectionStale()) return
      latestCartRef.current = readyCart
      setCartDirect(readyCart, epoch)
      if (!free || !hasFreeDelivery(readyCart, shipping, free.id)) {
        setShippingError('Free shipping is unavailable for this address. Check your address or contact us.')
        return
      }
      if (readyCart.total !== cart.total || readyCart.currency_code !== cart.currency_code) {
        setPaymentError('Your total has changed. Review the updated order summary before continuing.')
        return
      }
      setAddressSaving(false)
      await handleInitiatePayment(readyCart, provider, opSeq)
    } catch (err) {
      if (sessionChanged(epoch, identityVersion)) return
      if (err instanceof StoreApiError && err.status === 401 && err.code === 'SESSION_REVOKED') {
        handleSessionRevoked()
        return
      }
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'standard',
        provider,
        failureStage: 'session_init',
        failureCode: classifySessionInitFailureCode?.(err) ?? 'session_error',
        amountCents: parseMajorToCents(cart.total, { allowZero: true }),
        currency: cart.currency_code,
        attemptScopeKey: `cart:${cart.id}`,
      })
      setAddressError(describeCheckoutError(err))
    } finally {
      if (!sessionChanged(epoch, identityVersion)) {
        submitInFlight.current = false
        setAddressSaving(false)
      }
    }
  }

  const handlePromoSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const trimmed = promoCode.trim()
    if (!trimmed) return
    setPromoFeedback(null)
    setActiveAttempt(null)
    const epoch = getSessionEpoch()
    const identityVersion = identityVersionRef.current
    const res = await applyPromo(trimmed)
    if (sessionChanged(epoch, identityVersion)) return
    if (res.ok) {
      setPromoCode('')
      setPromoFeedback({ kind: 'success', text: `Promo code ${trimmed.toUpperCase()} applied.` })
    } else {
      setPromoFeedback({ kind: 'error', text: res.error })
    }
  }

  const handleRemovePromo = async (code: string) => {
    setPromoFeedback(null)
    setActiveAttempt(null)
    const epoch = getSessionEpoch()
    const identityVersion = identityVersionRef.current
    const res = await removePromo(code)
    if (sessionChanged(epoch, identityVersion)) return
    if (!res.ok) {
      setPromoFeedback({ kind: 'error', text: res.error })
    }
  }

  const handleInitiatePayment = async (
    cart: StorefrontCartView,
    selectedProvider: StorefrontProviderId,
    opSeq: number
  ) => {
    if (!submitInFlight.current || submitOpSeqRef.current !== opSeq ||
        !hasFreeDelivery(cart, shipping) || !selectedProvider || paymentSubmitting) return
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    const startCartSignalVersion = getCurrentCartSignalVersion()
    setPaymentSubmitting(true)
    setPaymentError(null)
    setPendingRecoveryHint(false)
    setActiveAttempt(null)

    let submittedCartId: string | null = null
    try {
      let confirmedCart = cart

      if (signedIn && autoBoundCartIdRef.current !== cart.id) {
        const bound = await bindCartToAccount()
        if (sessionChanged(epoch, identityVersion) || submitOpSeqRef.current !== opSeq) return
        const resolvedCartId = bound.cart?.id ?? cart.id
        autoBoundCartIdRef.current = resolvedCartId
        if (bound.cart) latestCartRef.current = bound.cart
        setCartDirect(bound.cart, epoch)
        setCartBindSuccessKey(`${identityCycle}:${resolvedCartId}`)
        notifyCartSynced()
        if (!bound.cart) return
        emitBeginCheckoutOnce(bound.cart, identityCycle)
        if (
          bound.cart.total !== cart.total ||
          bound.cart.currency_code !== cart.currency_code ||
          !hasFreeDelivery(bound.cart, shipping)
        ) {
          setPaymentError('Your shopping bag changed. Review the delivery address and total before continuing.')
          return
        }
        confirmedCart = bound.cart
      }

      const activeCartRevision = confirmedCart.cart_revision
      trackAddShippingInfo?.(confirmedCart.id, confirmedCart.items, confirmedCart.shipping_methods)
      safeTrackPaymentSubmit?.({
        orderSource: 'standard',
        provider: selectedProvider,
        amountCents: parseMajorToCents(confirmedCart.total, { allowZero: true }),
        currency: confirmedCart.currency_code,
        attemptScopeKey: `cart:${confirmedCart.id}`,
      })

      if (unified) {
        if (confirmedCart.id !== cart.id) {
          setPaymentError('Your shopping bag changed. Review the delivery address and total before continuing.')
          return
        }
        await unified.submit({
          channel: channels[selectedProvider],
          cancel_path: '/checkout',
          order_notification_consent: orderNotificationConsent,
          sandbox: Boolean(paymentPolicy?.ocean_sandbox),
        }, undefined, {
          id: confirmedCart.id, cart_revision: activeCartRevision, currency_code: confirmedCart.currency_code, refresh: async () => refreshCart(),
          amount_cents: parseMajorToCents(confirmedCart.total, { allowZero: true }) ?? -1,
          valid: () => !sessionChanged(epoch, identityVersion) && submitOpSeqRef.current === opSeq &&
            getCurrentCartSignalVersion() === startCartSignalVersion && latestCartRef.current?.id === confirmedCart.id,
        })
        return
      }

      await prepareCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (sessionChanged(epoch, identityVersion) || submitOpSeqRef.current !== opSeq) return

      submittedCartId = confirmedCart.id
      const attempt = await createCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (
        sessionChanged(epoch, identityVersion) ||
        getCurrentCartSignalVersion() !== startCartSignalVersion ||
        submitOpSeqRef.current !== opSeq
      ) {
        return
      }
      recordActiveAttemptRef(attempt.attempt_ref)
      if (attempt.state === 'completed' && attempt.order) {
        flow.setIsPaidSuccess(true)
        clearCheckoutDraft?.({ kind: 'cart', target: confirmedCart.id })
        setPendingAttempt(attempt)
        router.replace('/checkout/success')
        return
      }

      if (attempt.state === 'captured_order_pending') {
        setPendingAttempt(attempt)
        router.push(`/checkout/return?ref=${encodeURIComponent(attempt.attempt_ref)}`)
        return
      }

      if (attempt.klarna_approved || attempt.afterpay_approved ||
          attempt.state === 'initiating' || attempt.state === 'verifying') {
        if (!attempt.klarna_approved && !attempt.afterpay_approved) {
          setPaymentError('We’re checking your previous payment. Please try again shortly.')
        }
        // The regular recovery effect checks status after submission. Never
        // replay a provider action or discard the submitted SDK reference.
        restoreAttempt(attempt)
        return
      }

      if (attempt.state === 'declined' || attempt.state === 'cancelled') {
        if (!attempt.safe_to_retry) {
          setPaymentError('We’re checking your previous payment. Please try again shortly.')
          restoreAttempt(attempt)
          return
        }
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'standard',
          provider: selectedProvider,
          failureStage: attempt.state === 'cancelled' ? 'gateway_cancelled' : 'gateway_declined',
          failureCode: attempt.state === 'cancelled' ? 'cancelled' : 'declined',
          amountCents: parseMajorToCents(confirmedCart.total, { allowZero: true }),
          currency: confirmedCart.currency_code,
          attemptScopeKey: `cart:${confirmedCart.id}`,
        })
        if (attempt.state === 'cancelled') return
        setPaymentError('Payment could not be initialized. Please try again or choose another payment method.')
        return
      }

      if (attempt.state === 'expired') {
        safeTrackPaymentAttemptFailed?.({
          orderSource: 'standard',
          provider: selectedProvider,
          failureStage: 'gateway_declined',
          failureCode: 'expired',
          amountCents: parseMajorToCents(confirmedCart.total, { allowZero: true }),
          currency: confirmedCart.currency_code,
          attemptScopeKey: `cart:${confirmedCart.id}`,
        })
        if (!attempt.safe_to_retry) {
          setPaymentError('We couldn’t confirm your previous payment. Please try again shortly. If you already paid, do not pay again.')
          restoreAttempt(attempt)
          setPendingRecoveryHint(true)
          return
        }
        setPaymentError('Your previous checkout session expired. Please refresh your bag or try another payment method.')
        return
      }

      if (attempt.state === 'awaiting_provider') {
        const paymentGuard: CheckoutActionGuard = {
          epoch,
          identityVersion,
          cartSignalVersion: startCartSignalVersion,
          cartId: confirmedCart.id,
          cartRevision: activeCartRevision,
          cartTotal: confirmedCart.total,
          cartCurrency: confirmedCart.currency_code,
          opSeq,
          attemptRef: attempt.attempt_ref,
        }
        if (!isGuardCurrent(paymentGuard)) return
        if (!attempt.action || attempt.provider_id !== selectedProvider || attempt.cart_revision !== activeCartRevision) {
          setPaymentError('We’re checking your previous payment. Please try again shortly.')
          restoreAttempt(attempt)
        } else if (selectedProvider === 'pp_oceanpayment_oceanpayment') {
          await submitCard(attempt, paymentGuard)
        } else {
          await continueAttempt(attempt, selectedProvider, paymentGuard)
        }
      }
    } catch (err) {
      if (sessionChanged(epoch, identityVersion)) return
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'standard',
        provider: selectedProvider,
        failureStage: 'session_init',
        failureCode: classifySessionInitFailureCode?.(err) ?? 'session_error',
        amountCents: parseMajorToCents(cart.total, { allowZero: true }),
        currency: cart.currency_code,
        attemptScopeKey: `cart:${cart.id}`,
      })
      setPaymentError(describeCheckoutError(err))
      if (err instanceof StoreApiError) {
        if (err.code === 'CART_OWNERSHIP_CONFLICT') {
          setOwnershipConflictError(describeCheckoutError(err))
        } else if (err.status === 401 && err.code === 'SESSION_REVOKED') {
          handleSessionRevoked()
        } else if (
          err.code === 'CART_CHANGED' ||
          err.code === 'SALE_EXPIRED' ||
          err.code === 'SALE_QUOTA_EXHAUSTED' ||
          err.code === 'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT'
        ) {
          await refreshCart()
        }
      }
      const conflict =
        err instanceof StoreApiError &&
        [
          'CHECKOUT_ALREADY_IN_PROGRESS',
          'PAYMENT_SESSION_ALREADY_EXISTS',
          'CANCELLATION_UNCONFIRMED',
          'ATTEMPT_NOT_FOUND',
          'ORDER_RECONCILIATION_REQUIRED',
          'IDEMPOTENCY_CONFLICT',
          'CHECKOUT_CAPABILITY_REQUIRED',
        ].includes(err.code)
      if (conflict || (submittedCartId && (!(err instanceof StoreApiError) || err.status >= 500))) {
        setPendingRecoveryHint(true)
      }
    } finally {
      if (!sessionChanged(epoch, identityVersion)) {
        setPaymentSubmitting(false)
      }
    }
  }

  const unifiedDecline = unified?.decline
  const handleUnifiedCardDecline = useCallback(
    (msg: string) => {
      unifiedDecline?.(msg)
      scrollAndFocusField('checkout-secure-form')
    },
    [unifiedDecline]
  )

  const handleOceanError = useCallback(
    (msg: string, options?: { clearAttempt?: boolean }) => {
      const currentProvider = selectedProviderRef.current ?? 'pp_oceanpayment_oceanpayment'
      const currentCart = latestCartRef.current
      const classified = classifyCardFrameFailure?.(msg, {
        isApplePay: currentProvider === 'pp_oceanpayment-applepay_oceanpayment',
        clearAttempt: options?.clearAttempt,
      }) ?? { failureStage: 'gateway_declined' as const, failureCode: 'declined' as const }
      safeTrackPaymentAttemptFailed?.({
        orderSource: 'standard',
        provider: currentProvider,
        failureStage: classified.failureStage,
        failureCode: classified.failureCode,
        amountCents: currentCart ? parseMajorToCents(currentCart.total, { allowZero: true }) : null,
        currency: currentCart?.currency_code,
        attemptScopeKey: currentCart?.id ? `cart:${currentCart.id}` : undefined,
      })
      setPaymentError(sanitizeCardFrameMessage(msg))
      if (sentCardRef.current || options?.clearAttempt) {
        setActiveAttempt(null)
        setPendingRecoveryHint(true)
      }
      scrollAndFocusField('checkout-secure-form')
    },
    [setPaymentError]
  )

  useEffect(() => {
    if (protectedPayment?.status === 'settled') router.replace('/checkout/success')
  }, [protectedPayment?.status, router])

  if (protectedPayment) {
    return <PageContainer width="default" maskSensitiveContent>
      <PaymentProgress view={protectedPayment} refresh={() => unified ? void unified.refresh() : window.location.reload()} />
    </PageContainer>
  }
  if (cartLoading && !cart) {
    return (
      <PageContainer width="default" maskSensitiveContent>
        <div className="py-12 grid grid-cols-1 lg:grid-cols-12 gap-8">
          <div className="lg:col-span-7 space-y-4">
            <div className="h-44 rounded-2xl bg-[#f3f4f6] animate-pulse" />
            <div className="h-64 rounded-2xl bg-[#f3f4f6] animate-pulse" />
          </div>
          <div className="lg:col-span-5 h-80 rounded-2xl bg-[#f3f4f6] animate-pulse" />
        </div>
      </PageContainer>
    )
  }

  if (sessionRevokedBanner) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Card padding="lg" className="my-10 space-y-5" data-testid="checkout-session-revoked">
          <Alert variant="warning" title="Session Expired — Please Sign In Again">
            Your 365D4U account session expired or was signed out. For your security,
            your previous account checkout state was cleared. Sign in again to continue
            checkout with your account.
          </Alert>
          <div className="flex flex-wrap gap-3">
            <ButtonLink
              href="/account/login?next=%2Faccount%2Fcheckout-resume&reason=expired"
              variant="primary"
              size="md"
            >
              Sign In Again
            </ButtonLink>
            <ButtonLink href="/shop" variant="secondary" size="md">
              Continue Shopping
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  if (!cart || cart.items.length === 0) {
    return (
      <PageContainer width="narrow" maskSensitiveContent>
        <Card padding="lg" className="my-10 text-center space-y-5">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-[#f5f5f5] text-[#111111]">
            <ShoppingBag className="h-6 w-6" strokeWidth={1.6} />
          </div>
          <div className="space-y-2">
            <h1 className="m-0 font-serif-luxury text-3xl font-semibold text-[#111111]">
              Your Shopping Bag is Empty
            </h1>
            <p className="m-0 text-sm text-[#595959]">
              Add a piece from our collection before proceeding to checkout.
            </p>
          </div>
          <div className="flex justify-center gap-3">
            <ButtonLink href="/shop" variant="primary" size="md">
              Browse Jewelry
            </ButtonLink>
            <ButtonLink href="/account/orders" variant="secondary" size="md">
              View My Orders
            </ButtonLink>
          </div>
        </Card>
      </PageContainer>
    )
  }

  const processing =
    addressSaving || paymentSubmitting || sdkSubmitting || cartLoading || cartMutating || recovering
  const busy = processing || hardLockedPending
  const openAttempt = hardLockedPending ? pending : activeAttempt
  const cardSelected = selectedProvider === 'pp_oceanpayment_oceanpayment'
  const activeApplePay =
    formReady &&
    !hardLockedPending &&
    !cardSelected &&
    activeAttempt?.state === 'awaiting_provider' &&
    activeAttempt.provider_id === 'pp_oceanpayment-applepay_oceanpayment' &&
    activeAttempt.action?.kind === 'ocean_embedded' &&
    activeAttempt.action.method === 'ApplePay'
      ? activeAttempt
      : null
  const canCard = enabledPaymentMethods.some((method) => method.id === 'pp_oceanpayment_oceanpayment')
  const savedShipping =
    !shippingHasRawError &&
    buildShippingAddressKey(shipping) === buildShippingAddressKey(cart.shipping_address)
  const savedBilling =
    !billingHasRawError &&
    buildShippingAddressKey(billing) === buildShippingAddressKey(cart.billing_address)
  const price = formatMajorDecimalCurrency(cart.total, cart.currency_code)
  const primaryButtonLabel = cardSelected
    ? formReady && !inlineCard && !cardSdkFailed
      ? 'Loading card form…'
      : 'Pay Securely'
    : selectedProvider === 'pp_paypal_paypal'
      ? 'Proceed to PayPal'
      : installmentMethod(selectedProvider)
        ? 'Continue to ' + installmentMethod(selectedProvider)
        : selectedProvider === 'pp_oceanpayment-applepay_oceanpayment'
          ? 'Continue with Apple Pay'
          : 'Place order'
  const payButtonDisabled =
    processing ||
    paymentMethodsLoading ||
    hardLockedPending ||
    !!ownershipConflictError ||
    !enabledPaymentMethods.some((m) => m.id === selectedProvider)
  const showInlinePayButton = !activeApplePay && !hardLockedPending

  const unifiedMethods: UnifiedPaymentOptionItem[] = enabledPaymentMethods.map((method) => {
    const plan = installmentMethod(method.id)
    const paypal = method.id === 'pp_paypal_paypal'
    const isCard = method.id === 'pp_oceanpayment_oceanpayment'
    const apple = method.id === 'pp_oceanpayment-applepay_oceanpayment'
    return {
      id: method.id,
      label: paypal
        ? 'PayPal'
        : isCard
          ? 'Debit or Credit Card Payment'
          : apple
            ? 'Apple Pay'
            : plan === 'Klarna'
              ? 'Pay with Klarna'
              : plan ?? method.label,
      logoProvider: method.id,
      isCard,
      isApplePay: apple,
      available: true,
      optionTestId: 'payment-option-' + method.id,
      radioTestId: 'payment-method-' + method.id,
      detailNote: paypal
        ? 'Continue to PayPal to complete your purchase.'
        : plan
          ? 'Continue to ' + plan + ' to view your payment options.'
          : 'Pay with Apple Pay on a compatible Apple device.',
    }
  })

  return (
    <UnifiedCheckoutLayout
      title="Checkout"
      pageWidth="default"
      pageClassName="checkout-form"
      headSlot={
        canCard &&
        (cardSelected || formReady) &&
        !hardLockedPending &&
        !ownershipConflictError &&
        paymentPolicy ? (
          <CardResources sandbox={paymentPolicy.ocean_sandbox} />
        ) : null
      }
      banners={
        <>
          {sessionRevokedBanner ? (
            <Alert variant="warning" title="Session Expired — Please Sign In Again">
              <div className="space-y-3" data-testid="checkout-session-revoked">
                <p className="m-0">
                  Your 365D4U account session was signed out or expired. For your security,
                  your previous account checkout state was cleared. Sign in again to resume
                  with your account.
                </p>
                <ButtonLink
                  href="/account/login?next=%2Faccount%2Fcheckout-resume&reason=expired"
                  variant="primary"
                  size="sm"
                >
                  Sign In Again
                </ButtonLink>
              </div>
            </Alert>
          ) : null}

          {accountTransientError ? (
            <Alert variant="info" title="Account Address Sync">
              {accountTransientError}
            </Alert>
          ) : null}

          {ownershipConflictError ? (
            <Alert variant="warning" title="Shopping Bag Linked to Another Account">
              <div className="space-y-3" data-testid="checkout-ownership-conflict">
                <p className="m-0">{ownershipConflictError}</p>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={resettingBag}
                  data-testid="checkout-start-fresh-bag"
                  onClick={() => void handleStartFreshBag()}
                >
                  Start a Fresh Bag
                </Button>
              </div>
            </Alert>
          ) : null}
        </>
      }
      summaryFirst={false}
      summary={
        <CartOrderSummary
          cart={cart}
          cartMutating={cartMutating}
          promoCode={promoCode}
          onPromoCodeChange={setPromoCode}
          promoFeedback={promoFeedback}
          onPromoSubmit={handlePromoSubmit}
          onRemovePromo={(code) => void handleRemovePromo(code)}
        />
      }
    >
      <div className="min-w-0 space-y-8 order-2 lg:order-none lg:col-start-1 lg:row-start-1">
        <form
          ref={formRef}
          id="checkout-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            return handleCheckoutSubmit()
          }}
          onChange={() => setActiveAttempt(null)}
        >
          {validation.showSummary ? (
            <div className="mb-6">
              <CheckoutValidationSummaryBanner
                issues={validation.visibleIssues}
                onJumpToFirst={validation.jumpToFirst}
                testId="checkout-validation-summary"
              />
            </div>
          ) : null}

          <UnifiedContactAddressForm
            mode="cart"
            cartKey={cart.id}
            email={email}
            emailError={visibleEmailError}
            onEmailChange={(next) => {
              emailEditedRef.current = true
              userInteractedRef.current = true
              flow.draft.markEdited()
              setPaymentError(null)
              setEmail(next)
              validation.markChanged(
                'checkout-email',
                Boolean(checkoutEmailError(next, { ocean: isOceanSelected }))
              )
            }}
            onEmailBlur={(val) => validation.markBlurred('checkout-email', val)}
            orderNotificationConsent={orderNotificationConsent}
            onOrderNotificationConsentChange={(checked) => {
              userInteractedRef.current = true
              flow.draft.markEdited()
              setOrderNotificationConsent(checked)
            }}
            contactAccessory={
              !signedIn ? (
                <Link
                  href="/account/login?next=%2Faccount%2Fcheckout-resume"
                  data-testid="checkout-signin-link"
                  className="text-sm underline"
                >
                  Sign in
                </Link>
              ) : null
            }
            contactNotice={addressSavedMessage}
            shippingTopSlot={
              signedIn && savedAddresses.length > 0 ? (
                <SavedAddressQuickPicker
                  addresses={savedAddresses}
                  currentAddress={shipping}
                  disabled={busy}
                  onSelect={applySavedAddress}
                />
              ) : null
            }
            shipping={shipping}
            shippingErrors={visibleShippingErrors}
            savedShipping={savedShipping}
            onShippingChange={(next) => {
              userInteractedRef.current = true
              flow.draft.markEdited()
              setPaymentError(null)
              const nextErrors = checkoutAddressErrors(next, countryList, {
                ocean: isOceanSelected,
                kind: 'shipping',
              })
              if (next.country_code !== shipping.country_code) {
                validation.clearFields([
                  addressFieldDomId('', 'shipping', 'province'),
                  addressFieldDomId('', 'shipping', 'postal_code'),
                ])
              }
              for (const key of ADDRESS_FIELD_ORDER) {
                if (next[key] !== shipping[key]) {
                  validation.markChanged(
                    addressFieldDomId('', 'shipping', key),
                    Boolean(nextErrors[key])
                  )
                }
              }
              setShipping(next)
              setShippingError(null)
            }}
            onShippingFieldBlur={(key, val) =>
              validation.markBlurred(addressFieldDomId('', 'shipping', key), val)
            }
            sameAddress={sameAsShipping}
            onSameAddressChange={(checked) => {
              userInteractedRef.current = true
              flow.draft.markEdited()
              setPaymentError(null)
              setSameAsShipping(checked)
              if (checked) {
                validation.clearFields(buildOrderedAddressIds('', 'billing'))
              } else if (signedIn && savedAddresses.length > 0) {
                const defaultBilling = shouldAutoPrefillSavedBilling({
                  savedAddresses,
                  currentBilling: billing,
                })
                if (defaultBilling) {
                  const allowedSet = new Set(countryList.map((c) => c.iso_2.toUpperCase()))
                  setBilling(accountAddressToCartForm(defaultBilling, allowedSet))
                  validation.clearFields(buildOrderedAddressIds('', 'billing'))
                }
              }
            }}
            afterShippingToggleSlot={
              signedIn ? (
                <SaveAddressToAccountCheckbox
                  id="checkout-save-address"
                  checked={saveAddressToAccount}
                  disabled={busy}
                  label="Save this shipping address to my account"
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
            savedBilling={savedBilling}
            onBillingChange={(next) => {
              userInteractedRef.current = true
              flow.draft.markEdited()
              setPaymentError(null)
              const nextErrors = checkoutAddressErrors(next, countryList, {
                ocean: isOceanSelected,
                kind: 'billing',
              })
              if (next.country_code !== billing.country_code) {
                validation.clearFields([
                  addressFieldDomId('', 'billing', 'province'),
                  addressFieldDomId('', 'billing', 'postal_code'),
                ])
              }
              for (const key of ADDRESS_FIELD_ORDER) {
                if (next[key] !== billing[key]) {
                  validation.markChanged(
                    addressFieldDomId('', 'billing', key),
                    Boolean(nextErrors[key])
                  )
                }
              }
              setBilling(next)
            }}
            onBillingFieldBlur={(key, val) =>
              validation.markBlurred(addressFieldDomId('', 'billing', key), val)
            }
            countries={countryList}
            disabled={busy}
            footerError={
              addressError ? (
                <Alert variant="danger" title="Address Verification">
                  {addressError}
                </Alert>
              ) : null
            }
            afterBillingSlot={
              <section className="flex flex-col gap-3 lg:gap-5">
                <h2 className="text-lg lg:text-[22px] font-semibold tracking-[-0.02em]">
                  Delivery options *
                </h2>
                {shippingError && (
                  <Alert variant="danger" title="Delivery Option">
                    {shippingError}{' '}
                    <button
                      type="button"
                      className="underline"
                      onClick={() => setShippingError(null)}
                    >
                      Retry delivery
                    </button>
                  </Alert>
                )}
                <div>
                  <div
                    id="checkout-delivery"
                    tabIndex={-1}
                    data-testid="checkout-shipping-options"
                    aria-live="polite"
                    aria-invalid={visibleDeliveryError ? true : undefined}
                    aria-describedby={visibleDeliveryError ? 'checkout-delivery-error' : undefined}
                    className={`flex items-center gap-6 p-3 lg:p-4 rounded-[8px] text-sm lg:text-base scroll-mt-36 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] lg:scroll-mt-44 lg:scroll-mb-0 transition-colors ${
                      visibleDeliveryError
                        ? 'border-[1.5px] border-[#B91C1C] bg-[#FEF2F2] focus:outline-none focus:border-2 focus:shadow-[0_0_0_3px_#FEE2E2]'
                        : 'border border-[#111111] bg-white'
                    }`}
                  >
                    <input
                      type="radio"
                      checked={deliveryReady}
                      disabled={!deliveryReady}
                      readOnly
                      required
                      aria-label="Free shipping"
                      className="size-4 accent-black"
                    />
                    <span>
                      {deliveryReady
                        ? 'Free shipping'
                        : !canQuote
                          ? 'Enter your delivery address to confirm shipping.'
                          : shippingError
                            ? 'Delivery unconfirmed'
                            : 'Checking free shipping…'}
                    </span>
                    {deliveryReady && <strong className="ml-auto">FREE</strong>}
                  </div>
                  <CheckoutFieldErrorText
                    id="checkout-delivery-error"
                    message={visibleDeliveryError}
                  />
                </div>
              </section>
            }
          />
        </form>

        <section className="flex flex-col gap-4 lg:gap-6">
          <UnifiedPaymentMethodSection
            variant="button-radio"
            groupTestId="checkout-payment-methods"
            className="flex flex-col gap-4 lg:gap-6"
            methods={unifiedMethods}
            selectedId={hardLockedPending ? pending?.provider_id ?? null : selectedProvider}
            loading={paymentMethodsLoading}
            disabled={processing || hardLockedPending}
            isProcessing={processing}
            onSelect={(id) => {
              const nextProvider = id as StorefrontProviderId
              safeTrackPaymentMethodSelected?.({
                orderSource: 'standard',
                nextProvider,
                previousProvider: selectedProvider,
              })
              userInteractedRef.current = true
              flow.draft.markEdited()
              providerManuallySelectedRef.current = true
              restoredProviderRef.current = nextProvider
              if (activeAttempt && activeAttempt.provider_id !== nextProvider) {
                const sequence = submitOpSeqRef.current
                const checking = () => {
                  if (sequence === submitOpSeqRef.current && latestCartRef.current?.id === activeAttempt.cart_id &&
                      restoredProviderRef.current === nextProvider) {
                    setPaymentError('We’re checking your previous payment. Please try again shortly.')
                  }
                }
                void cancelCheckoutPayment(activeAttempt.attempt_ref, activeAttempt.provider_id)
                  .then(result => {
                    if (paymentConfirmed(result) || result.klarna_approved || result.afterpay_approved) restoreAttempt(result)
                    else if (!result.safe_to_retry) checking()
                  })
                  .catch(checking)
              }
              setActiveAttempt(null)
              setPendingAttempt(null)
              if (unified && nextProvider !== selectedProvider) unified.switchMethod()
              setSelectedProvider(nextProvider)
              setReturnNoticeDismissed(true)
              setPaymentError(null)
            }}
            topNotice={
              <div id="checkout-payment-notice" className="empty:hidden space-y-3">
                {hardLockedPending &&
                  pending &&
                  (pending.klarna_approved || pending.afterpay_approved) && (
                    <Alert variant="info" title="Payment Approved" className="break-words">
                      <p className="mb-3">
                        {pending.afterpay_approved ? 'Afterpay' : 'Klarna'} has approved your
                        payment. No further payment is needed.
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        disabled={recovering}
                        onClick={() => void recover('check')}
                      >
                        Check payment status
                      </Button>
                    </Alert>
                  )}
                {paymentError ? (
                  <Alert variant="danger" title="Payment Notice">
                    <p className="m-0">{paymentError}</p>
                  </Alert>
                ) : null}
              </div>
            }
            emptyNotice={
              <Alert variant="warning" title="Online Payment Unavailable">
                No online payment methods are currently enabled for this region. Please contact{' '}
                {SITE_CONTACT_CONFIG.email.displayValue}.
              </Alert>
            }
            oceanEmbedded={{
              panelId: 'checkout-secure-form',
              card: {
                enabled: Boolean(!hardLockedPending && !ownershipConflictError && paymentPolicy),
                attemptRef: 'card-' + cart.id + '-' + identityCycle,
                sandbox: Boolean(paymentPolicy?.ocean_sandbox),
                fields: EMPTY_OCEAN_FIELDS,
                blockedMessage:
                  !hardLockedPending && !ownershipConflictError && paymentPolicy
                    ? null
                    : hardLockedPending
                      ? 'Your payment has been approved. No further card entry is needed.'
                      : 'Resolve the account notice above before entering your card.',
                onInlineCardChange: setInlineCard,
                onSdkErrorChange: setCardSdkFailed,
                onProcessingChange: setSdkSubmitting,
                onDeclinedOrError: unified ? handleUnifiedCardDecline : handleOceanError,
                onPaymentComplete: () => {
                  if (unified) { void unified.confirm(); return }
                  if (sentCardRef.current) {
                    window.location.assign(
                      embeddedCheckoutReturn(
                        sentCardRef.current,
                        activeAttempt?.action?.kind === 'ocean_embedded'
                          ? activeAttempt.action.fields.backUrl
                          : undefined
                      )
                    )
                  }
                },
              },
              applePay:
                activeApplePay && activeApplePay.action?.kind === 'ocean_embedded'
                  ? {
                      attemptRef: activeApplePay.attempt_ref,
                      sandbox: activeApplePay.action.sandbox,
                      fields: activeApplePay.action.fields,
                      onDeclinedOrError: handleOceanError,
                      onProcessingChange: setSdkSubmitting,
                    }
                  : null,
            }}
          />

          <div className="pt-1 text-sm">
            <label className="inline-flex items-center gap-3 cursor-pointer lg:text-base">
              <input
                type="checkbox"
                className="size-5 accent-black"
                checked={includeNote}
                disabled={busy}
                onChange={(e) => {
                  const nextChecked = e.target.checked
                  userInteractedRef.current = true
                  const nextVersion = flow.draft.markEdited()
                  const nextDraft: CheckoutDraft = {
                    ...formDraftRef.current,
                    includeNote: nextChecked,
                  }
                  formDraftRef.current = nextDraft
                  setIncludeNote(nextChecked)
                  setActiveAttempt(null)
                  const saveCartId = latestCartRef.current?.id
                  if (
                    saveCartId &&
                    initializedFormCartIdRef.current === saveCartId &&
                    !ownershipConflictRef.current &&
                    !sessionRevokedRef.current
                  ) {
                    const epoch = getSessionEpoch()
                    const identityVersion = identityVersionRef.current
                    flow.draft.cancelDebounce()
                    flow.draft.markInFlight(nextVersion)
                    void saveCheckoutDraft?.(
                      'cart',
                      saveCartId,
                      nextDraft,
                      () =>
                        !sessionChanged(epoch, identityVersion) &&
                        latestCartRef.current?.id === saveCartId &&
                        !ownershipConflictRef.current &&
                        !sessionRevokedRef.current
                    ).then((ok) => {
                      if (
                        ok &&
                        !sessionChanged(epoch, identityVersion) &&
                        latestCartRef.current?.id === saveCartId
                      ) {
                        flow.draft.confirmVersion(nextVersion)
                      } else {
                        flow.draft.revertInFlight(nextVersion)
                      }
                    })
                  }
                }}
              />
              Add a note to your order
            </label>
            {includeNote && (
              <textarea
                form="checkout-form"
                aria-label="Order note"
                rows={3}
                maxLength={500}
                value={note}
                onChange={(e) => {
                  userInteractedRef.current = true
                  flow.draft.markEdited()
                  setNote(e.target.value)
                  setActiveAttempt(null)
                }}
                disabled={busy}
                className="block w-full mt-3 p-3 rounded-lg border border-[#ccc]"
              />
            )}
          </div>

          <UnifiedCheckoutSubmitArea
            className="flex flex-col gap-4"
            terms={<UnifiedCheckoutTermsRow />}
            showValidationSummary={validation.showSummary && !openAttempt}
            validationIssues={validation.visibleIssues}
            onJumpToFirstError={validation.jumpToFirst}
            validationSummaryTestId="checkout-validation-summary-bottom"
            actionsTestId={!hardLockedPending ? 'checkout-cta-actions' : undefined}
            primaryButton={
              !hardLockedPending && showInlinePayButton ? (
                <Button
                  type="submit"
                  form="checkout-form"
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={processing}
                  disabled={payButtonDisabled}
                  data-checkout-submit="true"
                  data-testid="checkout-pay-button"
                  className={checkoutUI.action}
                  aria-label={
                    sdkSubmitting
                      ? 'Processing Secure Payment…'
                      : (cardSelected
                          ? 'Pay Securely'
                          : selectedProvider === 'pp_paypal_paypal'
                            ? 'Proceed to PayPal'
                            : 'Place order') +
                        ' · ' +
                        price
                  }
                >
                  {primaryButtonLabel}
                </Button>
              ) : null
            }
            secondaryAction={
              !hardLockedPending ? (
                <Link
                  href="/cart"
                  data-testid="checkout-return-to-cart"
                  className="inline-flex items-center justify-center gap-1.5 py-1.5 text-sm font-medium text-[#595959] transition-colors hover:text-[#111111] hover:underline underline-offset-4"
                >
                  ← Return to Cart
                </Link>
              ) : null
            }
          />
        </section>
      </div>
    </UnifiedCheckoutLayout>
  )
}
