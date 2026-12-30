import {
  isCustomerLiveChatEligible,
  setLiveChatAuthHint,
  setLiveChatEligibilityHint,
} from './live-chat/guards.ts'
export { isCustomerLiveChatEligible } from './live-chat/guards.ts'
import { SITE_CONTACT_CONFIG } from '../content/pages/contact-config.ts'
import { readChatWithRetry } from './chat-retry.ts'
import { previewChannel, previewHistoryPage, type PreviewHistoryPage } from '@d4u/contracts/chat-preview'
import type { ChatHistoryPage, PreviewStudioOrdersResponse } from '@d4u/contracts/customer-tools'
import { studioDetailKey, studioOrderNumber } from '../../../../packages/contracts/src/studio-order.ts'
import type { StudioOrder, StudioOrderDetail } from '@d4u/contracts/studio-order'
import {
  storeMediaStages,
  storeUnifiedOrderId,
  type StoreMediaStage,
  type StoreOrderPayment,
  type StorePendingPayment,
  type StoreUnifiedOrderDetail,
  type StoreUnifiedOrderDetailResponse,
  type StoreUnifiedOrderListResponse,
  type StoreUnifiedOrderQuery,
  type StoreUnifiedOrderSummary,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
export type { NativeProductOrder, StudioOrder, StudioOrderDetail } from '@d4u/contracts/studio-order'
export type {
  StoreMediaStage,
  StoreOrderPayment,
  StorePendingPayment,
  StoreUnifiedOrderDetail,
  StoreUnifiedOrderDetailResponse,
  StoreUnifiedOrderListResponse,
  StoreUnifiedOrderQuery,
  StoreUnifiedOrderSummary,
} from '../../../../packages/contracts/src/store-unified-orders.ts'
import {
  clearLegacyCustomerSessionStorage,
  describeStoreError,
  isOceanProvider,
  notifySessionChanged,
  parseRetryAfterSeconds,
  sanitizeBillingAddress,
  SESSION_SYNC_STORAGE_KEY,
  StoreApiError,
  subscribeSessionChanges,
  type BillingAddressInput,
  type CaptureIntentResponse,
  type CustomerOrderDetailResponse,
  type CustomerOrderListResponse,
  type CustomProvider,
  type PaymentIntentResponse,
  type PaymentMode,
  type ReviewStoreArtifactPayload,
  type ReviewStoreArtifactResponse,
} from './store-api.ts'
import {
  bindCustomerAttributionOnAuth,
  getBindableAnonymousIdForAuth,
  markCustomerAttributionLoggedOut,
  parseAnonymousId,
} from './tracking/attribution.ts'
import { normalizeFavoritesCount } from './format.ts'
import type { CatalogProductCard } from './storefront-api.ts'

export type AccountProvider = 'google' | 'apple'
export type AccountOtpPurpose = 'login' | 'password_reset' | 'set_password'

export interface CurrencyBalanceSummary {
  currency_code: string
  amount_cents: number
}

export interface AccountCustomerProfile {
  id: string
  email: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  has_password: boolean
  linked_providers: AccountProvider[]
  active_session_count: number
  live_chat_eligible?: boolean
  custom_orders_summary: {
    active_count: number
    pending_review_count: number
    unpaid_balance_cents?: number
    unpaid_balances_by_currency?: CurrencyBalanceSummary[]
  }
}

/**
 * Normalizes overview unpaid balances into a per-currency list without ever
 * summing across different currencies or mislabeling non-USD balances as USD.
 */
export function resolveOverviewUnpaidBalances(
  summary: AccountCustomerProfile['custom_orders_summary'] | null | undefined
): CurrencyBalanceSummary[] {
  if (!summary) return []
  if (Array.isArray(summary.unpaid_balances_by_currency)) {
    return summary.unpaid_balances_by_currency
      .filter(
        (entry) =>
          entry &&
          typeof entry.currency_code === 'string' &&
          entry.currency_code.trim().length > 0 &&
          typeof entry.amount_cents === 'number' &&
          Number.isFinite(entry.amount_cents) &&
          entry.amount_cents > 0
      )
      .map((entry) => ({
        currency_code: entry.currency_code.trim().toUpperCase(),
        amount_cents: Math.round(entry.amount_cents),
      }))
  }
  if (
    typeof summary.unpaid_balance_cents === 'number' &&
    Number.isFinite(summary.unpaid_balance_cents) &&
    summary.unpaid_balance_cents > 0
  ) {
    return [
      {
        currency_code: 'USD',
        amount_cents: Math.round(summary.unpaid_balance_cents),
      },
    ]
  }
  return []
}

export interface AccountAddress {
  id: string
  address_name: string | null
  first_name: string | null
  last_name: string | null
  company: string | null
  address_1: string | null
  address_2: string | null
  city: string | null
  province: string | null
  postal_code: string | null
  country_code: string | null
  phone: string | null
  is_default_shipping: boolean
  is_default_billing: boolean
}

export interface AccountStandardOrderSummary {
  id: string
  display_id: string
  status: string
  currency_code: string
  total: string | null
  created_at: string
}

export interface AccountStandardOrderListResponse {
  orders: AccountStandardOrderSummary[]
  count: number
  limit: number
  offset: number
}

export interface AccountOtpReceipt {
  ok: true
  purpose: AccountOtpPurpose
  cooldown_seconds: number
  expires_in_seconds: number
}

export interface AccountSessionResponse {
  authenticated: boolean
  customer: AccountCustomerProfile | null
  revoked?: boolean
  code?: string
}

export interface AccountAuthSuccessResponse {
  authenticated: true
  customer: AccountCustomerProfile
}

export interface GoogleAuthChallenge {
  nonce: string
  challenge_token: string
  expires_in_seconds: number
}

export type WishlistAction = 'save' | 'add' | 'remove' | 'toggle'

export interface AccountWishlistMutationResponse {
  ids: string[]
  saved?: boolean
  favorites_count?: number
}

export interface AccountPasswordUpdateResponse {
  ok: true
  revoked_count: number
}

export interface AccountLogoutResponse {
  ok: boolean
  status: number
  already_signed_out?: boolean
  local_cleared: boolean
  remote_revoked: boolean
  revoked_count: number
  code?: string
  message?: string
}

export interface AccountAddressInput {
  address_1: string
  city: string
  country_code: string
  address_2?: string
  province?: string
  postal_code?: string
  first_name?: string
  last_name?: string
  phone?: string
  company?: string
  address_name?: string
  is_default_shipping?: boolean
  is_default_billing?: boolean
}

export type ClearableAddressField =
  | 'address_name'
  | 'first_name'
  | 'last_name'
  | 'company'
  | 'address_2'
  | 'province'
  | 'postal_code'
  | 'phone'

export interface AccountAddressUpdateInput {
  address_1?: string
  city?: string
  country_code?: string
  address_2?: string | null
  province?: string | null
  postal_code?: string | null
  first_name?: string | null
  last_name?: string | null
  phone?: string | null
  company?: string | null
  address_name?: string | null
  is_default_shipping?: boolean
  is_default_billing?: boolean
}

export interface CreateBffOrderPaymentIntentPayload {
  payment_provider: CustomProvider
  payment_mode: PaymentMode
  currency_code: string
  amount_cents: number
  expected_version: number
  idempotency_key: string
  return_path: string
  billing_address?: BillingAddressInput
}

export interface PasswordValidationResult {
  valid: boolean
  hasLength: boolean
  hasLetter: boolean
  hasDigit: boolean
  message: string | null
}

const SIMPLE_EMAIL_REGEX =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/

const inFlightBffOrderCaptures = new Map<string, Promise<CaptureIntentResponse>>()

export function normalizeAccountEmail(raw: string): string {
  return raw.trim().toLowerCase()
}

export function isValidAccountEmail(raw: string): boolean {
  const email = normalizeAccountEmail(raw)
  if (!email || email.length > 254 || /[\u0000-\u001f\u007f]/u.test(email)) {
    return false
  }
  return SIMPLE_EMAIL_REGEX.test(email)
}

export function normalizeOtpCode(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 6)
}

/**
 * Matches backend `accountNewPassword` in `packages/contracts/src/account.ts`:
 * 8–128 Unicode code points, <= 256 UTF-16 length, at least one Unicode letter and one digit, no NUL.
 */
export function validateAccountPassword(value: string): PasswordValidationResult {
  const codePoints = Array.from(value)
  const hasNoNull = !value.includes('\0')
  const hasLength =
    value.length <= 256 && codePoints.length >= 8 && codePoints.length <= 128 && hasNoNull
  const hasLetter = /\p{L}/u.test(value)
  const hasDigit = /\p{Nd}/u.test(value)

  if (!hasNoNull) {
    return {
      valid: false,
      hasLength: false,
      hasLetter,
      hasDigit,
      message: 'Password contains an unsupported character.',
    }
  }
  if (!hasLength) {
    return {
      valid: false,
      hasLength: false,
      hasLetter,
      hasDigit,
      message: 'Password must be between 8 and 128 characters.',
    }
  }
  if (!hasLetter || !hasDigit) {
    return {
      valid: false,
      hasLength: true,
      hasLetter,
      hasDigit,
      message: 'Password must include at least one letter and one number.',
    }
  }

  return {
    valid: true,
    hasLength: true,
    hasLetter: true,
    hasDigit: true,
    message: null,
  }
}

const ALLOWED_EXACT_ACCOUNT_PATHS = new Set([
  '/account',
  '/account/profile',
  '/account/addresses',
  '/account/orders',
  '/account/custom-orders',
  '/account/products',
  '/account/wishlist',
  '/account/chat-history',
  '/account/messages',
  '/account/checkout-resume',
])

function isAllowedMessagesSearch(searchParams: URLSearchParams): boolean {
  const entries = Array.from(searchParams.entries())
  if (entries.length === 0) return true
  const allowedKeys = new Set(['productId', 'orderId', 'handle'])
  const seenKeys = new Set<string>()
  for (const [key, value] of entries) {
    if (!allowedKeys.has(key) || seenKeys.has(key)) return false
    seenKeys.add(key)
    if (key === 'handle') {
      if (!/^[A-Za-z0-9._-]{1,160}$/.test(value)) return false
    } else if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
      return false
    }
  }
  return true
}

const ALLOWED_EXACT_STOREFRONT_PATHS = new Set(['/cart', '/shop', '/customer-says'])
const MAX_ACCOUNT_NEXT_PATH_LENGTH = 256
const SAFE_FEEDBACK_REPLY_TO_PATTERN = /^[A-Za-z0-9_-]{1,120}$/

function isAllowedCustomerSaysSearch(searchParams: URLSearchParams): boolean {
  const allowedKeys = new Set(['page', 'rating', 'sort', 'open'])
  const seenKeys = new Set<string>()
  for (const [key, value] of searchParams.entries()) {
    if (!allowedKeys.has(key) || seenKeys.has(key)) return false
    seenKeys.add(key)
    if (key === 'page' && !/^[1-9]\d{0,4}$/.test(value)) return false
    if (key === 'rating' && !/^[1-5]$/.test(value)) return false
    if (
      key === 'sort' &&
      value !== 'date_desc' &&
      value !== 'rating_desc' &&
      value !== 'rating_asc'
    ) {
      return false
    }
    if (key === 'open' && value !== 'review') return false
  }
  return true
}

function isAllowedProductSearch(searchParams: URLSearchParams): boolean {
  const entries = Array.from(searchParams.entries())
  if (entries.length === 0) return true

  const seenKeys = new Set<string>()
  let openValue: string | null = null
  let hasReplyTo = false
  let hasWishlist = false

  for (const [key, value] of entries) {
    if (seenKeys.has(key)) return false
    seenKeys.add(key)
    if (key === 'wishlist') {
      if (value !== 'pending') return false
      hasWishlist = true
      continue
    }
    if (key === 'discussion_page') {
      if (!/^[1-9]\d{0,4}$/.test(value)) return false
      continue
    }
    if (key === 'open') {
      if (value !== 'review' && value !== 'question' && value !== 'reply') {
        return false
      }
      openValue = value
      continue
    }
    if (key === 'replyTo') {
      if (!SAFE_FEEDBACK_REPLY_TO_PATTERN.test(value)) return false
      hasReplyTo = true
      continue
    }
    return false
  }

  if (hasWishlist && entries.length !== 1) return false
  if (hasReplyTo && openValue !== 'reply') return false
  if (openValue === 'reply' && !hasReplyTo) return false
  return true
}

/**
 * Extracts the raw return path parameter from login search params, supporting
 * `next`, `redirect`, and `returnTo` aliases in priority order.
 */
export function readLoginReturnParam(
  params:
    | { get: (name: string) => string | null }
    | Record<string, string | string[] | undefined>
    | null
    | undefined
): string | null {
  if (!params) return null
  const keys = ['next', 'redirect', 'returnTo'] as const
  if (typeof (params as { get?: unknown }).get === 'function') {
    const getter = params as { get: (name: string) => string | null }
    for (const key of keys) {
      const value = getter.get(key)
      if (typeof value === 'string' && value.trim()) {
        return value
      }
    }
    return null
  }
  const record = params as Record<string, string | string[] | undefined>
  for (const key of keys) {
    const raw = record[key]
    if (typeof raw === 'string' && raw.trim()) {
      return raw
    }
    if (Array.isArray(raw)) {
      const first = raw.find((item) => typeof item === 'string' && item.trim())
      if (first) return first
    }
  }
  return null
}

/**
 * Strict same-origin return-path allowlist for `/account/login?next=...` (and `redirect`/`returnTo`).
 * Allows ONLY real existing storefront and account routes:
 * - `/account`, `/account/profile`, `/account/addresses`, `/account/orders`,
 *   `/account/custom-orders`, `/account/custom-orders/<id>`, `/account/wishlist`,
 *   `/account/products`, `/account/chat-history`, `/account/checkout-resume`
 * - exact `/checkout` (mapped to `/account/checkout-resume` so guest cart binding runs cleanly)
 * - `/cart`, `/shop`
 * - `/pay/return` (optional `?resume=1`)
 * - `/product/<handle>` (optional `?wishlist=pending`)
 * Rejects non-existent account paths (e.g. `/account/security`, `/account/register`),
 * protocol-relative URLs, external URLs, `javascript:`, backslashes, control chars, fragments, and `..`.
 */
export function sanitizeAccountNextPath(
  raw: string | null | undefined,
  fallback = '/account'
): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (
    !trimmed ||
    trimmed.length > MAX_ACCOUNT_NEXT_PATH_LENGTH ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    trimmed.includes('#') ||
    /[\u0000-\u001f\u007f]/u.test(trimmed)
  ) {
    return fallback
  }

  if (trimmed === '/checkout') {
    return '/account/checkout-resume'
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed, 'https://account.local')
  } catch {
    return fallback
  }

  if (parsed.origin !== 'https://account.local' || parsed.hash !== '') {
    return fallback
  }

  const pathname = parsed.pathname
  if (pathname.includes('..') || pathname.includes('//')) {
    return fallback
  }

  const isAllowedAccountPath =
    (parsed.search === '' &&
      (ALLOWED_EXACT_ACCOUNT_PATHS.has(pathname) ||
        /^\/account\/orders\/[A-Za-z0-9_-]{1,128}$/.test(pathname) ||
        /^\/account\/custom-orders\/[A-Za-z0-9_-]{1,128}$/.test(pathname) ||
        /^\/account\/custom-orders\/studio\/[A-Z0-9](?:[A-Z0-9_-]|%20|%2F){0,79}$/.test(pathname))) ||
    (pathname === '/account/messages' && isAllowedMessagesSearch(parsed.searchParams))

  const isAllowedStorefrontPath =
    (parsed.search === '' && ALLOWED_EXACT_STOREFRONT_PATHS.has(pathname)) ||
    (pathname === '/customer-says' && isAllowedCustomerSaysSearch(parsed.searchParams))

  const isAllowedPayReturnPath =
    pathname === '/pay/return' &&
    (parsed.search === '' || parsed.search === '?resume=1')

  const isAllowedProductPath =
    /^\/product\/[A-Za-z0-9._-]{1,160}$/.test(pathname) &&
    isAllowedProductSearch(parsed.searchParams)

  if (
    !isAllowedAccountPath &&
    !isAllowedStorefrontPath &&
    !isAllowedPayReturnPath &&
    !isAllowedProductPath
  ) {
    return fallback
  }

  return `${pathname}${parsed.search}`
}

export type AccountLoginRedirectReason =
  | 'expired'
  | 'signed_out'
  | 'local_only'
  | 'already_signed_out'

/**
 * Only clear the browser's local shopping bag on login redirect when a signed-in
 * session was explicitly signed out or remotely revoked. Ordinary unauthenticated
 * guests visiting a protected `/account/*` route must keep their anonymous bag.
 */
export function shouldClearCartOnAccountLoginRedirect(
  reason?: AccountLoginRedirectReason
): boolean {
  return Boolean(reason)
}

export function describeAccountError(error: unknown): string {
  if (error instanceof StoreApiError) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      const waitHint =
        typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0
          ? ` Please wait ${error.retryAfterSeconds} second${error.retryAfterSeconds === 1 ? '' : 's'} before trying again.`
          : ' Please wait a moment before trying again.'
      return `Too many requests.${waitHint}`
    }

    switch (error.code) {
      case 'INVALID_CREDENTIALS':
        return 'Invalid email or password. You can also sign in with a 6-digit email code.'
      case 'INVALID_OR_EXPIRED_CODE':
        return 'That 6-digit verification code is invalid or has expired. Please request a new code.'
      case 'EMAIL_DELIVERY_UNAVAILABLE':
        return `Verification email delivery is temporarily unavailable. Please try again shortly or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
      case 'INVALID_GOOGLE_CHALLENGE':
        return 'Your Google sign-in attempt expired. Please click Continue with Google to try again.'
      case 'INVALID_GOOGLE_TOKEN':
        return 'We could not verify your Google sign-in. Please try again or continue with an email code.'
      case 'GOOGLE_AUTH_UNAVAILABLE':
        return 'Google sign-in is temporarily unavailable. Please continue with your email address.'
      case 'SESSION_REVOKED':
        return 'Your session has expired. Please sign in again to continue.'
      case 'AUTH_REQUIRED':
      case 'UNAUTHORIZED':
        return 'Please sign in to continue.'
      case 'PASSWORD_ALREADY_SET':
        return 'A password is already configured on your account. Use the change password form instead.'
      case 'PASSWORD_EMAIL_VERIFICATION_REQUIRED':
        return 'Your current password was created before email verification. Please use "Forgot password?" or sign in with an email verification code to establish a verified password.'
      case 'GOOGLE_EMAIL_VERIFICATION_REQUIRED':
        return 'Please verify your email address with a 6-digit code to finish linking your Google account.'
      case 'LOGOUT_REMOTE_FAILED':
        return 'Signed out on this browser. We couldn’t confirm whether your other devices were signed out.'
      case 'UPSTREAM_TIMEOUT':
        return 'The request timed out. Please try again in a moment.'
      case 'INVALID_UPSTREAM_RESPONSE':
        return 'We received an incomplete response from the authentication service. Please try again.'
      case 'SERVICE_BUSY':
        return 'Authentication services are briefly busy. Please try again in a moment.'
      case 'PAYLOAD_TOO_LARGE':
        return 'The submitted request was too large.'
      case 'ADDRESS_NOT_FOUND':
        return 'That saved address could not be found. Please refresh your address book.'
      case 'IDENTITY_CONFLICT':
        return `We could not automatically link this sign-in method. Please contact ${SITE_CONTACT_CONFIG.email.displayValue} for assistance.`
      case 'IDENTITY_UNAVAILABLE':
      case 'ACCOUNT_UNAVAILABLE':
      case 'BFF_CONFIG_UNAVAILABLE':
        return 'Account services are temporarily unavailable. Please try again in a moment.'
      case 'MFA_REQUIRED':
        return `Additional security verification is required for this account. Please contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
      case 'FORBIDDEN_ORIGIN':
        return 'We could not verify this request. Please reload the page and try again.'
      case 'INVALID_INPUT':
        return (
          error.message ||
          'Please check the entered details and try again.'
        )
      case 'ORDER_VERSION_CONFLICT':
        return 'This order was updated while you were viewing it. We have refreshed the latest details—please review and try again.'
      case 'ORDER_ACTION_CONFLICT':
        return 'This action is no longer available because your order status changed. We have refreshed the latest details.'
      case 'ORDER_ACTION_PENDING':
        return 'A previous update is still processing. Please wait a moment and refresh.'
      case 'ORDER_SIGN_IN_REQUIRED':
        return 'Please sign in to continue.'
      case 'ORDER_ACCESS_DENIED':
        return 'This action is not available for your account.'
      case 'ORDER_NOT_FOUND':
        return 'We could not find this order on your account.'
      case 'ORDER_SOURCE_UNAVAILABLE':
        return 'Order details are temporarily unavailable. Please try again in a moment.'
      case 'INVALID_ORDER_QUERY':
        return 'Please check your search or filter selection and try again.'
      case 'INVALID_ORDER_ACTION':
        return 'Please check your submission details and try again.'
      case 'INVALID_GUEST_TOKEN':
        return 'Your saved session expired. Please tap the heart again to save.'
      case 'PRODUCT_NOT_FOUND':
        return 'This piece is currently unavailable.'
      case 'GUEST_FAVORITE_LIMIT':
        return 'You have reached the 200-item guest saved limit. Sign in to save more or remove an item first.'
      case 'FAVORITES_UNAVAILABLE':
        return 'Unable to update saved items right now. Please try again shortly.'
      case 'SALES_CHANNEL_REQUIRED':
        return 'This piece is currently unavailable in your region.'
      default:
        return describeStoreError(error)
    }
  }

  return describeStoreError(error)
}

interface BffFetchOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  body?: Record<string, unknown>
  headers?: Record<string, string>
  fetchImpl?: typeof fetch
  signal?: AbortSignal
}

async function bffRequest<T>(
  path: string,
  options: BffFetchOptions = {}
): Promise<T> {
  const {
    method = 'GET',
    body,
    headers: extraHeaders,
    fetchImpl = fetch,
    signal,
  } = options
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(method === 'POST' || method === 'PATCH'
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...(extraHeaders ?? {}),
  }

  const response = await fetchImpl(path, {
    method,
    headers,
    credentials: 'same-origin',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
    ...(method === 'POST' || method === 'PATCH'
      ? { body: JSON.stringify(body ?? {}) }
      : {}),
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
        : `Request failed with status ${response.status}`
    const bodyRetryAfter =
      typeof parsed.retry_after_seconds === 'number' &&
      Number.isFinite(parsed.retry_after_seconds) &&
      parsed.retry_after_seconds > 0
        ? Math.ceil(parsed.retry_after_seconds)
        : undefined
    const retryAfterSeconds =
      response.status === 429 || response.status === 503
        ? (bodyRetryAfter ?? parseRetryAfterSeconds(response.headers?.get?.('Retry-After')))
        : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      undefined,
      retryAfterSeconds
    )
  }

  return parsed as T
}

function getClientDeviceLabel(): string | undefined {
  if (typeof navigator === 'undefined') return undefined
  const ua = navigator.userAgent || ''
  const isMobile = /iPhone|iPad|Android|Mobile/i.test(ua)
  const browser = /Edg\//i.test(ua)
    ? 'Edge'
    : /Chrome\//i.test(ua) && !/Chromium/i.test(ua)
      ? 'Chrome'
      : /Safari\//i.test(ua) && !/Chrome\//i.test(ua)
        ? 'Safari'
        : /Firefox\//i.test(ua)
          ? 'Firefox'
          : 'Web Browser'
  return `${browser} (${isMobile ? 'Mobile' : 'Desktop'})`.slice(0, 120)
}

// --- Monotonic Client Auth Epoch Guard (prevents stale PATCH from re-binding old customer) ---

let accountAuthEpoch = 0
let accountSessionActive: boolean | null = null
let accountSessionCustomerId: string | null = null
let unsubscribeAccountAuthEpoch: (() => void) | null = null
let emittingLocalAccountSessionChange = false

function bumpAccountAuthEpoch(
  nextActive: boolean | null,
  nextCustomerId: string | null
): number {
  accountAuthEpoch += 1
  accountSessionActive = nextActive
  accountSessionCustomerId = nextCustomerId
  return accountAuthEpoch
}

function ensureAccountAuthEpochSubscription(): void {
  if (
    unsubscribeAccountAuthEpoch ||
    typeof window === 'undefined' ||
    typeof window.addEventListener !== 'function'
  ) {
    return
  }
  unsubscribeAccountAuthEpoch = subscribeSessionChanges(() => {
    if (emittingLocalAccountSessionChange) return
    bumpAccountAuthEpoch(null, null)
  })
}

export function getAccountAuthEpoch(): number {
  return accountAuthEpoch
}

export function getAccountAuthEpochForTests(): number {
  return accountAuthEpoch
}

export function resetAccountAuthEpochForTests(): void {
  unsubscribeAccountAuthEpoch?.()
  unsubscribeAccountAuthEpoch = null
  accountAuthEpoch = 0
  accountSessionActive = null
  accountSessionCustomerId = null
  emittingLocalAccountSessionChange = false
}

// --- BFF Auth Endpoints ---

export async function fetchAccountSession(
  fetchImpl?: typeof fetch,
  options?: { signal?: AbortSignal }
): Promise<AccountSessionResponse> {
  ensureAccountAuthEpochSubscription()
  const reqEpoch = accountAuthEpoch
  const res = await bffRequest<AccountSessionResponse>('/account/api/auth/session', {
    method: 'GET',
    fetchImpl,
    signal: options?.signal,
  })
  if (reqEpoch === accountAuthEpoch) {
    const resolvedId =
      res.authenticated && typeof res.customer?.id === 'string' && res.customer.id.trim()
        ? res.customer.id.trim()
        : null
    if (res.authenticated && resolvedId) {
      setLiveChatAuthHint(true)
      setLiveChatEligibilityHint(isCustomerLiveChatEligible(res.customer))
      if (accountSessionCustomerId && accountSessionCustomerId !== resolvedId) {
        bumpAccountAuthEpoch(true, resolvedId)
      } else {
        accountSessionActive = true
        accountSessionCustomerId = resolvedId
      }
      if (typeof window !== 'undefined') {
        void mergeGuestFavoritesAfterAuth({
          customerId: resolvedId,
          ...(fetchImpl ? { fetchImpl } : {}),
        })
      }
    } else if (!res.authenticated) {
      setLiveChatAuthHint(false)
      setLiveChatEligibilityHint(null)
      if (accountSessionActive === true || accountSessionCustomerId !== null) {
        bumpAccountAuthEpoch(false, null)
      } else {
        accountSessionActive = false
      }
    }
  }
  return res
}

export async function requestAccountOtp(
  payload: { email: string; purpose?: 'login' | 'password_reset' },
  fetchImpl?: typeof fetch
): Promise<AccountOtpReceipt> {
  const body: Record<string, unknown> = {
    email: normalizeAccountEmail(payload.email),
    ...(payload.purpose ? { purpose: payload.purpose } : {}),
  }
  return bffRequest<AccountOtpReceipt>('/account/api/auth/otp/request', {
    method: 'POST',
    body,
    fetchImpl,
  })
}

function onAccountAuthSuccess(
  result: AccountAuthSuccessResponse,
  fetchImpl?: typeof fetch
): void {
  ensureAccountAuthEpochSubscription()
  clearLegacyCustomerSessionStorage()
  clearConfirmedWishlistState()

  const customerId =
    typeof result?.customer?.id === 'string' && result.customer.id.trim()
      ? result.customer.id.trim()
      : null
  setLiveChatAuthHint(Boolean(customerId))
  setLiveChatEligibilityHint(
    customerId ? isCustomerLiveChatEligible(result.customer) : null
  )
  bumpAccountAuthEpoch(true, customerId)

  emittingLocalAccountSessionChange = true
  try {
    notifySessionChanged()
  } finally {
    emittingLocalAccountSessionChange = false
  }

  if (!customerId) return

  // P1-2: Deduplicate same-customer repeat logins, isolate prior customer's consumed
  // device snapshot on account switch, and never emit `complete_registration` from Web.
  void bindCustomerAttributionOnAuth(customerId, {
    ...(fetchImpl ? { fetchImpl } : {}),
  })

  // Item 583: Silently merge any guest favorite cookie into the newly authenticated member
  // wishlist without ever blocking login.
  if (typeof window !== 'undefined') {
    void mergeGuestFavoritesAfterAuth({
      customerId,
      ...(fetchImpl ? { fetchImpl } : {}),
    })
  }
}

/**
 * Resolves the optional `anonymous_id` for OTP/Google auth passthrough (P1-A5):
 * - Always re-checks the current non-isolated bindable session snapshot (including
 *   the cross-tab `_d4u_attr_iso` logout isolation cookie).
 * - Never allows an explicit stale `anonymous_id` argument to bypass post-logout
 *   isolation or send a different user's identifier.
 */
function resolveOptionalAuthAnonymousId(explicit?: string): string | undefined {
  const bindable = getBindableAnonymousIdForAuth()
  if (!bindable) {
    return undefined
  }
  if (explicit !== undefined) {
    const parsed = parseAnonymousId(explicit)
    return parsed && parsed === bindable ? bindable : undefined
  }
  return bindable
}

export async function verifyAccountOtp(
  payload: {
    email: string
    code: string
    first_name?: string
    last_name?: string
    device_label?: string
    anonymous_id?: string
  },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const anonymousId = resolveOptionalAuthAnonymousId(payload.anonymous_id)
  const body: Record<string, unknown> = {
    email: normalizeAccountEmail(payload.email),
    code: normalizeOtpCode(payload.code),
    ...(payload.first_name?.trim() ? { first_name: payload.first_name.trim() } : {}),
    ...(payload.last_name?.trim() ? { last_name: payload.last_name.trim() } : {}),
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/otp/verify',
    { method: 'POST', body, fetchImpl }
  )
  onAccountAuthSuccess(result, fetchImpl)
  return result
}

export async function loginWithAccountPassword(
  payload: { email: string; password: string; device_label?: string },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const body: Record<string, unknown> = {
    email: normalizeAccountEmail(payload.email),
    password: payload.password,
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/password/login',
    { method: 'POST', body, fetchImpl }
  )
  onAccountAuthSuccess(result, fetchImpl)
  return result
}

export async function resetAccountPassword(
  payload: {
    email: string
    code: string
    new_password: string
    device_label?: string
  },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const body: Record<string, unknown> = {
    email: normalizeAccountEmail(payload.email),
    code: normalizeOtpCode(payload.code),
    new_password: payload.new_password,
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/password/reset',
    { method: 'POST', body, fetchImpl }
  )
  onAccountAuthSuccess(result, fetchImpl)
  return result
}

export async function requestGoogleAuthChallenge(
  fetchImpl?: typeof fetch
): Promise<GoogleAuthChallenge> {
  return bffRequest<GoogleAuthChallenge>('/account/api/auth/google/challenge', {
    method: 'POST',
    body: {},
    fetchImpl,
  })
}

export async function loginWithGoogleIdToken(
  payload: {
    id_token: string
    challenge_token?: string
    code?: string
    device_label?: string
    anonymous_id?: string
  },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const cleanCode = payload.code ? normalizeOtpCode(payload.code) : ''
  const cleanChallengeToken = payload.challenge_token?.trim() || ''
  const anonymousId = resolveOptionalAuthAnonymousId(payload.anonymous_id)
  const body: Record<string, unknown> = {
    id_token: payload.id_token,
    ...(cleanChallengeToken ? { challenge_token: cleanChallengeToken } : {}),
    ...(cleanCode ? { code: cleanCode } : {}),
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/google',
    { method: 'POST', body, fetchImpl }
  )
  onAccountAuthSuccess(result, fetchImpl)
  return result
}

export async function logoutAccount(
  options: { all_devices?: boolean } = {},
  fetchImpl: typeof fetch = fetch
): Promise<AccountLogoutResponse> {
  const body: Record<string, unknown> =
    options.all_devices !== undefined
      ? { all_devices: options.all_devices }
      : {}

  const response = await fetchImpl('/account/api/auth/logout', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body),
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

  const localCleared = parsed.local_cleared === true
  const remoteRevoked = parsed.remote_revoked === true
  const alreadySignedOut = parsed.already_signed_out === true
  const ok = response.ok && parsed.ok === true
  const revokedCount =
    typeof parsed.revoked_count === 'number' ? parsed.revoked_count : 0

  if (localCleared || ok) {
    ensureAccountAuthEpochSubscription()
    setLiveChatAuthHint(false)
    setLiveChatEligibilityHint(null)
    bumpAccountAuthEpoch(false, null)
    clearLegacyCustomerSessionStorage()
    clearConfirmedWishlistState()
    markCustomerAttributionLoggedOut()
    emittingLocalAccountSessionChange = true
    try {
      notifySessionChanged()
    } finally {
      emittingLocalAccountSessionChange = false
    }
  }

  return {
    ok,
    status: response.status,
    ...(alreadySignedOut ? { already_signed_out: true } : {}),
    local_cleared: localCleared,
    remote_revoked: remoteRevoked,
    revoked_count: revokedCount,
    ...(typeof parsed.code === 'string' && parsed.code.trim()
      ? { code: parsed.code.trim() }
      : {}),
    ...(typeof parsed.message === 'string' && parsed.message.trim()
      ? { message: parsed.message.trim() }
      : {}),
  }
}

// --- BFF Profile, Password, Addresses, Standard Orders ---

export async function fetchAccountProfile(
  fetchImpl?: typeof fetch
): Promise<AccountCustomerProfile> {
  const profile = await bffRequest<AccountCustomerProfile>('/account/api/profile', {
    method: 'GET',
    fetchImpl,
  })
  if (typeof profile?.live_chat_eligible === 'boolean') {
    setLiveChatEligibilityHint(profile.live_chat_eligible)
  }
  return profile
}

export async function updateAccountProfile(
  payload: { first_name?: string; last_name?: string; phone?: string },
  fetchImpl?: typeof fetch
): Promise<AccountCustomerProfile> {
  ensureAccountAuthEpochSubscription()
  const startEpoch = accountAuthEpoch
  const startCustomerId = accountSessionCustomerId
  const body: Record<string, unknown> = {}
  if (payload.first_name?.trim()) body.first_name = payload.first_name.trim()
  if (payload.last_name?.trim()) body.last_name = payload.last_name.trim()
  if (payload.phone?.trim()) body.phone = payload.phone.trim()
  const updated = await bffRequest<AccountCustomerProfile>('/account/api/profile', {
    method: 'PATCH',
    body,
    fetchImpl,
  })
  const updatedId =
    typeof updated?.id === 'string' && updated.id.trim() ? updated.id.trim() : null
  return updated
}

export async function requestSetPasswordOtp(
  fetchImpl?: typeof fetch
): Promise<AccountOtpReceipt> {
  return bffRequest<AccountOtpReceipt>('/account/api/password/otp', {
    method: 'POST',
    body: {},
    fetchImpl,
  })
}

export async function updateAccountPassword(
  payload:
    | { current_password: string; new_password: string }
    | { code: string; new_password: string },
  fetchImpl?: typeof fetch
): Promise<AccountPasswordUpdateResponse> {
  const body: Record<string, unknown> = {
    new_password: payload.new_password,
    ...('current_password' in payload
      ? { current_password: payload.current_password }
      : { code: normalizeOtpCode(payload.code) }),
  }
  return bffRequest<AccountPasswordUpdateResponse>('/account/api/password', {
    method: 'POST',
    body,
    fetchImpl,
  })
}

export async function fetchAccountAddresses(
  fetchImpl?: typeof fetch
): Promise<{ addresses: AccountAddress[] }> {
  return bffRequest<{ addresses: AccountAddress[] }>('/account/api/addresses', {
    method: 'GET',
    fetchImpl,
  })
}

const CLEARABLE_ADDRESS_KEYS: readonly ClearableAddressField[] = [
  'address_name',
  'first_name',
  'last_name',
  'company',
  'address_2',
  'province',
  'postal_code',
  'phone',
]

function cleanAddressCreatePayload(
  input: AccountAddressInput
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const textKeys: (keyof AccountAddressInput)[] = [
    'address_1',
    'address_2',
    'city',
    'province',
    'postal_code',
    'country_code',
    'first_name',
    'last_name',
    'phone',
    'company',
    'address_name',
  ]
  for (const key of textKeys) {
    const val = input[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed) {
        out[key] = key === 'country_code' ? trimmed.toUpperCase() : trimmed
      }
    }
  }
  if (typeof input.is_default_shipping === 'boolean') {
    out.is_default_shipping = input.is_default_shipping
  }
  if (typeof input.is_default_billing === 'boolean') {
    out.is_default_billing = input.is_default_billing
  }
  return out
}

export function cleanAddressUpdatePayload(
  input: AccountAddressUpdateInput
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const requiredTextKeys = ['address_1', 'city', 'country_code'] as const
  for (const key of requiredTextKeys) {
    const val = input[key]
    if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed) {
        out[key] = key === 'country_code' ? trimmed.toUpperCase() : trimmed
      }
    }
  }
  for (const key of CLEARABLE_ADDRESS_KEYS) {
    const val = input[key]
    if (val === null) {
      out[key] = null
    } else if (typeof val === 'string') {
      const trimmed = val.trim()
      if (trimmed) {
        out[key] = trimmed
      }
    }
  }
  if (typeof input.is_default_shipping === 'boolean') {
    out.is_default_shipping = input.is_default_shipping
  }
  if (typeof input.is_default_billing === 'boolean') {
    out.is_default_billing = input.is_default_billing
  }
  return out
}

/**
 * Builds a PATCH payload for editing an existing address:
 * - Non-empty optional strings are sent trimmed.
 * - Previously populated optional fields that the user cleared to blank are sent as explicit `null`.
 * - Previously empty optional fields left blank are omitted.
 */
export function buildAddressEditPayload(
  original: AccountAddress,
  form: {
    address_1: string
    city: string
    country_code: string
    address_2: string
    province: string
    postal_code: string
    first_name: string
    last_name: string
    phone: string
    company: string
    address_name: string
    is_default_shipping: boolean
    is_default_billing: boolean
  }
): AccountAddressUpdateInput {
  const payload: AccountAddressUpdateInput = {
    address_1: form.address_1.trim(),
    city: form.city.trim(),
    country_code: form.country_code.trim().toUpperCase(),
    is_default_shipping: form.is_default_shipping,
    is_default_billing: form.is_default_billing,
  }

  for (const key of CLEARABLE_ADDRESS_KEYS) {
    const nextVal = form[key].trim()
    const prevVal = (original[key] ?? '').trim()
    if (nextVal) {
      payload[key] = nextVal
    } else if (prevVal) {
      payload[key] = null
    }
  }

  return payload
}

export async function createAccountAddress(
  payload: AccountAddressInput,
  fetchImpl?: typeof fetch
): Promise<{ address: AccountAddress }> {
  return bffRequest<{ address: AccountAddress }>('/account/api/addresses', {
    method: 'POST',
    body: cleanAddressCreatePayload(payload),
    fetchImpl,
  })
}

export async function updateAccountAddress(
  addressId: string,
  payload: AccountAddressUpdateInput,
  fetchImpl?: typeof fetch
): Promise<{ address: AccountAddress }> {
  return bffRequest<{ address: AccountAddress }>(
    `/account/api/addresses/${encodeURIComponent(addressId)}`,
    {
      method: 'PATCH',
      body: cleanAddressUpdatePayload(payload),
      fetchImpl,
    }
  )
}

export async function deleteAccountAddress(
  addressId: string,
  fetchImpl?: typeof fetch
): Promise<{ ok: true }> {
  return bffRequest<{ ok: true }>(
    `/account/api/addresses/${encodeURIComponent(addressId)}`,
    {
      method: 'DELETE',
      fetchImpl,
    }
  )
}

export async function fetchStandardOrders(
  params?: { limit?: number; offset?: number },
  fetchImpl?: typeof fetch
): Promise<AccountStandardOrderListResponse> {
  const qs = new URLSearchParams()
  if (params?.limit !== undefined) qs.set('limit', String(params.limit))
  if (params?.offset !== undefined) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return bffRequest<AccountStandardOrderListResponse>(
    `/account/api/orders${suffix}`,
    { method: 'GET', fetchImpl }
  )
}

// --- BFF Custom Orders & Single-Order Payment Proxies ---

function validStudioOrder(order: StudioOrder) {
  return typeof order?.order_no === 'string' && studioOrderNumber.test(order.order_no) &&
    (order.detail_key == null || (typeof order.detail_key === 'string' && studioDetailKey.test(order.detail_key)))
}

export async function fetchStudioOrder(
  orderNo: string,
  signal?: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<StudioOrderDetail> {
  const qs = new URLSearchParams({ order_no: orderNo }).toString()
  const result = await bffRequest<{ order: StudioOrderDetail }>(
    `/account/api/studio-orders/detail?${qs}`,
    { signal, fetchImpl }
  )
  if (!validStudioOrder(result.order) ||
      (result.order.detail_key !== orderNo && result.order.order_no !== orderNo)) {
    throw new Error('Invalid studio order response')
  }
  return result.order
}

export type ChatChannel = PreviewHistoryPage['channel']
export type ChatThread = Omit<ChatHistoryPage['threads'][number], 'channel' | 'last_at'> & {
  channel: ChatChannel
  last_at?: string
}
export type ChatEntry = {
  channel?: Exclude<ChatChannel, 'all'>
  side: 'customer' | 'support'
  media?: { key: string; type: 'image' | 'video' }[]
  at: string
  text: string | null
  attachment: 'image' | 'video' | 'audio' | 'file' | 'share' | null
}
export type ChatHistory = {
  threads: ChatThread[]
  selected: string | null
  messages: ChatEntry[]
  earlier: string | null
  empty_reason?: PreviewHistoryPage['empty_reason']
  partial?: boolean
}

export function fetchChatHistory(
  thread: string | null,
  earlier: string | null,
  signal: AbortSignal,
  onRetry?: (retry: number) => void,
  fetchImpl?: typeof fetch
) {
  const params = new URLSearchParams()
  if (thread) params.set(fetchImpl && previewChannel.safeParse(thread).success ? 'channel' : 'thread', thread)
  if (earlier) params.set('earlier', earlier)
  const path = '/account/api/chat-history' + (params.size ? '?' + params : '')
  return readChatWithRetry(signal, async (attemptSignal, headers) => {
    const page = await bffRequest<ChatHistory>(path, {
      signal: attemptSignal,
      headers,
      fetchImpl,
    })
    if (fetchImpl && 'channel' in page) {
      const parsed = previewHistoryPage.safeParse(page)
      if (!parsed.success || parsed.data.channel !== (thread ?? 'all')) {
        throw new StoreApiError(502, 'INVALID_CHAT_RESPONSE', 'Invalid chat response')
      }
      // Use the same scroll anchor, transcript window and retry logic as the archived thread view.
      const timeline: ChatHistory = {
        ...parsed.data,
        selected: parsed.data.channel,
        threads: previewChannel.options.map(channel => ({ channel, key: channel, instagram_handle: null })),
      }
      return timeline
    }
    if (!Array.isArray(page.threads) || !Array.isArray(page.messages) ||
        page.threads.some(row => !row?.key || !Number.isFinite(Date.parse(row.last_at ?? ''))) ||
        page.messages.some(row => !Number.isFinite(Date.parse(row?.at)) ||
          (row.media != null && !Array.isArray(row.media))) ||
        (page.selected === null ? page.threads.length > 0 || page.messages.length > 0
          : !page.threads.some(row => row.key === page.selected) || (thread && page.selected !== thread))) {
      throw new StoreApiError(502, 'INVALID_CHAT_RESPONSE', 'Invalid chat response')
    }
    return page
  }, onRetry)
}

export type AccountPaymentRequest = {
  card_no: string
  status: 'open' | 'processing' | 'paid' | 'cancelled' | 'expired'
  currency_code: string
  created_at: string
  amount_cents: number | null
  references: string[]
  payment_path?: string
}

export function fetchPaymentRequests(offset: number, signal: AbortSignal) {
  return bffRequest<{ requests: AccountPaymentRequest[]; count: number; limit: number; offset: number }>(
    `/account/api/payment-requests?limit=10&offset=${offset}`, { signal }
  )
}

const DECIMAL_STRING_RE = /^-?\d{1,19}$/
const SAFE_STORE_PAYMENT_PATH_RE = /^\/pay\/[A-Za-z0-9_.-]{1,256}$/

/**
 * Strict P0 fallback predicate: ONLY returns true when the backend explicitly signals
 * `404 ORDER_MASTER_DISABLED` (feature flag off). NEVER returns true for 401, 403,
 * session expiry, 404 ORDER_NOT_FOUND, or server/network errors.
 */
export function isOrderMasterDisabledError(error: unknown): boolean {
  return (
    error instanceof StoreApiError &&
    error.status === 404 &&
    error.code === 'ORDER_MASTER_DISABLED'
  )
}

export function isSafeStorePaymentPath(
  value: unknown
): value is `/pay/${string}` {
  return (
    typeof value === 'string' &&
    !value.includes('..') &&
    SAFE_STORE_PAYMENT_PATH_RE.test(value)
  )
}

function isDecimalString(value: unknown): value is string {
  return typeof value === 'string' && DECIMAL_STRING_RE.test(value)
}

function isNullableDecimalString(value: unknown): value is string | null {
  return value === null || isDecimalString(value)
}

function isValidUnifiedOrderSummary(raw: unknown): raw is StoreUnifiedOrderSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false
  const o = raw as Record<string, unknown>
  if (
    typeof o.id !== 'string' ||
    !storeUnifiedOrderId.test(o.id) ||
    typeof o.order_no !== 'string' ||
    !o.order_no.trim() ||
    typeof o.title !== 'string' ||
    typeof o.status !== 'string' ||
    typeof o.created_at !== 'string' ||
    typeof o.currency_code !== 'string' ||
    !/^[a-z]{3}$/i.test(o.currency_code) ||
    typeof o.minor_digits !== 'number' ||
    !Number.isSafeInteger(o.minor_digits) ||
    o.minor_digits < 0 ||
    o.minor_digits > 6 ||
    !isNullableDecimalString(o.product_total_cents) ||
    !isDecimalString(o.shipping_fee_cents) ||
    !isDecimalString(o.adjustment_cents) ||
    !isNullableDecimalString(o.grand_total_cents) ||
    !isDecimalString(o.total_paid_cents) ||
    !isNullableDecimalString(o.balance_cents)
  ) {
    return false
  }
  if (o.fulfillment_mode === 'standard') return true
  if (o.fulfillment_mode === 'bespoke') {
    return (
      o.milestones !== null &&
      typeof o.milestones === 'object' &&
      !Array.isArray(o.milestones)
    )
  }
  return false
}

function isValidUnifiedOrderDetail(raw: unknown): raw is StoreUnifiedOrderDetail {
  if (!isValidUnifiedOrderSummary(raw)) return false
  const o = raw as unknown as Record<string, unknown>
  if (
    !Array.isArray(o.items) ||
    !Array.isArray(o.payments) ||
    !Array.isArray(o.pending_payments)
  ) {
    return false
  }
  for (const p of o.payments) {
    if (!p || typeof p !== 'object' || Array.isArray(p)) return false
    const entry = p as Record<string, unknown>
    if (
      (entry.kind !== 'paid' && entry.kind !== 'refunded') ||
      !isDecimalString(entry.amount_cents) ||
      typeof entry.occurred_at !== 'string'
    ) {
      return false
    }
  }
  for (const pending of o.pending_payments) {
    if (!pending || typeof pending !== 'object' || Array.isArray(pending)) return false
    const entry = pending as Record<string, unknown>
    if (
      !isDecimalString(entry.amount_cents) ||
      !isDecimalString(entry.bill_total_cents) ||
      !isSafeStorePaymentPath(entry.payment_path)
    ) {
      return false
    }
  }
  const media = o.stage_media
  if (!media || typeof media !== 'object' || Array.isArray(media)) return false
  const record = media as Record<string, unknown>
  return storeMediaStages.every(stage => Array.isArray(record[stage]))
}

export async function fetchUnifiedOrdersPage(
  params: StoreUnifiedOrderQuery = {},
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<StoreUnifiedOrderListResponse> {
  const qs = new URLSearchParams()
  if (params.limit !== undefined) qs.set('limit', String(params.limit))
  if (params.offset !== undefined) qs.set('offset', String(params.offset))
  if (params.fulfillment_mode) qs.set('fulfillment_mode', params.fulfillment_mode)
  if (params.q && params.q.trim()) qs.set('q', params.q.trim())
  const suffix = qs.toString() ? `?${qs.toString()}` : ''

  const result = await bffRequest<StoreUnifiedOrderListResponse>(
    `/account/api/unified-orders${suffix}`,
    {
      method: 'GET',
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
    }
  )

  if (
    !Array.isArray(result.orders) ||
    !result.orders.every(isValidUnifiedOrderSummary) ||
    typeof result.count !== 'number' ||
    !Number.isSafeInteger(result.count) ||
    result.count < 0
  ) {
    throw new StoreApiError(
      502,
      'INVALID_UPSTREAM_RESPONSE',
      'Invalid unified orders response.'
    )
  }

  return {
    orders: result.orders,
    count: result.count,
    limit:
      typeof result.limit === 'number' && Number.isSafeInteger(result.limit)
        ? result.limit
        : (params.limit ?? 20),
    offset:
      typeof result.offset === 'number' && Number.isSafeInteger(result.offset)
        ? result.offset
        : (params.offset ?? 0),
  }
}

export async function fetchUnifiedOrderDetail(
  id: string,
  options?: { signal?: AbortSignal; fetchImpl?: typeof fetch }
): Promise<StoreUnifiedOrderDetail> {
  const cleanId = id.trim()
  if (!storeUnifiedOrderId.test(cleanId)) {
    throw new StoreApiError(400, 'INVALID_ORDER_QUERY', 'Invalid order ID.')
  }
  const result = await bffRequest<StoreUnifiedOrderDetailResponse>(
    `/account/api/unified-orders/${encodeURIComponent(cleanId)}`,
    {
      method: 'GET',
      signal: options?.signal,
      fetchImpl: options?.fetchImpl,
    }
  )
  // Before five-stage parity, some responses contained versioned groups only.
  const order = result.order && result.order.stage_media === undefined
    ? { ...result.order, stage_media: { sketch: [], cad: [], production: [], finished: [] } }
    : result.order
  if (!isValidUnifiedOrderDetail(order)) {
    throw new StoreApiError(
      502,
      'INVALID_UPSTREAM_RESPONSE',
      'Invalid unified order detail response.'
    )
  }
  return order
}

export async function fetchStudioOrdersPage(
  signal?: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<PreviewStudioOrdersResponse> {
  const result = await bffRequest<{
    orders: StudioOrder[]
    native_orders?: PreviewStudioOrdersResponse['native_orders']
    count?: number
    empty_reason?: 'missing_customer_email'
  }>('/account/api/studio-orders', { signal, fetchImpl })
  if (!Array.isArray(result.orders) || !result.orders.every(validStudioOrder) ||
      (result.native_orders !== undefined && (!Array.isArray(result.native_orders) ||
        !result.native_orders.every(order => order && (order.order_kind === 'custom' || order.order_kind === 'standard') &&
          typeof order.order_id === 'string' && typeof order.order_no === 'string' && typeof order.title === 'string' &&
          typeof order.order_status === 'string' && typeof order.fulfillment_status === 'string' &&
          typeof order.currency_code === 'string' && /^[a-z]{3}$/i.test(order.currency_code) &&
          Number.isSafeInteger(order.minor_digits) && order.minor_digits >= 0 && order.minor_digits <= 6 &&
          Number.isSafeInteger(order.net_minor) && order.net_minor > 0)))) {
    throw new Error('Invalid studio orders response')
  }
  return {
    orders: result.orders,
    ...(result.native_orders && { native_orders: result.native_orders }),
    count: typeof result.count === 'number' ? result.count : result.orders.length,
    ...(result.empty_reason === 'missing_customer_email'
      ? { empty_reason: 'missing_customer_email' as const }
      : {}),
  }
}

export async function fetchStudioOrders(
  signal?: AbortSignal,
  fetchImpl?: typeof fetch
): Promise<StudioOrder[]> {
  const page = await fetchStudioOrdersPage(signal, fetchImpl)
  return page.orders
}

export async function fetchBffCustomOrders(
  params?: { limit?: number; offset?: number },
  fetchImpl?: typeof fetch
): Promise<CustomerOrderListResponse> {
  const qs = new URLSearchParams()
  if (params?.limit !== undefined) qs.set('limit', String(params.limit))
  if (params?.offset !== undefined) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return bffRequest<CustomerOrderListResponse>(
    `/account/api/custom-orders${suffix}`,
    { method: 'GET', fetchImpl }
  )
}

export async function fetchBffCustomOrderDetail(
  orderId: string,
  fetchImpl?: typeof fetch
): Promise<CustomerOrderDetailResponse> {
  return bffRequest<CustomerOrderDetailResponse>(
    `/account/api/custom-orders/${encodeURIComponent(orderId)}`,
    { method: 'GET', fetchImpl }
  )
}

export async function reviewBffOrderArtifact(
  orderId: string,
  artifactId: string,
  payload: ReviewStoreArtifactPayload,
  fetchImpl?: typeof fetch
): Promise<ReviewStoreArtifactResponse> {
  const trimmedNote =
    typeof payload.review_note === 'string' ? payload.review_note.trim() : ''
  const body: Record<string, unknown> = {
    decision: payload.decision,
    ...(trimmedNote ? { review_note: trimmedNote } : {}),
  }
  return bffRequest<ReviewStoreArtifactResponse>(
    `/account/api/custom-orders/${encodeURIComponent(orderId)}/artifacts/${encodeURIComponent(artifactId)}/review`,
    { method: 'POST', body, fetchImpl }
  )
}

export async function createBffOrderPaymentIntent(
  orderId: string,
  payload: CreateBffOrderPaymentIntentPayload,
  fetchImpl?: typeof fetch
): Promise<PaymentIntentResponse> {
  const body: Record<string, unknown> = {
    payment_provider: payload.payment_provider,
    payment_mode: payload.payment_mode,
    currency_code: payload.currency_code,
    amount_cents: payload.amount_cents,
    expected_version: payload.expected_version,
    idempotency_key: payload.idempotency_key,
    return_path: payload.return_path,
  }
  if (payload.billing_address && isOceanProvider(payload.payment_provider)) {
    body.billing_address = sanitizeBillingAddress(payload.billing_address, {
      includeEmail: false,
    })
  }
  return bffRequest<PaymentIntentResponse>(
    `/account/api/custom-orders/${encodeURIComponent(orderId)}/payment-intents`,
    {
      method: 'POST',
      body,
      headers: {
        'Idempotency-Key': payload.idempotency_key,
      },
      fetchImpl,
    }
  )
}

/**
 * Captures a single-order payment intent through the authenticated BFF (`HttpOnly` Cookie).
 * Deduplicates concurrent StrictMode calls per intentId.
 */
export async function captureBffOrderPaymentIntent(
  orderId: string | null | undefined,
  intentId: string,
  fetchImpl?: typeof fetch
): Promise<CaptureIntentResponse> {
  const cleanIntentId = intentId.trim()
  const cleanOrderId = orderId?.trim() || ''
  const dedupeKey = `${cleanOrderId}:${cleanIntentId}`
  const existing = inFlightBffOrderCaptures.get(dedupeKey)
  if (existing) {
    return existing
  }

  const path = cleanOrderId
    ? `/account/api/custom-orders/${encodeURIComponent(cleanOrderId)}/payment-intents/${encodeURIComponent(cleanIntentId)}/capture`
    : `/account/api/custom-orders/payment-intents/${encodeURIComponent(cleanIntentId)}/capture`

  const requestPromise = bffRequest<CaptureIntentResponse>(path, {
    method: 'POST',
    body: {},
    fetchImpl,
  }).finally(() => {
    if (inFlightBffOrderCaptures.get(dedupeKey) === requestPromise) {
      inFlightBffOrderCaptures.delete(dedupeKey)
    }
  })

  inFlightBffOrderCaptures.set(dedupeKey, requestPromise)
  return requestPromise
}

// --- BFF Wishlist & Pending Intent Bridge ---

export interface AccountWishlistResponse {
  ids: string[]
  products: CatalogProductCard[]
}

export interface WishlistShareResponse {
  token: string
  expires_at: number
}

export async function fetchAccountWishlist(
  fetchImpl?: typeof fetch
): Promise<AccountWishlistResponse> {
  return bffRequest<AccountWishlistResponse>('/account/api/wishlist', {
    method: 'GET',
    fetchImpl,
  })
}

export async function updateAccountWishlist(
  productId: string,
  action: WishlistAction = 'toggle',
  fetchImpl?: typeof fetch
): Promise<AccountWishlistMutationResponse> {
  return bffRequest<AccountWishlistMutationResponse>('/account/api/wishlist', {
    method: 'POST',
    body: {
      product_id: productId.trim(),
      action,
    },
    fetchImpl,
  })
}

export async function toggleAccountWishlist(
  productId: string,
  fetchImplOrOptions?:
    | typeof fetch
    | { action?: WishlistAction; fetchImpl?: typeof fetch }
): Promise<AccountWishlistMutationResponse> {
  const fetchImpl =
    typeof fetchImplOrOptions === 'function'
      ? fetchImplOrOptions
      : fetchImplOrOptions?.fetchImpl
  const action =
    typeof fetchImplOrOptions === 'object' && fetchImplOrOptions?.action
      ? fetchImplOrOptions.action
      : undefined
  return bffRequest<AccountWishlistMutationResponse>('/account/api/wishlist', {
    method: 'POST',
    body: {
      product_id: productId.trim(),
      ...(action ? { action } : {}),
    },
    fetchImpl,
  })
}

export async function createAccountWishlistShare(
  fetchImpl?: typeof fetch
): Promise<WishlistShareResponse> {
  return bffRequest<WishlistShareResponse>('/account/api/wishlist', {
    method: 'POST',
    body: { action: 'share' },
    fetchImpl,
  })
}

const PENDING_WISHLIST_STORAGE_KEY = 'd4u_pending_wishlist_v1'

export interface PendingWishlistIntent {
  productId: string
  returnTo: string
}

interface PendingWishlistStorageLike {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

function resolveWishlistStorage(
  storage?: PendingWishlistStorageLike | null
): PendingWishlistStorageLike | null {
  if (storage !== undefined) return storage
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

export function savePendingWishlistIntent(
  intent: PendingWishlistIntent,
  storage?: PendingWishlistStorageLike | null
): void {
  const target = resolveWishlistStorage(storage)
  if (!target) return
  try {
    target.setItem(
      PENDING_WISHLIST_STORAGE_KEY,
      JSON.stringify({
        productId: intent.productId,
        returnTo: intent.returnTo,
      })
    )
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function peekPendingWishlistIntent(
  expectedProductId: string,
  storage?: PendingWishlistStorageLike | null
): PendingWishlistIntent | null {
  const target = resolveWishlistStorage(storage)
  if (!target) return null
  try {
    const raw = target.getItem(PENDING_WISHLIST_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingWishlistIntent>
    if (
      typeof parsed?.productId === 'string' &&
      parsed.productId === expectedProductId &&
      typeof parsed?.returnTo === 'string'
    ) {
      return {
        productId: parsed.productId,
        returnTo: parsed.returnTo,
      }
    }
    return null
  } catch {
    return null
  }
}

export function clearPendingWishlistIntent(
  expectedProductId?: string,
  storage?: PendingWishlistStorageLike | null
): void {
  const target = resolveWishlistStorage(storage)
  if (!target) return
  try {
    if (expectedProductId) {
      const existing = peekPendingWishlistIntent(expectedProductId, target)
      if (!existing) return
    }
    target.removeItem(PENDING_WISHLIST_STORAGE_KEY)
  } catch {
    // Ignore storage errors
  }
}

export function consumePendingWishlistIntent(
  expectedProductId: string,
  storage?: PendingWishlistStorageLike | null
): PendingWishlistIntent | null {
  const existing = peekPendingWishlistIntent(expectedProductId, storage)
  if (!existing) return null
  clearPendingWishlistIntent(expectedProductId, storage)
  return existing
}

export function isWishlistSaveConfirmed(
  productId: string,
  res: { saved?: boolean; ids?: string[] }
): boolean {
  return (
    res.saved === true ||
    (Array.isArray(res.ids) && res.ids.includes(productId))
  )
}

export function resolvePdpWishlistClickAction(params: {
  productId: string
  savedInWishlist: boolean
  wishlistPending?: boolean
  storage?: PendingWishlistStorageLike | null
}): { action: WishlistAction; isPendingSaveRetry: boolean } {
  const hasPendingIntent = Boolean(
    peekPendingWishlistIntent(params.productId, params.storage)
  )
  const isPendingSaveRetry =
    hasPendingIntent ||
    (Boolean(params.wishlistPending) && !params.savedInWishlist)
  if (isPendingSaveRetry) {
    return { action: 'save', isPendingSaveRetry: true }
  }
  if (params.savedInWishlist) {
    return { action: 'remove', isPendingSaveRetry: false }
  }
  return { action: 'save', isPendingSaveRetry: false }
}

export interface ConfirmedWishlistProductState {
  saved: boolean
  favoritesCount: number
}

export interface InFlightWishlistProductState {
  pendingSaved: boolean
  pendingCount: number
}

export interface WishlistProductStoreSnapshot {
  confirmed: ConfirmedWishlistProductState | null
  inFlight: InFlightWishlistProductState | null
  hydratedSaved: boolean
  hydratedCount: number | null
}

export type FavoritesSessionMode = 'unknown' | 'guest' | 'member'

export interface StorefrontFavoritesGetResponse {
  mode: 'guest' | 'member'
  product_ids: string[]
  counts?: Record<string, number>
  has_guest_session?: boolean
  has_guest_cookie?: boolean
  cleared_invalid_token?: boolean
  session_revoked?: boolean
  degraded?: boolean
}

export interface StorefrontFavoriteMutationResponse {
  mode?: 'guest' | 'member'
  saved: boolean
  favorites_count: number
  ids?: string[]
  session_established?: boolean
  has_guest_cookie?: boolean
  skipped?: boolean
}

export interface GuestFavoritesMergeBffResponse {
  merged: boolean
  merged_count: number
  product_ids: string[] | null
  counts: Array<{ product_id: string; favorites_count: number }>
}

export interface GuestFavoritesMergeClientResult {
  status: 'merged' | 'noop' | 'invalid_guest_token' | 'skipped' | 'deferred'
  mergedCount: number
  productIds: string[] | null
  counts: Array<{ product_id: string; favorites_count: number }>
  retryAfterSeconds?: number
}

interface InternalInFlightWishlistEntry extends InFlightWishlistProductState {
  epoch: number
}

const confirmedWishlistStateByProduct = new Map<string, ConfirmedWishlistProductState>()
const inFlightWishlistStateByProduct = new Map<string, InternalInFlightWishlistEntry>()
const wishlistListenersByProduct = new Map<string, Set<() => void>>()
const hydratedSavedProductIds = new Set<string>()
const hydratedFavoritesCountByProduct = new Map<string, number>()
const productFavoriteQueueTail = new Map<string, Promise<void>>()
const activeFavoriteMutations = new Set<Promise<void>>()
let wishlistSessionEpoch = 0
let cachedSessionSyncToken: string | null = null
let favoritesSessionMode: FavoritesSessionMode = 'unknown'
let hasEstablishedGuestFavoriteSession = false
let hydratedFavoritesEpoch: number | null = null
let favoritesHydrationInFlight: { epoch: number; promise: Promise<void> } | null = null
let guestSessionBootstrapInFlight: Promise<void> | null = null
const guestMergeInFlightByKey = new Map<string, Promise<GuestFavoritesMergeClientResult>>()
let guestMergeSettledCustomerId: string | null = null
let guestMergeSettledEpoch: number | null = null
let guestMergeRetryNotBeforeMs = 0
let guestMergeRetryCustomerId: string | null = null

function readSessionSyncToken(): string | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage?.getItem(SESSION_SYNC_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

function notifyWishlistProductListeners(productId: string): void {
  const listeners = wishlistListenersByProduct.get(productId)
  if (!listeners || listeners.size === 0) return
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch {
      // Isolate listener exceptions
    }
  }
}

function notifyAllWishlistListeners(): void {
  for (const productId of [...wishlistListenersByProduct.keys()]) {
    notifyWishlistProductListeners(productId)
  }
}

function resetWishlistEpochCaches(options: { resetGuestSession?: boolean } = {}): void {
  confirmedWishlistStateByProduct.clear()
  inFlightWishlistStateByProduct.clear()
  hydratedSavedProductIds.clear()
  hydratedFavoritesCountByProduct.clear()
  favoritesSessionMode = 'unknown'
  hydratedFavoritesEpoch = null
  favoritesHydrationInFlight = null
  guestMergeSettledCustomerId = null
  guestMergeSettledEpoch = null
  guestMergeRetryNotBeforeMs = 0
  guestMergeRetryCustomerId = null
  if (options.resetGuestSession) {
    hasEstablishedGuestFavoriteSession = false
    guestSessionBootstrapInFlight = null
  }
}

function syncWishlistSessionEpoch(): number {
  const currentToken = readSessionSyncToken()
  if (currentToken !== cachedSessionSyncToken) {
    cachedSessionSyncToken = currentToken
    wishlistSessionEpoch += 1
    resetWishlistEpochCaches()
    notifyAllWishlistListeners()
  }
  return wishlistSessionEpoch
}

export function getWishlistSessionEpoch(): number {
  return syncWishlistSessionEpoch()
}

export function isWishlistSessionEpochCurrent(reqEpoch: number): boolean {
  return syncWishlistSessionEpoch() === reqEpoch
}

export function invalidateWishlistSessionState(): void {
  cachedSessionSyncToken = readSessionSyncToken()
  wishlistSessionEpoch += 1
  resetWishlistEpochCaches()
  notifyAllWishlistListeners()
}

export function clearConfirmedWishlistState(): void {
  invalidateWishlistSessionState()
}

export function resetFavoritesClientStateForTests(): void {
  wishlistSessionEpoch = 0
  cachedSessionSyncToken = readSessionSyncToken()
  resetWishlistEpochCaches({ resetGuestSession: true })
  wishlistListenersByProduct.clear()
  productFavoriteQueueTail.clear()
  activeFavoriteMutations.clear()
  guestMergeInFlightByKey.clear()
}

export function readConfirmedWishlistState(
  productId: string
): ConfirmedWishlistProductState | null {
  if (typeof window === 'undefined') return null
  syncWishlistSessionEpoch()
  const key = productId.trim()
  if (!key) return null
  return confirmedWishlistStateByProduct.get(key) ?? null
}

export function readWishlistProductState(
  productId: string
): WishlistProductStoreSnapshot {
  if (typeof window === 'undefined') {
    return { confirmed: null, inFlight: null, hydratedSaved: false, hydratedCount: null }
  }
  syncWishlistSessionEpoch()
  const key = productId.trim()
  if (!key) {
    return { confirmed: null, inFlight: null, hydratedSaved: false, hydratedCount: null }
  }
  const confirmed = confirmedWishlistStateByProduct.get(key) ?? null
  const inFlightEntry = inFlightWishlistStateByProduct.get(key)
  const hydratedCount = hydratedFavoritesCountByProduct.has(key)
    ? hydratedFavoritesCountByProduct.get(key)!
    : null
  return {
    confirmed,
    inFlight: inFlightEntry
      ? {
          pendingSaved: inFlightEntry.pendingSaved,
          pendingCount: inFlightEntry.pendingCount,
        }
      : null,
    hydratedSaved: hydratedSavedProductIds.has(key),
    hydratedCount,
  }
}

/**
 * Seeds the shared hydrated saved set (e.g. after `AccountWishlistClient` loads
 * `/account/api/wishlist`) without fabricating per-product counts.
 */
export function seedHydratedWishlistProductIds(
  ids: readonly string[],
  options: { mode?: FavoritesSessionMode; reqEpoch?: number } = {}
): void {
  const currentEpoch = syncWishlistSessionEpoch()
  if (options.reqEpoch !== undefined && options.reqEpoch !== currentEpoch) {
    return
  }
  hydratedSavedProductIds.clear()
  for (const raw of ids) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim()
      if (trimmed) hydratedSavedProductIds.add(trimmed)
    }
  }
  if (options.mode) {
    favoritesSessionMode = options.mode
  }
  hydratedFavoritesEpoch = currentEpoch
  notifyAllWishlistListeners()
}

/**
 * Hydrates saved product IDs once per session epoch via `GET /account/api/favorites`.
 * - Single-flight deduplicated across all mounted cards and PDP components.
 * - Never issues a guest token when no cookie is present (BFF returns `{ product_ids: [] }`).
 * - If an already-logged-in member still carries a guest cookie (`has_guest_cookie: true`),
 *   triggers silent merge automatically.
 */
export async function ensureFavoritesHydrated(
  options: { force?: boolean; fetchImpl?: typeof fetch } = {}
): Promise<void> {
  if (typeof window === 'undefined' && !options.fetchImpl) {
    return
  }
  const reqEpoch = syncWishlistSessionEpoch()
  if (!options.force && hydratedFavoritesEpoch === reqEpoch) {
    return
  }
  if (
    !options.force &&
    favoritesHydrationInFlight &&
    favoritesHydrationInFlight.epoch === reqEpoch
  ) {
    return favoritesHydrationInFlight.promise
  }

  let hydrationEntry!: { epoch: number; promise: Promise<void> }
  const promise = (async () => {
    try {
      const res = await bffRequest<StorefrontFavoritesGetResponse>(
        '/account/api/favorites',
        {
          method: 'GET',
          fetchImpl: options.fetchImpl,
        }
      )
      if (!isWishlistSessionEpochCurrent(reqEpoch)) {
        return
      }
      favoritesSessionMode = res.mode === 'member' ? 'member' : 'guest'
      if (res.mode === 'guest') {
        hasEstablishedGuestFavoriteSession = Boolean(res.has_guest_session)
      } else {
        hasEstablishedGuestFavoriteSession = Boolean(res.has_guest_cookie)
      }

      if (!res.degraded) {
        const nextIds = Array.isArray(res.product_ids) ? res.product_ids : []
        hydratedSavedProductIds.clear()
        hydratedFavoritesCountByProduct.clear()
        for (const raw of nextIds) {
          if (typeof raw === 'string' && raw.trim()) {
            hydratedSavedProductIds.add(raw.trim())
          }
        }
        if (res.counts && typeof res.counts === 'object' && !Array.isArray(res.counts)) {
          for (const [rawId, rawCount] of Object.entries(res.counts)) {
            const cleanId = rawId.trim()
            if (cleanId) {
              hydratedFavoritesCountByProduct.set(
                cleanId,
                normalizeFavoritesCount(rawCount)
              )
            }
          }
        }
        hydratedFavoritesEpoch = reqEpoch
        notifyAllWishlistListeners()
      }

      if (res.mode === 'member' && res.has_guest_cookie) {
        void mergeGuestFavoritesAfterAuth({
          customerId: accountSessionCustomerId,
          ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        })
      }
    } catch {
      // Passive hydration must never disrupt storefront rendering.
    } finally {
      if (favoritesHydrationInFlight === hydrationEntry) {
        favoritesHydrationInFlight = null
      }
    }
  })()

  hydrationEntry = { epoch: reqEpoch, promise }
  favoritesHydrationInFlight = hydrationEntry
  return promise
}

/**
 * Serializes mutations for the same product strictly in FIFO order so earlier requests
 * never overwrite newer user intent, while tracking all active mutations so login merge
 * can wait for them to finish before merging.
 */
export function enqueueProductFavoriteMutation<T>(
  productId: string,
  task: () => Promise<T>
): Promise<T> {
  const key = productId.trim()
  const prev = key
    ? (productFavoriteQueueTail.get(key) ?? Promise.resolve())
    : Promise.resolve()

  const run = prev.catch(() => undefined).then(() => task())
  const tail = run.then(
    () => undefined,
    () => undefined
  )
  activeFavoriteMutations.add(tail)
  if (key) {
    productFavoriteQueueTail.set(key, tail)
  }
  void tail.finally(() => {
    activeFavoriteMutations.delete(tail)
    if (key && productFavoriteQueueTail.get(key) === tail) {
      productFavoriteQueueTail.delete(key)
    }
  })
  return run
}

export async function waitForInFlightFavoriteMutations(): Promise<void> {
  while (activeFavoriteMutations.size > 0) {
    await Promise.allSettled([...activeFavoriteMutations])
  }
}

function isGuestSaveIntent(
  action: WishlistAction,
  expectedSaved?: boolean
): boolean {
  if (action === 'save' || action === 'add') return true
  if (action === 'toggle') return expectedSaved === false
  return false
}

function needsGuestSessionBootstrap(): boolean {
  return favoritesSessionMode !== 'member' && !hasEstablishedGuestFavoriteSession
}

/**
 * Submits a storefront favorite mutation through `POST /account/api/favorites` with:
 * - Per-product sequential queuing (prevents out-of-order writes for the same product).
 * - Single-flight initial guest session coalescing (prevents concurrent first-click writes
 *   across different products from minting multiple guest tokens that overwrite each other).
 * - Strict 429 cookie preservation and 401 `INVALID_GUEST_TOKEN` local state reset.
 */
export async function updateStorefrontFavorite(params: {
  productId: string
  action: WishlistAction
  expectedSaved?: boolean
  fetchImpl?: typeof fetch
}): Promise<StorefrontFavoriteMutationResponse> {
  const cleanProductId = params.productId.trim()
  const normalizedAction: 'save' | 'remove' | 'toggle' =
    params.action === 'add' ? 'save' : params.action

  // Capture session version BEFORE enqueuing so queued mutations from a prior
  // session/account are dropped and NEVER written into a switched account.
  const enqueuedWishlistEpoch = syncWishlistSessionEpoch()
  const enqueuedAuthEpoch = accountAuthEpoch
  const enqueuedCustomerId = accountSessionCustomerId
  const isEnqueuedSessionCurrent = (): boolean =>
    isWishlistSessionEpochCurrent(enqueuedWishlistEpoch) &&
    accountAuthEpoch === enqueuedAuthEpoch &&
    accountSessionCustomerId === enqueuedCustomerId

  return enqueueProductFavoriteMutation(cleanProductId, async () => {
    if (!isEnqueuedSessionCurrent()) {
      return {
        skipped: true,
        saved: Boolean(params.expectedSaved),
        favorites_count: 0,
      }
    }

    const wantsSave = isGuestSaveIntent(normalizedAction, params.expectedSaved)
    let isBootstrapLeader = false
    let releaseBootstrap: () => void = () => {}

    if (wantsSave && needsGuestSessionBootstrap()) {
      while (guestSessionBootstrapInFlight && needsGuestSessionBootstrap()) {
        await guestSessionBootstrapInFlight
        if (!isEnqueuedSessionCurrent()) {
          return {
            skipped: true,
            saved: Boolean(params.expectedSaved),
            favorites_count: 0,
          }
        }
      }
      if (!isEnqueuedSessionCurrent()) {
        return {
          skipped: true,
          saved: Boolean(params.expectedSaved),
          favorites_count: 0,
        }
      }
      if (needsGuestSessionBootstrap()) {
        isBootstrapLeader = true
        guestSessionBootstrapInFlight = new Promise<void>((resolve) => {
          releaseBootstrap = resolve
        })
      }
    }

    const body: Record<string, unknown> =
      normalizedAction === 'toggle'
        ? {
            product_id: cleanProductId,
            action: 'toggle',
            expected_saved: Boolean(params.expectedSaved),
          }
        : {
            product_id: cleanProductId,
            action: normalizedAction,
          }

    try {
      // Re-verify session version right before issuing POST.
      if (!isEnqueuedSessionCurrent()) {
        return {
          skipped: true,
          saved: Boolean(params.expectedSaved),
          favorites_count: 0,
        }
      }

      const res = await bffRequest<StorefrontFavoriteMutationResponse>(
        '/account/api/favorites',
        {
          method: 'POST',
          body,
          fetchImpl: params.fetchImpl,
        }
      )

      const saved =
        typeof res.saved === 'boolean'
          ? res.saved
          : Array.isArray(res.ids)
            ? res.ids.includes(cleanProductId)
            : normalizedAction === 'save'

      const normalizedCount = normalizeFavoritesCount(res.favorites_count)

      // Guard against stale responses resolving after a cross-tab logout or account switch.
      if (isEnqueuedSessionCurrent()) {
        if (res.mode === 'member') {
          favoritesSessionMode = 'member'
        } else if (res.mode === 'guest') {
          favoritesSessionMode = 'guest'
          hasEstablishedGuestFavoriteSession = true
        } else if (res.session_established) {
          hasEstablishedGuestFavoriteSession = true
        }

        if (saved) {
          hydratedSavedProductIds.add(cleanProductId)
        } else {
          hydratedSavedProductIds.delete(cleanProductId)
        }
        hydratedFavoritesCountByProduct.set(cleanProductId, normalizedCount)

        if (res.mode === 'member' && res.has_guest_cookie) {
          void mergeGuestFavoritesAfterAuth({
            customerId: accountSessionCustomerId,
            ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
          })
        }
      }

      return {
        ...res,
        saved,
        favorites_count: normalizedCount,
      }
    } catch (err) {
      if (isEnqueuedSessionCurrent() && err instanceof StoreApiError) {
        if (err.status === 401 && err.code === 'INVALID_GUEST_TOKEN') {
          hasEstablishedGuestFavoriteSession = false
          if (favoritesSessionMode !== 'member') {
            hydratedSavedProductIds.clear()
            hydratedFavoritesCountByProduct.clear()
            confirmedWishlistStateByProduct.clear()
            notifyAllWishlistListeners()
          }
        } else if (
          isBootstrapLeader &&
          (err.status === 404 || err.status === 409)
        ) {
          // BFF minted and attached the guest cookie before product validation failed.
          hasEstablishedGuestFavoriteSession = true
        }
      }
      throw err
    } finally {
      if (isBootstrapLeader) {
        guestSessionBootstrapInFlight = null
        releaseBootstrap()
      }
    }
  })
}

/**
 * Silently merges the browser's HttpOnly guest favorites cookie into the authenticated
 * member wishlist after login or authenticated session initialization.
 * - Always waits for any in-flight favorite clicks to finish before merging.
 * - Never throws or blocks login (429 / 503 / network failures keep the guest cookie for retry).
 * - On 200 or `401 INVALID_GUEST_TOKEN` (already consumed on retry), updates the shared
 *   member wishlist IDs and authoritative per-product counts.
 * - Isolates in-flight deduplication strictly per `(sessionEpoch, authEpoch, customerId)` and
 *   cleans up the exact same Promise reference in `finally`.
 */
export async function mergeGuestFavoritesAfterAuth(
  options: {
    customerId?: string | null
    fetchImpl?: typeof fetch
    force?: boolean
    nowMs?: () => number
  } = {}
): Promise<GuestFavoritesMergeClientResult> {
  const nowFn = options.nowMs ?? Date.now
  const initialWishlistEpoch = syncWishlistSessionEpoch()
  const initialAuthEpoch = accountAuthEpoch
  const targetCustomerId =
    options.customerId?.trim() || accountSessionCustomerId || null
  const mergeKey = `${initialWishlistEpoch}:${initialAuthEpoch}:${targetCustomerId ?? ''}`

  if (!options.force) {
    const existing = guestMergeInFlightByKey.get(mergeKey)
    if (existing) {
      return existing
    }
    if (
      nowFn() < guestMergeRetryNotBeforeMs &&
      guestMergeRetryCustomerId === targetCustomerId
    ) {
      return {
        status: 'deferred',
        mergedCount: 0,
        productIds: null,
        counts: [],
      }
    }
    if (
      targetCustomerId &&
      guestMergeSettledCustomerId === targetCustomerId &&
      guestMergeSettledEpoch === initialWishlistEpoch &&
      !hasEstablishedGuestFavoriteSession
    ) {
      return {
        status: 'skipped',
        mergedCount: 0,
        productIds: null,
        counts: [],
      }
    }
  }

  const isMergeSessionCurrent = (mergeCustomerId: string | null): boolean =>
    isWishlistSessionEpochCurrent(initialWishlistEpoch) &&
    accountAuthEpoch === initialAuthEpoch &&
    (!mergeCustomerId ||
      !accountSessionCustomerId ||
      accountSessionCustomerId === mergeCustomerId)

  let mergePromise!: Promise<GuestFavoritesMergeClientResult>
  mergePromise = (async (): Promise<GuestFavoritesMergeClientResult> => {
    try {
      // Wait for any in-flight guest favorite clicks to finish before merging.
      await waitForInFlightFavoriteMutations()

      const mergeCustomerId = targetCustomerId ?? accountSessionCustomerId ?? null

      // Re-verify session version after queue drain; never send stale merge POST after logout/account switch.
      if (!isMergeSessionCurrent(mergeCustomerId)) {
        return {
          status: 'skipped',
          mergedCount: 0,
          productIds: null,
          counts: [],
        }
      }

      const res = await bffRequest<GuestFavoritesMergeBffResponse>(
        '/account/api/wishlist/merge-guest',
        {
          method: 'POST',
          body: {},
          fetchImpl: options.fetchImpl,
        }
      )

      // Drop stale merge responses if user logged out or switched accounts mid-flight.
      if (!isMergeSessionCurrent(mergeCustomerId)) {
        return {
          status: 'skipped',
          mergedCount: 0,
          productIds: null,
          counts: [],
        }
      }

      hasEstablishedGuestFavoriteSession = false
      favoritesSessionMode = 'member'
      guestMergeRetryNotBeforeMs = 0
      guestMergeRetryCustomerId = null
      guestMergeSettledCustomerId = mergeCustomerId
      guestMergeSettledEpoch = initialWishlistEpoch

      if (res.merged === true && Array.isArray(res.product_ids)) {
        const nextIds = res.product_ids
          .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
          .map((id) => id.trim())
        hydratedSavedProductIds.clear()
        for (const id of nextIds) {
          hydratedSavedProductIds.add(id)
        }

        const counts = Array.isArray(res.counts)
          ? res.counts
              .filter(
                (entry) =>
                  entry &&
                  typeof entry.product_id === 'string' &&
                  entry.product_id.trim().length > 0
              )
              .map((entry) => ({
                product_id: entry.product_id.trim(),
                favorites_count: normalizeFavoritesCount(entry.favorites_count),
              }))
          : []

        for (const entry of counts) {
          confirmedWishlistStateByProduct.set(entry.product_id, {
            saved: hydratedSavedProductIds.has(entry.product_id),
            favoritesCount: entry.favorites_count,
          })
        }

        // Align any other cached confirmed entries with the authoritative member wishlist set.
        for (const [productId, state] of confirmedWishlistStateByProduct.entries()) {
          const isSaved = hydratedSavedProductIds.has(productId)
          if (state.saved !== isSaved) {
            confirmedWishlistStateByProduct.set(productId, {
              ...state,
              saved: isSaved,
            })
          }
        }

        hydratedFavoritesEpoch = initialWishlistEpoch
        notifyAllWishlistListeners()

        return {
          status: 'merged',
          mergedCount: normalizeFavoritesCount(res.merged_count),
          productIds: nextIds,
          counts,
        }
      }

      return {
        status: 'noop',
        mergedCount: 0,
        productIds: null,
        counts: [],
      }
    } catch (err) {
      const mergeCustomerId = targetCustomerId ?? accountSessionCustomerId ?? null
      if (!isMergeSessionCurrent(mergeCustomerId)) {
        return {
          status: 'skipped',
          mergedCount: 0,
          productIds: null,
          counts: [],
        }
      }

      if (
        err instanceof StoreApiError &&
        err.status === 401 &&
        err.code === 'INVALID_GUEST_TOKEN'
      ) {
        // Guest token was already consumed (e.g. lost response on first attempt) or expired.
        // BFF cleared the guest cookie; re-read authoritative member wishlist state.
        hasEstablishedGuestFavoriteSession = false
        guestMergeSettledCustomerId = mergeCustomerId
        guestMergeSettledEpoch = initialWishlistEpoch
        guestMergeRetryNotBeforeMs = 0
        guestMergeRetryCustomerId = null
        await ensureFavoritesHydrated({
          force: true,
          fetchImpl: options.fetchImpl,
        })
        return {
          status: 'invalid_guest_token',
          mergedCount: 0,
          productIds: [...hydratedSavedProductIds],
          counts: [],
        }
      }

      if (err instanceof StoreApiError && err.status === 429) {
        const waitSec =
          typeof err.retryAfterSeconds === 'number' && err.retryAfterSeconds > 0
            ? err.retryAfterSeconds
            : 10
        guestMergeRetryNotBeforeMs = nowFn() + waitSec * 1000
        guestMergeRetryCustomerId = mergeCustomerId
        return {
          status: 'deferred',
          mergedCount: 0,
          productIds: null,
          counts: [],
          retryAfterSeconds: err.retryAfterSeconds,
        }
      }

      // 503, 502, 504, member 401, or network failure: preserve guest cookie for later retry.
      return {
        status: 'deferred',
        mergedCount: 0,
        productIds: null,
        counts: [],
      }
    } finally {
      if (guestMergeInFlightByKey.get(mergeKey) === mergePromise) {
        guestMergeInFlightByKey.delete(mergeKey)
      }
    }
  })()

  guestMergeInFlightByKey.set(mergeKey, mergePromise)
  return mergePromise
}

export function beginInFlightWishlistMutation(
  productId: string,
  params: {
    pendingSaved: boolean
    pendingCount: number
    reqEpoch: number
  }
): boolean {
  if (typeof window === 'undefined') return false
  if (syncWishlistSessionEpoch() !== params.reqEpoch) {
    return false
  }
  const key = productId.trim()
  if (!key) return false
  inFlightWishlistStateByProduct.set(key, {
    pendingSaved: Boolean(params.pendingSaved),
    pendingCount: normalizeFavoritesCount(params.pendingCount),
    epoch: params.reqEpoch,
  })
  notifyWishlistProductListeners(key)
  return true
}

export function endInFlightWishlistMutation(
  productId: string,
  reqEpoch: number
): void {
  if (typeof window === 'undefined') return
  syncWishlistSessionEpoch()
  const key = productId.trim()
  if (!key) return
  const existing = inFlightWishlistStateByProduct.get(key)
  if (!existing || existing.epoch !== reqEpoch) return
  inFlightWishlistStateByProduct.delete(key)
  notifyWishlistProductListeners(key)
}

export function writeConfirmedWishlistState(
  productId: string,
  state: ConfirmedWishlistProductState,
  reqEpoch?: number
): boolean {
  if (typeof window === 'undefined') return false
  const currentEpoch = syncWishlistSessionEpoch()
  if (reqEpoch !== undefined && reqEpoch !== currentEpoch) {
    return false
  }
  const key = productId.trim()
  if (!key) return false
  const existingInFlight = inFlightWishlistStateByProduct.get(key)
  if (existingInFlight && (reqEpoch === undefined || existingInFlight.epoch === reqEpoch)) {
    inFlightWishlistStateByProduct.delete(key)
  }
  const saved = Boolean(state.saved)
  if (saved) {
    hydratedSavedProductIds.add(key)
  } else {
    hydratedSavedProductIds.delete(key)
  }
  confirmedWishlistStateByProduct.set(key, {
    saved,
    favoritesCount: normalizeFavoritesCount(state.favoritesCount),
  })
  notifyWishlistProductListeners(key)
  return true
}

export function subscribeWishlistProductState(
  productId: string,
  listener: () => void
): () => void {
  if (typeof window === 'undefined') return () => {}
  const key = productId.trim()
  if (!key) return () => {}
  let set = wishlistListenersByProduct.get(key)
  if (!set) {
    set = new Set()
    wishlistListenersByProduct.set(key, set)
  }
  set.add(listener)
  return () => {
    const current = wishlistListenersByProduct.get(key)
    if (!current) return
    current.delete(listener)
    if (current.size === 0) {
      wishlistListenersByProduct.delete(key)
    }
  }
}

function extractAuthoritativeFavoritesCount(
  res: Pick<AccountWishlistMutationResponse, 'favorites_count'>
): number {
  return normalizeFavoritesCount(res.favorites_count)
}

export async function executePdpWishlistClick(params: {
  productId: string
  savedInWishlist: boolean
  wishlistPending?: boolean
  storage?: PendingWishlistStorageLike | null
  fetchImpl?: typeof fetch
}): Promise<{
  action: WishlistAction
  saved: boolean
  ids: string[]
  favoritesCount: number
  mode?: 'guest' | 'member'
  skipped?: boolean
  confirmedSaveClearedIntent: boolean
  shouldStripPendingUrl: boolean
}> {
  const { action } = resolvePdpWishlistClickAction(params)
  const res = await updateStorefrontFavorite({
    productId: params.productId,
    action,
    expectedSaved: params.savedInWishlist,
    fetchImpl: params.fetchImpl,
  })
  if (res.skipped) {
    return {
      action,
      saved: Boolean(params.savedInWishlist),
      ids: [],
      favoritesCount: 0,
      skipped: true,
      confirmedSaveClearedIntent: false,
      shouldStripPendingUrl: false,
    }
  }
  const ids = Array.isArray(res.ids) ? res.ids : []
  const confirmedSaved = isWishlistSaveConfirmed(params.productId, res)
  const favoritesCount = extractAuthoritativeFavoritesCount(res)

  if (action === 'save') {
    if (!confirmedSaved) {
      return {
        action,
        saved: false,
        ids,
        favoritesCount,
        ...(res.mode ? { mode: res.mode } : {}),
        confirmedSaveClearedIntent: false,
        shouldStripPendingUrl: false,
      }
    }
    clearPendingWishlistIntent(params.productId, params.storage)
    return {
      action,
      saved: true,
      ids,
      favoritesCount,
      ...(res.mode ? { mode: res.mode } : {}),
      confirmedSaveClearedIntent: true,
      shouldStripPendingUrl: Boolean(params.wishlistPending),
    }
  }

  if (confirmedSaved) {
    clearPendingWishlistIntent(params.productId, params.storage)
  }
  return {
    action,
    saved: confirmedSaved,
    ids,
    favoritesCount,
    ...(res.mode ? { mode: res.mode } : {}),
    confirmedSaveClearedIntent: confirmedSaved,
    shouldStripPendingUrl: confirmedSaved && Boolean(params.wishlistPending),
  }
}

/**
 * Replays a pending wishlist intent after login using idempotent `action: "save"`.
 * Preserves the stored intent on failure or unconfirmed response so network/session
 * hiccups can be retried cleanly, and clears it ONLY after the server explicitly
 * confirms `saved === true` (or returns a list containing `productId`).
 */
export async function replayPendingWishlistSave(
  expectedProductId: string,
  options: {
    storage?: PendingWishlistStorageLike | null
    fetchImpl?: typeof fetch
  } = {}
): Promise<
  | { replayed: false }
  | { replayed: true; ok: true; ids: string[]; saved: true; favoritesCount: number }
  | { replayed: true; ok: false; error: unknown }
> {
  const intent = peekPendingWishlistIntent(expectedProductId, options.storage)
  if (!intent) {
    return { replayed: false }
  }
  try {
    const res = await updateAccountWishlist(
      intent.productId,
      'save',
      options.fetchImpl
    )
    const ids = Array.isArray(res.ids) ? res.ids : []
    const confirmedSaved = isWishlistSaveConfirmed(intent.productId, res)
    if (!confirmedSaved) {
      return {
        replayed: true,
        ok: false,
        error: new Error('Wishlist save was not confirmed.'),
      }
    }
    const favoritesCount = extractAuthoritativeFavoritesCount(res)
    clearPendingWishlistIntent(intent.productId, options.storage)
    return {
      replayed: true,
      ok: true,
      ids,
      saved: true,
      favoritesCount,
    }
  } catch (error) {
    return {
      replayed: true,
      ok: false,
      error,
    }
  }
}

export async function requestChatNoticeCode(token: string) {
  return bffRequest<AccountOtpReceipt>('/account/api/chat-notice/otp/request', {
    method: 'POST', body: { token },
  })
}

export async function verifyChatNoticeCode(token: string, code: string) {
  const result = await bffRequest<AccountAuthSuccessResponse>('/account/api/chat-notice/otp/verify', {
    method: 'POST', body: { token, code: normalizeOtpCode(code) },
  })
  onAccountAuthSuccess(result)
}
