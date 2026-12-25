import { SITE_CONTACT_CONFIG } from '../content/pages/contact-config.ts'
import {
  ADDRESS_FIELD_ORDER,
  validateCheckoutAddress,
  validateCheckoutEmail,
  type CheckoutAddressErrors,
  type ValidateCheckoutAddressOptions,
  type ValidateEmailOptions,
} from './checkout-validation.ts'
import {
  describeStoreError,
  notifyCartSynced,
  parseRetryAfterSeconds,
  StoreApiError,
} from './store-api.ts'
import type { AttributionV1 } from './attribution.ts'
import type { PurchaseSignal } from './tracking/types.ts'
import type { CartBindResponse } from '../../../../packages/contracts/src/storefront.ts'
import type {
  CheckoutAction,
  CheckoutOrderSummary,
  CheckoutReturnSummary,
  CheckoutState,
  OrderReceiptCookiePayload,
  PublicCheckoutAttemptView,
  RegionCountryOption,
  StorefrontCartAddress,
  StorefrontCartLineItem,
  StorefrontCartPromotion,
  StorefrontCartShippingMethod,
  StorefrontCartView,
  StorefrontPaymentMethodsResponse,
  StorefrontPaymentMethodView,
  StorefrontProviderId,
  StorefrontShippingOption,
} from './cart-checkout-bff.ts'

export type {
  CheckoutAction,
  CheckoutOrderSummary,
  CheckoutReturnSummary,
  CheckoutState,
  OrderReceiptCookiePayload,
  PublicCheckoutAttemptView,
  PurchaseSignal,
  RegionCountryOption,
  StorefrontCartAddress,
  StorefrontCartLineItem,
  StorefrontCartPromotion,
  StorefrontCartShippingMethod,
  StorefrontCartView,
  StorefrontPaymentMethodsResponse,
  StorefrontPaymentMethodView,
  StorefrontProviderId,
  StorefrontShippingOption,
}

export function checkoutEmailError(
  value: string,
  options: ValidateEmailOptions = {}
): string | null {
  return validateCheckoutEmail(value, options)
}

export function checkoutAddressErrors(
  address: StorefrontCartAddress,
  countries: RegionCountryOption[],
  options: ValidateCheckoutAddressOptions = {}
): CheckoutAddressErrors {
  return validateCheckoutAddress(address, {
    postalRequiredMode: 'us_ca',
    allowedCountries: countries,
    limits: {
      first_name: 100,
      last_name: 100,
      address_1: 300,
      address_2: 200,
      city: 120,
      province: 100,
      postal_code: 50,
      phone: 50,
    },
    ...options,
  })
}

export function checkoutAddressError(
  kind: 'shipping' | 'billing',
  address: StorefrontCartAddress,
  countries: RegionCountryOption[],
  options: ValidateCheckoutAddressOptions = {}
) {
  const errors = checkoutAddressErrors(address, countries, { ...options, kind })
  // Match visual order, including province and postal code before phone.
  for (const field of ADDRESS_FIELD_ORDER) {
    if (errors[field]) return {
      id: kind + '-' + (field === 'country_code' ? 'country' : field.replaceAll('_', '-')),
      message: (kind === 'shipping' ? 'Delivery — ' : 'Billing — ') + errors[field],
    }
  }
}

type DeliveryDestination = Pick<StorefrontCartAddress, 'country_code' | 'province' | 'postal_code' | 'city'>

export function matchesDeliveryDestination(cart: StorefrontCartView, address: DeliveryDestination) {
  const saved = cart.shipping_address
  return !!saved && (['country_code', 'province', 'postal_code', 'city'] as const).every(key =>
    (saved[key] || '').trim().toUpperCase() === (address[key] || '').trim().toUpperCase()
  )
}

export function hasFreeDelivery(cart: StorefrontCartView, address: DeliveryDestination, optionId?: string) {
  return matchesDeliveryDestination(cart, address) && Number(cart.shipping_total) === 0 &&
    cart.shipping_methods.some(m => !!m.shipping_option_id?.trim() && (!optionId || m.shipping_option_id === optionId))
}

export interface CheckoutAddressPayload {
  order_note?: string
  email: string
  shipping_address: {
    first_name: string
    last_name: string
    company?: string
    address_1: string
    address_2?: string
    city: string
    province?: string
    postal_code?: string
    country_code: string
    phone: string
  }
  billing_address?: {
    first_name: string
    last_name: string
    company?: string
    address_1: string
    address_2?: string
    city: string
    province?: string
    postal_code?: string
    country_code: string
    phone: string
  }
  same_as_shipping: boolean
  attribution?: AttributionV1 | null
}

const ALLOWED_PAYPAL_HOSTS = new Set([
  'paypal.com',
  'www.paypal.com',
  'sandbox.paypal.com',
  'www.sandbox.paypal.com',
])

export function isSafePayPalRedirectUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return (
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      ALLOWED_PAYPAL_HOSTS.has(parsed.host)
    )
  } catch {
    return false
  }
}

export function describeCheckoutError(error: unknown): string {
  if (error instanceof StoreApiError) {
    switch (error.code) {
      case 'CART_RETIRED':
      case 'CART_REFRESH_REQUIRED':
      case 'CART_BUSY':
      case 'INVALID_CART_RESPONSE':
        return 'We could not update your shopping bag. Please reload it and try again.'
      case 'CART_CHANGED':
        return 'Your shopping bag or shipping total changed. We refreshed your quote — please review and continue.'
      case 'CHECKOUT_NOT_PREPARED':
        return 'Please retry checkout preparation before submitting payment.'
      case 'CHECKOUT_ALREADY_IN_PROGRESS':
      case 'PAYMENT_SESSION_ALREADY_EXISTS':
        return 'A payment is pending. Check its status before paying again.'
      case 'PAYPAL_EVIDENCE_UNAVAILABLE':
        return 'We couldn’t verify your previous PayPal payment. Please try again in a moment. If you already paid, do not pay again.'
      case 'CANCELLATION_UNCONFIRMED':
        return `Cancellation has not been confirmed. Please check the payment status or contact ${SITE_CONTACT_CONFIG.email.displayValue} before paying again.`
      case 'ITEM_NOT_ELIGIBLE_FOR_STANDARD_CHECKOUT':
        return 'One or more pieces in your bag are no longer eligible for standard online checkout (out of stock or custom-quote only). Please review your bag.'
      case 'SALE_EXPIRED':
        return 'A flash or live-sale offer in your bag has ended. We refreshed your bag with current pricing.'
      case 'SALE_QUOTA_EXHAUSTED':
        return 'This limited-edition offer has sold out of its promotional allocation. Please review your bag.'
      case 'CART_INCOMPLETE':
        return 'Please complete your email, shipping address, and delivery method before proceeding to payment.'
      case 'BILLING_DETAILS_REQUIRED':
        return 'Card and Apple Pay payments require complete billing details (name, phone, street address, city, and country).'
      case 'PROVIDER_UNAVAILABLE':
        return 'This payment method is currently unavailable for your order total or region. Please choose another available method.'
      case 'SHIPPING_OPTION_UNAVAILABLE':
        return 'That delivery method is no longer available for your address. Please select from the updated delivery options.'
      case 'CART_OWNERSHIP_CONFLICT':
        return 'This shopping bag is already linked to another 365D4U account. You can sign out or start a fresh bag with your current account.'
      case 'CART_SALES_CHANNEL_MISMATCH':
        return 'This piece is fulfilled through a different storefront channel than your current shopping bag. Please finish or clear your current bag first.'
      case 'AUTHENTICATION_REQUIRED':
        return 'This shopping bag requires signing in to the account that created it, or starting a fresh bag.'
      case 'SESSION_REVOKED':
        return 'Your account session expired. Please sign in again to continue.'
      case 'AUTH_REQUIRED':
      case 'UNAUTHORIZED':
        return 'Your account session expired. Please sign in again to continue with your account, or continue as a guest.'
      case 'PROMO_CODE_INVALID':
        return 'That promo code is invalid or does not apply to the items in your bag.'
      case 'CHECKOUT_SESSION_MISSING':
      case 'ATTEMPT_NOT_FOUND':
        return 'We could not find an active checkout session on this browser.'
      case 'ORDER_RECONCILIATION_REQUIRED':
      case 'SALE_HOLD_RECONCILIATION_REQUIRED':
        return `Your payment was received and our team is finalizing your order. Please contact ${SITE_CONTACT_CONFIG.email.displayValue} if you need immediate assistance.`
      case 'FORBIDDEN_ORIGIN':
        return 'We could not verify this request. Please reload the page and try again.'
      case 'INVALID_INPUT':
        return error.message || 'Please check the entered details and try again.'
      default:
        return describeStoreError(error)
    }
  }
  return describeStoreError(error)
}

async function cartBffRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
    body?: Record<string, unknown>
    fetchImpl?: typeof fetch
    credentials?: RequestCredentials
  } = {}
): Promise<T> {
  const { method = 'GET', body, fetchImpl = fetch } = options
  const hasJsonBody = body !== undefined
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(hasJsonBody ? { 'Content-Type': 'application/json' } : {}),
  }

  const response = await fetchImpl(path, {
    method,
    headers,
    credentials: options.credentials ?? 'same-origin',
    cache: 'no-store',
    ...(hasJsonBody ? { body: JSON.stringify(body) } : {}),
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      const json = JSON.parse(rawText)
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>
      }
    } catch {
      parsed = {}
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string' && parsed.code.trim()
        ? parsed.code
        : response.status === 401
          ? 'AUTH_REQUIRED'
          : response.status === 404
            ? 'NOT_FOUND'
            : response.status === 429
              ? 'RATE_LIMITED'
              : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error
          : `Request failed with status ${response.status}`
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('Retry-After'))
        : undefined
    const cartMutated = parsed.cart_mutated === true ? true : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      undefined,
      retryAfterSeconds,
      cartMutated
    )
  }

  return parsed as T
}

export async function fetchCart(
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView | null }> {
  return cartBffRequest<{ cart: StorefrontCartView | null }>('/account/api/cart', {
    method: 'GET',
    fetchImpl,
  })
}

export async function clearCart(
  fetchImpl?: typeof fetch
): Promise<{ cleared: boolean }> {
  return cartBffRequest<{ cleared: boolean }>('/account/api/cart', {
    method: 'DELETE',
    fetchImpl,
  })
}

export async function addCartItem(
  payload: {
    variant_id: string
    quantity: number
    attribution?: AttributionV1 | null
    sales_channel_id?: string | null
    product_handle?: string | null
  },
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView }> {
  return cartBffRequest<{ cart: StorefrontCartView }>('/account/api/cart/items', {
    method: 'POST',
    body: {
      variant_id: payload.variant_id,
      quantity: payload.quantity,
      ...(payload.attribution ? { attribution: payload.attribution } : {}),
      ...(payload.sales_channel_id
        ? { sales_channel_id: payload.sales_channel_id }
        : {}),
      ...(payload.product_handle
        ? { product_handle: payload.product_handle }
        : {}),
    },
    fetchImpl,
  })
}

export async function updateCartItemQuantity(
  lineId: string,
  quantity: number,
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView }> {
  return cartBffRequest<{ cart: StorefrontCartView }>(
    `/account/api/cart/items/${encodeURIComponent(lineId)}`,
    {
      method: 'PATCH',
      body: { quantity },
      fetchImpl,
    }
  )
}

export async function removeCartItem(
  lineId: string,
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView }> {
  return cartBffRequest<{ cart: StorefrontCartView }>(
    `/account/api/cart/items/${encodeURIComponent(lineId)}`,
    {
      method: 'DELETE',
      fetchImpl,
    }
  )
}

export async function applyCartPromoCode(
  code: string,
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView }> {
  return cartBffRequest<{ cart: StorefrontCartView }>('/account/api/cart/promotions', {
    method: 'POST',
    body: { code: code.trim() },
    fetchImpl,
  })
}

export async function removeCartPromoCode(
  code: string,
  fetchImpl?: typeof fetch
): Promise<{ cart: StorefrontCartView }> {
  return cartBffRequest<{ cart: StorefrontCartView }>('/account/api/cart/promotions', {
    method: 'DELETE',
    body: { code: code.trim() },
    fetchImpl,
  })
}

export function createDirectCartSetter(
  getEpoch: () => number,
  isMounted: () => boolean,
  apply: (cart: StorefrontCartView | null) => void
) {
  return (cart: StorefrontCartView | null, expectedEpoch?: number) => {
    if (isMounted() && (expectedEpoch === undefined || expectedEpoch === getEpoch())) apply(cart)
  }
}

type CartBinding = (CartBindResponse<StorefrontCartView> & { bound: true }) |
  { cart_id: null; cart: null; bound: false; merged: false }

export async function bindCartToAccount(
  fetchImpl?: typeof fetch
): Promise<CartBinding> {
  return cartBffRequest<CartBinding>(
    '/account/api/cart/bind',
    {
      method: 'POST',
      body: {},
      fetchImpl,
    }
  )
}

export interface PostLoginCartSyncDeps {
  nextPath: string
  sessionChanged?: () => boolean
  bindCart?: () => Promise<{ cart: StorefrontCartView | null; bound: boolean }>
  setCartDirect: (cart: StorefrontCartView | null) => void
  refreshCart: () => Promise<StorefrontCartView | null>
  clearCartLocal: (reason: 'conflict' | 'revoked') => void
}

/**
 * The BFF reads the signed cookie and either attaches or restores the bag.
 * Checkout resume owns its interactive bind and conflict flow.
 * - Clears local state cleanly on `CART_OWNERSHIP_CONFLICT` and falls back to `refreshCart()`
 *   on transient errors so login navigation never stalls.
 */
export async function attachLocalCartAfterLogin(
  deps: PostLoginCartSyncDeps
): Promise<{ attempted: boolean; bound: boolean; conflict?: boolean }> {
  if (deps.nextPath.split(/[?#]/)[0] === '/account/checkout-resume') {
    return { attempted: false, bound: false }
  }

  const bindFn = deps.bindCart ?? (() => bindCartToAccount())
  try {
    const res = await bindFn()
    if (deps.sessionChanged?.()) return { attempted: true, bound: false }
    deps.setCartDirect(res.cart)
    notifyCartSynced()
    return { attempted: true, bound: Boolean(res.bound) }
  } catch (err) {
    if (deps.sessionChanged?.()) return { attempted: true, bound: false }
    if (err instanceof StoreApiError && err.code === 'SESSION_REVOKED') {
      deps.clearCartLocal('revoked')
      return { attempted: true, bound: false }
    }
    if (err instanceof StoreApiError && err.code === 'CART_OWNERSHIP_CONFLICT') {
      deps.clearCartLocal('conflict')
      return { attempted: true, bound: false, conflict: true }
    }
    try {
      const restored = await deps.refreshCart()
      if (restored && !deps.sessionChanged?.()) notifyCartSynced()
    } catch {
      // Best-effort refresh only; never block post-login redirect.
    }
    return { attempted: true, bound: false }
  }
}

// Resolve delivery before payment, without overwriting email, billing or notes.
export async function quoteCheckoutDelivery(cart: StorefrontCartView, shipping_address: DeliveryDestination) {
  if (matchesDeliveryDestination(cart, shipping_address)) {
    return { cart, ...await fetchCheckoutShippingOptions() }
  }
  return cartBffRequest<{ cart: StorefrontCartView; shipping_options: StorefrontShippingOption[] }>(
    '/account/api/checkout/address', { method: 'POST', body: { shipping_only: true, shipping_address } }
  )
}

export async function saveCheckoutAddress(
  payload: CheckoutAddressPayload,
  fetchImpl?: typeof fetch
): Promise<{
  cart: StorefrontCartView
  shipping_options: StorefrontShippingOption[]
}> {
  const body: Record<string, unknown> = {
    email: payload.email.trim(),
    ...(payload.order_note !== undefined && { order_note: payload.order_note }),
    shipping_address: payload.shipping_address,
    same_as_shipping: payload.same_as_shipping,
    ...(payload.same_as_shipping === false && payload.billing_address
      ? { billing_address: payload.billing_address }
      : {}),
    ...(payload.attribution ? { attribution: payload.attribution } : {}),
  }
  return cartBffRequest<{
    cart: StorefrontCartView
    shipping_options: StorefrontShippingOption[]
  }>('/account/api/checkout/address', {
    method: 'POST',
    body,
    fetchImpl,
  })
}

export async function fetchCheckoutShippingOptions(
  fetchImpl?: typeof fetch
): Promise<{ shipping_options: StorefrontShippingOption[] }> {
  return cartBffRequest<{ shipping_options: StorefrontShippingOption[] }>(
    '/account/api/checkout/shipping',
    { method: 'GET', fetchImpl }
  )
}

export async function selectCheckoutShippingOption(
  optionId: string,
  fetchImpl?: typeof fetch
): Promise<{
  cart: StorefrontCartView
  shipping_options: StorefrontShippingOption[]
}> {
  return cartBffRequest<{
    cart: StorefrontCartView
    shipping_options: StorefrontShippingOption[]
  }>('/account/api/checkout/shipping', {
    method: 'POST',
    body: { option_id: optionId },
    fetchImpl,
  })
}

export async function fetchCheckoutPaymentMethods(
  fetchImpl?: typeof fetch
): Promise<StorefrontPaymentMethodsResponse> {
  return cartBffRequest<StorefrontPaymentMethodsResponse>(
    '/account/api/checkout/payment-methods',
    { method: 'GET', fetchImpl }
  )
}

export async function prepareCheckoutPayment(
  payload: { provider_id: StorefrontProviderId; cart_revision: string },
  fetchImpl?: typeof fetch
): Promise<{ prepared: boolean; reused?: boolean }> {
  return cartBffRequest<{ prepared: boolean; reused?: boolean }>(
    '/account/api/checkout/prepare',
    {
      method: 'POST',
      body: {
        provider_id: payload.provider_id,
        cart_revision: payload.cart_revision,
      },
      fetchImpl,
    }
  )
}

export async function createCheckoutPayment(
  payload: { provider_id: StorefrontProviderId; cart_revision: string },
  fetchImpl?: typeof fetch
): Promise<PublicCheckoutAttemptView> {
  return cartBffRequest<PublicCheckoutAttemptView>('/account/api/checkout/payment', {
    method: 'POST',
    body: {
      provider_id: payload.provider_id,
      cart_revision: payload.cart_revision,
    },
    fetchImpl,
  })
}

export async function fetchCheckoutStatus(
  ref?: string | null,
  fetchImpl?: typeof fetch
): Promise<PublicCheckoutAttemptView> {
  const qs = ref ? `?ref=${encodeURIComponent(ref)}` : ''
  return cartBffRequest<PublicCheckoutAttemptView>(
    `/account/api/checkout/status${qs}`,
    { method: 'GET', fetchImpl }
  )
}

export async function cancelCheckoutPayment(ref: string, provider: string): Promise<PublicCheckoutAttemptView> {
  return cartBffRequest('/account/api/checkout/cancel', { method: 'POST', body: { ref, provider_id: provider } })
}

export async function completeCheckoutAttempt(
  ref?: string | null,
  fetchImpl?: typeof fetch
): Promise<PublicCheckoutAttemptView> {
  return cartBffRequest<PublicCheckoutAttemptView>(
    '/account/api/checkout/complete',
    {
      method: 'POST',
      body: ref ? { ref } : {},
      fetchImpl,
    }
  )
}

export function confirmCheckoutReturn(
  input: { rt: string; provider_token?: string; cancelled?: boolean },
  fetchImpl?: typeof fetch
) {
  return cartBffRequest<CheckoutReturnSummary>('/account/api/checkout/return-confirm', {
    method: 'POST', body: input, credentials: 'omit', fetchImpl,
  })
}

export async function fetchCheckoutReceipt(
  fetchImpl?: typeof fetch
): Promise<{ order: OrderReceiptCookiePayload }> {
  return cartBffRequest<{ order: OrderReceiptCookiePayload }>(
    '/account/api/checkout/receipt',
    { method: 'GET', fetchImpl }
  )
}

const VALID_CHECKOUT_RETURN_REF_PATTERN = /^chk_[A-Za-z0-9_-]{1,128}$/
const MANUAL_RECONCILIATION_FAILURE_CODES = new Set([
  'SALE_HOLD_RECONCILIATION_REQUIRED',
  'CART_CHANGED',
  'PAYMENT_SESSION_CHANGED',
])
const OCEAN_PROD_ORIGIN = 'https://secure.oceanpayment.com'
const OCEAN_SANDBOX_ORIGIN = 'https://test-secure.oceanpayment.com'

export function isValidCheckoutReturnRef(
  ref: string | null | undefined
): ref is string {
  return (
    typeof ref === 'string' && VALID_CHECKOUT_RETURN_REF_PATTERN.test(ref.trim())
  )
}

const KLARNA_RETURN_KEY = 'd4u_checkout_klarna_return_v1'
const KLARNA_RETURN_LIFETIME = 60 * 60 * 1000
const KLARNA_PROVIDER = 'pp_oceanpayment-klarna_oceanpayment'

type KlarnaHandoff = {
  attemptRef: string
  cartId: string
  provider: typeof KLARNA_PROVIDER
  issuedAt: number
}

// One per checkout document. When storage is unavailable, only a persisted
// pageshow can recover the handoff from memory. Never use shared localStorage.
export function createKlarnaHandoff() {
  let fallback: KlarnaHandoff | null = null

  function save(attemptRef: string, cartId: string) {
    const marker: KlarnaHandoff = { attemptRef, cartId, provider: KLARNA_PROVIDER, issuedAt: Date.now() }
    fallback = marker
    try {
      window.sessionStorage.setItem(KLARNA_RETURN_KEY, JSON.stringify(marker))
      // A restored older document must respect consumption by a newer one.
      fallback = null
    } catch { /* Keep the in-memory copy for Back. */ }
  }

  function take(): KlarnaHandoff | null {
    let marker = fallback
    fallback = null
    try {
      const raw = window.sessionStorage.getItem(KLARNA_RETURN_KEY)
      if (raw !== null) {
        window.sessionStorage.removeItem(KLARNA_RETURN_KEY)
        if (!marker) marker = JSON.parse(raw)
      }
    } catch { /* Never act on a stored marker we could not remove. */ }
    if (!marker || marker.provider !== KLARNA_PROVIDER || !isValidCheckoutReturnRef(marker.attemptRef) ||
        typeof marker.cartId !== 'string' || !marker.cartId ||
        !Number.isSafeInteger(marker.issuedAt)) return null
    const age = Date.now() - marker.issuedAt
    return age >= 0 && age < KLARNA_RETURN_LIFETIME ? marker : null
  }

  return { save, take }
}

export function shouldAutoPollCheckoutReturnState(
  state: PublicCheckoutAttemptView['state']
): boolean {
  return (
    state === 'initiating' ||
    state === 'verifying' ||
    state === 'awaiting_provider'
  )
}

export function shouldAutoCompleteCapturedPending(
  attempt: Pick<PublicCheckoutAttemptView, 'state' | 'failure_code'>
): boolean {
  if (attempt.state !== 'captured_order_pending') return false
  return (
    !attempt.failure_code ||
    !MANUAL_RECONCILIATION_FAILURE_CODES.has(attempt.failure_code)
  )
}

export interface CartMutationReconciliationResult {
  reconciled: boolean
  cart: StorefrontCartView | null
  notice: string
}

export async function reconcileCommittedCartMutation(
  action: 'add' | 'update' | 'remove',
  refresh: () => Promise<StorefrontCartView | null>
): Promise<CartMutationReconciliationResult> {
  const refreshed = await refresh()
  if (action === 'add') {
    return {
      reconciled: Boolean(refreshed),
      cart: refreshed,
      notice: refreshed
        ? 'Item added — refreshed your bag to show the latest total.'
        : 'Item was added to your bag, but we could not refresh the latest total. Please reload your bag before adding again.',
    }
  }
  if (action === 'remove') {
    return {
      reconciled: Boolean(refreshed),
      cart: refreshed,
      notice: refreshed
        ? 'Item removed — refreshed your bag to show the latest total.'
        : 'Item was removed from your bag, but we could not refresh the latest total. Please reload your bag.',
    }
  }
  return {
    reconciled: Boolean(refreshed),
    cart: refreshed,
    notice: refreshed
      ? 'Bag updated — refreshed your bag to show the latest total.'
      : 'Bag quantity was updated, but we could not refresh the latest total. Please reload your bag.',
  }
}

export function isAllowedOceanRedirectUrl(
  rawUrl: string,
  sandbox: boolean
): boolean {
  try {
    const parsed = new URL(rawUrl)
    if (
      parsed.protocol !== 'https:' ||
      parsed.username ||
      parsed.password ||
      parsed.port !== ''
    ) {
      return false
    }
    const expectedOrigin = sandbox ? OCEAN_SANDBOX_ORIGIN : OCEAN_PROD_ORIGIN
    return parsed.origin.toLowerCase() === expectedOrigin
  } catch {
    return false
  }
}
