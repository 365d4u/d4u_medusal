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
import { CheckoutField, CheckoutAddress, CheckoutPerks, CheckoutReviews } from './CheckoutForm'
import { useCart } from '@/components/cart/CartProvider'
import { OceanEmbeddedPanel, type InlineCardControl } from './OceanEmbeddedPanel'
import {
  createAccountAddress,
  fetchAccountAddresses,
  type AccountAddress,
} from '@/lib/account-api'
import { readBrowserAttribution } from '@/lib/attribution'
import {
  bindCartToAccount,
  cancelCheckoutPayment,
  clearCart,
  createCheckoutPayment,
  describeCheckoutError,
  fetchCheckoutPaymentMethods,
  fetchCheckoutStatus,
  isSafePayPalRedirectUrl,
  prepareCheckoutPayment,
  saveCheckoutAddress,
  selectCheckoutShippingOption,
  type PublicCheckoutAttemptView,
  type StorefrontCartAddress,
  type StorefrontCartView,
  type StorefrontPaymentMethodsResponse,
  type StorefrontProviderId,
} from '@/lib/cart-api'
import { COUNTRY_OPTIONS } from '@/lib/countries'
import { formatMajorDecimalCurrency, parseMajorToCents } from '@/lib/format'
import { syncAttributionToBackend, trackBeginCheckout } from '@/lib/tracking'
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
    country_code: (addr.country_code || 'US').toUpperCase(),
    phone: addr.phone || '',
  }
}

function hasCompleteShippingAddress(addr?: StorefrontCartAddress | null): boolean {
  if (!addr) return false
  return Boolean(
    addr.first_name &&
      addr.last_name &&
      addr.address_1 &&
      addr.city &&
      addr.country_code &&
      addr.phone
  )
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
  const [addressSavedMessage, setAddressSavedMessage] = useState<string | null>(null)
  const [addressError, setAddressError] = useState<string | null>(null)

  // Delivery Method State
  const [shippingError, setShippingError] = useState<string | null>(null)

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
  const [pendingAttempt, setPendingAttempt] = useState<PublicCheckoutAttemptView | null>(null)
  const [recoveryAction, setRecoveryAction] = useState<'resume' | 'check' | 'cancel' | null>(null)
  const recovering = recoveryAction !== null
  const recoveryRead = useRef(0)
  const pending = pendingAttempt && pendingAttempt.cart_id === cart?.id ? pendingAttempt : null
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
  useEffect(() => {
    if (!cart || !cart.id || cart.items.length === 0) return
    const readyForTelemetry =
      (accountIdentityState === 'guest' &&
        confirmedGuestCartKey === `${identityCycle}:${cart.id}`) ||
      (accountIdentityState === 'signed_in' &&
        cartBindSuccessKey === `${identityCycle}:${cart.id}`)
    if (!readyForTelemetry) return
    emitBeginCheckoutOnce(cart, identityCycle)
  }, [
    accountIdentityState,
    confirmedGuestCartKey,
    cartBindSuccessKey,
    identityCycle,
    cart,
    emitBeginCheckoutOnce,
  ])
  const sessionChanged = useCallback(
    (epoch: number, identityVersion?: number) =>
      !mountedRef.current ||
      getSessionEpoch() !== epoch ||
      (identityVersion !== undefined &&
        identityVersionRef.current !== identityVersion),
    [getSessionEpoch]
  )

  const initializedFormCartIdRef = useRef<string | null>(null)
  const autoBoundCartIdRef = useRef<string | null>(null)
  const autoBindInFlightCartIdRef = useRef<string | null>(null)
  const clearCheckoutIdentityState = useCallback(() => {
    identityVersionRef.current += 1
    setSignedIn(false)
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
    setShippingError(null)
    setSelectedProvider(null)
    setPaymentSubmitting(false)
    setSdkSubmitting(false)
    sentCardRef.current = null
    setPaymentError(null)
    setPendingRecoveryHint(false)
    recoveryRead.current++
    setPendingAttempt(null)
    setRecoveryAction(null)
    setActiveAttempt(null)
    setPromoCode('')
    setPromoFeedback(null)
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
      try {
        const addrRes = await fetchAccountAddresses()
        if (isStale()) return
        setSignedIn(true)
        setAccountIdentityState('signed_in')
        setSessionRevokedBanner(false)
        setAccountTransientError(null)
        setSavedAddresses(addrRes.addresses ?? [])
      } catch (err) {
        if (isStale()) return
        if (err instanceof StoreApiError) {
          if (err.status === 401 && err.code === 'SESSION_REVOKED') {
            // Revoked account session: NEVER silently demote to guest — prompt reauthentication!
            setAccountIdentityState('unknown')
            handleSessionRevoked()
            return
          }
          if (err.status === 401) {
            // Genuine unauthenticated guest
            setSignedIn(false)
            setAccountIdentityState('guest')
            setSavedAddresses([])
            return
          }
          if (err.status >= 500) {
            // Transient upstream error — do NOT silently claim guest status
            setAccountIdentityState('unknown')
            setAccountTransientError(
              'Unable to load saved account addresses right now. You can continue below or refresh.'
            )
            return
          }
        }
        setAccountIdentityState('unknown')
        setAccountTransientError(
          'Unable to verify account status right now. You can refresh or continue below.'
        )
      }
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
  }, [signedIn, cart?.id, cart?.cart_revision, identityCycle, beginCartWrite, sessionChanged, setCartDirect, handleSessionRevoked])

  // Populate address form cleanly whenever cart identity changes (never carry over a prior account's fields)
  useEffect(() => {
    if (!cart) return
    if (initializedFormCartIdRef.current === cart.id) return
    initializedFormCartIdRef.current = cart.id
    setEmail(cart.email || '')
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
  }, [cart])

  const countryList = useMemo(() => {
    if (cart?.region_countries && cart.region_countries.length > 0) {
      return cart.region_countries
    }
    return COUNTRY_OPTIONS.map((c) => ({ iso_2: c.code, display_name: c.name }))
  }, [cart?.region_countries])

  const isAddressReady = Boolean(
    cart?.email && hasCompleteShippingAddress(cart.shipping_address)
  )

  // Oceanpayment threshold check (strictly matching backend `oceanAllowed`: total >= threshold blocks Ocean!)
  const cartTotalCents =
    parseMajorToCents(cart?.total ?? '0', { allowZero: true }) ?? 0
  const oceanThresholdMajor = paymentPolicy?.ocean.threshold ?? 1000
  const oceanThresholdCents = Math.round(oceanThresholdMajor * 100)
  const oceanBlockedByLimit = Boolean(
    paymentPolicy?.ocean.enabled && cartTotalCents >= oceanThresholdCents
  )

  const billingCountry = (sameAsShipping ? shipping : billing).country_code
  const enabledPaymentMethods = useMemo(() => {
    if (!paymentPolicy) return []
    const order = ['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',
      'pp_oceanpayment-klarna_oceanpayment','pp_oceanpayment-afterpay_oceanpayment']
    return paymentPolicy.methods.filter((method) => {
      if (!method.enabled) return false
      if (installmentMethod(method.id)) {
        return installmentMarket(billingCountry, cart?.currency_code) && !oceanBlockedByLimit
      }
      if (method.id === 'pp_oceanpayment-applepay_oceanpayment') {
        return paymentPolicy.applepay_enabled && (paymentPolicy.applepay_hosted || applePaySupported)
      }
      return true
    }).sort((a,b) => order.indexOf(a.id) - order.indexOf(b.id))
  }, [paymentPolicy, applePaySupported, billingCountry, cart?.currency_code, oceanBlockedByLimit])

  // Keep a valid default selected payment method
  useEffect(() => {
    if (enabledPaymentMethods.length === 0) return
    const currentStillValid =
      selectedProvider &&
      enabledPaymentMethods.some(
        (m) =>
          m.id === selectedProvider &&
          !(oceanBlockedByLimit && m.id.startsWith('pp_oceanpayment'))
      )
    if (!currentStillValid) {
      const firstAvailable = enabledPaymentMethods.find(
        (m) => (applePaySupported || m.id !== 'pp_oceanpayment-applepay_oceanpayment') &&
          !(oceanBlockedByLimit && m.id.startsWith('pp_oceanpayment'))
      ) ?? enabledPaymentMethods.find(
        (m) => !(oceanBlockedByLimit && m.id.startsWith('pp_oceanpayment'))
      )
      setSelectedProvider(firstAvailable?.id ?? null)
    }
  }, [enabledPaymentMethods, oceanBlockedByLimit, selectedProvider, applePaySupported])

  const applySavedAddress = (addr: AccountAddress) => {
    const allowedSet = new Set(countryList.map((c) => c.iso_2.toUpperCase()))
    const code = (addr.country_code || 'US').toUpperCase()
    setShipping({
      first_name: addr.first_name || '',
      last_name: addr.last_name || '',
      company: addr.company || '',
      address_1: addr.address_1 || '',
      address_2: addr.address_2 || '',
      city: addr.city || '',
      province: addr.province || '',
      postal_code: addr.postal_code || '',
      country_code: allowedSet.has(code) ? code : countryList[0]?.iso_2 ?? 'US',
      phone: addr.phone || '',
    })
    setAddressSavedMessage(null)
    setAddressError(null)
  }

  const restoreAttempt = useCallback((attempt: PublicCheckoutAttemptView) => {
    if (attempt.cart_id !== cart?.id) return
    setPendingRecoveryHint(false)
    if (attempt.state === 'completed' && attempt.order) {
      router.replace('/checkout/success')
    } else if (attempt.state === 'captured_order_pending') {
      router.replace('/checkout/return?ref=' + encodeURIComponent(attempt.attempt_ref))
    } else if (attempt.safe_to_retry) {
      setSelectedProvider(current => current === attempt.provider_id ? null : current)
      sentCardRef.current = null
      setPendingAttempt(null)
      setActiveAttempt(null)
      setPaymentError(null)
    } else {
      setActiveAttempt(null)
      setPendingAttempt(attempt)
      setPaymentError(null)
    }
  }, [cart?.id, router])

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
    }
    window.addEventListener('pageshow', onBack)
    return () => window.removeEventListener('pageshow', onBack)
  }, [activeAttempt])

  // Read the browser-bound attempt before re-saving an address or starting
  // another provider. A dropped redirect must not strand a returning shopper.
  const hasDelivery = !!cart?.shipping_methods.length
  const pendingRef = pending?.attempt_ref
  useEffect(() => {
    if (typeof document === 'undefined' || !cart?.id || (!hasDelivery && !pendingRecoveryHint) || paymentSubmitting ||
        addressSaving || activeAttempt || recovering) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const read = async () => {
      const seq = ++recoveryRead.current
      try {
        const attempt = await fetchCheckoutStatus(pendingRef)
        if (!stopped && seq === recoveryRead.current) restoreAttempt(attempt)
      } catch { /* A new bag has no bound attempt. A transient failure must not unlock one. */ }
      if (!stopped && pendingRef) timer = setTimeout(read, 12000)
    }
    const resume = () => {
      if (document.visibilityState === 'visible') { clearTimeout(timer); void read() }
    }
    if (pendingRef && !pendingRecoveryHint) timer = setTimeout(read, 12000)
    else void read()
    document.addEventListener('visibilitychange', resume)
    window.addEventListener('pageshow', resume)
    return () => {
      stopped = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', resume)
      window.removeEventListener('pageshow', resume)
    }
  }, [cart?.id, hasDelivery, pendingRef, pendingRecoveryHint, addressSaving, activeAttempt, paymentSubmitting, recovering, restoreAttempt])

  useEffect(() => {
    if (typeof document !== 'undefined' && (paymentError || pendingRecoveryHint || activeAttempt)) {
      document.getElementById(activeAttempt ? 'checkout-secure-form' : 'checkout-payment-notice')
        ?.scrollIntoView({ block: 'center' })
    }
  }, [activeAttempt, paymentError, pendingRecoveryHint])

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
      window.location.assign(action.approval_url)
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
    if (!original || !cart || recovering || paymentSubmitting || sdkSubmitting) return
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
          if (current.cart_id === cart.id) {
            restoreAttempt(current)
            if (current.attempt_ref !== original.attempt_ref || current.safe_to_retry ||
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
    sentCardRef.current = attempt.attempt_ref
    setActiveAttempt(attempt)
    if (!inlineCard?.submit(action.fields, action.sandbox)) {
      restoreAttempt(attempt)
      setPaymentError('The secure card form changed. Please review your details and try again.')
    }
  }

  const handleCheckoutSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (!cart || addressSaving || paymentSubmitting || sdkSubmitting || cartMutating || pending || recovering) return
    if (activeAttempt) {
      if (activeAttempt.provider_id === 'pp_oceanpayment_oceanpayment' &&
          activeAttempt.cart_revision === cart.cart_revision && inlineCard) {
        setPaymentError(null)
        submitCard(activeAttempt)
      }
      return
    }
    const express = (e.nativeEvent as SubmitEvent)?.submitter?.id === 'express-paypal'
    const provider = express ? 'pp_paypal_paypal' : selectedProvider
    if (!provider || !enabledPaymentMethods.some(m=>m.id===provider)) return
    if (provider === 'pp_oceanpayment_oceanpayment' && !inlineCard) return
    if (express) setSelectedProvider(provider)
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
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
      setCartDirect(res.cart, epoch)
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
          setCartDirect(shipSelected.cart, epoch)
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
          setShippingError(describeCheckoutError(shipErr))
          return
        }
      }
      if (selectionStale()) return
      if (!free || !readyCart.shipping_methods.some(m=>m.shipping_option_id===free.id) || Number(readyCart.shipping_total)!==0) {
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
    if (!cart.shipping_methods.length || !selectedProvider || paymentSubmitting) return
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    setPaymentSubmitting(true)
    setPaymentError(null)
    setPendingRecoveryHint(false)
    setActiveAttempt(null)

    try {
      let activeCartRevision = cart.cart_revision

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
            !bound.cart.shipping_methods.length || Number(bound.cart.shipping_total)!==0) {
          setPaymentError('Your shopping bag changed. Review the delivery address and total before continuing.')
          return
        }
        activeCartRevision = bound.cart.cart_revision
      }

      // Step 1: Acknowledge & persist HttpOnly recovery binding BEFORE upstream payment side effect
      await prepareCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (sessionChanged(epoch, identityVersion)) return

      // Step 2: Create/recover managed payment attempt using the already-persisted binding
      const attempt = await createCheckoutPayment({
        provider_id: selectedProvider,
        cart_revision: activeCartRevision,
      })

      if (sessionChanged(epoch, identityVersion)) return
      if (attempt.state === 'completed' && attempt.order) {
        router.replace('/checkout/success')
        return
      }

      if (
        attempt.state === 'initiating' ||
        attempt.state === 'verifying' ||
        attempt.state === 'captured_order_pending'
      ) {
        router.push(
          `/checkout/return?ref=${encodeURIComponent(attempt.attempt_ref)}`
        )
        return
      }

      if (attempt.state === 'declined' || attempt.state === 'cancelled') {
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

      if (attempt.state === 'awaiting_provider' && attempt.action) {
        if (attempt.provider_id !== selectedProvider || attempt.cart_revision !== activeCartRevision)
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
        } else if (
          err.code === 'CHECKOUT_ALREADY_IN_PROGRESS' ||
          err.code === 'PAYMENT_SESSION_ALREADY_EXISTS'
        ) {
          setPendingRecoveryHint(true)
        }
      }
    } finally {
      if (!sessionChanged(epoch, identityVersion)) {
        setPaymentSubmitting(false)
      }
    }
  }

  const handleOceanError = useCallback(
    (msg: string, options?: { clearAttempt?: boolean }) => {
      setPaymentError(msg)
      if (options?.clearAttempt) {
        setActiveAttempt(null)
        setPendingRecoveryHint(true)
      }
    },
    []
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

  const processing = addressSaving || paymentSubmitting || sdkSubmitting || cartMutating || recovering
  const busy = processing || !!pending || !!activeAttempt
  const openAttempt = pending ?? activeAttempt
  const canChange = !!openAttempt && ['awaiting_provider','expired'].includes(openAttempt.state) &&
    ['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment'].includes(openAttempt.provider_id)
  const cardSelected = selectedProvider === 'pp_oceanpayment_oceanpayment'
  const pendingPlan = installmentMethod(pending?.provider_id)
  const pendingName = pendingPlan ?? (pending?.provider_id === 'pp_paypal_paypal' ? 'PayPal'
    : pending?.provider_id === 'pp_oceanpayment-applepay_oceanpayment' ? 'Apple Pay' : 'card')
  const canPayPal = enabledPaymentMethods.some(method=>method.id==='pp_paypal_paypal')
  const savedShipping = isAddressReady && buildShippingAddressKey(shipping)===buildShippingAddressKey(cart.shipping_address)
  const savedBilling = hasCompleteShippingAddress(cart.billing_address) &&
    buildShippingAddressKey(billing)===buildShippingAddressKey(cart.billing_address)
  const price = formatMajorDecimalCurrency(cart.total,cart.currency_code)
  return (
    <PageContainer width="default" maskSensitiveContent className="checkout-form !max-w-[1250px]">
      <div className="space-y-6">
        <h1 className="sr-only">Checkout</h1>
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

        {cancelledBanner && !pending ? (
          <Alert variant="info" title="Back to checkout">
            Your shopping bag is saved. If you did not pay, choose another payment method below.
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1.85fr)_minmax(0,1fr)] gap-10 lg:gap-[6.8%] items-start">
          {/* Left Column: 1. Contact & Account, 2. Address, 3. Delivery, 4. Payment */}
          <div className="min-w-0 space-y-7">
            <CheckoutPerks />
            {canPayPal && (
              <div>
                <fieldset className="border border-[#ccc] px-5 pb-5 min-w-0">
                  <legend className="text-center px-3 text-xs font-medium">Express Checkout</legend>
                  <button type="submit" form="checkout-form" id="express-paypal"
                    onClick={()=>{ setSelectedProvider('pp_paypal_paypal'); setActiveAttempt(null); setPaymentError(null) }}
                    disabled={busy} className="mt-2 block w-full rounded-md bg-[#ffc439] text-black py-2.5 text-sm cursor-pointer hover:bg-[#ffb92d] disabled:opacity-60">
                    Pay with <strong className="text-base font-bold italic text-[#003087]">Pay<span className="text-[#0070ba]">Pal</span></strong>
                  </button>
                </fieldset>
                <div className="flex items-center gap-3 mt-5 text-xs text-[#525252] before:flex-1 before:border-t before:border-[#ddd] after:flex-1 after:border-t after:border-[#ddd]">
                  Or continue below
                </div>
              </div>
            )}
            {signedIn && (
              <div className="rounded-xl border border-[#e5e5e5] bg-[#f8f9fa] p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-[#15803d]">
                  <UserCheck className="h-4 w-4" strokeWidth={2} />
                  <span>Signed in to your 365D4U Account</span>
                </div>
                {savedAddresses.length > 0 ? (
                  <div className="space-y-2">
                    <p className="m-0 text-xs text-[#595959]">
                      One-click fill from your saved addresses:
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {savedAddresses.map((addr) => (
                        <button
                          key={addr.id}
                          type="button"
                          onClick={() => applySavedAddress(addr)}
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
                ) : null}
              </div>
            )}

            <form id="checkout-form" onSubmit={handleCheckoutSubmit} onChange={()=>setActiveAttempt(null)}>
              <fieldset disabled={busy} className="space-y-8 lg:space-y-12 min-w-0">
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="m-0 text-[18px] lg:text-[26px] font-semibold">Contact</h2>
                    {!signedIn && <Link href="/account/login?next=%2Faccount%2Fcheckout-resume" data-testid="checkout-signin-link" className="text-sm underline">Sign in</Link>}
                  </div>
                  <p className="m-0 text-[13px] lg:text-lg">We'll use this email to send you details and updates about your order.</p>
                  <CheckoutField id="checkout-email" label="Email address" type="email" required autoComplete="email"
                    value={email} onChange={e=>setEmail(e.target.value)} />
                  {!signedIn && <p className="m-0 text-sm">You are currently checking out as a guest.</p>}
                  {addressSavedMessage && <Alert variant="success">{addressSavedMessage}</Alert>}
                </section>
                <div className="space-y-4">
                  <CheckoutAddress kind="shipping" value={shipping} countries={countryList} onChange={setShipping} saved={savedShipping} />
                  <label className="flex items-center gap-3 text-sm lg:text-base cursor-pointer">
                    <input type="checkbox" checked={sameAsShipping} onChange={e=>setSameAsShipping(e.target.checked)} className="size-5 accent-black" />
                    <span>Use same address for billing</span>
                  </label>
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

                {!sameAsShipping && <CheckoutAddress kind="billing" value={billing} countries={countryList}
                  onChange={setBilling} saved={savedBilling} />}
                {addressError && <Alert variant="danger" title="Address Verification">{addressError}</Alert>}
                <section className="flex flex-col gap-3 lg:gap-5">
                  <h2 className="m-0 text-[18px] lg:text-[26px] font-semibold">Delivery options</h2>
                  {shippingError && <Alert variant="danger" title="Delivery Option">{shippingError}</Alert>}
                  <div data-testid="checkout-shipping-options" className="flex items-center gap-6 p-2.5 lg:p-4 border border-[#111] rounded-sm text-sm lg:text-lg">
                    <input type="radio" checked readOnly aria-label="Free shipping" className="size-4 accent-black" />
                    <span>Free shipping</span>
                    <strong className="ml-auto">FREE</strong>
                  </div>
                </section>
              </fieldset>
            </form>
            <section className="flex flex-col gap-4 lg:gap-6">
              <h2 className="m-0 text-[18px] lg:text-[26px] font-semibold">Payment</h2>

              <div id="checkout-payment-notice" className="empty:hidden space-y-3">
              {pending && (
                <Alert variant="info" title={'Pending ' + pendingName + ' payment'} className="break-words">
                  <p className="mb-3">{canChange
                    ? 'If you cancelled, select another method below. We will check the previous payment before switching. If you already paid, check the status instead.'
                    : pendingPlan && pending.state === 'expired'
                    ? 'The payment window has closed. If you did not pay, cancel this payment to choose another method. If you paid, check the status before continuing.'
                    : 'We are checking your previous payment automatically. If you have already paid, please do not pay again.'}</p>
                  <div className="flex flex-wrap gap-3">
                    {pending.state === 'awaiting_provider' && pending.action && pending.cart_revision === cart.cart_revision && (
                      <Button type="button" size="sm" disabled={recovering} onClick={() => void recover('resume')}>
                        Continue with {pendingName}
                      </Button>
                    )}
                    <Button type="button" size="sm" variant="secondary" disabled={recovering} onClick={() => void recover('check')}>
                      Check payment status
                    </Button>
                    {(pendingPlan || canChange) && ['awaiting_provider', 'expired'].includes(pending.state) &&
                      <button type="button" className="underline" disabled={recovering} onClick={() => {
                        if (window.confirm('Cancel the unfinished ' + pendingName + ' payment and choose another method?')) void recover('cancel')
                      }}>{recoveryAction === 'cancel' ? 'Confirming cancellation…' : 'Cancel ' + pendingName + ' and change payment method'}</button>}
                  </div>
                </Alert>
              )}
              {paymentError ? (
                <Alert variant="danger" title="Payment Notice">
                  <div className="space-y-2">
                    <p className="m-0">{paymentError}</p>
                    {pendingRecoveryHint && !pending ? (
                      <Link
                        href="/checkout/return"
                        className="inline-block font-semibold text-[#111111] underline underline-offset-4"
                      >
                        Verify Pending Payment →
                      </Link>
                    ) : null}
                  </div>
                </Alert>
              ) : null}
              </div>

              {oceanBlockedByLimit ? (
                <Alert
                  variant="warning"
                  title="Single-Transaction Card Limit Reached"
                >
                  Credit/Debit Card and Apple Pay are available for orders under{' '}
                  {formatMajorDecimalCurrency(
                    oceanThresholdMajor.toFixed(2),
                    paymentPolicy?.ocean.currency ?? 'usd'
                  )}
                  . Please complete checkout with PayPal (including Pay in 4 /
                  Pay Later inside PayPal) or contact our concierge for a split
                  custom payment card.
                </Alert>
              ) : null}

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
                  className="rounded border border-[#ccc] divide-y divide-[#ccc]"
                >
                  {enabledPaymentMethods.map(method => {
                    const plan=installmentMethod(method.id)
                    const selected=(openAttempt?.provider_id ?? selectedProvider)===method.id
                    const disabled=processing || (!!openAttempt && (!canChange || selected)) ||
                      (method.id.startsWith('pp_oceanpayment') && oceanBlockedByLimit)
                    const paypal=method.id==='pp_paypal_paypal'
                    const apple=method.id==='pp_oceanpayment-applepay_oceanpayment'
                    return (
                      <button key={method.id} type="button" role="radio" aria-checked={selected}
                        data-testid={'payment-method-'+method.id} disabled={disabled}
                        onClick={()=>{
                          if (openAttempt) return void recover('cancel',method.id)
                          setSelectedProvider(method.id)
                          setPaymentError(null)
                        }}
                        className={'block w-full py-3 px-2.5 lg:p-4 text-left bg-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer '+
                          (selected?'relative z-[1] rounded-sm outline-1 outline-[#111] -outline-offset-1':'hover:bg-[#fafafa]')}>
                        <span className="flex items-center gap-6">
                          <span className={'size-4 shrink-0 rounded-[5px] border '+(selected?'border-[#ddd] bg-[radial-gradient(circle,#111_4px,white_4.5px)]':'border-[#aaa]')} />
                          <span className="flex flex-col items-start gap-y-0 text-sm lg:text-lg">
                            <span>{apple?'Apple Pay':plan==='Klarna'?'Pay with Klarna':method.label}</span>
                            {!paypal && !plan && <InstallmentBadge provider={method.id} />}
                            {plan==='Afterpay' && <span className="inline-flex items-center text-[10px] font-bold"><InstallmentBadge provider={method.id} />Afterpay</span>}
                          </span>
                        </span>
                        {selected && <span className="block pt-6 pb-4 px-1 text-sm lg:text-lg leading-5 lg:leading-7">
                          {paypal ? <>Pay via PayPal.<span className="block mt-4 px-4 text-center">Clicking “Proceed to PayPal” will redirect you to PayPal to complete your purchase.</span></>
                            : plan ? 'Continue to '+plan+' to view your payment options.'
                            : apple ? 'Pay with Apple Pay on a compatible Apple device.'
                            : 'Enter your card details below to pay securely.'}
                        </span>}
                      </button>
                    )
                  })}
                </div>
              )}
              <div className="py-4 text-sm">
                <label className="inline-flex items-center gap-3 cursor-pointer lg:text-base">
                  <input type="checkbox" className="size-5 accent-black" checked={includeNote} disabled={busy}
                    onChange={e=>{setIncludeNote(e.target.checked);setActiveAttempt(null)}} />
                  Add a note to your order
                </label>
                {includeNote && <textarea form="checkout-form" aria-label="Order note" rows={3} maxLength={500}
                  value={note} onChange={e=>{setNote(e.target.value);setActiveAttempt(null)}} disabled={busy}
                  className="block w-full mt-3 p-3 rounded-lg border border-[#ccc]" />}
              </div>
              <p className="m-0 py-3 text-[11px] leading-relaxed text-[#555]">
                By proceeding with your purchase, you agree to our{' '}
                <Link target="_blank" href="/terms-conditions" className="text-[#2257b5]">Terms and Conditions</Link>,{' '}
                <Link target="_blank" href="/privacy-policy" className="text-[#2257b5]">Privacy Policy</Link> and{' '}
                <Link target="_blank" href="/refund_returns" className="text-[#2257b5]">Refund &amp; Warranty</Link>.
              </p>
              {!pending && cardSelected && paymentPolicy && (
                <div id="checkout-secure-form"><OceanEmbeddedPanel
                  attemptRef={'card-'+cart.id+'-'+identityCycle}
                  method="Credit Card" sandbox={paymentPolicy.ocean_sandbox} fields={{}}
                  onInlineCardChange={setInlineCard}
                  onProcessingChange={setSdkSubmitting}
                  onDeclinedOrError={handleOceanError}
                  onPaymentComplete={() => {
                    if (sentCardRef.current) window.location.assign('/checkout/return?ref='+encodeURIComponent(sentCardRef.current))
                  }}
                /></div>
              )}
              {!cardSelected && activeAttempt?.state === 'awaiting_provider' &&
              activeAttempt.action?.kind === 'ocean_embedded' ? (
                <div id="checkout-secure-form"><OceanEmbeddedPanel
                  attemptRef={activeAttempt.attempt_ref}
                  method={activeAttempt.action.method}
                  sandbox={activeAttempt.action.sandbox}
                  fields={activeAttempt.action.fields}
                  onDeclinedOrError={handleOceanError}
                  onProcessingChange={setSdkSubmitting}
                /></div>
              ) : pending ? null : (
                <div className="flex flex-col-reverse sm:flex-row justify-between items-center gap-4">
                  <Link href="/cart" className="text-sm hover:underline">← Return to Cart</Link>
                  <Button type="submit" form="checkout-form" size="lg" loading={processing} disabled={processing || !selectedProvider || (cardSelected && !inlineCard)}
                    data-testid="checkout-pay-button" className="w-full sm:w-1/2 !rounded-[5px] !py-2.5 lg:!py-4 !text-sm !font-semibold"
                    aria-label={sdkSubmitting?'Processing Secure Payment…':(cardSelected?'Pay Securely':selectedProvider==='pp_paypal_paypal'?'Proceed to PayPal':'Place order')+' · '+price}>
                    {cardSelected ? (inlineCard?'Pay Securely':'Loading card form…') : selectedProvider==='pp_paypal_paypal'?'Proceed to PayPal':
                      installmentMethod(selectedProvider)?'Continue to '+installmentMethod(selectedProvider):
                      selectedProvider==='pp_oceanpayment-applepay_oceanpayment'?'Continue with Apple Pay':'Place order'}
                  </Button>
                </div>
              )}
            </section>
          </div>

          {/* Right Sticky Order Summary */}
          <aside className="min-w-0 lg:relative">
            <div className="space-y-4 p-3 lg:p-4 border border-[#ddd] rounded-sm">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-[15px] lg:text-xl font-medium text-[#111111]">
                  Order summary
                </h2>
              </div>
              <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee] max-h-[300px] overflow-y-auto pr-1">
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
                      <p className="m-0 text-sm lg:text-lg font-semibold text-[#111111] line-clamp-3 leading-snug">
                        {item.product_title}
                      </p>
                      <p className="m-0 mt-2 text-sm lg:text-base font-medium">{formatMajorDecimalCurrency(item.unit_price,cart.currency_code)}</p>
                      {item.variant_title ? (
                        <p className="m-0 mt-0.5 text-sm lg:text-base text-[#666666] break-words">
                          {item.variant_title}
                        </p>
                      ) : null}
                    </div>
                    <span className="text-sm lg:text-lg font-semibold text-[#111111] tabular-nums shrink-0">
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
                <summary className="flex items-center justify-between cursor-pointer font-medium text-sm lg:text-lg">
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
              <dl className="m-0 space-y-2 text-sm lg:text-lg">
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
                    className="m-0 text-xl font-semibold text-[#111111] tabular-nums"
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
