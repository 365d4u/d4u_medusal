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
import {
  Check,
  CreditCard,
  Lock,
  ShieldCheck,
  ShoppingBag,
  Tag,
  Truck,
  UserCheck,
  X,
} from 'lucide-react'
import { PageContainer } from '@/components/layout/PageContainer'
import { SafeMediaImage } from '@/components/storefront/SafeMediaImage'
import { Alert } from '@/components/ui/Alert'
import { Badge } from '@/components/ui/Badge'
import { Button, ButtonLink } from '@/components/ui/Button'
import { Card } from '@/components/ui/Card'
import { Input, Select } from '@/components/ui/Input'
import { useCart } from '@/components/cart/CartProvider'
import { OceanEmbeddedPanel } from './OceanEmbeddedPanel'
import {
  createAccountAddress,
  fetchAccountAddresses,
  type AccountAddress,
} from '@/lib/account-api'
import { readBrowserAttribution } from '@/lib/attribution'
import {
  bindCartToAccount,
  clearCart,
  createCheckoutPayment,
  describeCheckoutError,
  fetchCheckoutPaymentMethods,
  fetchCheckoutShippingOptions,
  isSafePayPalRedirectUrl,
  prepareCheckoutPayment,
  saveCheckoutAddress,
  selectCheckoutShippingOption,
  type PublicCheckoutAttemptView,
  type StorefrontCartAddress,
  type StorefrontCartView,
  type StorefrontPaymentMethodsResponse,
  type StorefrontProviderId,
  type StorefrontShippingOption,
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
  const [addressSaving, setAddressSaving] = useState(false)
  const [addressSavedMessage, setAddressSavedMessage] = useState<string | null>(null)
  const [addressError, setAddressError] = useState<string | null>(null)

  // Delivery Method State
  const [shippingOptions, setShippingOptions] = useState<StorefrontShippingOption[]>([])
  const [shippingLoading, setShippingLoading] = useState(false)
  const [shippingSelectingId, setShippingSelectingId] = useState<string | null>(null)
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
  const [activeAttempt, setActiveAttempt] =
    useState<PublicCheckoutAttemptView | null>(null)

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
  const loadedShippingKeyRef = useRef<string | null>(null)
  const shippingFetchInFlightKeyRef = useRef<string | null>(null)
  const shippingLoadSeqRef = useRef(0)

  const claimLoadedShippingOptions = useCallback(
    (
      nextCart: StorefrontCartView,
      options: StorefrontShippingOption[],
      selectingId: string | null = null
    ) => {
      shippingLoadSeqRef.current += 1
      shippingFetchInFlightKeyRef.current = null
      setShippingLoading(false)
      loadedShippingKeyRef.current =
        nextCart.items.length > 0 && hasCompleteShippingAddress(nextCart.shipping_address)
          ? `${identityCycle}:${nextCart.id}:${buildShippingAddressKey(nextCart.shipping_address)}`
          : null
      setShippingOptions(options)
      setShippingSelectingId(selectingId)
      setShippingError(null)
      return shippingLoadSeqRef.current
    },
    [identityCycle]
  )

  const clearCheckoutIdentityState = useCallback(() => {
    identityVersionRef.current += 1
    shippingLoadSeqRef.current += 1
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
    setShipping({ ...EMPTY_ADDRESS })
    setBilling({ ...EMPTY_ADDRESS })
    setSameAsShipping(true)
    setAddressSaving(false)
    setAddressSavedMessage(null)
    setAddressError(null)
    setShippingOptions([])
    setShippingLoading(false)
    setShippingSelectingId(null)
    setShippingError(null)
    setSelectedProvider(null)
    setPaymentSubmitting(false)
    setPaymentError(null)
    setPendingRecoveryHint(false)
    setActiveAttempt(null)
    setPromoCode('')
    setPromoFeedback(null)
    initializedFormCartIdRef.current = null
    autoBoundCartIdRef.current = null
    autoBindInFlightCartIdRef.current = null
    loadedShippingKeyRef.current = null
    shippingFetchInFlightKeyRef.current = null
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

  // Auto-load delivery options whenever the authoritative cart arrives (initial mount, post-bind
  // cross-tab cart sync, or account bind merge) with a complete shipping address.
  const shippingLoadKey =
    cart &&
    cart.items.length > 0 &&
    hasCompleteShippingAddress(cart.shipping_address)
      ? `${identityCycle}:${cart.id}:${buildShippingAddressKey(cart.shipping_address)}`
      : null

  useEffect(() => {
    // A save may already own this key and have reserved its only option.
    if (shippingLoadKey && loadedShippingKeyRef.current === shippingLoadKey) return
    if (shippingLoadKey && shippingFetchInFlightKeyRef.current === shippingLoadKey) return

    loadedShippingKeyRef.current = null
    setShippingOptions([])
    setShippingSelectingId(null)
    setShippingError(null)
    if (!shippingLoadKey) {
      shippingLoadSeqRef.current += 1
      shippingFetchInFlightKeyRef.current = null
      setShippingLoading(false)
      return
    }
    let cancelled = false
    const mySeq = ++shippingLoadSeqRef.current
    const identityVersion = identityVersionRef.current
    const epoch = getSessionEpoch()
    const isStale = () =>
      cancelled ||
      shippingLoadSeqRef.current !== mySeq ||
      sessionChanged(epoch, identityVersion)
    shippingFetchInFlightKeyRef.current = shippingLoadKey
    setShippingLoading(true)

    void (async () => {
      try {
        const shipRes = await fetchCheckoutShippingOptions()
        if (isStale()) return
        loadedShippingKeyRef.current = shippingLoadKey
        setShippingOptions(shipRes.shipping_options)
      } catch (err) {
        if (isStale()) return
        if (err instanceof StoreApiError && err.status === 401 && err.code === 'SESSION_REVOKED') {
          handleSessionRevoked()
        }
        // Otherwise user can re-save address to load options
      } finally {
        if (
          shippingFetchInFlightKeyRef.current === shippingLoadKey &&
          shippingLoadSeqRef.current === mySeq
        ) {
          shippingFetchInFlightKeyRef.current = null
        }
        if (mountedRef.current && shippingLoadSeqRef.current === mySeq) {
          setShippingLoading(false)
        }
      }
    })()

    return () => {
      cancelled = true
      if (
        shippingFetchInFlightKeyRef.current === shippingLoadKey &&
        shippingLoadSeqRef.current === mySeq
      ) {
        shippingFetchInFlightKeyRef.current = null
      }
    }
  }, [shippingLoadKey, getSessionEpoch, handleSessionRevoked, sessionChanged])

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

  const selectedShippingOptionId =
    cart?.shipping_methods?.[cart.shipping_methods.length - 1]?.shipping_option_id ??
    null

  const isAddressReady = Boolean(
    cart?.email && hasCompleteShippingAddress(cart.shipping_address)
  )
  const isDeliveryReady = Boolean(isAddressReady && selectedShippingOptionId)

  // Oceanpayment threshold check (strictly matching backend `oceanAllowed`: total >= threshold blocks Ocean!)
  const cartTotalCents =
    parseMajorToCents(cart?.total ?? '0', { allowZero: true }) ?? 0
  const oceanThresholdMajor = paymentPolicy?.ocean.threshold ?? 1000
  const oceanThresholdCents = Math.round(oceanThresholdMajor * 100)
  const oceanBlockedByLimit = Boolean(
    paymentPolicy?.ocean.enabled && cartTotalCents >= oceanThresholdCents
  )

  const enabledPaymentMethods = useMemo(() => {
    if (!paymentPolicy) return []
    return paymentPolicy.methods.filter((method) => {
      if (!method.enabled) return false
      if (method.id === 'pp_oceanpayment-applepay_oceanpayment') {
        return paymentPolicy.applepay_enabled && applePaySupported
      }
      return true
    })
  }, [paymentPolicy, applePaySupported])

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
        (m) => !(oceanBlockedByLimit && m.id.startsWith('pp_oceanpayment'))
      )
      setSelectedProvider(firstAvailable?.id ?? null)
    }
  }, [enabledPaymentMethods, oceanBlockedByLimit, selectedProvider])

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

  const handleSaveAddress = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (addressSaving) return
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
        shipping_address: shipping,
        same_as_shipping: sameAsShipping,
        ...(sameAsShipping ? {} : { billing_address: billing }),
        attribution: readBrowserAttribution(),
      })
      if (sessionChanged(epoch, identityVersion)) return
      const autoSelectId =
        res.shipping_options.length === 1 && res.cart.shipping_methods.length === 0
          ? res.shipping_options[0].id
          : null
      const shippingSeq = claimLoadedShippingOptions(res.cart, res.shipping_options, autoSelectId)
      setCartDirect(res.cart, epoch)
      setAddressSavedMessage('Address saved.')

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
        sessionChanged(epoch, identityVersion) || shippingLoadSeqRef.current !== shippingSeq
      if (autoSelectId && !selectionStale()) {
        try {
          const shipSelected = await selectCheckoutShippingOption(autoSelectId)
          if (selectionStale()) return
          claimLoadedShippingOptions(shipSelected.cart, shipSelected.shipping_options)
          setCartDirect(shipSelected.cart, epoch)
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
        } finally {
          if (!selectionStale()) {
            setShippingSelectingId(null)
          }
        }
      }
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

  const handleSelectShipping = async (optionId: string) => {
    const shippingKey = shippingLoadKey
    if (shippingSelectingId || !shippingKey || loadedShippingKeyRef.current !== shippingKey) return
    const shippingSeq = shippingLoadSeqRef.current
    const epoch = beginCartWrite()
    const identityVersion = identityVersionRef.current
    const selectionStale = () =>
      sessionChanged(epoch, identityVersion) ||
      loadedShippingKeyRef.current !== shippingKey ||
      shippingLoadSeqRef.current !== shippingSeq
    setShippingSelectingId(optionId)
    setShippingError(null)
    setPaymentError(null)
    setActiveAttempt(null)
    try {
      const res = await selectCheckoutShippingOption(optionId)
      if (selectionStale()) return
      claimLoadedShippingOptions(res.cart, res.shipping_options)
      setCartDirect(res.cart, epoch)
    } catch (err) {
      if (selectionStale()) return
      if (err instanceof StoreApiError && err.status === 401 && err.code === 'SESSION_REVOKED') {
        handleSessionRevoked()
        return
      }
      setShippingError(describeCheckoutError(err))
      if (err instanceof StoreApiError && err.code === 'SHIPPING_OPTION_UNAVAILABLE') {
        try {
          const refreshed = await fetchCheckoutShippingOptions()
          if (selectionStale()) return
          // This refresh only replaces the options of the original selection.
          setShippingOptions(refreshed.shipping_options)
        } catch (refreshErr) {
          if (selectionStale()) return
          if (
            refreshErr instanceof StoreApiError &&
            refreshErr.status === 401 &&
            refreshErr.code === 'SESSION_REVOKED'
          ) {
            handleSessionRevoked()
          }
        }
      }
    } finally {
      if (!selectionStale()) {
        setShippingSelectingId(null)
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

  const handleInitiatePayment = async () => {
    if (!cart || !selectedProvider || !isDeliveryReady || paymentSubmitting) return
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
        setPaymentError(
          'Your previous checkout session expired. Please refresh your bag or try another payment method.'
        )
        return
      }

      if (attempt.state === 'awaiting_provider' && attempt.action) {
        if (attempt.action.kind === 'paypal_redirect') {
          if (!isSafePayPalRedirectUrl(attempt.action.approval_url)) {
            setPaymentError(
              'PayPal approval URL could not be verified. Please try again.'
            )
            return
          }
          window.location.assign(attempt.action.approval_url)
          return
        }
        if (attempt.action.kind === 'ocean_hosted') {
          if (selectedProvider !== 'pp_oceanpayment-applepay_oceanpayment' ||
              attempt.provider_id !== selectedProvider || attempt.action.method !== 'ApplePay') {
            throw new Error('Unexpected Apple Pay provider')
          }
          submitHostedApplePay(attempt.action.fields, attempt.action.sandbox)
          return
        }
        setActiveAttempt(attempt)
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

  const shippingStateRequired =
    shipping.country_code === 'US' || shipping.country_code === 'CA'
  const billingStateRequired =
    billing.country_code === 'US' || billing.country_code === 'CA'

  return (
    <PageContainer width="default" maskSensitiveContent>
      <div className="space-y-6">
        {/* Checkout Header */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-[#e5e5e5] pb-5">
          <div className="space-y-1">
            <p className="m-0 text-[11px] font-semibold uppercase tracking-[0.18em] text-[#737373]">
              Encrypted Checkout
            </p>
            <h1 className="m-0 font-serif-luxury text-3xl sm:text-4xl font-semibold text-[#111111]">
              Checkout
            </h1>
          </div>
          <Link
            href="/cart"
            className="text-sm font-medium text-[#595959] hover:text-[#111111] underline underline-offset-4"
          >
            ← Return to Shopping Bag
          </Link>
        </div>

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

        {cancelledBanner ? (
          <Alert variant="info" title="Payment Cancelled">
            Your previous payment redirect was cancelled before completion. Your
            shopping bag is intact — review your details and choose a payment
            method when ready.
          </Alert>
        ) : null}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: 1. Contact & Account, 2. Address, 3. Delivery, 4. Payment */}
          <div className="lg:col-span-7 space-y-6">
            {/* Non-intrusive Account Sign-In Bar or Saved Addresses */}
            {!signedIn ? (
              <div className="rounded-xl border border-[#e5e5e5] bg-[#f8f9fa] px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 text-sm">
                <span className="text-[#404040]">
                  Have a 365D4U account? Sign in to use saved addresses and track
                  orders automatically.
                </span>
                <Link
                  href="/account/login?next=%2Faccount%2Fcheckout-resume"
                  data-testid="checkout-signin-link"
                  className="font-semibold text-[#111111] underline underline-offset-4 hover:opacity-75 shrink-0"
                >
                  Sign In →
                </Link>
              </div>
            ) : (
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

            {/* Section 1 & 2: Contact, Shipping & Billing Address */}
            <Card padding="md" className="space-y-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-lg font-semibold text-[#111111]">
                  1. Contact &amp; Shipping Address
                </h2>
                {isAddressReady ? (
                  <Badge variant="success">Saved</Badge>
                ) : null}
              </div>

              {addressError ? (
                <Alert variant="danger" title="Address Verification">
                  {addressError}
                </Alert>
              ) : null}

              {addressSavedMessage ? (
                <Alert variant="success">{addressSavedMessage}</Alert>
              ) : null}

              <form onSubmit={handleSaveAddress} className="space-y-4">
                <Input
                  id="checkout-email"
                  data-testid="checkout-email"
                  label="Contact Email *"
                  type="email"
                  required
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  hint="Order confirmation and insured tracking updates will be sent here."
                />

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <Input
                    id="shipping-first-name"
                    data-testid="shipping-first-name"
                    label="First Name *"
                    type="text"
                    required
                    autoComplete="shipping given-name"
                    placeholder="Jordan"
                    value={shipping.first_name}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, first_name: e.target.value }))
                    }
                  />
                  <Input
                    id="shipping-last-name"
                    data-testid="shipping-last-name"
                    label="Last Name *"
                    type="text"
                    required
                    autoComplete="shipping family-name"
                    placeholder="Sterling"
                    value={shipping.last_name}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, last_name: e.target.value }))
                    }
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <Input
                    id="shipping-phone"
                    data-testid="shipping-phone"
                    label="Phone Number *"
                    type="tel"
                    required
                    autoComplete="shipping tel"
                    placeholder="+1 (212) 555-0194"
                    value={shipping.phone}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, phone: e.target.value }))
                    }
                  />
                  <Select
                    id="shipping-country"
                    data-testid="shipping-country"
                    label="Country / Region *"
                    autoComplete="shipping country"
                    value={shipping.country_code}
                    onChange={(e) =>
                      setShipping((s) => ({
                        ...s,
                        country_code: e.target.value.toUpperCase(),
                      }))
                    }
                  >
                    {countryList.map((c) => (
                      <option key={c.iso_2} value={c.iso_2}>
                        {c.display_name} ({c.iso_2})
                      </option>
                    ))}
                  </Select>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <Input
                    id="shipping-address-1"
                    data-testid="shipping-address-1"
                    label="Street Address *"
                    type="text"
                    required
                    autoComplete="shipping address-line1"
                    placeholder="725 Fifth Avenue"
                    value={shipping.address_1}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, address_1: e.target.value }))
                    }
                  />
                  <Input
                    id="shipping-address-2"
                    data-testid="shipping-address-2"
                    label="Apt, Suite, Unit (Optional)"
                    type="text"
                    autoComplete="shipping address-line2"
                    placeholder="Suite 1400"
                    value={shipping.address_2}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, address_2: e.target.value }))
                    }
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <Input
                    id="shipping-city"
                    data-testid="shipping-city"
                    label="City *"
                    type="text"
                    required
                    autoComplete="shipping address-level2"
                    placeholder="New York"
                    value={shipping.city}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, city: e.target.value }))
                    }
                  />
                  <Input
                    id="shipping-province"
                    data-testid="shipping-province"
                    label={
                      shippingStateRequired
                        ? 'State / Province *'
                        : 'State / Province'
                    }
                    type="text"
                    required={shippingStateRequired}
                    autoComplete="shipping address-level1"
                    placeholder={
                      shipping.country_code === 'US'
                        ? 'NY'
                        : shipping.country_code === 'CA'
                          ? 'ON'
                          : 'Province / Region'
                    }
                    value={shipping.province}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, province: e.target.value }))
                    }
                  />
                  <Input
                    id="shipping-postal-code"
                    data-testid="shipping-postal-code"
                    label="ZIP / Postal Code"
                    type="text"
                    autoComplete="shipping postal-code"
                    placeholder="10022"
                    value={shipping.postal_code}
                    onChange={(e) =>
                      setShipping((s) => ({ ...s, postal_code: e.target.value }))
                    }
                  />
                </div>

                {/* Billing Address Toggle */}
                <div className="pt-2 space-y-3 border-t border-[#eeeeee]">
                  <label className="flex items-center gap-2.5 text-sm text-[#111111] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={sameAsShipping}
                      onChange={(e) => setSameAsShipping(e.target.checked)}
                      className="h-4 w-4 rounded border-[#a3a3a3] accent-[#111111]"
                    />
                    <span>Billing address same as shipping address</span>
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

                {!sameAsShipping ? (
                  <div className="rounded-xl border border-[#e5e5e5] bg-[#fafafa] p-4 space-y-3.5">
                    <h3 className="m-0 text-sm font-semibold text-[#111111]">
                      Billing Address
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        id="billing-first-name"
                        label="First Name *"
                        type="text"
                        required
                        value={billing.first_name}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            first_name: e.target.value,
                          }))
                        }
                      />
                      <Input
                        id="billing-last-name"
                        label="Last Name *"
                        type="text"
                        required
                        value={billing.last_name}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            last_name: e.target.value,
                          }))
                        }
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        id="billing-phone"
                        label="Phone Number *"
                        type="tel"
                        required
                        value={billing.phone}
                        onChange={(e) =>
                          setBilling((b) => ({ ...b, phone: e.target.value }))
                        }
                      />
                      <Select
                        id="billing-country"
                        label="Country / Region *"
                        value={billing.country_code}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            country_code: e.target.value.toUpperCase(),
                          }))
                        }
                      >
                        {countryList.map((c) => (
                          <option key={c.iso_2} value={c.iso_2}>
                            {c.display_name} ({c.iso_2})
                          </option>
                        ))}
                      </Select>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <Input
                        id="billing-address-1"
                        label="Street Address *"
                        type="text"
                        required
                        value={billing.address_1}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            address_1: e.target.value,
                          }))
                        }
                      />
                      <Input
                        id="billing-address-2"
                        label="Apt, Suite, Unit (Optional)"
                        type="text"
                        value={billing.address_2}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            address_2: e.target.value,
                          }))
                        }
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <Input
                        id="billing-city"
                        label="City *"
                        type="text"
                        required
                        value={billing.city}
                        onChange={(e) =>
                          setBilling((b) => ({ ...b, city: e.target.value }))
                        }
                      />
                      <Input
                        id="billing-province"
                        label={
                          billingStateRequired
                            ? 'State / Province *'
                            : 'State / Province'
                        }
                        type="text"
                        required={billingStateRequired}
                        value={billing.province}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            province: e.target.value,
                          }))
                        }
                      />
                      <Input
                        id="billing-postal-code"
                        label="ZIP / Postal Code"
                        type="text"
                        value={billing.postal_code}
                        onChange={(e) =>
                          setBilling((b) => ({
                            ...b,
                            postal_code: e.target.value,
                          }))
                        }
                      />
                    </div>
                  </div>
                ) : null}

                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  loading={addressSaving}
                  data-testid="checkout-save-address"
                >
                  Save Address &amp; Calculate Delivery
                </Button>
              </form>
            </Card>

            {/* Section 3: Delivery Method */}
            <Card padding="md" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-lg font-semibold text-[#111111]">
                  2. Delivery Method
                </h2>
                {isDeliveryReady ? (
                  <Badge variant="success">Selected</Badge>
                ) : null}
              </div>

              {shippingError ? (
                <Alert variant="danger" title="Delivery Option">
                  {shippingError}
                </Alert>
              ) : null}

              {!isAddressReady ? (
                <p className="m-0 text-sm text-[#666666]">
                  Save your shipping address above to view available insured
                  delivery options.
                </p>
              ) : shippingLoading ? (
                <div className="space-y-2.5">
                  <div className="h-14 rounded-xl bg-[#f3f4f6] animate-pulse" />
                  <div className="h-14 rounded-xl bg-[#f3f4f6] animate-pulse" />
                </div>
              ) : shippingOptions.length === 0 ? (
                <Alert variant="warning" title="No Delivery Methods Available">
                  We could not find a delivery method for the selected shipping
                  destination. Please verify your address or contact
                  support@custom365d.com.
                </Alert>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Delivery method"
                  data-testid="checkout-shipping-options"
                  className="space-y-2.5"
                >
                  {shippingOptions.map((option) => {
                    const isSelected = selectedShippingOptionId === option.id
                    const isBusy = shippingSelectingId === option.id
                    return (
                      <button
                        key={option.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        data-testid={`shipping-option-${option.id}`}
                        disabled={Boolean(shippingSelectingId)}
                        onClick={() => void handleSelectShipping(option.id)}
                        className={`w-full text-left rounded-xl border p-4 flex items-center justify-between gap-3 transition-all cursor-pointer disabled:opacity-60 ${
                          isSelected
                            ? 'border-[#111111] bg-[#f8f9fa] ring-1 ring-[#111111]'
                            : 'border-[#e5e5e5] bg-white hover:border-[#111111]'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              isSelected
                                ? 'border-[#111111] bg-[#111111]'
                                : 'border-[#a3a3a3] bg-white'
                            }`}
                          >
                            {isSelected ? (
                              <span className="h-1.5 w-1.5 rounded-full bg-white" />
                            ) : null}
                          </span>
                          <div className="min-w-0">
                            <p className="m-0 text-sm font-semibold text-[#111111]">
                              {option.name}
                            </p>
                            <p className="m-0 text-xs text-[#666666] flex items-center gap-1 mt-0.5">
                              <Truck className="h-3 w-3" strokeWidth={1.75} />
                              <span>
                                {isBusy
                                  ? 'Updating total…'
                                  : 'Insured door-to-door tracking'}
                              </span>
                            </p>
                          </div>
                        </div>
                        <span className="text-sm font-semibold text-[#111111] tabular-nums shrink-0">
                          {option.is_free
                            ? 'Free'
                            : formatMajorDecimalCurrency(
                                option.amount,
                                option.currency_code
                              )}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
            </Card>

            {/* Section 4: Payment Method */}
            <Card padding="md" className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-lg font-semibold text-[#111111]">
                  3. Payment Method
                </h2>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium uppercase tracking-[0.08em] text-[#737373]">
                  <Lock className="h-3 w-3" strokeWidth={2} />
                  <span>Encrypted</span>
                </span>
              </div>

              {paymentError ? (
                <Alert variant="danger" title="Payment Notice">
                  <div className="space-y-2">
                    <p className="m-0">{paymentError}</p>
                    {pendingRecoveryHint ? (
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
                  region. Please contact support@custom365d.com.
                </Alert>
              ) : (
                <div
                  role="radiogroup"
                  aria-label="Payment method"
                  data-testid="checkout-payment-methods"
                  className="space-y-2.5"
                >
                  {enabledPaymentMethods.map((method) => {
                    const isOcean = method.id.startsWith('pp_oceanpayment')
                    const isDisabled =
                      !isDeliveryReady ||
                      paymentSubmitting ||
                      (isOcean && oceanBlockedByLimit)
                    const isSelected = selectedProvider === method.id
                    const subtitle =
                      method.id === 'pp_paypal_paypal'
                        ? 'Express checkout · Pay in Full or Pay Later inside PayPal'
                        : method.id === 'pp_oceanpayment-applepay_oceanpayment'
                          ? 'Express biometric checkout on Safari & Apple devices'
                          : 'Visa, Mastercard, American Express · PCI embedded checkout'

                    return (
                      <button
                        key={method.id}
                        type="button"
                        role="radio"
                        aria-checked={isSelected}
                        data-testid={`payment-method-${method.id}`}
                        disabled={isDisabled}
                        onClick={() => {
                          setSelectedProvider(method.id)
                          setPaymentError(null)
                          setActiveAttempt(null)
                        }}
                        className={`w-full text-left rounded-xl border p-4 transition-all ${
                          isSelected
                            ? 'border-[#111111] bg-[#f8f9fa] ring-1 ring-[#111111]'
                            : isDisabled
                              ? 'border-[#e5e5e5] bg-[#f8f9fa]/70 opacity-60 cursor-not-allowed'
                              : 'border-[#e5e5e5] bg-white hover:border-[#111111] cursor-pointer'
                        }`}
                      >
                        <div className="flex items-start gap-3">
                          <span
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              isSelected
                                ? 'border-[#111111] bg-[#111111]'
                                : 'border-[#a3a3a3] bg-white'
                            }`}
                          >
                            {isSelected ? (
                              <span className="h-1.5 w-1.5 rounded-full bg-white" />
                            ) : null}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[#111111]">
                                {method.label}
                              </span>
                              {method.id === 'pp_paypal_paypal' ? (
                                <Badge variant="dark">Express</Badge>
                              ) : null}
                              {isOcean && oceanBlockedByLimit ? (
                                <Badge variant="neutral">Over Card Limit</Badge>
                              ) : null}
                            </div>
                            <p className="m-0 mt-1 text-xs text-[#595959]">
                              {subtitle}
                            </p>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}

              {!isDeliveryReady ? (
                <p className="m-0 text-xs text-[#737373]">
                  Complete your shipping address and select a delivery method to
                  activate payment.
                </p>
              ) : null}

              {/* Dynamically mounted Ocean Embedded SDK ONLY during awaiting_provider */}
              {activeAttempt?.state === 'awaiting_provider' &&
              activeAttempt.action?.kind === 'ocean_embedded' ? (
                <OceanEmbeddedPanel
                  attemptRef={activeAttempt.attempt_ref}
                  method={activeAttempt.action.method}
                  sandbox={activeAttempt.action.sandbox}
                  fields={activeAttempt.action.fields}
                  onDeclinedOrError={handleOceanError}
                />
              ) : (
                <Button
                  type="button"
                  variant="primary"
                  size="lg"
                  fullWidth
                  loading={paymentSubmitting}
                  disabled={!isDeliveryReady || !selectedProvider}
                  data-testid="checkout-pay-button"
                  onClick={() => void handleInitiatePayment()}
                >
                  <CreditCard className="h-4 w-4" strokeWidth={1.8} />
                  <span>
                    {selectedProvider === 'pp_paypal_paypal'
                      ? `Continue with PayPal · ${formatMajorDecimalCurrency(cart.total, cart.currency_code)}`
                      : selectedProvider ===
                          'pp_oceanpayment-applepay_oceanpayment'
                        ? `Continue with Apple Pay · ${formatMajorDecimalCurrency(cart.total, cart.currency_code)}`
                        : `Continue to Secure Card Entry · ${formatMajorDecimalCurrency(cart.total, cart.currency_code)}`}
                  </span>
                </Button>
              )}
            </Card>
          </div>

          {/* Right Sticky Order Summary */}
          <div className="lg:col-span-5 lg:sticky lg:top-[calc(var(--d4u-header-height,158px)+20px)] space-y-4">
            <Card padding="md" className="space-y-5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-lg font-semibold text-[#111111]">
                  Order Summary
                </h2>
                <span className="text-xs font-medium text-[#737373] tabular-nums">
                  {cart.item_count} item{cart.item_count === 1 ? '' : 's'}
                </span>
              </div>

              <ul className="m-0 p-0 list-none divide-y divide-[#eeeeee] max-h-[300px] overflow-y-auto pr-1">
                {cart.items.map((item) => (
                  <li key={item.id} className="py-3 first:pt-0 flex gap-3">
                    <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-[#ebebeb] bg-[#f5f5f5]">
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
                      <p className="m-0 text-xs font-semibold text-[#111111] line-clamp-2 leading-snug">
                        {item.product_title}
                      </p>
                      {item.variant_title ? (
                        <p className="m-0 mt-0.5 text-[11px] text-[#666666] truncate">
                          {item.variant_title}
                        </p>
                      ) : null}
                    </div>
                    <span className="text-xs font-semibold text-[#111111] tabular-nums shrink-0">
                      {formatMajorDecimalCurrency(
                        item.line_total,
                        cart.currency_code
                      )}
                    </span>
                  </li>
                ))}
              </ul>

              {/* Inline Promo Code */}
              <div className="space-y-2 border-y border-[#eeeeee] py-4">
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
              </div>

              {/* Authoritative Totals */}
              <dl className="m-0 space-y-2 text-sm">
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
                  <dt>Shipping</dt>
                  <dd
                    data-testid="checkout-shipping-total"
                    className="m-0 font-medium text-[#111111] tabular-nums"
                  >
                    {cart.shipping_methods.length > 0
                      ? cart.shipping_total === '0.00'
                        ? 'Free'
                        : formatMajorDecimalCurrency(
                            cart.shipping_total,
                            cart.currency_code
                          )
                      : 'Select delivery'}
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

              <div className="rounded-xl bg-[#f8f9fa] p-3.5 space-y-1.5 text-xs text-[#595959]">
                <p className="m-0 flex items-center gap-2 font-medium text-[#111111]">
                  <ShieldCheck className="h-4 w-4 text-[#15803d]" strokeWidth={2} />
                  <span>365D4U Buyer Protection</span>
                </p>
                <p className="m-0 flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-[#111111]" strokeWidth={2} />
                  <span>Insured worldwide shipping &amp; discreet packaging</span>
                </p>
                <p className="m-0 flex items-center gap-1.5">
                  <Check className="h-3.5 w-3.5 text-[#111111]" strokeWidth={2} />
                  <span>1.5-year complimentary jewelry warranty</span>
                </p>
              </div>
            </Card>
          </div>
        </div>
      </div>
    </PageContainer>
  )
}
