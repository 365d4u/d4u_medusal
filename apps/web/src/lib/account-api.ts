import {
  clearLegacyCustomerSessionStorage,
  describeStoreError,
  isOceanProvider,
  notifySessionChanged,
  parseRetryAfterSeconds,
  sanitizeBillingAddress,
  StoreApiError,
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

export type AccountProvider = 'google' | 'apple'
export type AccountOtpPurpose = 'login' | 'password_reset' | 'set_password'

export interface AccountCustomerProfile {
  id: string
  email: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  has_password: boolean
  linked_providers: AccountProvider[]
  active_session_count: number
  custom_orders_summary: {
    active_count: number
    pending_review_count: number
    unpaid_balance_cents: number
  }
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
}

export interface AccountAuthSuccessResponse {
  authenticated: true
  customer: AccountCustomerProfile
  migrated_legacy_password?: true
}

export interface AccountPasswordUpdateResponse {
  ok: true
  revoked_count: number
}

export interface AccountLogoutResponse {
  ok: true
  revoked_count: number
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

/**
 * Strict same-origin return-path allowlist for `/account/login?next=...`.
 * Allows ONLY `/account` (and its subpaths, excluding `/account/login` and `/account/api/*`)
 * or `/pay/return` (for returning from login to resume single-order payment confirmation).
 * Rejects protocol-relative URLs, external URLs, `javascript:`, backslashes, control chars, and `..`.
 */
export function sanitizeAccountNextPath(
  raw: string | null | undefined,
  fallback = '/account'
): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (
    !trimmed ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\u0000-\u001f\u007f]/u.test(trimmed)
  ) {
    return fallback
  }

  let parsed: URL
  try {
    parsed = new URL(trimmed, 'https://account.local')
  } catch {
    return fallback
  }

  if (parsed.origin !== 'https://account.local') {
    return fallback
  }

  const pathname = parsed.pathname
  if (pathname.includes('..') || pathname.includes('//')) {
    return fallback
  }

  const isAllowedAccountPath =
    pathname === '/account' ||
    (pathname.startsWith('/account/') &&
      pathname !== '/account/login' &&
      !pathname.startsWith('/account/login/') &&
      pathname !== '/account/api' &&
      !pathname.startsWith('/account/api/'))

  const isAllowedPayReturnPath = pathname === '/pay/return'

  if (!isAllowedAccountPath && !isAllowedPayReturnPath) {
    return fallback
  }

  return `${pathname}${parsed.search}`
}

export function describeAccountError(error: unknown): string {
  if (error instanceof StoreApiError) {
    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      const waitHint =
        typeof error.retryAfterSeconds === 'number' && error.retryAfterSeconds > 0
          ? ` Please wait ${error.retryAfterSeconds} second${error.retryAfterSeconds === 1 ? '' : 's'} and try again.`
          : ' Please wait a moment and try again.'
      return `Too many attempts.${waitHint}`
    }

    switch (error.code) {
      case 'INVALID_CREDENTIALS':
        return 'Invalid email or password. You can also sign in with a 6-digit email code.'
      case 'INVALID_OR_EXPIRED_CODE':
        return 'That 6-digit verification code is invalid or has expired. Please request a new code.'
      case 'EMAIL_DELIVERY_UNAVAILABLE':
        return 'Verification email delivery is temporarily unavailable. Please try again shortly or contact support@custom365d.com.'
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
      case 'ADDRESS_NOT_FOUND':
        return 'That saved address could not be found. Please refresh your address book.'
      case 'IDENTITY_CONFLICT':
        return 'We could not automatically link this sign-in method. Please contact support@custom365d.com for assistance.'
      case 'IDENTITY_UNAVAILABLE':
      case 'ACCOUNT_UNAVAILABLE':
      case 'BFF_CONFIG_UNAVAILABLE':
        return 'Account services are temporarily unavailable. Please try again in a moment.'
      case 'MFA_REQUIRED':
        return 'Additional security verification is required for this account. Please contact support@custom365d.com.'
      case 'FORBIDDEN_ORIGIN':
        return 'We could not verify this request. Please reload the page and try again.'
      case 'INVALID_INPUT':
        return (
          error.message ||
          'Please check the entered details and try again.'
        )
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
}

async function bffRequest<T>(
  path: string,
  options: BffFetchOptions = {}
): Promise<T> {
  const { method = 'GET', body, headers: extraHeaders, fetchImpl = fetch } = options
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
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('Retry-After'))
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

// --- BFF Auth Endpoints ---

export async function fetchAccountSession(
  fetchImpl?: typeof fetch
): Promise<AccountSessionResponse> {
  return bffRequest<AccountSessionResponse>('/account/api/auth/session', {
    method: 'GET',
    fetchImpl,
  })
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

export async function verifyAccountOtp(
  payload: {
    email: string
    code: string
    first_name?: string
    last_name?: string
    device_label?: string
  },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const body: Record<string, unknown> = {
    email: normalizeAccountEmail(payload.email),
    code: normalizeOtpCode(payload.code),
    ...(payload.first_name?.trim() ? { first_name: payload.first_name.trim() } : {}),
    ...(payload.last_name?.trim() ? { last_name: payload.last_name.trim() } : {}),
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/otp/verify',
    { method: 'POST', body, fetchImpl }
  )
  clearLegacyCustomerSessionStorage()
  notifySessionChanged()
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
  clearLegacyCustomerSessionStorage()
  notifySessionChanged()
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
  clearLegacyCustomerSessionStorage()
  notifySessionChanged()
  return result
}

export async function loginWithGoogleIdToken(
  payload: { id_token: string; device_label?: string },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const body: Record<string, unknown> = {
    id_token: payload.id_token,
    ...(deviceLabel ? { device_label: deviceLabel } : {}),
  }
  const result = await bffRequest<AccountAuthSuccessResponse>(
    '/account/api/auth/google',
    { method: 'POST', body, fetchImpl }
  )
  clearLegacyCustomerSessionStorage()
  notifySessionChanged()
  return result
}

export async function logoutAccount(
  options: { all_devices?: boolean } = {},
  fetchImpl?: typeof fetch
): Promise<AccountLogoutResponse> {
  const body: Record<string, unknown> =
    options.all_devices !== undefined
      ? { all_devices: options.all_devices }
      : {}
  const result = await bffRequest<AccountLogoutResponse>(
    '/account/api/auth/logout',
    { method: 'POST', body, fetchImpl }
  )
  clearLegacyCustomerSessionStorage()
  notifySessionChanged()
  return result
}

// --- BFF Profile, Password, Addresses, Standard Orders ---

export async function fetchAccountProfile(
  fetchImpl?: typeof fetch
): Promise<AccountCustomerProfile> {
  return bffRequest<AccountCustomerProfile>('/account/api/profile', {
    method: 'GET',
    fetchImpl,
  })
}

export async function updateAccountProfile(
  payload: { first_name?: string; last_name?: string; phone?: string },
  fetchImpl?: typeof fetch
): Promise<AccountCustomerProfile> {
  const body: Record<string, unknown> = {}
  if (payload.first_name?.trim()) body.first_name = payload.first_name.trim()
  if (payload.last_name?.trim()) body.last_name = payload.last_name.trim()
  if (payload.phone?.trim()) body.phone = payload.phone.trim()
  return bffRequest<AccountCustomerProfile>('/account/api/profile', {
    method: 'PATCH',
    body,
    fetchImpl,
  })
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

function cleanAddressPayload(
  input: Partial<AccountAddressInput>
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

export async function createAccountAddress(
  payload: AccountAddressInput,
  fetchImpl?: typeof fetch
): Promise<{ address: AccountAddress }> {
  return bffRequest<{ address: AccountAddress }>('/account/api/addresses', {
    method: 'POST',
    body: cleanAddressPayload(payload),
    fetchImpl,
  })
}

export async function updateAccountAddress(
  addressId: string,
  payload: Partial<AccountAddressInput>,
  fetchImpl?: typeof fetch
): Promise<{ address: AccountAddress }> {
  return bffRequest<{ address: AccountAddress }>(
    `/account/api/addresses/${encodeURIComponent(addressId)}`,
    {
      method: 'PATCH',
      body: cleanAddressPayload(payload),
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
