'use client'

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
import { InstallmentBadge } from './InstallmentBadge'
import {
  ChevronDown,
  ShoppingBag,
  Tag,
  UserCheck,
  X,
} from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { Alert } from '@/components/ui/Alert'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { CheckoutTitle, SameBillingAddress, checkoutUI } from './CheckoutLayout'
import { CheckoutField, CheckoutAddress, CheckoutPerks, CheckoutReviews } from './CheckoutForm'
import {
  CheckoutFieldErrorText,
  CheckoutValidationSummaryBanner,
} from './CheckoutValidationUI'
import { useCheckoutValidation } from './useCheckoutValidation'
import { useCart } from '@/components/cart/CartProvider'
import { CardResources, OceanEmbeddedPanel, type InlineCardControl } from './OceanEmbeddedPanel'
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
  fetchCheckoutStatus,
  hasFreeDelivery,
  isSafePayPalRedirectUrl,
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
  ADDRESS_FIELD_ORDER,
  addressFieldDomId,
  buildAddressErrorMap,
  buildOrderedAddressIds,
  pickAddressVisibleErrors,
  sanitizeCardFrameMessage,
  scrollAndFocusField,
} from '@/lib/checkout-validation'
import { formatMajorDecimalCurrency, parseMajorToCents } from '@/lib/format'
import { syncAttributionToBackend, trackBeginCheckout, trackAddShippingInfo, trackAddPaymentInfo } from '@/lib/tracking'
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

// A return marker can keep checkout locked even if the status read fails.
// It has no payment action or authority to resume a trade.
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

function detectApplePay(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const win = window as { ApplePaySession?: { canMakePayments?: () => boolean } }
    return Boolean(win.ApplePaySession?.canMakePayments?.())
  } catch {
    return false
  }
}

export function CheckoutPageClient() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const {
    cart,
    cartConfirmedSeq = 0,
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

  const cancelledBanner = searchParams.get('cancelled') === '1'

  // Account saved addresses (checked cleanly on /checkout mount — never on public landing pages!)
  const [signedIn, setSignedIn] = useState(false)
  const [sessionRevokedBanner, setSessionRevokedBanner] = useState(false)
  const [accountTransientError, setAccountTransientError] = useState<string | null>(null)
  const [ownershipConflictError, setOwnershipConflictError] = useState<string | null>(null)
  const [resettingBag, setResettingBag] = useState(false)
  const [savedAddresses, setSavedAddresses] = useState<AccountAddress[]>([])
  const [saveAddressToAccount, setSaveAddressToAccount] = useState(false)

  // Contact & Address Form State
  const [email, setEmail] = useState('')
  const [shipping, setShipping] = useState<AddressFormState>({ ...EMPTY_ADDRESS })
  const [billing, setBilling] = useState<AddressFormState>({ ...EMPTY_ADDRESS })
  const [sameAsShipping, setSameAsShipping] = useState(true)
  const [note, setNote] = useState('')
  const [includeNote, setIncludeNote] = useState(false)
  const [addressSaving, setAddressSaving] = useState(false)
  const submitInFlight = useRef(false)
  const [addressSavedMessage, setAddressSavedMessage] = useState<string | null>(null)
  const [addressError, setAddressError] = useState<string | null>(null)
  const formRef = useRef<HTMLFormElement | null>(null)
  const resetValidationRef = useRef<() => void>(() => {})

  // Delivery Method State
  const [shippingError, setShippingError] = useState<string | null>(null)
  const [shippingLoading, setShippingLoading] = useState(false)

  // Payment Methods & Attempt State
  const [paymentPolicy, setPaymentPolicy] =
    useState<StorefrontPaymentMethodsResponse | null>(null)
  const [paymentMethodsLoading, setPaymentMethodsLoading] = useState(true)
  const [applePaySupported, setApplePaySupported] = useState(false)
  const [selectedProvider, setSelectedProvider] =
    useState<StorefrontProviderId | null>(null)
  const [paymentSubmitting, setPaymentSubmitting] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [pendingRecoveryHint, setPendingRecoveryHint] = useState(false)
  // A conflict is evidence of a possible payment even when the browser has no ref yet.
  // Keep it separate from a routine 404 when opening a fresh bag.
  const [unverifiedCartId, setUnverifiedCartId] = useState<string | null>(null)
  const unverifiedPayment = !!cart && unverifiedCartId === cart.id
  const [klarnaHandoff] = useState(createKlarnaHandoff)
  const queuedKlarnaReturn = useRef<KlarnaReturn | null>(null)
  const [cancelledKlarnaCart, setCancelledKlarnaCart] = useState<string | null>(null)
  const [pendingAttempt, setPendingAttempt] = useState<PublicCheckoutAttemptView | KlarnaReturn | null>(null)
  const [recoveryAction, setRecoveryAction] = useState<'resume' | 'check' | 'cancel' | null>(null)
  const recoveryRead = useRef(0)
  const [checkingAttempt, setCheckingAttempt] = useState(false)
  const pending = pendingAttempt && pendingAttempt.cart_id === cart?.id ? pendingAttempt : null
  const returningKlarna = pending?.state === 'returning' ? pending : null
  const hardLockedPending = unverifiedPayment || Boolean(
    pending && pending.state !== 'returning' && pending.state !== 'awaiting_provider'
  )
  const recovering = recoveryAction !== null || !!returningKlarna
  const [activeAttempt, setActiveAttempt] =
    useState<PublicCheckoutAttemptView | null>(null)
  const [inlineCard, setInlineCard] = useState<InlineCardControl | null>(null)
  const [sdkSubmitting, setSdkSubmitting] = useState(false)
  const sentCardRef = useRef<string | null>(null)

  // Promo code state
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
    return () => { mountedRef.current = false }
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

  // P2-8: Observe subsequent confirmed cart reads/updates (e.g., recovery after a 503
  // mount refreshCart()) so guest telemetry fires once on the fresh server cart snapshot.
  useEffect(() => {
    if (cartConfirmedSeq > mountCartConfirmedSeqRef.current && cart?.id) {
      mountCartConfirmedSeqRef.current = cartConfirmedSeq
      setConfirmedGuestCartKey(`${identityCycle}:${cart.id}`)
    }
  }, [cartConfirmedSeq, cart?.id, identityCycle])

  // P2-8: Emit begin_checkout ONLY once the active cart is confirmed for either
  // a verified guest (whose checkout cart read succeeded, never a stale pre-503 cache)
  // or a verified signed-in customer whose account cart bind succeeded.
  // Account 503, cart refresh 503, ownership conflicts, or transient bind failures defer
  // telemetry cleanly without blocking the checkout UI or locking in a stale cart.
  const readyForTelemetry = !!cart?.id && (
    (accountIdentityState === 'guest' && confirmedGuestCartKey === `${identityCycle}:${cart.id}`) ||
    (accountIdentityState === 'signed_in' && cartBindSuccessKey === `${identityCycle}:${cart.id}`)
  )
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
  const initializedFormCartIdRef = useRef<string | null>(null)
  const autoBoundCartIdRef = useRef<string | null>(null)
  const autoBindInFlightCartIdRef = useRef<string | null>(null)
  const clearCheckoutIdentityState = useCallback(() => {
    identityVersionRef.current += 1
    setSignedIn(false)
    setSessionEmail(null)
    setAccountIdentityState('unknown')
    setConfirmedGuestCartKey(null)
    setCartBindSuccessKey(null)
    mountCartConfirmedSeqRef.current = latestCartConfirmedSeqRef.current
    beginCheckoutTrackedCycleRef.current = null
    setSavedAddresses([])
    setSaveAddressToAccount(false)
    setAccountTransientError(null)
    setOwnershipConflictError(null)
    setResettingBag(false)
    setEmail('')
    setIncludeNote(false)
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
    setUnverifiedCartId(null)
    recoveryRead.current++
    setCheckingAttempt(false)
    queuedKlarnaReturn.current = null
    setCancelledKlarnaCart(null)
    setPendingAttempt(null)
    setRecoveryAction(null)
    setActiveAttempt(null)
    setPromoCode('')
    setPromoFeedback(null)
    submitInFlight.current = false
    emailEditedRef.current = false
    initializedFormCartIdRef.current = null
    autoBoundCartIdRef.current = null
    autoBindInFlightCartIdRef.current = null
  }, [])

  const handleSessionRevoked = useCallback(() => {
    clearCheckoutIdentityState()
    setSessionRevokedBanner(true)
    clearCartLocal()
  }, [clearCartLocal, clearCheckoutIdentityState])

  // Cross-tab account switch / sign-out isolation:
  // Immediately increment identity version, wipe saved addresses + contact/shipping/billing drafts
  // + checkout intermediate state, and trigger a fresh identity-checked reload on the next commit.
  useEffect(() => {
    const unsubscribe = subscribeSessionChanges(() => {
      if (!mountedRef.current) return
      clearCheckoutIdentityState()
      setSessionRevokedBanner(false)
      setIdentityCycle((prev) => prev + 1)
    })
    return unsubscribe
  }, [clearCheckoutIdentityState])

  const handleStartFreshBag = useCallback(async () => {
    if (resettingBag) return
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    setResettingBag(true)
    try {
      await clearCart()
    } catch {
      // Clear local state regardless so shopper can immediately start fresh
    } finally {
      if (sessionChanged(epoch, identityVersion)) return
      setResettingBag(false)
      clearCartLocal()
      setOwnershipConflictError(null)
      setPaymentError(null)
      setActiveAttempt(null)
      router.push('/shop')
    }
  }, [beginCartWrite, clearCartLocal, resettingBag, router, sessionChanged])

  // Mount-only public capabilities: Apple Pay + live payment methods policy
  useEffect(() => {
    let cancelled = false
    setApplePaySupported(detectApplePay())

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
  }, [])

  // Initial mount only: hydrate fresh cart once.
  // Cross-tab account switches NEVER trigger an early refreshCart() here because a peer login tab
  // may still be running handleCartBind(); issuing an early GET against an expired cart cookie
  // could clear the freshly restored member cart cookie. Post-bind cart updates arrive via CartProvider's
  // authoritative notifyCartSynced() listener.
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
    return () => { active = false }
  }, [refreshCart, getSessionEpoch])

  // Identity-scoped account address load (initial mount + every cross-tab session change),
  // strictly guarded by identity version & session epoch.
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
        fetchAccountSession(),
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
          // Revoked account session: NEVER silently demote to guest — prompt reauthentication!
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
          // Genuine unauthenticated guest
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
            // Transient upstream error — do NOT silently claim guest status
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
    return () => { cancelled = true }
  }, [identityCycle, getSessionEpoch, handleSessionRevoked])

  // Idempotent authenticated cart binding on /checkout mount/sign-in (even when a guest email
  // already populated `cart.customer_id`!). Latches `autoBoundCartIdRef` ONLY after success
  // or terminal `CART_OWNERSHIP_CONFLICT` / `401 SESSION_REVOKED` so transient errors retry.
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
        // Transient 5xx / network error: leave autoBoundCartIdRef and cartBindSuccessKey unset
        // so payment-time retry can bind and emit begin_checkout on the final merged cart (P2-8).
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

  // Populate address form cleanly whenever cart identity changes (never carry over a prior account's fields)
  useEffect(() => {
    if (!cart) return
    if (initializedFormCartIdRef.current === cart.id) {
      // Auto-prefill logged-in email from either bound cart.email or /account/api/auth/session
      // whenever the shopper has not manually edited or cleared the field.
      const fallbackEmail =
        (signedIn && cartBindSuccessKey === `${identityCycle}:${cart.id}` && cart.email) ||
        sessionEmail ||
        ''
      if (signedIn && fallbackEmail && !emailEditedRef.current) {
        setEmail(previous => previous || fallbackEmail)
      }
      return
    }
    emailEditedRef.current = false
    initializedFormCartIdRef.current = cart.id
    resetValidationRef.current()
    setShippingError(null)
    setEmail(cart.email || sessionEmailRef.current || '')
    setIncludeNote(false)
    setNote('')
    setShipping(toAddressForm(cart.shipping_address))
    if (
      cart.billing_address &&
      addressesDiffer(cart.shipping_address, cart.billing_address)
    ) {
      setSameAsShipping(false)
      setBilling(toAddressForm(cart.billing_address))
    } else {
      setSameAsShipping(true)
      setBilling({ ...EMPTY_ADDRESS })
    }
  }, [cart, cartBindSuccessKey, identityCycle, sessionEmail, signedIn])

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
  const visibleDeliveryError =
    validation.visibleErrors['checkout-delivery'] ?? null

  const formReady =
    validation.allIssues.length === 0 &&
    !ownershipConflictError &&
    initializedFormCartIdRef.current === cart?.id

  // Shipping is a prerequisite for payment, so resolve it independently of
  // email, billing and provider selection. Never save account details here.
  const { country_code, province, postal_code, city } = shipping
  const destination = useMemo(() => ({ country_code, province, postal_code, city }),
    [country_code, province, postal_code, city])
  const canQuote = !!country_code && !!city.trim() &&
    (!['US', 'CA'].includes(country_code) || !!(province.trim() && postal_code.trim()))
  const needsDelivery = !!cart?.items.length && canQuote && !hasFreeDelivery(cart, destination)
  const deliveryPaused = cartLoading || cartMutating || addressSaving || paymentSubmitting ||
    sdkSubmitting || recovering || hardLockedPending || !!ownershipConflictError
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
        const free = result.shipping_options.find(o => o.is_free && Number(o.amount) === 0)
        if (!free || result.cart.id !== cart.id) {
          setShippingError('Free shipping is unavailable for this address. Check your address or contact us.')
          return
        }
        const selected = hasFreeDelivery(result.cart, destination, free.id)
          ? result : await selectCheckoutShippingOption(free.id)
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
    const order = ['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',
      'pp_oceanpayment-klarna_oceanpayment','pp_oceanpayment-afterpay_oceanpayment']
    return paymentPolicy.methods.filter((method) => {
      if (!method.enabled) return false
      if (installmentMethod(method.id)) {
        return installmentMarket(billingCountry, cart?.currency_code)
      }
      if (method.id === 'pp_oceanpayment-applepay_oceanpayment') {
        return paymentPolicy.applepay_enabled && (paymentPolicy.applepay_hosted || applePaySupported)
      }
      return true
    }).sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id))
  }, [paymentPolicy, applePaySupported, billingCountry, cart?.currency_code])

  // Keep a valid default selected payment method
  useEffect(() => {
    if (enabledPaymentMethods.length === 0) return
    const currentStillValid = enabledPaymentMethods.some((m) => m.id === selectedProvider)
    if (!currentStillValid) {
      const firstAvailable = enabledPaymentMethods.find(
        (m) => applePaySupported || m.id !== 'pp_oceanpayment-applepay_oceanpayment'
      ) ?? enabledPaymentMethods[0]
      setSelectedProvider(firstAvailable.id)
    }
  }, [enabledPaymentMethods, selectedProvider, applePaySupported])

  const applySavedAddress = (addr: AccountAddress) => {
    const allowedSet = new Set(countryList.map((c) => c.iso_2.toUpperCase()))
    const code = (addr.country_code || '').toUpperCase()
    setShipping({
      first_name: addr.first_name || '',
      last_name: addr.last_name || '',
      company: addr.company || '',
      address_1: addr.address_1 || '',
      address_2: addr.address_2 || '',
      city: addr.city || '',
      province: addr.province || '',
      postal_code: addr.postal_code || '',
      country_code: allowedSet.has(code) ? code : '',
      phone: addr.phone || '',
    })
    setAddressSavedMessage(null)
    setAddressError(null)
    setShippingError(null)
  }

  const restoreAttempt = useCallback((attempt: PublicCheckoutAttemptView) => {
    if (attempt.cart_id !== cart?.id) return
    setPendingRecoveryHint(false)
    if (attempt.state === 'completed' && attempt.order) {
      setPendingAttempt(attempt)
      router.replace('/checkout/success')
    } else if (attempt.state === 'captured_order_pending') {
      setPendingAttempt(attempt)
      router.replace('/checkout/return?ref=' + encodeURIComponent(attempt.attempt_ref))
    } else if (attempt.safe_to_retry === true && ['declined', 'cancelled', 'expired'].includes(attempt.state)) {
      sentCardRef.current = null
      setUnverifiedCartId(null)
      setPendingAttempt(null)
      setActiveAttempt(null)
      setPaymentError(null)
    } else if (attempt.state !== 'awaiting_provider' || unverifiedPayment ||
        attempt.provider_id === 'pp_oceanpayment_oceanpayment' ||
        attempt.provider_id === 'pp_oceanpayment-applepay_oceanpayment') {
      // An existing card/wallet action could already have reached the gateway.
      // Only a verified closure can make a fresh submission safe.
      if (attempt.state === 'awaiting_provider') setUnverifiedCartId(attempt.cart_id)
      setActiveAttempt(null)
      setPendingAttempt(attempt)
      setPaymentError(null)
    } else {
      // A hosted redirect can resume its original trade. The server verifies
      // closure before allowing a switch to another provider.
      sentCardRef.current = null
      setPendingAttempt(null)
      setActiveAttempt(null)
      setPaymentError(null)
    }
  }, [cart?.id, router, unverifiedPayment])

  // Only entering checkout can claim the redirect. A visibility change or
  // status read while navigating OUT to Klarna must never cancel it.
  const claimKlarnaReturn = useCallback((persisted = false) => {
    const marker = klarnaHandoff.take()
    if (!marker) return
    // A new window with an opener can inherit a copy of sessionStorage.
    if (!persisted && window.opener &&
        (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming)?.type === 'navigate') return
    recoveryRead.current++
    queuedKlarnaReturn.current = {
      state: 'returning', cart_id: marker.cartId, attempt_ref: marker.attemptRef, provider_id: marker.provider,
    }
    setPendingAttempt(queuedKlarnaReturn.current)
    setPaymentError(null)
    setCheckingAttempt(false)
  }, [klarnaHandoff])
  useEffect(() => { claimKlarnaReturn() }, [claimKlarnaReturn])

  // Browsers may restore a frozen SDK and the old submit lock after a hosted
  // redirect or 3-D Secure challenge. Re-read the same attempt without replaying it.
  useEffect(() => {
    const onBack = (event: PageTransitionEvent) => {
      if (!event.persisted) return
      if (activeAttempt) {
        setPendingAttempt(activeAttempt)
        setActiveAttempt(null)
      }
      setSdkSubmitting(false)
      setPaymentSubmitting(false)
      setRecoveryAction(null)
      setPendingRecoveryHint(true)
      claimKlarnaReturn(true)
    }
    window.addEventListener('pageshow', onBack)
    return () => window.removeEventListener('pageshow', onBack)
  }, [activeAttempt, claimKlarnaReturn])

  useEffect(() => {
    if (!returningKlarna) {
      // Discard a handoff for a different bag once the cart has loaded.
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
      attempt.cart_id === original.cart_id && attempt.attempt_ref === original.attempt_ref &&
      attempt.provider_id === original.provider_id
    const canCancel = (attempt: PublicCheckoutAttemptView) =>
      matches(attempt) && attempt.safe_to_retry === false && !attempt.klarna_approved &&
      (attempt.state === 'awaiting_provider' || attempt.state === 'expired')

    const reset = async () => {
      // Check the current cookie binding first. Another tab may have moved
      // on, or an approval may already be available before we request closure.
      let latest = await fetchCheckoutStatus()
      if (!current()) return
      if (canCancel(latest) && queuedKlarnaReturn.current === original) {
        queuedKlarnaReturn.current = null
        try {
          latest = await cancelCheckoutPayment(original.attempt_ref, original.provider_id)
          if (!matches(latest)) throw new Error('Checkout attempt changed')
        } catch {
          // A receipt can arrive during cancellation. Re-read once without
          // retrying the mutation, including on CANCELLATION_UNCONFIRMED.
          if (!current()) return
          latest = await fetchCheckoutStatus()
        }
      }
      if (!current()) return
      queuedKlarnaReturn.current = null
      // Never apply permission to retry from a different payment to this one.
      if (latest.cart_id !== original.cart_id || canCancel(latest) ||
          (latest.safe_to_retry === true && !matches(latest))) {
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
      setPendingRecoveryHint(false)
      // Never lock the shopper in an unconfirmed-cancellation box; leave all 5 methods ready.
      setPendingAttempt(null)
    })
    return () => { stopped = true }
  }, [cart?.id, pendingAttempt, returningKlarna, restoreAttempt])

  // Read the browser-bound attempt before re-saving an address or starting
  // another provider. A dropped redirect must not strand a returning shopper.
  const hasDelivery = !!cart?.shipping_methods.length
  const pendingRef = pending?.attempt_ref
  useEffect(() => {
    if (typeof document === 'undefined' || !cart?.id || (!hasDelivery && !pendingRecoveryHint && !pendingRef) || paymentSubmitting ||
        addressSaving || activeAttempt || recovering) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      // The same pageshow can fire this listener before the return lock renders.
      if (queuedKlarnaReturn.current?.cart_id === cart.id) return
      const seq = ++recoveryRead.current
      // A saved bag can already have a pending charge. Don't let Enter,
      // Express or the sticky button cancel this read by starting a write.
      if (!pendingRef) setCheckingAttempt(true)
      try {
        const attempt = await fetchCheckoutStatus(pendingRef)
        if (attempt.cart_id !== cart.id) throw new Error('Checkout bag changed')
        if (!stopped && seq === recoveryRead.current) restoreAttempt(attempt)
      } catch {
        // A new bag normally has no attempt. Do not clear a known conflict on a 404.
        if (!stopped && seq === recoveryRead.current && unverifiedPayment && !pendingRef) {
          setPendingRecoveryHint(false)
          setPaymentError('No matching payment could be verified in this browser. Check the original browser or contact support.')
        }
      } finally {
        if (!stopped && seq === recoveryRead.current) setCheckingAttempt(false)
      }
      if (!stopped && pendingRef) timer = setTimeout(read, 12000)
    }
    const resume = () => {
      if (document.visibilityState === 'visible') { clearTimeout(timer); void read() }
    }
    if (pendingRef && !pendingRecoveryHint) timer = setTimeout(read, 12000)
    // Verified closure already cleared the binding. Don't block the restored
    // Pay buttons on an immediate, redundant status request.
    else if (pendingRecoveryHint || (!unverifiedPayment && cancelledKlarnaCart !== cart.id)) void read()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      stopped = true
      setCheckingAttempt(false)
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [cart?.id, hasDelivery, pendingRef, pendingRecoveryHint, addressSaving, activeAttempt, paymentSubmitting, recovering, restoreAttempt, cancelledKlarnaCart, unverifiedPayment])

  useEffect(() => {
    if (typeof document !== 'undefined' && (paymentError || pendingRecoveryHint || activeAttempt || returningKlarna)) {
      document.getElementById(activeAttempt ? 'checkout-secure-form' : 'checkout-payment-notice')
        ?.scrollIntoView({ block: 'center' })
    }
  }, [activeAttempt, paymentError, pendingRecoveryHint, returningKlarna])

  const continueAttempt = (attempt: PublicCheckoutAttemptView, expected: string) => {
    const action = attempt.action
    if (attempt.state !== 'awaiting_provider' || !action || attempt.provider_id !== expected) {
      throw new Error('Unexpected payment session')
    }
    if (action.kind === 'paypal_redirect') {
      if (expected !== 'pp_paypal_paypal' || !isSafePayPalRedirectUrl(action.approval_url)) throw new Error('Invalid PayPal session')
      window.location.assign(action.approval_url)
      return
    }
    if (action.sandbox !== paymentPolicy?.ocean_sandbox) throw new Error('Unexpected payment environment')
    if (action.kind === 'ocean_redirect') {
      if (installmentMethod(expected) !== action.method || !installmentUrl(action.approval_url, action.sandbox))
        throw new Error('Invalid installment session')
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
    const expectedProvider = action.method === 'ApplePay' ? 'pp_oceanpayment-applepay_oceanpayment' : 'pp_oceanpayment_oceanpayment'
    if (expected !== expectedProvider) throw new Error('Unexpected provider')
    if (action.kind === 'ocean_hosted') {
      if (action.method !== 'ApplePay') throw new Error('Unexpected Apple Pay provider')
      submitHostedApplePay(action.fields, action.sandbox)
      return
    }
    setPendingAttempt(null)
    setSelectedProvider(expectedProvider)
    setActiveAttempt(attempt)
  }

  const recover = async (action: 'resume' | 'check' | 'cancel', next?: StorefrontProviderId) => {
    const original = pending ?? activeAttempt
    if (!cart || recovering || checkingAttempt || paymentSubmitting || sdkSubmitting) return
    if (!original) {
      if (action === 'check' && unverifiedPayment) setPendingRecoveryHint(true)
      return
    }
    if (action === 'resume' && (processing || !formReady ||
        !enabledPaymentMethods.some(m => m.id === original.provider_id) ||
        !validation.validateOnSubmit().ok)) return
    const seq = ++recoveryRead.current
    setRecoveryAction(action)
    setPaymentError(null)
    try {
      const latest = action === 'cancel'
        ? await cancelCheckoutPayment(original.attempt_ref, original.provider_id)
        : await fetchCheckoutStatus(original.attempt_ref)
      if (seq !== recoveryRead.current || latest.attempt_ref !== original.attempt_ref ||
          latest.cart_id !== cart.id || latest.provider_id !== original.provider_id) return
      restoreAttempt(latest)
      if (action === 'cancel' && latest.safe_to_retry && next) setSelectedProvider(next)
      if (action === 'resume' && !latest.safe_to_retry && latest.state === 'awaiting_provider' &&
          latest.cart_revision === cart.cart_revision && latest.action) {
        continueAttempt(latest, original.provider_id)
      }
    } catch (err) {
      if (seq !== recoveryRead.current) return
      if (err instanceof StoreApiError && (err.code === 'CHECKOUT_SESSION_MISSING' || err.code === 'ATTEMPT_NOT_FOUND')) {
        // A different tab may have switched the bound attempt. Never cancel
        // that new attempt, or treat a missing session as proof of closure.
        try {
          const current = await fetchCheckoutStatus()
          if (seq !== recoveryRead.current) return
          if (current.cart_id === cart.id && current.attempt_ref === original.attempt_ref) {
            restoreAttempt(current)
            if (current.safe_to_retry ||
                current.state === 'completed' || current.state === 'captured_order_pending') return
          }
        } catch { /* No verified result. Keep the payment locked. */ }
        if (seq === recoveryRead.current) {
          setPaymentError('We could not confirm this payment. Refresh checkout to check again. If you already paid, do not pay again.')
        }
      } else {
        if (action === 'cancel' && activeAttempt) {
          setActiveAttempt(null)
          setPendingAttempt(original)
          setUnverifiedCartId(cart.id)
        }
        setPaymentError(describeCheckoutError(err))
      }
    } finally {
      if (seq === recoveryRead.current) setRecoveryAction(null)
    }
  }

  const submitCard = (attempt: PublicCheckoutAttemptView) => {
    const action = attempt.action
    if (action?.kind !== 'ocean_embedded' || action.method !== 'Credit Card' ||
        action.sandbox !== paymentPolicy?.ocean_sandbox) throw new Error('Invalid card session')
    if (sentCardRef.current === attempt.attempt_ref) {
      restoreAttempt(attempt)
      return
    }
    sentCardRef.current = attempt.attempt_ref
    setActiveAttempt(attempt)
    if (!inlineCard?.submit(action.fields, action.sandbox)) {
      sentCardRef.current = null
      setPaymentError('The secure card form changed. Please review your details and try again.')
    }
  }

  const handleCheckoutSubmit = async (express = false) => {
    if (!cart || processing || checkingAttempt || submitInFlight.current || paymentMethodsLoading ||
        hardLockedPending || ownershipConflictError || (express && activeAttempt)) return
    const provider = express ? 'pp_paypal_paypal' : selectedProvider
    if (!provider || !enabledPaymentMethods.some(m => m.id === provider)) return
    // Enter uses the selected method. Express has its own rules, but an
    // invalid Express click must leave the current card frame intact.
    const check = validation.validateOnSubmit(express ? validateDetails(false).rawErrorMap : undefined)
    if (!check.ok || initializedFormCartIdRef.current !== cart.id) return
    if (express) setSelectedProvider(provider)
    if (activeAttempt) {
      if (activeAttempt.provider_id === provider && provider === 'pp_oceanpayment_oceanpayment' &&
          activeAttempt.cart_revision === cart.cart_revision && inlineCard) {
        setPaymentError(null)
        submitCard(activeAttempt)
      }
      return
    }
    if (provider === 'pp_oceanpayment_oceanpayment' && !inlineCard) {
      scrollAndFocusField('checkout-secure-form')
      return
    }
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    submitInFlight.current = true
    setCancelledKlarnaCart(null)
    setAddressSaving(true)
    setAddressError(null)
    setAddressSavedMessage(null)
    setShippingError(null)
    setPaymentError(null)
    setActiveAttempt(null)

    try {
      const res = await saveCheckoutAddress({
        email: email.trim(),
        order_note: includeNote ? note : '',
        shipping_address: shipping,
        same_as_shipping: sameAsShipping,
        ...(sameAsShipping ? {} : { billing_address: billing }),
        attribution: readBrowserAttribution(),
      })
      if (sessionChanged(epoch, identityVersion)) return
      const free = res.shipping_options.find(o=>o.is_free && Number(o.amount) === 0)
      const autoSelectId = free && !res.cart.shipping_methods.some(m=>m.shipping_option_id===free.id)
        ? free.id : null
      let readyCart = res.cart
      setAddressSavedMessage(null)

      if (signedIn && saveAddressToAccount) {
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
            phone: shipping.phone,
          })
          if (sessionChanged(epoch, identityVersion)) return
          setSavedAddresses((prev) => [created.address, ...prev])
          setSaveAddressToAccount(false)
        } catch (saveAddrErr) {
          if (sessionChanged(epoch, identityVersion)) return
          if (
            saveAddrErr instanceof StoreApiError &&
            saveAddrErr.status === 401 &&
            saveAddrErr.code === 'SESSION_REVOKED'
          ) {
            handleSessionRevoked()
            return
          }
          setAddressSavedMessage('Address saved for this order. We could not save it to your account.')
        }
      }

      // Account sync can outlive the saved cart or its delivery options.
      const selectionStale = () =>
        sessionChanged(epoch, identityVersion)
      if (autoSelectId && !selectionStale()) {
        try {
          const shipSelected = await selectCheckoutShippingOption(autoSelectId)
          if (selectionStale()) return
          readyCart = shipSelected.cart
        } catch (shipErr) {
          if (selectionStale()) return
          if (
            shipErr instanceof StoreApiError &&
            shipErr.status === 401 &&
            shipErr.code === 'SESSION_REVOKED'
          ) {
            handleSessionRevoked()
            return
          }
          setCartDirect(res.cart, epoch)
          setShippingError(describeCheckoutError(shipErr))
          return
        }
      }
      if (selectionStale()) return
      setCartDirect(readyCart, epoch)
      if (!free || !hasFreeDelivery(readyCart, shipping, free.id)) {
        setShippingError('Free shipping is unavailable for this address. Check your address or contact us.')
        return
      }
      if (readyCart.total!==cart.total || readyCart.currency_code!==cart.currency_code) {
        setPaymentError('Your total has changed. Review the updated order summary before continuing.')
        return
      }
      setAddressSaving(false)
      await handleInitiatePayment(readyCart,provider)
    } catch (err) {
      if (sessionChanged(epoch, identityVersion)) return
      if (err instanceof StoreApiError && err.status === 401 && err.code === 'SESSION_REVOKED') {
        handleSessionRevoked()
        return
      }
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
      setPromoFeedback({
        kind: 'success',
        text: `Promo code ${trimmed.toUpperCase()} applied.`,
      })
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

  const handleInitiatePayment = async (cart: StorefrontCartView, selectedProvider: StorefrontProviderId) => {
    if (!submitInFlight.current || !hasFreeDelivery(cart, shipping) || !selectedProvider || paymentSubmitting) return
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    setPaymentSubmitting(true)
    setPaymentError(null)
    setPendingRecoveryHint(false)
    setActiveAttempt(null)

    let submittedCartId: string | null = null
    try {
      let confirmedCart = cart

      // If mount-time bind hit a transient error, retry idempotent account bind before preparing payment
      if (signedIn && autoBoundCartIdRef.current !== cart.id) {
        const bound = await bindCartToAccount()
        if (sessionChanged(epoch, identityVersion)) return
        const resolvedCartId = bound.cart?.id ?? cart.id
        autoBoundCartIdRef.current = resolvedCartId
        setCartDirect(bound.cart, epoch)
        setCartBindSuccessKey(`${identityCycle}:${resolvedCartId}`)
        notifyCartSynced()
        if (!bound.cart) return
        emitBeginCheckoutOnce(bound.cart, identityCycle)
        if (bound.cart.total !== cart.total || bound.cart.currency_code !== cart.currency_code ||
            !hasFreeDelivery(bound.cart, shipping)) {
          setPaymentError('Your shopping bag changed. Review the delivery address and total before continuing.')
          return
        }
        confirmedCart = bound.cart
      }

      // A retry bind or submit-time selection can confirm a different cart or tier.
      const activeCartRevision = confirmedCart.cart_revision
      trackAddShippingInfo?.(confirmedCart.id, confirmedCart.items, confirmedCart.shipping_methods)
      trackAddPaymentInfo?.({
        amountCents: parseMajorToCents(cart.total, { allowZero: true }),
        currency: cart.currency_code,
      })

      // Step 1: Acknowledge & persist HttpOnly recovery binding BEFORE upstream payment side effect
      await prepareCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (sessionChanged(epoch, identityVersion)) return

      // Step 2: Create/recover managed payment attempt using the already-persisted binding
      submittedCartId = confirmedCart.id
      const attempt = await createCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (sessionChanged(epoch, identityVersion)) return
      if (attempt.state === 'completed' && attempt.order) {
        setPendingAttempt(attempt)
        router.replace('/checkout/success')
        return
      }

      if (
        attempt.state === 'initiating' ||
        attempt.state === 'verifying' ||
        attempt.state === 'captured_order_pending'
      ) {
        setPendingAttempt(attempt)
        router.push(
          `/checkout/return?ref=${encodeURIComponent(attempt.attempt_ref)}`
        )
        return
      }

      if (attempt.state === 'declined' || attempt.state === 'cancelled') {
        if (!attempt.safe_to_retry) {
          restoreAttempt(attempt)
          return
        }
        setPaymentError(
          'Payment could not be initialized. Please try again or choose another payment method.'
        )
        return
      }

      if (attempt.state === 'expired') {
        if (!attempt.safe_to_retry) {
          restoreAttempt(attempt)
          return
        }
        setPaymentError(
          'Your previous checkout session expired. Please refresh your bag or try another payment method.'
        )
        return
      }

      if (attempt.state === 'awaiting_provider') {
        if (!attempt.action || attempt.provider_id !== selectedProvider || attempt.cart_revision !== activeCartRevision)
          restoreAttempt(attempt)
        else if (selectedProvider === 'pp_oceanpayment_oceanpayment') submitCard(attempt)
        else continueAttempt(attempt, selectedProvider)
      }
    } catch (err) {
      if (sessionChanged(epoch, identityVersion)) return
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
      const conflict = err instanceof StoreApiError && [
        'CHECKOUT_ALREADY_IN_PROGRESS', 'PAYMENT_SESSION_ALREADY_EXISTS',
        'CANCELLATION_UNCONFIRMED', 'ATTEMPT_NOT_FOUND', 'ORDER_RECONCILIATION_REQUIRED',
        'IDEMPOTENCY_CONFLICT', 'CHECKOUT_CAPABILITY_REQUIRED',
      ].includes(err.code)
      if (conflict || (submittedCartId && (!(err instanceof StoreApiError) || err.status >= 500))) {
        setUnverifiedCartId(submittedCartId ?? cart.id)
        setPendingRecoveryHint(true)
      }
    } finally {
      if (!sessionChanged(epoch, identityVersion)) {
        setPaymentSubmitting(false)
      }
    }
  }

  const handleOceanError = useCallback(
    (msg: string, options?: { clearAttempt?: boolean }) => {
      setPaymentError(sanitizeCardFrameMessage(msg))
      if (sentCardRef.current && cart?.id) {
        setUnverifiedCartId(cart.id)
        setActiveAttempt(null)
        setPendingRecoveryHint(true)
      } else if (options?.clearAttempt) {
        setActiveAttempt(null)
        setPendingRecoveryHint(true)
      }
      scrollAndFocusField('checkout-secure-form')
    },
    [cart?.id]
  )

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

  const processing = addressSaving || paymentSubmitting || sdkSubmitting || cartLoading || cartMutating || recovering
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
  const canPayPal = enabledPaymentMethods.some(method=>method.id==='pp_paypal_paypal')
  const canCard = enabledPaymentMethods.some(method=>method.id==='pp_oceanpayment_oceanpayment')
  const savedShipping = !shippingHasRawError && buildShippingAddressKey(shipping)===buildShippingAddressKey(cart.shipping_address)
  const savedBilling = !billingHasRawError &&
    buildShippingAddressKey(billing)===buildShippingAddressKey(cart.billing_address)
  const price = formatMajorDecimalCurrency(cart.total,cart.currency_code)
  const primaryButtonLabel = cardSelected
    ? (formReady && !inlineCard ? 'Loading card form…' : 'Pay Securely')
    : selectedProvider === 'pp_paypal_paypal'
      ? 'Proceed to PayPal'
      : installmentMethod(selectedProvider)
        ? 'Continue to ' + installmentMethod(selectedProvider)
        : selectedProvider === 'pp_oceanpayment-applepay_oceanpayment'
          ? 'Continue with Apple Pay'
          : 'Place order'
  const payButtonDisabled =
    processing ||
    checkingAttempt ||
    paymentMethodsLoading ||
    hardLockedPending ||
    !!ownershipConflictError ||
    !enabledPaymentMethods.some((m) => m.id === selectedProvider) ||
    (cardSelected && formReady && !inlineCard)
  const showInlinePayButton = !activeApplePay && !hardLockedPending
  return (
    <PageContainer width="default" maskSensitiveContent className={'checkout-form lg:pb-24 ' + checkoutUI.page}>
      {canCard && (cardSelected || formReady) && !hardLockedPending && !ownershipConflictError && paymentPolicy ? (
        <CardResources sandbox={paymentPolicy.ocean_sandbox} />
      ) : null}
      <div className="space-y-8 pb-8 lg:pb-0">
        <CheckoutTitle>Checkout</CheckoutTitle>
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

        {cancelledBanner && !hardLockedPending ? (
          <Alert variant="info" title="Back to checkout">
            Your shopping bag is saved. If you did not pay, choose another payment method below.
          </Alert>
        ) : null}

        <div className={checkoutUI.columns}>
          {/* Left Column: 1. Contact & Account, 2. Address, 3. Delivery, 4. Payment */}
          <div className="min-w-0 space-y-7">
            <CheckoutPerks />
            {canPayPal && (
              <div>
                <fieldset className="border border-[#ccc] px-5 pb-5 min-w-0">
                  <legend className="text-center px-3 text-xs font-medium">Express Checkout</legend>
                  <button type="button" id="express-paypal" data-checkout-submit="true"
                    onClick={() => void handleCheckoutSubmit(true)}
                    disabled={busy || checkingAttempt || paymentMethodsLoading || !!ownershipConflictError} className="mt-2 block w-full rounded-md bg-[#ffc439] text-black py-2.5 text-sm cursor-pointer hover:bg-[#ffb92d] disabled:opacity-60 disabled:cursor-not-allowed">
                    Pay with <strong className="text-base font-bold italic text-[#003087]">Pay<span className="text-[#0070ba]">Pal</span></strong>
                  </button>
                </fieldset>
                <div className="flex items-center gap-3 mt-5 text-xs text-[#525252] before:flex-1 before:border-t before:border-[#ddd] after:flex-1 after:border-t after:border-[#ddd]">
                  Or continue below
                </div>
              </div>
            )}
            {signedIn && savedAddresses.length > 0 && (
              <div className="rounded-xl border border-[#e5e5e5] bg-[#f8f9fa] p-3.5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#15803d]">
                  <UserCheck className="h-4 w-4" strokeWidth={2} />
                  <span>Saved addresses</span>
                </div>
                <div className="flex flex-wrap gap-2">
                  {savedAddresses.map((addr) => (
                    <button
                      key={addr.id}
                      type="button"
                      disabled={busy} onClick={() => applySavedAddress(addr)}
                      className="rounded-full border border-[#d4d4d4] bg-white px-3.5 py-1.5 text-xs font-medium text-[#111111] hover:border-[#111111] transition-colors cursor-pointer"
                    >
                      {addr.address_name ||
                        `${addr.first_name ?? ''} ${addr.last_name ?? ''}`.trim() ||
                        addr.address_1}{' '}
                      · {addr.city}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <form ref={formRef} id="checkout-form" noValidate onSubmit={event => {
              event.preventDefault()
              return handleCheckoutSubmit()
            }} onChange={()=>setActiveAttempt(null)}>
              {validation.showSummary ? (
                <div className="mb-6">
                  <CheckoutValidationSummaryBanner
                    issues={validation.visibleIssues}
                    onJumpToFirst={validation.jumpToFirst}
                    testId="checkout-validation-summary"
                  />
                </div>
              ) : null}
              <fieldset disabled={busy} className="space-y-7 min-w-0">
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className={checkoutUI.heading}>Contact</h2>
                    {!signedIn && <Link href="/account/login?next=%2Faccount%2Fcheckout-resume" data-testid="checkout-signin-link" className="text-sm underline">Sign in</Link>}
                  </div>
                  <CheckoutField
                    id="checkout-email"
                    label="Email address *"
                    type="email"
                    required
                    autoComplete="email"
                    error={visibleEmailError}
                    errorId="checkout-email-error"
                    value={email}
                    onChange={(e) => {
                      const next = e.target.value
                      emailEditedRef.current = true
                      setEmail(next)
                      validation.markChanged(
                        'checkout-email',
                        Boolean(checkoutEmailError(next, { ocean: isOceanSelected }))
                      )
                    }}
                    onBlur={(e) => {
                      validation.markBlurred('checkout-email', e.target.value)
                    }}
                  />
                  {addressSavedMessage && <Alert variant="success">{addressSavedMessage}</Alert>}
                </section>
                <div className="space-y-4">
                  <CheckoutAddress
                    key={cart.id}
                    kind="shipping"
                    value={shipping}
                    countries={countryList}
                    errors={visibleShippingErrors}
                    onChange={(next) => {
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
                    onFieldBlur={(key, val) =>
                      validation.markBlurred(addressFieldDomId('', 'shipping', key), val)
                    }
                    saved={savedShipping}
                  />
                  <SameBillingAddress
                    checked={sameAsShipping}
                    onChange={(checked) => {
                      setSameAsShipping(checked)
                      if (checked) {
                        validation.clearFields(buildOrderedAddressIds('', 'billing'))
                      }
                    }}
                  />
                  {signedIn ? (
                    <label className="flex items-center gap-2.5 text-sm text-[#404040] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={saveAddressToAccount}
                        onChange={(e) =>
                          setSaveAddressToAccount(e.target.checked)
                        }
                        className="h-4 w-4 rounded border-[#a3a3a3] accent-[#111111]"
                      />
                      <span>Save this shipping address to my account</span>
                    </label>
                  ) : null}
                </div>

                {!sameAsShipping && (
                  <CheckoutAddress
                    kind="billing"
                    value={billing}
                    countries={countryList}
                    errors={visibleBillingErrors}
                    onChange={(next) => {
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
                    onFieldBlur={(key, val) =>
                      validation.markBlurred(addressFieldDomId('', 'billing', key), val)
                    }
                    saved={savedBilling}
                  />
                )}
                {addressError && <Alert variant="danger" title="Address Verification">{addressError}</Alert>}
                <section className="flex flex-col gap-3 lg:gap-5">
                  <h2 className={checkoutUI.heading}>Delivery options *</h2>
                  {shippingError && <Alert variant="danger" title="Delivery Option">{shippingError}{' '}
                    <button type="button" className="underline" onClick={() => setShippingError(null)}>Retry delivery</button>
                  </Alert>}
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
                      <input type="radio" checked={deliveryReady} disabled={!deliveryReady} readOnly required aria-label="Free shipping" className="size-4 accent-black" />
                      <span>{deliveryReady ? 'Free shipping' : !canQuote ? 'Enter your delivery address to confirm shipping.'
                        : shippingError ? 'Delivery unconfirmed' : 'Checking free shipping…'}</span>
                      {deliveryReady && <strong className="ml-auto">FREE</strong>}
                    </div>
                    <CheckoutFieldErrorText id="checkout-delivery-error" message={visibleDeliveryError} />
                  </div>
                </section>
              </fieldset>
            </form>
            <section className="flex flex-col gap-4 lg:gap-6">
              <h2 className={checkoutUI.heading}>Payment</h2>

              <div id="checkout-payment-notice" className="empty:hidden space-y-3">
              {hardLockedPending && pending && (pending.klarna_approved || pending.afterpay_approved) && (
                <Alert variant="info" title="Payment Approved" className="break-words">
                  <p className="mb-3">
                    {pending.afterpay_approved ? 'Afterpay' : 'Klarna'} has approved your payment. No further payment is needed.
                  </p>
                  <Button type="button" size="sm" variant="secondary" disabled={recovering} onClick={() => void recover('check')}>
                    Check payment status
                  </Button>
                </Alert>
              )}
              {hardLockedPending && !pending?.klarna_approved && !pending?.afterpay_approved &&
                pending?.state !== 'completed' && pending?.state !== 'captured_order_pending' && (
                <Alert variant="warning" title="Check your payment" className="break-words">
                  <div className="space-y-3" data-testid="checkout-payment-recovery">
                    <p>
                      We couldn’t confirm your payment yet. Please don’t pay again.
                      Check the status here or look for a confirmation email.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" disabled={recovering || checkingAttempt}
                        loading={checkingAttempt || recoveryAction === 'check'} onClick={() => void recover('check')}>
                        Check payment status
                      </Button>
                      {pending && (pending.state === 'awaiting_provider' || pending.state === 'expired' ||
                        (pending.state === 'verifying' && pending.failure_code === 'CART_CHANGED')) && (
                        <Button type="button" size="sm" variant="secondary" disabled={recovering || checkingAttempt}
                          loading={recoveryAction === 'cancel'} onClick={() => {
                            if (window.confirm('Ask your payment provider to cancel this unfinished payment?')) void recover('cancel')
                          }}>
                          Cancel unfinished payment
                        </Button>
                      )}
                    </div>
                    <p>
                      <Link className="underline" href="/account/orders">View orders</Link>
                      {' or send your checkout email and payment time to '}
                      <a className="underline" href={SITE_CONTACT_CONFIG.email.href}>{SITE_CONTACT_CONFIG.email.displayValue}</a>.
                    </p>
                  </div>
                </Alert>
              )}
              {paymentError ? (
                <Alert variant="danger" title="Payment Notice">
                  <p className="m-0">{paymentError}</p>
                </Alert>
              ) : null}
              </div>

              {paymentMethodsLoading ? (
                <div className="space-y-2.5">
                  <div className="h-16 rounded-xl bg-[#f3f4f6] animate-pulse" />
                  <div className="h-16 rounded-xl bg-[#f3f4f6] animate-pulse" />
                </div>
              ) : enabledPaymentMethods.length === 0 ? (
                <Alert variant="warning" title="Online Payment Unavailable">
                  No online payment methods are currently enabled for this
                  region. Please contact {SITE_CONTACT_CONFIG.email.displayValue}.
                </Alert>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Payment method"
                  data-testid="checkout-payment-methods"
                  className={checkoutUI.methods}
                >
                  {enabledPaymentMethods.map(method => {
                    const plan = installmentMethod(method.id)
                    const selected = (hardLockedPending ? pending?.provider_id : selectedProvider) === method.id
                    const disabled = processing || hardLockedPending
                    const paypal = method.id === 'pp_paypal_paypal'
                    const isCard = method.id === 'pp_oceanpayment_oceanpayment'
                    const apple = method.id === 'pp_oceanpayment-applepay_oceanpayment'
                    return (
                      <div
                        key={method.id}
                        data-selected={selected}
                        data-testid={'payment-option-' + method.id}
                        className={
                          'bg-white ' +
                          (selected
                            ? 'relative z-[1] rounded-lg outline-1 outline-[#111] -outline-offset-1'
                            : 'first:rounded-t-lg last:rounded-b-lg hover:bg-[#fafafa]')
                        }
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          data-testid={'payment-method-' + method.id}
                          disabled={disabled}
                          onClick={() => {
                            if (activeAttempt) {
                              if (activeAttempt.provider_id !== method.id) void recover('cancel', method.id)
                              return
                            }
                            setActiveAttempt(null)
                            setPendingAttempt(null)
                            setSelectedProvider(method.id)
                            setPaymentError(null)
                          }}
                          className={
                            'flex w-full items-center gap-3 p-3 sm:p-4 text-left disabled:cursor-not-allowed cursor-pointer ' +
                            (!selected || processing ? 'disabled:opacity-50' : '')
                          }
                        >
                          <span
                            className={
                              'size-4 shrink-0 rounded-full border ' +
                              (selected
                                ? 'border-[#111] bg-[radial-gradient(circle,#fff_3px,#111_3.5px)]'
                                : 'border-[#aaa]')
                            }
                          />
                          <span className="flex-1 min-w-0 text-sm sm:text-base font-medium">
                            {apple ? 'Apple Pay' : plan === 'Klarna' ? 'Pay with Klarna' : plan ?? method.label}
                          </span>
                          {(!isCard || !selected) && (
                            <span className="flex shrink-0 justify-end" aria-hidden="true">
                              <InstallmentBadge provider={method.id} compact />
                            </span>
                          )}
                        </button>
                        {selected && (
                          <div className="min-w-0 px-2.5 pb-4 sm:px-4 sm:pb-4 sm:pl-11 text-sm text-[#595959] leading-5">
                            {isCard ? (
                              <div id="checkout-secure-form" tabIndex={-1} className="min-w-0">
                                <div className="mb-2 [&_span]:flex [&_span]:flex-wrap [&_span]:items-center [&_span]:gap-x-2 [&_span]:gap-y-1 [&_img]:h-[17px] [&_img]:w-auto [&_img]:max-w-[40px] [&_img]:object-contain">
                                  <InstallmentBadge provider={method.id} />
                                </div>
                                {!hardLockedPending && !ownershipConflictError && paymentPolicy ? (
                                  <OceanEmbeddedPanel
                                    attemptRef={'card-' + cart.id + '-' + identityCycle}
                                    method="Credit Card"
                                    sandbox={paymentPolicy.ocean_sandbox}
                                    fields={EMPTY_OCEAN_FIELDS}
                                    onInlineCardChange={setInlineCard}
                                    onProcessingChange={setSdkSubmitting}
                                    onDeclinedOrError={handleOceanError}
                                    onPaymentComplete={() => {
                                      if (sentCardRef.current) window.location.assign('/checkout/return?ref=' + encodeURIComponent(sentCardRef.current))
                                    }}
                                  />
                                ) : (
                                  <p className="m-0">
                                    {hardLockedPending
                                      ? 'Check your payment status above before entering your card again.'
                                      : 'Resolve the account notice above before entering your card.'}
                                  </p>
                                )}
                              </div>
                            ) : apple && activeApplePay && activeApplePay.action?.kind === 'ocean_embedded' ? (
                              <div id="checkout-secure-form" tabIndex={-1} className="min-w-0">
                                <OceanEmbeddedPanel
                                  attemptRef={activeApplePay.attempt_ref}
                                  method={activeApplePay.action.method}
                                  sandbox={activeApplePay.action.sandbox}
                                  fields={activeApplePay.action.fields}
                                  onDeclinedOrError={handleOceanError}
                                  onProcessingChange={setSdkSubmitting}
                                />
                              </div>
                            ) : (
                              <p className="m-0">
                                {paypal
                                  ? 'Continue to PayPal to complete your purchase.'
                                  : plan
                                    ? 'Continue to ' + plan + ' to view your payment options.'
                                    : 'Pay with Apple Pay on a compatible Apple device.'}
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}
              <div className="pt-1 text-sm">
                <label className="inline-flex items-center gap-3 cursor-pointer lg:text-base">
                  <input type="checkbox" className="size-5 accent-black" checked={includeNote} disabled={busy}
                    onChange={e=>{setIncludeNote(e.target.checked);setActiveAttempt(null)}} />
                  Add a note to your order
                </label>
                {includeNote && <textarea form="checkout-form" aria-label="Order note" rows={3} maxLength={500}
                  value={note} onChange={e=>{setNote(e.target.value);setActiveAttempt(null)}} disabled={busy}
                  className="block w-full mt-3 p-3 rounded-lg border border-[#ccc]" />}
              </div>
              <div className="flex flex-col gap-4">
                <p className="m-0 text-xs leading-relaxed text-[#595959]">
                  By proceeding with your purchase, you agree to our{' '}
                  <Link target="_blank" href="/terms-conditions" className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]">Terms and Conditions</Link>,{' '}
                  <Link target="_blank" href="/privacy-policy" className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]">Privacy Policy</Link> and{' '}
                  <Link target="_blank" href="/refund_returns" className="text-[#111111] underline underline-offset-2 transition-colors hover:text-[#595959]">Refund &amp; Warranty</Link>.
                </p>
                {validation.showSummary && !openAttempt ? (
                  <CheckoutValidationSummaryBanner
                    issues={validation.visibleIssues}
                    onJumpToFirst={validation.jumpToFirst}
                    testId="checkout-validation-summary-bottom"
                    announce={false}
                  />
                ) : null}
                {!hardLockedPending && (
                  <div
                    data-testid="checkout-cta-actions"
                    className="flex flex-col items-center gap-3.5 pt-1"
                  >
                    {showInlinePayButton && (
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
                        className="!rounded-lg !min-h-14 !text-base !font-semibold tracking-[-0.01em]"
                        aria-label={sdkSubmitting?'Processing Secure Payment…':(cardSelected?'Pay Securely':selectedProvider==='pp_paypal_paypal'?'Proceed to PayPal':'Place order')+' · '+price}
                      >
                        {primaryButtonLabel}
                      </Button>
                    )}
                    <Link
                      href="/cart"
                      data-testid="checkout-return-to-cart"
                      className="inline-flex items-center justify-center gap-1.5 py-1.5 text-sm font-medium text-[#595959] transition-colors hover:text-[#111111] hover:underline underline-offset-4"
                    >
                      ← Return to Cart
                    </Link>
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Right Sticky Order Summary */}
          <aside className="contents lg:block lg:min-w-0">
            <div className={checkoutUI.summary + ' order-first lg:order-none'}>
              <div className="flex items-center justify-between gap-2">
                <h2 className={checkoutUI.summaryTitle}>
                  Order summary
                </h2>
              </div>
              <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee] max-h-[300px] overflow-y-auto pr-1 pt-1.5">
                {cart.items.map((item) => (
                  <li key={item.id} className="py-3 first:pt-0 flex gap-3">
                    <div className="relative h-10 w-10 lg:h-12 lg:w-12 shrink-0 rounded border border-[#ebebeb] bg-[#f5f5f5]">
                      <SafeMediaImage
                        src={item.thumbnail}
                        alt={item.product_title}
                        className="h-full w-full object-cover block"
                      />
                      <span className="absolute -top-1.5 -right-1.5 inline-flex h-5 min-w-[20px] items-center justify-center rounded-full bg-[#111111] px-1 text-[10px] font-semibold text-white tabular-nums">
                        {item.quantity}
                      </span>
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="m-0 text-sm lg:text-base font-semibold text-[#111111] [overflow-wrap:anywhere] line-clamp-3 leading-snug">
                        {item.product_title}
                      </p>
                      <p className="m-0 mt-2 text-sm lg:text-base font-medium">{formatMajorDecimalCurrency(item.unit_price,cart.currency_code)}</p>
                      {item.variant_title ? (
                        <p className="m-0 mt-0.5 text-sm lg:text-base text-[#666666] break-words">
                          {item.variant_title}
                        </p>
                      ) : null}
                    </div>
                    <span className="text-sm lg:text-base font-semibold text-[#111111] tabular-nums shrink-0">
                      {formatMajorDecimalCurrency(
                        item.line_total,
                        cart.currency_code
                      )}
                    </span>
                  </li>
                ))}
              </ul>

              {/* Inline Promo Code */}
              <details className="group space-y-3 border-y border-[#ddd] py-3" open={!!promoFeedback || cart.promotions.length>0}>
                <summary className="flex items-center justify-between cursor-pointer font-medium text-sm lg:text-base">
                  Add coupons <ChevronDown className="size-4 group-open:rotate-180" />
                </summary>
                <form
                  onSubmit={handlePromoSubmit}
                  className="flex items-center gap-2"
                >
                  <div className="relative flex-1">
                    <Tag
                      className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[#737373]"
                      strokeWidth={1.75}
                    />
                    <input
                      type="text"
                      value={promoCode}
                      onChange={(e) => setPromoCode(e.target.value)}
                      placeholder="Promo code"
                      aria-label="Promo code"
                      maxLength={64}
                      className="w-full rounded-lg border border-[#d4d4d4] bg-white pl-9 pr-3 py-2 text-xs text-[#111111] placeholder:text-[#8c8c8c] focus:border-[#111111] focus:outline-none"
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="secondary"
                    size="sm"
                    disabled={cartMutating || !promoCode.trim()}
                  >
                    Apply
                  </Button>
                </form>

                {promoFeedback ? (
                  <p
                    role="status"
                    className={`m-0 text-xs font-medium ${
                      promoFeedback.kind === 'error'
                        ? 'text-[#b91c1c]'
                        : 'text-[#15803d]'
                    }`}
                  >
                    {promoFeedback.text}
                  </p>
                ) : null}

                {cart.promotions.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {cart.promotions.map((promo) => (
                      <span
                        key={promo.code}
                        className="inline-flex items-center gap-1 rounded-full border border-[#d4d4d4] bg-[#f8f9fa] px-2.5 py-0.5 text-[11px] font-semibold text-[#111111]"
                      >
                        <span>{promo.code}</span>
                        {!promo.is_automatic ? (
                          <button
                            type="button"
                            disabled={cartMutating}
                            onClick={() => void handleRemovePromo(promo.code)}
                            aria-label={`Remove promo ${promo.code}`}
                            className="text-[#737373] hover:text-[#111111] cursor-pointer"
                          >
                            <X className="h-3 w-3" strokeWidth={2} />
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                ) : null}
              </details>

              {/* Authoritative Totals */}
              <dl className="m-0 space-y-2 text-sm lg:text-base">
                <div className="flex items-center justify-between text-[#595959]">
                  <dt>Subtotal</dt>
                  <dd className="m-0 font-medium text-[#111111] tabular-nums">
                    {formatMajorDecimalCurrency(
                      cart.item_subtotal,
                      cart.currency_code
                    )}
                  </dd>
                </div>

                {cart.discount_total !== '0.00' ? (
                  <div className="flex items-center justify-between text-[#15803d]">
                    <dt>Discount</dt>
                    <dd className="m-0 font-medium tabular-nums">
                      -
                      {formatMajorDecimalCurrency(
                        cart.discount_total,
                        cart.currency_code
                      )}
                    </dd>
                  </div>
                ) : null}

                <div className="flex items-center justify-between text-[#595959]">
                  <dt>Free shipping</dt>
                  <dd
                    data-testid="checkout-shipping-total"
                    className="m-0 font-medium text-[#111111] tabular-nums"
                  >
                    {cart.shipping_methods.length > 0
                      ? cart.shipping_total === '0.00'
                        ? 'FREE'
                        : formatMajorDecimalCurrency(
                            cart.shipping_total,
                            cart.currency_code
                          )
                      : 'FREE'}
                  </dd>
                </div>

                {cart.tax_total !== '0.00' ? (
                  <div className="flex items-center justify-between text-[#595959]">
                    <dt>Tax</dt>
                    <dd className="m-0 font-medium text-[#111111] tabular-nums">
                      {formatMajorDecimalCurrency(
                        cart.tax_total,
                        cart.currency_code
                      )}
                    </dd>
                  </div>
                ) : null}

                <div className="border-t border-[#e5e5e5] pt-3 flex items-baseline justify-between">
                  <dt className="text-base font-semibold text-[#111111]">
                    Total
                  </dt>
                  <dd
                    data-testid="checkout-total"
                    className={checkoutUI.total}
                  >
                    {formatMajorDecimalCurrency(cart.total, cart.currency_code)}
                  </dd>
                </div>
              </dl>

            </div>
            <CheckoutReviews />
          </aside>
        </div>
      </div>
    </PageContainer>
  )
}
