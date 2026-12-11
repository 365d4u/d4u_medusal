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
  migrated_legacy_password?: true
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

/**
 * Strict same-origin return-path allowlist for `/account/login?next=...`.
 * Allows ONLY:
 * - `/account` (and its subpaths, excluding `/account/login` and `/account/api/*`)
 * - exact `/checkout` (mapped to `/account/checkout-resume` so guest cart binding runs cleanly)
 * - `/pay/return` (optional `?resume=1`)
 * - `/product/<handle>` (optional `?wishlist=pending`)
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

  if (trimmed === '/checkout') {
    return '/account/checkout-resume'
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

  const isAllowedPayReturnPath =
    pathname === '/pay/return' &&
    (parsed.search === '' || parsed.search === '?resume=1')

  const isAllowedProductPath =
    /^\/product\/[A-Za-z0-9._-]{1,160}$/.test(pathname) &&
    (parsed.search === '' || parsed.search === '?wishlist=pending')

  if (!isAllowedAccountPath && !isAllowedPayReturnPath && !isAllowedProductPath) {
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
      case 'PASSWORD_EMAIL_VERIFICATION_REQUIRED':
        return 'Your current password was created before email verification. Please use "Forgot password?" or sign in with an email verification code to establish a verified password.'
      case 'GOOGLE_EMAIL_VERIFICATION_REQUIRED':
        return 'Please verify your email address with a 6-digit code to finish linking your Google account.'
      case 'LOGOUT_REMOTE_FAILED':
        return 'We could not confirm remote session revocation right now. Please try again.'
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
  payload: { id_token: string; code?: string; device_label?: string },
  fetchImpl?: typeof fetch
): Promise<AccountAuthSuccessResponse> {
  const deviceLabel = payload.device_label ?? getClientDeviceLabel()
  const cleanCode = payload.code ? normalizeOtpCode(payload.code) : ''
  const body: Record<string, unknown> = {
    id_token: payload.id_token,
    ...(cleanCode ? { code: cleanCode } : {}),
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
    clearLegacyCustomerSessionStorage()
    notifySessionChanged()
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
  products: Array<{
    id: string
    handle: string
    title: string
    subtitle: string | null
    href: string
    image: string | null
    hoverImage: string | null
    video: string | null
    video_url: string | null
    video_width: number | null
    video_height: number | null
    price: string | null
    compareAtPrice: string | null
    currencyCode: string
    hasFromPrefix: boolean
    requiresQuote: boolean
    isReadyToShip: boolean
    inStock: boolean
    discountPercent: number | null
    badge: string | null
    primaryTag: { name: string; type: number } | null
    sale: {
      active: boolean
      label: string | null
      endsAt: string | null
      remaining: number | null
      isLive: boolean
    } | null
    ratingAvg: number | null
    reviewCount: number
    isFlashSale: boolean
    flashEndTs: number | null
    flashRemaining: number | null
    flashSold: number | null
    isSemiCustom: boolean
  }>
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

export async function toggleAccountWishlist(
  productId: string,
  fetchImpl?: typeof fetch
): Promise<{ ids: string[] }> {
  return bffRequest<{ ids: string[] }>('/account/api/wishlist', {
    method: 'POST',
    body: { product_id: productId.trim() },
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

export function savePendingWishlistIntent(intent: PendingWishlistIntent): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(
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

export function consumePendingWishlistIntent(
  expectedProductId: string
): PendingWishlistIntent | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.sessionStorage.getItem(PENDING_WISHLIST_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PendingWishlistIntent>
    if (
      typeof parsed?.productId === 'string' &&
      parsed.productId === expectedProductId &&
      typeof parsed?.returnTo === 'string'
    ) {
      window.sessionStorage.removeItem(PENDING_WISHLIST_STORAGE_KEY)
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
