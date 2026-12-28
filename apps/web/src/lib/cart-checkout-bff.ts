import {
  buildOrderNotificationConsentRecord,
  codePointLength,
  normalizePaymentPhoneToE164,
  validatePaymentAddress,
  validatePaymentCity,
  validatePaymentCountryCode,
  validatePaymentEmail,
  validatePaymentPostalCode,
  validatePaymentProvince,
} from '../../../../packages/contracts/src/card-payment-contact.ts'
import { checkoutProviderToken, checkoutReturnToken } from './checkout-return.ts'
import { purchaseSignals, type PurchaseSignal } from './tracking/types.ts'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { installmentIds, installmentMethod, installmentUrl } from './installments.ts'
import {
  buildAuthSetCookieHeaders,
  buildClearSessionAndCommerceCookieHeaders,
  createRequestAuthContext,
  isSecureCookieRequest,
  isSessionAuth401,
  jsonBffResponse,
  mergeSetCookieHeaders,
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  parseCookieHeader,
  readAllowedJsonBody,
  readAuthCookies,
  readBoundedText,
  refreshWithSingleFlight,
  resolveBffUpstreamConfig,
  sha256Hex,
  UPSTREAM_FETCH_TIMEOUT_MS,
  UpstreamResponseTooLargeError,
  UpstreamTimeoutError,
  validateMutationRequest,
  validatePathId,
  type BffRuntimeOptions,
  type RequestAuthContext,
} from './bff-auth.ts'
import {
  AttributionInputError,
  parseAttributionV1,
  type AttributionV1,
} from './attribution.ts'
import { parseMajorToCents } from './format.ts'
import { toSafeImageUrl } from './media-url.ts'
import { cartDraftCookie } from './checkout-draft-cookie.ts'

export const CART_COOKIE_NAME = 'd4u_web_cart_v1'
export const CHECKOUT_COOKIE_NAME = 'd4u_web_chk_v1'
export const RECEIPT_COOKIE_NAME = 'd4u_web_rcpt_v1'

export const CART_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60 // 30 days
export const CHECKOUT_COOKIE_MAX_AGE_SECONDS = 60 * 60 // 60 minutes
export const RECEIPT_COOKIE_MAX_AGE_SECONDS = 30 * 60 // 30 minutes
export const COOKIE_IAT_FUTURE_SKEW_SECONDS = 60
export const CART_UPSTREAM_TIMEOUT_MS = 45_000
const REGION_CACHE_TTL_MS = 60 * 1000
const SAFE_SALES_CHANNEL_PATTERN = /^sc_[A-Za-z0-9_-]{1,120}$/
const SAFE_PRODUCT_HANDLE_PATTERN = /^[A-Za-z0-9._-]{1,160}$/

export const ALLOWED_STOREFRONT_PROVIDERS = [
  ...installmentIds,
  'pp_paypal_paypal',
  'pp_oceanpayment_oceanpayment',
  'pp_oceanpayment-applepay_oceanpayment',
] as const

export type StorefrontProviderId = (typeof ALLOWED_STOREFRONT_PROVIDERS)[number]

export type CheckoutState =
  | 'initiating'
  | 'awaiting_provider'
  | 'verifying'
  | 'completed'
  | 'captured_order_pending'
  | 'declined'
  | 'cancelled'
  | 'expired'

export type CheckoutAction =
  | { kind: 'ocean_redirect'; method: 'Klarna' | 'Afterpay'; sandbox: boolean; approval_url: string }
  | { kind: 'paypal_redirect'; approval_url: string }
  | {
      kind: 'ocean_embedded' | 'ocean_hosted'
      method: 'Credit Card' | 'ApplePay'
      sandbox: boolean
      fields: Record<string, string>
    }

export interface CheckoutOrderSummary {
  tracking_purchases?: PurchaseSignal[]
  id: string
  display_id: string
  total: string
  currency_code: string
  status: string
}

export interface StorefrontCheckoutAttemptView {
  attempt_ref: string
  capability_token?: string
  state: CheckoutState
  safe_to_retry: boolean
  klarna_approved?: true
  afterpay_approved?: true
  provider_id: string
  cart_id: string
  cart_revision: string
  amount: string
  currency_code: string
  expires_at: string
  action?: CheckoutAction
  order?: CheckoutOrderSummary
  retry_after_seconds?: number
  failure_code?: string
}

export type PublicCheckoutAttemptView = Omit<
  StorefrontCheckoutAttemptView,
  'capability_token'
>

export interface CartCookiePayload {
  cart_id: string
  sales_channel_id?: string
  attempt_epoch?: number
  updated_at: string
  iat: number
  exp: number
}

interface CheckoutBinding {
  cart_revision: string
  provider_id: StorefrontProviderId
  idempotency_key: string
}

export interface CheckoutCookiePayload extends CheckoutBinding {
  cart_id: string
  attempt_epoch?: number
  prior_bindings?: CheckoutBinding[]
  capability_token: string
  attempt_ref?: string
  updated_at: string
  iat: number
  exp: number
}

export interface OrderReceiptCookiePayload {
  attempt_ref?: string
  tracking_purchases?: PurchaseSignal[]
  id: string
  display_id: string
  cart_id?: string
  total: string
  currency_code: string
  status: string
  completed_at: string
  iat: number
  exp: number
}

export interface StorefrontCartAddress {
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

export interface StorefrontCartLineItem {
  id: string
  product_id: string | null
  product_handle: string | null
  product_title: string
  variant_id: string
  variant_title: string | null
  variant_sku: string | null
  title: string
  thumbnail: string | null
  quantity: number
  unit_price: string
  compare_at_unit_price: string | null
  line_total: string
}

export interface StorefrontCartPromotion {
  id?: string
  code: string
  is_automatic?: boolean
}

export interface StorefrontCartShippingMethod {
  id: string
  shipping_option_id: string
  name: string
  amount: string
}

export interface RegionCountryOption {
  iso_2: string
  display_name: string
}

export interface StorefrontCartView {
  id: string
  region_id: string
  sales_channel_id: string
  customer_id: string | null
  email: string | null
  currency_code: string
  items: StorefrontCartLineItem[]
  item_count: number
  promotions: StorefrontCartPromotion[]
  shipping_methods: StorefrontCartShippingMethod[]
  shipping_address: StorefrontCartAddress | null
  billing_address: StorefrontCartAddress | null
  subtotal: string
  item_subtotal: string
  discount_total: string
  shipping_total: string
  tax_total: string
  total: string
  pre_discount_subtotal: string
  free_intl_shipping_remaining: string
  cart_revision: string
  region_countries: RegionCountryOption[]
}

export interface StorefrontShippingOption {
  id: string
  name: string
  amount: string
  currency_code: string
  is_free: boolean
}

export interface StorefrontPaymentMethodView {
  id: StorefrontProviderId
  label: string
  enabled: boolean
}

export interface StorefrontPaymentMethodsResponse {
  revision: number
  methods: StorefrontPaymentMethodView[]
  ocean: {
    enabled: boolean
    threshold: number
    currency: string
  }
  ocean_sandbox: boolean
  applepay_enabled: boolean
  applepay_hosted?: boolean
}

export class StorefrontContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorefrontContractError'
  }
}

const MAX_PRIOR_BINDINGS = 5
const CHECKOUT_REF_PATTERN = /^chk_[A-Za-z0-9_-]{1,128}$/
const CAPABILITY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,128}$/
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/
const SIMPLE_EMAIL_PATTERN =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
const PROMO_CODE_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

const ALLOWED_PAYPAL_HOSTS = new Set([
  'paypal.com',
  'www.paypal.com',
  'sandbox.paypal.com',
  'www.sandbox.paypal.com',
])

const VALID_CHECKOUT_STATES = new Set<string>([
  'initiating',
  'awaiting_provider',
  'verifying',
  'completed',
  'captured_order_pending',
  'declined',
  'cancelled',
  'expired',
])

// --- Exact Contract Parity Helpers (`packages/contracts/src/storefront.ts`) ---

export function storefrontAmount(value: unknown): string {
  const match = /^(\d+)(?:\.(\d{1,2})0*)?$/.exec(String(value))
  if (!match) {
    throw new StorefrontContractError('Invalid payment amount')
  }
  return match[1].replace(/^0+(?=\d)/, '') + '.' + (match[2] ?? '').padEnd(2, '0')
}

function safeStorefrontAmount(value: unknown, fallback = '0.00'): string {
  try {
    return storefrontAmount(value)
  } catch {
    const num = Number(value)
    if (Number.isFinite(num) && num >= 0) {
      return num.toFixed(2)
    }
    return fallback
  }
}

export function storefrontCartRevisionPayload(cart: {
  id: string | null | undefined
  region_id: string | null | undefined
  sales_channel_id: string | null | undefined
  customer_id?: string | null
  customer?: { id?: string } | null
  email?: string | null
  currency_code: string | null | undefined
  total: unknown
  shipping_address?: Record<string, unknown> | null
  billing_address?: Record<string, unknown> | null
  items: {
    id: string | null | undefined
    variant_id: string | null | undefined
    quantity: unknown
    unit_price: unknown
  }[]
  promotions?: { code: string | null }[]
  shipping_methods: {
    shipping_option_id: string | null | undefined
    amount: unknown
  }[]
}): string {
  const address = (row?: Record<string, unknown> | null) =>
    [
      'first_name',
      'last_name',
      'company',
      'address_1',
      'address_2',
      'city',
      'province',
      'postal_code',
      'country_code',
      'phone',
    ].map((k) => row?.[k] ?? '')

  const sorted = (rows: Array<Array<string | null | undefined>>) =>
    rows.sort((a, b) => (a[0]! < b[0]! ? -1 : a[0]! > b[0]! ? 1 : 0))

  return JSON.stringify([
    cart.id,
    cart.region_id,
    cart.sales_channel_id,
    cart.customer_id ?? cart.customer?.id ?? null,
    cart.email,
    cart.currency_code,
    storefrontAmount(cart.total),
    address(cart.shipping_address),
    address(cart.billing_address),
    sorted(
      (cart.items ?? []).map((i) => [
        i.id,
        i.variant_id,
        String(Number(i.quantity)),
        storefrontAmount(i.unit_price),
      ])
    ),
    (cart.promotions ?? [])
      .map((p) => p.code)
      .filter((code): code is string => typeof code === 'string' && !!code.trim())
      .sort(),
    sorted(
      (cart.shipping_methods ?? []).map((m) => [
        m.shipping_option_id,
        storefrontAmount(m.amount),
      ])
    ),
  ])
}

export function computeCartRevision(
  cart: Parameters<typeof storefrontCartRevisionPayload>[0]
): string {
  return sha256Hex(storefrontCartRevisionPayload(cart))
}

export function isAllowedPayPalApprovalUrl(rawUrl: string): boolean {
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

function assertRecordKeys(
  value: unknown,
  allowedKeys: readonly string[]
): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((k) => !allowedKeys.includes(k))
  ) {
    throw new StorefrontContractError('Invalid fields')
  }
  return value as Record<string, unknown>
}

function parseNonEmptyString(value: unknown, field: string, max = 200): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\x00-\x1f\x7f]/.test(value)
  ) {
    throw new StorefrontContractError(`Invalid ${field}`)
  }
  return value.trim()
}

function parseResponseText(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new StorefrontContractError(`Invalid ${field}`)
  }
  return value
}

function parseMajorDecimal(value: unknown, field: string): string {
  const text = parseResponseText(value, field)
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    throw new StorefrontContractError(`Invalid ${field}`)
  }
  return text
}

function parseTimestamp(value: unknown, field: string): string {
  const text = parseResponseText(value, field)
  if (!Number.isFinite(Date.parse(text))) {
    throw new StorefrontContractError(`Invalid ${field}`)
  }
  return text
}

function parseCheckoutAction(value: unknown): CheckoutAction {
  const kind = (value as { kind?: unknown } | null)?.kind
  if (kind === 'paypal_redirect') {
    const r = assertRecordKeys(value, ['kind', 'approval_url'])
    const approvalUrl = parseResponseText(r.approval_url, 'approval_url')
    if (!isAllowedPayPalApprovalUrl(approvalUrl)) {
      throw new StorefrontContractError('Invalid approval_url')
    }
    return { kind: 'paypal_redirect', approval_url: approvalUrl }
  }
  if (kind === 'ocean_redirect') {
    const r = assertRecordKeys(value, ['kind', 'method', 'sandbox', 'approval_url'])
    if ((r.method !== 'Klarna' && r.method !== 'Afterpay') ||
        typeof r.sandbox !== 'boolean' || !installmentUrl(r.approval_url, r.sandbox)) {
      throw new StorefrontContractError('Invalid installment action')
    }
    return { kind, method: r.method, sandbox: r.sandbox, approval_url: r.approval_url }
  }
  const r = assertRecordKeys(value, ['kind', 'method', 'sandbox', 'fields'])
  if (
    (kind !== 'ocean_embedded' && kind !== 'ocean_hosted') ||
    (kind === 'ocean_hosted' && r.method !== 'ApplePay') ||
    (r.method !== 'Credit Card' && r.method !== 'ApplePay') ||
    typeof r.sandbox !== 'boolean'
  ) {
    throw new StorefrontContractError('Invalid action')
  }
  if (!r.fields || typeof r.fields !== 'object' || Array.isArray(r.fields)) {
    throw new StorefrontContractError('Invalid fields')
  }
  const fields: Record<string, string> = {}
  for (const [k, v] of Object.entries(r.fields as Record<string, unknown>)) {
    fields[k] = parseResponseText(v, 'fields')
  }
  return {
    kind,
    method: r.method,
    sandbox: r.sandbox,
    fields,
  }
}

export function parseStorefrontCheckoutAttemptView(
  value: unknown
): StorefrontCheckoutAttemptView {
  const r = assertRecordKeys(value, [
    'attempt_ref',
    'capability_token',
    'state',
    'safe_to_retry',
    'klarna_approved',
    'afterpay_approved',
    'provider_id',
    'cart_id',
    'cart_revision',
    'amount',
    'currency_code',
    'expires_at',
    'action',
    'order',
    'retry_after_seconds',
    'failure_code',
  ])
  const state = parseNonEmptyString(r.state, 'state')
  if (!VALID_CHECKOUT_STATES.has(state)) {
    throw new StorefrontContractError('Invalid state')
  }
  if (typeof r.safe_to_retry !== 'boolean') {
    throw new StorefrontContractError('Invalid safe_to_retry')
  }
  const result: StorefrontCheckoutAttemptView = {
    attempt_ref: parseNonEmptyString(r.attempt_ref, 'attempt_ref'),
    state: state as CheckoutState,
    safe_to_retry: r.safe_to_retry,
    provider_id: parseNonEmptyString(r.provider_id, 'provider_id'),
    cart_id: parseNonEmptyString(r.cart_id, 'cart_id'),
    cart_revision: parseNonEmptyString(r.cart_revision, 'cart_revision'),
    amount: parseMajorDecimal(r.amount, 'amount'),
    currency_code: parseNonEmptyString(r.currency_code, 'currency_code', 3),
    expires_at: parseTimestamp(r.expires_at, 'expires_at'),
  }
  if (r.klarna_approved !== undefined) {
    if (r.klarna_approved !== true || r.provider_id !== 'pp_oceanpayment-klarna_oceanpayment' ||
        state !== 'verifying' || r.safe_to_retry || r.action !== undefined || r.order !== undefined) {
      throw new StorefrontContractError('Invalid Klarna approval')
    }
    result.klarna_approved = true
  }
  if (r.afterpay_approved !== undefined) {
    if (r.afterpay_approved !== true || r.provider_id !== 'pp_oceanpayment-afterpay_oceanpayment' ||
        state !== 'verifying' || r.safe_to_retry || r.action !== undefined || r.order !== undefined) {
      throw new StorefrontContractError('Invalid Afterpay approval')
    }
    result.afterpay_approved = true
  }
  if (r.safe_to_retry && !['declined', 'cancelled', 'expired'].includes(state)) {
    throw new StorefrontContractError('Invalid checkout retry permission')
  }
  if (r.capability_token !== undefined) {
    result.capability_token = parseNonEmptyString(
      r.capability_token,
      'capability_token'
    )
  }
  if (r.failure_code !== undefined) {
    result.failure_code = parseNonEmptyString(r.failure_code, 'failure_code')
  }
  if (r.retry_after_seconds !== undefined) {
    const n = Number(r.retry_after_seconds)
    if (!Number.isInteger(n) || n < 0 || n > 86400) {
      throw new StorefrontContractError('Invalid retry_after_seconds')
    }
    result.retry_after_seconds = n
  }
  if (r.action !== undefined) {
    if (state !== 'awaiting_provider') {
      throw new StorefrontContractError('Invalid action')
    }
    result.action = parseCheckoutAction(r.action)
  }
  if (state === 'completed' || r.order !== undefined) {
    const o = assertRecordKeys(r.order, [
      'tracking_purchases',
      'id',
      'display_id',
      'total',
      'currency_code',
      'status',
    ])
    result.order = {
      ...(o.tracking_purchases !== undefined && { tracking_purchases: purchaseSignals(o.tracking_purchases) }),
      id: parseNonEmptyString(o.id, 'id'),
      display_id: parseNonEmptyString(o.display_id, 'display_id'),
      total: parseMajorDecimal(o.total, 'total'),
      currency_code: parseNonEmptyString(o.currency_code, 'currency_code', 3),
      status: parseNonEmptyString(o.status, 'status'),
    }
  }
  return result
}

export function toPublicCheckoutAttemptView(
  view: StorefrontCheckoutAttemptView
): PublicCheckoutAttemptView {
  const { capability_token: _omitted, ...publicView } = view
  return publicView
}

// --- Signed HttpOnly Storefront Cookies ---

const EPHEMERAL_DEV_SECRET_SYMBOL = Symbol.for(
  'd4u.storefront.ephemeral.cookie.secret.v1'
)

function getProcessEphemeralDevSecret(): string {
  const g = globalThis as Record<symbol, string | undefined>
  if (!g[EPHEMERAL_DEV_SECRET_SYMBOL]) {
    g[EPHEMERAL_DEV_SECRET_SYMBOL] = randomBytes(32).toString('hex')
  }
  return g[EPHEMERAL_DEV_SECRET_SYMBOL]!
}

/**
 * Resolves the HMAC signing key for storefront commerce cookies.
 * - Production (`NODE_ENV === 'production'`): ALWAYS requires a real private
 *   `STOREFRONT_COOKIE_SECRET` (>= 32 chars) — fails closed (`null` -> 503) even
 *   when `ALLOW_LOCAL_HTTP_AUTH_COOKIES=1` is enabled for loopback HTTP.
 *   NEVER derives a signing key from `NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY` or a constant.
 * - Non-production (`dev`/`test`): uses configured `STOREFRONT_COOKIE_SECRET` (>= 32 chars)
 *   or an ephemeral per-process `crypto.randomBytes(32)` key.
 */
export function resolveCookieSigningSecret(
  _request: Request,
  env: Record<string, string | undefined> = process.env
): string | null {
  const configured = env.STOREFRONT_COOKIE_SECRET?.trim()
  if (configured && configured.length >= 32) {
    return configured
  }
  if (env.NODE_ENV === 'production') {
    return null
  }
  return getProcessEphemeralDevSecret()
}

function computeCookieMac(
  cookieName: string,
  payloadB64: string,
  secret: string
): Buffer {
  return createHmac('sha256', secret)
    .update(`d4u-cookie-v1:${cookieName}:${payloadB64}`)
    .digest()
}

export function signStorefrontCookieValue(
  cookieName: string,
  payload: unknown,
  secret: string
): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url'
  )
  const macB64 = computeCookieMac(cookieName, payloadB64, secret).toString(
    'base64url'
  )
  return `${payloadB64}.${macB64}`
}

export function verifyStorefrontCookieValue<T>(
  cookieName: string,
  rawCookieValue: string | null | undefined,
  secret: string
): T | null {
  if (!rawCookieValue || typeof rawCookieValue !== 'string') return null
  const dotIdx = rawCookieValue.indexOf('.')
  if (dotIdx <= 0 || rawCookieValue.indexOf('.', dotIdx + 1) !== -1) {
    return null
  }
  const payloadB64 = rawCookieValue.slice(0, dotIdx)
  const macB64 = rawCookieValue.slice(dotIdx + 1)
  if (!payloadB64 || !macB64) return null

  let providedMac: Buffer
  try {
    providedMac = Buffer.from(macB64, 'base64url')
  } catch {
    return null
  }
  const expectedMac = computeCookieMac(cookieName, payloadB64, secret)
  if (
    providedMac.length !== expectedMac.length ||
    !timingSafeEqual(providedMac, expectedMac)
  ) {
    return null
  }

  try {
    const jsonText = Buffer.from(payloadB64, 'base64url').toString('utf8')
    const parsed = JSON.parse(jsonText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    return parsed as T
  } catch {
    return null
  }
}

export function serializeStorefrontCookie(
  name: string,
  value: string,
  options: { maxAge: number; secure: boolean }
): string {
  const maxAge = Math.max(0, Math.floor(options.maxAge))
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
  ]
  if (options.secure) {
    parts.push('Secure')
  }
  return parts.join('; ')
}

export function buildSetSignedCookieHeader(
  name: string,
  payload: unknown,
  options: { maxAge: number; secure: boolean; secret: string }
): string {
  return serializeStorefrontCookie(
    name,
    signStorefrontCookieValue(name, payload, options.secret),
    { maxAge: options.maxAge, secure: options.secure }
  )
}

export function buildClearStorefrontCookieHeader(
  name: string,
  options: { secure: boolean }
): string {
  return serializeStorefrontCookie(name, '', {
    maxAge: 0,
    secure: options.secure,
  })
}

export function buildCookieTimestamps(
  maxAgeSeconds: number,
  nowMs = Date.now()
): { iat: number; exp: number } {
  const iat = Math.floor(nowMs / 1000)
  const ttl = Math.max(1, Math.floor(maxAgeSeconds))
  return { iat, exp: iat + ttl }
}

function isValidSignedCookieLifetime(
  payload: { iat?: unknown; exp?: unknown },
  maxAllowedLifetimeSeconds: number,
  nowMs = Date.now()
): boolean {
  if (
    typeof payload.iat !== 'number' ||
    typeof payload.exp !== 'number' ||
    !Number.isInteger(payload.iat) ||
    !Number.isInteger(payload.exp)
  ) {
    return false
  }
  if (payload.iat <= 0 || payload.exp <= payload.iat) {
    return false
  }
  if (payload.exp - payload.iat > maxAllowedLifetimeSeconds + 60) {
    return false
  }
  const nowSec = Math.floor(nowMs / 1000)
  if (payload.iat > nowSec + COOKIE_IAT_FUTURE_SKEW_SECONDS) {
    return false
  }
  if (nowSec >= payload.exp) {
    return false
  }
  return true
}

export function deriveCheckoutAttemptCredentials(
  secret: string,
  cartId: string,
  epoch: number,
  cartRevision: string,
  providerId: StorefrontProviderId
): { capability_token: string; idempotency_key: string } {
  const safeEpoch =
    Number.isInteger(epoch) && epoch >= 0 ? epoch : 0
  const capabilityToken = createHmac('sha256', secret)
    .update(`d4u-chk-cap-v1|${cartId}|${safeEpoch}`)
    .digest('base64url')
  const idempotencyKey = `chk_${createHmac('sha256', secret)
    .update(`d4u-chk-idem-v1|${cartId}|${safeEpoch}|${cartRevision}|${providerId}`)
    .digest('hex')
    .slice(0, 48)}`
  return {
    capability_token: capabilityToken,
    idempotency_key: idempotencyKey,
  }
}

export function getCartAttemptEpoch(
  payload: Pick<CartCookiePayload, 'attempt_epoch'> | null | undefined
): number {
  if (
    payload &&
    typeof payload.attempt_epoch === 'number' &&
    Number.isInteger(payload.attempt_epoch) &&
    payload.attempt_epoch >= 0
  ) {
    return payload.attempt_epoch
  }
  return 0
}

function buildUpdatedCartCookieHeader(
  cartPayload: CartCookiePayload,
  nextEpoch: number,
  options: { nowMs: number; secure: boolean; secret: string }
): string {
  const safeEpoch = Number.isInteger(nextEpoch) && nextEpoch >= 0 ? nextEpoch : 0
  return buildSetSignedCookieHeader(
    CART_COOKIE_NAME,
    {
      cart_id: cartPayload.cart_id,
      ...(cartPayload.sales_channel_id
        ? { sales_channel_id: cartPayload.sales_channel_id }
        : {}),
      attempt_epoch: safeEpoch,
      updated_at: new Date(options.nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, options.nowMs),
    } satisfies CartCookiePayload,
    {
      maxAge: CART_COOKIE_MAX_AGE_SECONDS,
      secure: options.secure,
      secret: options.secret,
    }
  )
}

export function readSignedCartCookie(
  request: Request,
  secret: string,
  nowMs = Date.now()
): { present: boolean; payload: CartCookiePayload | null } {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const raw = cookies[CART_COOKIE_NAME]
  if (!raw) return { present: false, payload: null }
  const verified = verifyStorefrontCookieValue<CartCookiePayload>(
    CART_COOKIE_NAME,
    raw,
    secret
  )
  if (
    !verified ||
    typeof verified.cart_id !== 'string' ||
    !/^[A-Za-z0-9_-]{4,128}$/.test(verified.cart_id) ||
    (verified.sales_channel_id !== undefined &&
      (typeof verified.sales_channel_id !== 'string' ||
        !SAFE_SALES_CHANNEL_PATTERN.test(verified.sales_channel_id))) ||
    (verified.attempt_epoch !== undefined &&
      (typeof verified.attempt_epoch !== 'number' ||
        !Number.isInteger(verified.attempt_epoch) ||
        verified.attempt_epoch < 0)) ||
    !isValidSignedCookieLifetime(verified, CART_COOKIE_MAX_AGE_SECONDS, nowMs)
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

/**
 * Safely extracts the signed cart's `sales_channel_id` from a raw Cookie header
 * (for Server Component PDP canonical detail queries) without making any network calls.
 */
export function readCartSalesChannelFromCookieHeader(
  cookieHeader: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
  nowMs = Date.now()
): string | null {
  if (!cookieHeader) return null
  const cookies = parseCookieHeader(cookieHeader)
  const raw = cookies[CART_COOKIE_NAME]
  if (!raw) return null
  const secret = resolveCookieSigningSecret(
    new Request('https://localhost/product'),
    env
  )
  if (!secret) return null
  const verified = verifyStorefrontCookieValue<CartCookiePayload>(
    CART_COOKIE_NAME,
    raw,
    secret
  )
  if (
    !verified ||
    typeof verified.sales_channel_id !== 'string' ||
    !SAFE_SALES_CHANNEL_PATTERN.test(verified.sales_channel_id) ||
    !isValidSignedCookieLifetime(verified, CART_COOKIE_MAX_AGE_SECONDS, nowMs)
  ) {
    return null
  }
  return verified.sales_channel_id
}

function isCheckoutBinding(binding: CheckoutBinding): boolean {
  return Boolean(
    binding &&
    typeof binding.cart_revision === 'string' &&
    SHA256_HEX_PATTERN.test(binding.cart_revision) &&
    ALLOWED_STOREFRONT_PROVIDERS.includes(binding.provider_id) &&
    typeof binding.idempotency_key === 'string' &&
    IDEMPOTENCY_KEY_PATTERN.test(binding.idempotency_key)
  )
}

export function readSignedCheckoutCookie(
  request: Request,
  secret: string,
  nowMs = Date.now()
): { present: boolean; payload: CheckoutCookiePayload | null } {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const raw = cookies[CHECKOUT_COOKIE_NAME]
  if (!raw) return { present: false, payload: null }
  const verified = verifyStorefrontCookieValue<CheckoutCookiePayload>(
    CHECKOUT_COOKIE_NAME,
    raw,
    secret
  )
  if (
    !verified ||
    typeof verified.cart_id !== 'string' ||
    !/^[A-Za-z0-9_-]{4,128}$/.test(verified.cart_id) ||
    !isCheckoutBinding(verified) ||
    (verified.attempt_epoch !== undefined &&
      (!Number.isSafeInteger(verified.attempt_epoch) || verified.attempt_epoch < 0)) ||
    (verified.prior_bindings !== undefined &&
      (!Array.isArray(verified.prior_bindings) ||
        verified.prior_bindings.length > MAX_PRIOR_BINDINGS ||
        !verified.prior_bindings.every(isCheckoutBinding))) ||
    typeof verified.capability_token !== 'string' ||
    !CAPABILITY_TOKEN_PATTERN.test(verified.capability_token) ||
    (verified.attempt_ref !== undefined &&
      (typeof verified.attempt_ref !== 'string' ||
        !CHECKOUT_REF_PATTERN.test(verified.attempt_ref))) ||
    !isValidSignedCookieLifetime(verified, CHECKOUT_COOKIE_MAX_AGE_SECONDS, nowMs)
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

export function readSignedReceiptCookie(
  request: Request,
  secret: string,
  nowMs = Date.now()
): { present: boolean; payload: OrderReceiptCookiePayload | null } {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  const raw = cookies[RECEIPT_COOKIE_NAME]
  if (!raw) return { present: false, payload: null }
  const verified = verifyStorefrontCookieValue<OrderReceiptCookiePayload>(
    RECEIPT_COOKIE_NAME,
    raw,
    secret
  )
  if (
    !verified ||
    typeof verified.id !== 'string' ||
    !verified.id.trim() ||
    typeof verified.display_id !== 'string' ||
    !verified.display_id.trim() ||
    typeof verified.total !== 'string' ||
    !/^\d+(?:\.\d+)?$/.test(verified.total) ||
    typeof verified.currency_code !== 'string' ||
    !verified.currency_code.trim() ||
    typeof verified.status !== 'string' ||
    (verified.cart_id !== undefined &&
      (typeof verified.cart_id !== 'string' ||
        !/^[A-Za-z0-9_-]{4,128}$/.test(verified.cart_id))) ||
    !isValidSignedCookieLifetime(verified, RECEIPT_COOKIE_MAX_AGE_SECONDS, nowMs)
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

// --- Upstream Medusa Request Helpers (Guest + Optional Verified Customer Bearer) ---

type MedusaCallOptions = BffRuntimeOptions & {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  stateless?: boolean
  body?: unknown
  extraHeaders?: Record<string, string>
} & (
  | { authMode: 'none' }
  | { authMode: 'optional' | 'required'; authContext: RequestAuthContext }
)

interface MedusaCallResult {
  status: number
  ok: boolean
  body: Record<string, unknown>
  retryAfter: string | null
}

function buildForwardedHeaders(
  request: Request,
  extra: Record<string, string> = {}
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...extra,
  }
  const forwardedFor = request.headers.get('x-forwarded-for')?.trim()
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) headers['x-real-ip'] = realIp
  const cf = process.env.TRUST_CF_CONNECTING_IP === 'true' && request.headers.get('cf-connecting-ip')?.trim()
  if (cf) headers['x-forwarded-for'] = cf
  const userAgent = request.headers.get('user-agent')?.trim()
  if (userAgent) headers['user-agent'] = userAgent
  return headers
}

async function fetchJsonBounded(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs = UPSTREAM_FETCH_TIMEOUT_MS,
  maxBytes = MAX_UPSTREAM_PROXY_RESPONSE_BYTES
): Promise<{ status: number; ok: boolean; headers: Headers; body: Record<string, unknown> }> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  try {
    const res = await fetchImpl(url, {
      ...init,
      signal: controller.signal,
      cache: 'no-store',
    })
    const text = await readBoundedText(res, maxBytes, {
      signal: controller.signal,
      isTimedOut: () => timedOut,
    })

    let body: Record<string, unknown> = {}
    if (text) {
      try {
        const parsed = JSON.parse(text)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>
        }
      } catch {
        body = {}
      }
    }
    return { status: res.status, ok: res.ok, headers: res.headers, body }
  } catch (err) {
    if (timedOut || err instanceof UpstreamTimeoutError) {
      throw new Error('UPSTREAM_TIMEOUT')
    }
    if (err instanceof UpstreamResponseTooLargeError) {
      throw new Error('UPSTREAM_TOO_LARGE')
    }
    throw err
  } finally {
    clearTimeout(timer)
  }
}

async function callMedusaStore(
  request: Request,
  options: MedusaCallOptions
): Promise<MedusaCallResult> {
  const configResult = resolveBffUpstreamConfig(options.env)
  if (!configResult.ok) {
    return {
      status: 503,
      ok: false,
      body: {
        code: 'BFF_CONFIG_UNAVAILABLE',
        message: 'Store API publishable key is not configured.',
      },
      retryAfter: null,
    }
  }

  const { backendUrl, publishableKey } = configResult.config
  const fetchImpl = options.fetchImpl ?? fetch
  const authMode = options.authMode
  const secure = isSecureCookieRequest(request, options.env)
  const nowFn = options.nowMs ?? Date.now

  const authContext = authMode === 'none' ? null : options.authContext

  if (
    authContext &&
    authMode === 'required' &&
    !authContext.accessToken &&
    !authContext.refreshToken
  ) {
    return {
      status: 401,
      ok: false,
      body: {
        code: 'AUTH_REQUIRED',
        message: 'Please sign in to continue.',
      },
      retryAfter: null,
    }
  }

  const doRefresh = async (): Promise<MedusaCallResult | null> => {
    if (!authContext) return null
    if (!authContext.refreshToken) {
      authContext.accessToken = null
      authContext.sessionCleared = true
      authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
        secure,
        env: options.env,
      })
      return {
        status: 401,
        ok: false,
        body: {
          code: 'SESSION_REVOKED',
          message: 'Your session has expired. Please sign in again.',
        },
        retryAfter: null,
      }
    }
    authContext.didRefresh = true
    const refreshed = await refreshWithSingleFlight(
      authContext.refreshToken,
      authContext.deviceId,
      request,
      options
    )
    if (!refreshed.ok) {
      if (refreshed.clearCookies) {
        authContext.accessToken = null
        authContext.refreshToken = null
        authContext.sessionCleared = true
        authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
          secure,
          env: options.env,
        })
      }
      return {
        status: refreshed.status,
        ok: false,
        body: {
          code: refreshed.code,
          message: refreshed.message,
        },
        retryAfter: refreshed.retryAfter ?? null,
      }
    }
    authContext.accessToken = refreshed.access_token
    authContext.refreshToken = refreshed.refresh_token
    authContext.deviceId = refreshed.device_id
    authContext.setCookies = buildAuthSetCookieHeaders(refreshed, {
      secure,
      nowMs: nowFn(),
    })
    return null
  }

  if (
    authContext &&
    !authContext.accessToken &&
    authContext.refreshToken &&
    !authContext.didRefresh
  ) {
    const refreshFailure = await doRefresh()
    if (refreshFailure) return refreshFailure
  }

  const sendOnce = async () => {
    const hasBody = options.body !== undefined
    const bearerToken = authContext?.accessToken ?? null
    const headers = buildForwardedHeaders(request, {
      'x-publishable-api-key': publishableKey,
      ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(options.extraHeaders ?? {}),
    })

    return fetchJsonBounded(
      fetchImpl,
      `${backendUrl}${options.path}`,
      {
        method: options.method,
        ...(options.stateless && { credentials: 'omit' as const, redirect: 'error' as const }),
        headers,
        ...(hasBody ? { body: JSON.stringify(options.body) } : {}),
      },
      options.timeoutMs ?? CART_UPSTREAM_TIMEOUT_MS,
      options.maxResponseBytes ?? MAX_UPSTREAM_PROXY_RESPONSE_BYTES
    )
  }

  try {
    let res = await sendOnce()
    if (
      authContext &&
      (authContext.accessToken || authContext.refreshToken) &&
      isSessionAuth401(res.status, res.body) &&
      res.body.code !== 'SESSION_REVOKED' &&
      !authContext.didRefresh &&
      authContext.refreshToken
    ) {
      const refreshFailure = await doRefresh()
      if (refreshFailure) return refreshFailure
      res = await sendOnce()
    }

    if (
      authContext &&
      (authContext.accessToken || authContext.refreshToken) &&
      isSessionAuth401(res.status, res.body)
    ) {
      authContext.accessToken = null
      authContext.refreshToken = null
      authContext.sessionCleared = true
      authContext.setCookies = buildClearSessionAndCommerceCookieHeaders({
        secure,
        env: options.env,
      })
      return {
        status: 401,
        ok: false,
        body: {
          code:
            typeof res.body.code === 'string' && res.body.code.trim()
              ? res.body.code.trim()
              : 'SESSION_REVOKED',
          message:
            typeof res.body.message === 'string' && res.body.message.trim()
              ? res.body.message.trim()
              : 'Your session has expired. Please sign in again.',
        },
        retryAfter: res.headers.get('retry-after'),
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      body: res.body,
      retryAfter: res.headers.get('retry-after'),
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : ''
    if (msg === 'UPSTREAM_TIMEOUT') {
      return {
        status: 504,
        ok: false,
        body: {
          code: 'UPSTREAM_TIMEOUT',
          message: 'Store service timed out. Please try again.',
        },
        retryAfter: null,
      }
    }
    if (msg === 'UPSTREAM_TOO_LARGE') {
      return {
        status: 502,
        ok: false,
        body: {
          code: 'INVALID_UPSTREAM_RESPONSE',
          message: 'Store service response exceeded size limit.',
        },
        retryAfter: null,
      }
    }
    return {
      status: 503,
      ok: false,
      body: {
        code: 'STORE_UNAVAILABLE',
        message: 'Store service is temporarily unavailable. Please try again.',
      },
      retryAfter: null,
    }
  }
}

// --- Region, Sales Channel & Cart Projection Helpers ---

interface ResolvedCatalogContext {
  region: {
    id: string
    name: string
    currency_code: string
    countries: RegionCountryOption[]
  }
  sales_channel_ids: string[]
  default_sales_channel_id: string
}

const catalogContextCache = new Map<
  string,
  { expiresAt: number; context: ResolvedCatalogContext }
>()

export function resetCartCatalogContextCacheForTests(): void {
  catalogContextCache.clear()
}

function projectRegionCountries(rawCountries: unknown): RegionCountryOption[] {
  if (!Array.isArray(rawCountries)) return []
  const seen = new Set<string>()
  const out: RegionCountryOption[] = []
  for (const entry of rawCountries) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const iso2 =
      typeof rec.iso_2 === 'string' ? rec.iso_2.trim().toUpperCase() : ''
    if (!/^[A-Z]{2}$/.test(iso2) || seen.has(iso2)) continue
    seen.add(iso2)
    const displayName =
      (typeof rec.display_name === 'string' && rec.display_name.trim()) ||
      (typeof rec.name === 'string' && rec.name.trim()) ||
      iso2
    out.push({ iso_2: iso2, display_name: displayName })
  }
  return out.sort((a, b) => {
    if (a.iso_2 === 'US') return -1
    if (b.iso_2 === 'US') return 1
    return a.display_name.localeCompare(b.display_name, 'en')
  })
}

async function resolveCanonicalCatalogContext(
  request: Request,
  options: BffRuntimeOptions
): Promise<
  { ok: true; context: ResolvedCatalogContext } | { ok: false; response: Response }
> {
  const cfg = resolveBffUpstreamConfig(options.env)
  const cacheKey =
    !options.fetchImpl && cfg.ok
      ? `${cfg.config.backendUrl}\0${cfg.config.publishableKey}`
      : null
  const now = (options.nowMs ?? Date.now)()
  if (cacheKey) {
    const cached = catalogContextCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return { ok: true, context: cached.context }
    }
  }

  const res = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: '/store/catalog/context',
    authMode: 'none',
  })
  if (!res.ok) {
    return {
      ok: false,
      response: jsonBffResponse(
        normalizeErrorPayload(
          res.body,
          res.status,
          'USD storefront catalog context is unavailable.'
        ),
        { status: res.status === 404 ? 503 : res.status }
      ),
    }
  }

  const rawRegion =
    res.body.region && typeof res.body.region === 'object' && !Array.isArray(res.body.region)
      ? (res.body.region as Record<string, unknown>)
      : null
  const regionId = typeof rawRegion?.id === 'string' ? rawRegion.id.trim() : ''
  const currencyCode =
    typeof rawRegion?.currency_code === 'string'
      ? rawRegion.currency_code.trim().toLowerCase()
      : ''
  const salesChannelIds = Array.isArray(res.body.sales_channel_ids)
    ? res.body.sales_channel_ids
        .filter(
          (id): id is string =>
            typeof id === 'string' && SAFE_SALES_CHANNEL_PATTERN.test(id.trim())
        )
        .map((id) => id.trim())
    : []
  const defaultChannel =
    typeof res.body.default_sales_channel_id === 'string' &&
    SAFE_SALES_CHANNEL_PATTERN.test(res.body.default_sales_channel_id.trim())
      ? res.body.default_sales_channel_id.trim()
      : ''

  if (!regionId || currencyCode !== 'usd' || !defaultChannel || salesChannelIds.length === 0) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'CATALOG_CONTEXT_NOT_FOUND',
          message: 'USD storefront region or sales channel is unavailable.',
        },
        { status: 503 }
      ),
    }
  }

  const context: ResolvedCatalogContext = {
    region: {
      id: regionId,
      name:
        typeof rawRegion?.name === 'string' && rawRegion.name.trim()
          ? rawRegion.name.trim()
          : 'United States',
      currency_code: currencyCode,
      countries: projectRegionCountries(rawRegion?.countries),
    },
    sales_channel_ids: salesChannelIds,
    default_sales_channel_id: defaultChannel,
  }
  if (cacheKey) {
    catalogContextCache.set(cacheKey, {
      expiresAt: now + REGION_CACHE_TTL_MS,
      context,
    })
  }
  return { ok: true, context }
}

function projectAddress(raw: unknown): StorefrontCartAddress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const out: StorefrontCartAddress = {
    first_name: typeof r.first_name === 'string' ? r.first_name.trim() : '',
    last_name: typeof r.last_name === 'string' ? r.last_name.trim() : '',
    company: typeof r.company === 'string' ? r.company.trim() : '',
    address_1: typeof r.address_1 === 'string' ? r.address_1.trim() : '',
    address_2: typeof r.address_2 === 'string' ? r.address_2.trim() : '',
    city: typeof r.city === 'string' ? r.city.trim() : '',
    province: typeof r.province === 'string' ? r.province.trim() : '',
    postal_code: typeof r.postal_code === 'string' ? r.postal_code.trim() : '',
    country_code:
      typeof r.country_code === 'string' ? r.country_code.trim().toUpperCase() : '',
    phone: typeof r.phone === 'string' ? r.phone.trim() : '',
  }
  const hasAny = Object.values(out).some((v) => v.length > 0)
  return hasAny ? out : null
}

function formatCentsToMajorDecimal(cents: number): string {
  const safe = Math.max(0, Math.round(cents))
  const whole = Math.trunc(safe / 100)
  const frac = String(safe % 100).padStart(2, '0')
  return `${whole}.${frac}`
}

export function projectStorefrontCart(
  rawCart: Record<string, unknown>,
  fallbackCountries: RegionCountryOption[] = []
): StorefrontCartView {
  const rawItems = Array.isArray(rawCart.items) ? rawCart.items : []
  const items: StorefrontCartLineItem[] = []
  let preDiscountCentsFromLines = 0
  let itemCount = 0

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue
    const item = entry as Record<string, unknown>
    const id = typeof item.id === 'string' ? item.id : ''
    const variantId = typeof item.variant_id === 'string' ? item.variant_id : ''
    if (!id || !variantId) continue
    const quantity = Math.max(0, Math.trunc(Number(item.quantity) || 0))
    const unitPrice = safeStorefrontAmount(item.unit_price, '0.00')
    const unitCents = parseMajorToCents(unitPrice, { allowZero: true }) ?? 0
    const lineCents = unitCents * quantity
    preDiscountCentsFromLines += lineCents
    itemCount += quantity

    const compareAtRaw = item.compare_at_unit_price
    const compareAt =
      compareAtRaw !== null && compareAtRaw !== undefined
        ? safeStorefrontAmount(compareAtRaw, '')
        : null

    const productRec =
      item.product && typeof item.product === 'object'
        ? (item.product as Record<string, unknown>)
        : null

    const productHandle =
      (typeof item.product_handle === 'string' && item.product_handle.trim()) ||
      (typeof productRec?.handle === 'string' && productRec.handle.trim()) ||
      null

    const productTitle =
      (typeof item.product_title === 'string' && item.product_title.trim()) ||
      (typeof item.title === 'string' && item.title.trim()) ||
      '365D4U Jewelry'

    const variantTitle =
      typeof item.variant_title === 'string' &&
      item.variant_title.trim() &&
      item.variant_title.trim().toLowerCase() !== 'default variant'
        ? item.variant_title.trim()
        : null

    const variantSku =
      typeof item.variant_sku === 'string' && item.variant_sku.trim()
        ? item.variant_sku.trim()
        : null

    const rawThumb =
      (typeof item.thumbnail === 'string' && item.thumbnail) ||
      (typeof productRec?.thumbnail === 'string' && productRec.thumbnail) ||
      null

    items.push({
      id,
      product_id:
        typeof item.product_id === 'string' ? item.product_id : null,
      product_handle: productHandle,
      product_title: productTitle,
      variant_id: variantId,
      variant_title: variantTitle,
      variant_sku: variantSku,
      title:
        typeof item.title === 'string' && item.title.trim()
          ? item.title.trim()
          : productTitle,
      thumbnail: toSafeImageUrl(rawThumb),
      quantity,
      unit_price: unitPrice,
      compare_at_unit_price: compareAt && compareAt !== '0.00' ? compareAt : null,
      line_total: formatCentsToMajorDecimal(lineCents),
    })
  }

  const rawPromotions = Array.isArray(rawCart.promotions)
    ? rawCart.promotions
    : []
  const promotions: StorefrontCartPromotion[] = []
  const seenPromoCodes = new Set<string>()
  for (const entry of rawPromotions) {
    if (!entry || typeof entry !== 'object') continue
    const promo = entry as Record<string, unknown>
    const code = typeof promo.code === 'string' ? promo.code.trim() : ''
    if (!code || seenPromoCodes.has(code.toUpperCase())) continue
    seenPromoCodes.add(code.toUpperCase())
    promotions.push({
      ...(typeof promo.id === 'string' ? { id: promo.id } : {}),
      code,
      ...(typeof promo.is_automatic === 'boolean'
        ? { is_automatic: promo.is_automatic }
        : {}),
    })
  }

  const rawShippingMethods = Array.isArray(rawCart.shipping_methods)
    ? rawCart.shipping_methods
    : []
  const shippingMethods: StorefrontCartShippingMethod[] = []
  for (const entry of rawShippingMethods) {
    if (!entry || typeof entry !== 'object') continue
    const m = entry as Record<string, unknown>
    const optionId =
      typeof m.shipping_option_id === 'string' ? m.shipping_option_id : ''
    if (!optionId) continue
    shippingMethods.push({
      id: typeof m.id === 'string' ? m.id : optionId,
      shipping_option_id: optionId,
      name:
        typeof m.name === 'string' && m.name.trim()
          ? m.name.trim()
          : 'Standard Insured Delivery',
      amount: safeStorefrontAmount(m.amount, '0.00'),
    })
  }

  // Authoritative pre-discount subtotal (voucher-free item subtotal).
  const originalItemSubtotalRaw = rawCart.original_item_subtotal
  let preDiscountCents = preDiscountCentsFromLines
  if (
    originalItemSubtotalRaw !== undefined &&
    originalItemSubtotalRaw !== null
  ) {
    const parsedOriginal = parseMajorToCents(
      safeStorefrontAmount(originalItemSubtotalRaw, ''),
      { allowZero: true }
    )
    if (parsedOriginal !== null) {
      preDiscountCents = parsedOriginal
    }
  }

  const customerRec =
    rawCart.customer && typeof rawCart.customer === 'object'
      ? (rawCart.customer as Record<string, unknown>)
      : null
  const customerId =
    (typeof rawCart.customer_id === 'string' && rawCart.customer_id) ||
    (typeof customerRec?.id === 'string' && customerRec.id) ||
    null

  const regionRec =
    rawCart.region && typeof rawCart.region === 'object'
      ? (rawCart.region as Record<string, unknown>)
      : null
  const regionCountries =
    projectRegionCountries(regionRec?.countries).length > 0
      ? projectRegionCountries(regionRec?.countries)
      : fallbackCountries

  // Compute cart_revision strictly from the RAW unmodified upstream cart BEFORE display
  // projection (preserving exact nullable identifiers, nonblank promo code case/multiplicity,
  // raw quantities, and strict amounts matching `packages/contracts/src/storefront.ts#storefrontCartRevisionPayload`).
  const rawRevisionItems = rawItems.map((entry) => {
    const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    return {
      id: item.id as string | null | undefined,
      variant_id: item.variant_id as string | null | undefined,
      quantity: item.quantity,
      unit_price: item.unit_price,
    }
  })
  const rawRevisionPromotions = rawPromotions.map((entry) => {
    const promo = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    return {
      code: typeof promo.code === 'string' ? promo.code : null,
    }
  })
  const rawRevisionShippingMethods = rawShippingMethods.map((entry) => {
    const m = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    return {
      shipping_option_id: m.shipping_option_id as string | null | undefined,
      amount: m.amount,
    }
  })

  const cartRevision = computeCartRevision({
    id: rawCart.id as string | null | undefined,
    region_id: rawCart.region_id as string | null | undefined,
    sales_channel_id: rawCart.sales_channel_id as string | null | undefined,
    customer_id:
      typeof rawCart.customer_id === 'string' || rawCart.customer_id === null
        ? rawCart.customer_id
        : undefined,
    customer: customerRec
      ? { id: typeof customerRec.id === 'string' ? customerRec.id : undefined }
      : null,
    email:
      typeof rawCart.email === 'string' || rawCart.email === null
        ? rawCart.email
        : undefined,
    currency_code: rawCart.currency_code as string | null | undefined,
    total: rawCart.total,
    shipping_address:
      rawCart.shipping_address && typeof rawCart.shipping_address === 'object'
        ? (rawCart.shipping_address as Record<string, unknown>)
        : null,
    billing_address:
      rawCart.billing_address && typeof rawCart.billing_address === 'object'
        ? (rawCart.billing_address as Record<string, unknown>)
        : null,
    items: rawRevisionItems,
    promotions: rawRevisionPromotions,
    shipping_methods: rawRevisionShippingMethods,
  })

  return {
    id: String(rawCart.id ?? ''),
    region_id: String(rawCart.region_id ?? ''),
    sales_channel_id: String(rawCart.sales_channel_id ?? ''),
    customer_id: customerId,
    email: typeof rawCart.email === 'string' ? rawCart.email : null,
    currency_code: String(rawCart.currency_code ?? 'usd').toLowerCase(),
    items,
    item_count: itemCount,
    promotions,
    shipping_methods: shippingMethods,
    shipping_address: projectAddress(rawCart.shipping_address),
    billing_address: projectAddress(rawCart.billing_address),
    subtotal: safeStorefrontAmount(rawCart.subtotal, '0.00'),
    item_subtotal: safeStorefrontAmount(
      rawCart.item_subtotal ?? rawCart.subtotal,
      '0.00'
    ),
    discount_total: safeStorefrontAmount(rawCart.discount_total, '0.00'),
    shipping_total: safeStorefrontAmount(rawCart.shipping_total, '0.00'),
    tax_total: safeStorefrontAmount(rawCart.tax_total, '0.00'),
    total: safeStorefrontAmount(rawCart.total, '0.00'),
    pre_discount_subtotal: formatCentsToMajorDecimal(preDiscountCents),
    free_intl_shipping_remaining: '0.00',
    cart_revision: cartRevision,
    region_countries: regionCountries,
  }
}

const CART_FETCH_FIELDS = encodeURIComponent('+shipping_methods.name')

function buildClearCartAndCheckoutHeaders(secure: boolean): string[] {
  return [
    buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
    buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure }),
  ]
}

function isStaleAccountCartError(
  request: Request,
  status: number,
  body: Record<string, unknown>
): boolean {
  if (status !== 401) return false
  const code = typeof body.code === 'string' ? body.code.trim() : ''
  if (code !== 'AUTHENTICATION_REQUIRED') return false
  const auth = readAuthCookies(request)
  return !auth.accessToken && !auth.refreshToken
}

function isStaleCartForbidden(
  status: number,
  body: Record<string, unknown>
): boolean {
  return (
    status === 403 &&
    typeof body.code === 'string' &&
    body.code.trim() === 'CART_OWNERSHIP_CONFLICT'
  )
}

interface CartRequestOptions extends BffRuntimeOptions {
  authContext: RequestAuthContext
  recoveryAttempted: boolean
  targetId?: string
  cartCookies: string[]
}

// Finalize once, including validation failures and anonymous catalog errors.
// Revocation clears both auth and commerce cookies and always wins over rotation.
async function runCartRequest(
  request: Request,
  options: BffRuntimeOptions,
  run: (scope: CartRequestOptions) => Promise<Response>
): Promise<Response> {
  const authContext = options.authContext ?? createRequestAuthContext(request)
  const scope: CartRequestOptions = { ...options, authContext, recoveryAttempted: false, cartCookies: [] }
  let response: Response
  try {
    response = await run(scope)
  } catch (error) {
    // Even an unusable projection after a committed rotation needs a response.
    if (!authContext.setCookies.length && !scope.cartCookies.length) throw error
    response = jsonBffResponse(
      { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Please reload your shopping bag and try again.' },
      { status: 502 }
    )
  }
  const headers = response.headers
  const cookies = authContext.sessionCleared
    ? mergeSetCookieHeaders(scope.cartCookies, headers.getSetCookie(), authContext.setCookies)
    : mergeSetCookieHeaders(scope.cartCookies, authContext.setCookies, headers.getSetCookie())
  headers.delete('Set-Cookie')
  for (const cookie of cookies) headers.append('Set-Cookie', cookie)
  return response
}

function cartEndpoint(handler: (request: Request, scope: CartRequestOptions) => Promise<Response>) {
  return (request: Request, options: BffRuntimeOptions = {}) =>
    runCartRequest(request, options, scope => handler(request, scope))
}

function validatedBinding(id: unknown, raw: unknown) {
  const cart = raw as Record<string, unknown> | undefined
  if (
    typeof id !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(id) ||
    !cart || cart.id !== id || cart.completed_at || cart.deleted_at ||
    typeof cart.sales_channel_id !== 'string' || !SAFE_SALES_CHANNEL_PATTERN.test(cart.sales_channel_id) ||
    !Array.isArray(cart.items)
  ) return null
  return { id, channel: cart.sales_channel_id, cart, items: cart.items }
}

function switchCartCookies(request: Request, options: CartRequestOptions, id: string, channel: string) {
  const secret = resolveCookieSigningSecret(request, options.env)!
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()
  return [
    buildSetSignedCookieHeader(CART_COOKIE_NAME, {
      cart_id: id,
      sales_channel_id: channel,
      attempt_epoch: 0,
      updated_at: new Date(nowMs).toISOString(),
      ...buildCookieTimestamps(CART_COOKIE_MAX_AGE_SECONDS, nowMs),
    } satisfies CartCookiePayload, { maxAge: CART_COOKIE_MAX_AGE_SECONDS, secure, secret }),
    buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure }),
  ]
}

function isRetired(res: MedusaCallResult) {
  return res.status === 404 && res.body.code === 'CART_RETIRED'
}

// Only these two explicit pre-workflow rejections are safe to retry. Never
// replay payment, a network failure or the mutation preceding a failed refresh.
async function callCartStore(
  request: Request,
  scope: CartRequestOptions,
  originalId: string,
  call: Pick<MedusaCallOptions, 'method' | 'path' | 'body'>
): Promise<MedusaCallResult> {
  const id = scope.targetId ?? originalId
  const send = (cartId: string) => callMedusaStore(request, {
    ...scope,
    ...call,
    path: call.path === '/shipping-options'
      ? `/store/shipping-options?cart_id=${encodeURIComponent(cartId)}`
      : `/store/carts/${encodeURIComponent(cartId)}${call.path}`,
    authMode: 'optional',
  })
  const result = await send(id)
  if (!isRetired(result) && !(result.status === 409 && result.body.code === 'CART_REFRESH_REQUIRED')) {
    return result
  }
  if (isRetired(result)) scope.cartCookies = []
  if (scope.recoveryAttempted || !scope.authContext.accessToken) return result
  scope.recoveryAttempted = true
  const bound = await callMedusaStore(request, {
    ...scope, method: 'POST', path: `/store/carts/${encodeURIComponent(id)}/customer`,
    body: {}, authMode: 'required',
  })
  if (!bound.ok) return bound
  const target = validatedBinding(bound.body.cart_id, bound.body.cart)
  if (!target || (isRetired(result) && target.id === id)) {
    return { ok: false, status: 502, body: { code: 'INVALID_CART_RESPONSE' }, retryAfter: null }
  }
  scope.targetId = target.id
  if (target.id !== id) scope.cartCookies = switchCartCookies(request, scope, target.id, target.channel)

  // Bind projects the authoritative cart and finishes any pending refresh.
  if ((call.method === 'GET' && call.path.startsWith('?fields=')) || call.path === '/refresh') return bound
  const line = call.path.match(/^\/line-items\/(.+)$/)
  if (line && !target.items.some(item => item?.id === decodeURIComponent(line[1]))) {
    return { ok: false, status: 404, body: { code: 'LINE_ITEM_NOT_FOUND' }, retryAfter: null }
  }
  const retried = await send(target.id)
  if (isRetired(retried)) scope.cartCookies = []
  return retried
}

async function fetchRawCart(
  request: Request,
  cartId: string,
  options: CartRequestOptions
): Promise<
  | { ok: true; cart: Record<string, unknown> }
  | {
      ok: false
      status: number
      body: Record<string, unknown>
      clearCartCookie: boolean
      staleAccountBound: boolean
      ownershipConflict: boolean
    }
> {
  const res = await callCartStore(request, options, cartId, {
    method: 'GET',
    path: `?fields=${CART_FETCH_FIELDS}`,
  })
  if (!res.ok) {
    const staleAccountBound = isStaleAccountCartError(request, res.status, res.body)
    const ownershipConflict = isStaleCartForbidden(res.status, res.body)
    return {
      ok: false,
      status: res.status,
      body: res.body,
      clearCartCookie: (res.status === 404 && res.body.code === 'CART_NOT_FOUND' && !options.recoveryAttempted) || staleAccountBound || ownershipConflict,
      staleAccountBound,
      ownershipConflict,
    }
  }
  const cartObj =
    res.body.cart && typeof res.body.cart === 'object'
      ? (res.body.cart as Record<string, unknown>)
      : null
  if (!cartObj || cartObj.id !== (options.targetId ?? cartId)) {
    return {
      ok: false, status: 502, body: { code: 'INVALID_CART_RESPONSE' },
      clearCartCookie: false, staleAccountBound: false, ownershipConflict: false,
    }
  }
  if (cartObj.completed_at) {
    return {
      ok: false,
      status: 404,
      body: { code: 'CART_NOT_FOUND', message: 'Shopping bag is no longer active.' },
      clearCartCookie: true,
      staleAccountBound: false,
      ownershipConflict: false,
    }
  }
  return { ok: true, cart: cartObj }
}

function projectShippingOptions(
  rawList: unknown,
  currencyCode = 'usd'
): StorefrontShippingOption[] {
  if (!Array.isArray(rawList)) return []
  const out: StorefrontShippingOption[] = []
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue
    const opt = entry as Record<string, unknown>
    const id = typeof opt.id === 'string' ? opt.id.trim() : ''
    const name = typeof opt.name === 'string' ? opt.name.trim() : ''
    if (!id || !name) continue

    // Strictly require a finite numeric amount (NEVER substitute $0 for missing/null amount!).
    let numericAmount: number | null = null
    if (typeof opt.amount === 'number' && Number.isFinite(opt.amount) && opt.amount >= 0) {
      numericAmount = opt.amount
    } else if (
      opt.amount === undefined &&
      opt.calculated_price &&
      typeof opt.calculated_price === 'object'
    ) {
      const calc = (opt.calculated_price as Record<string, unknown>).calculated_amount
      if (typeof calc === 'number' && Number.isFinite(calc) && calc >= 0) {
        numericAmount = calc
      }
    }
    if (numericAmount === null) continue

    const amountStr = safeStorefrontAmount(numericAmount, '')
    if (!amountStr) continue
    out.push({
      id,
      name,
      amount: amountStr,
      currency_code: currencyCode.toLowerCase(),
      is_free: amountStr === '0.00',
    })
  }
  return out
}

function parseOptionalAttributionField(
  raw: unknown
): { ok: true; value?: AttributionV1 } | { ok: false; response: Response } {
  if (raw === undefined || raw === null) {
    return { ok: true }
  }
  try {
    const parsed = parseAttributionV1(raw)
    if (!parsed.first_touch && !parsed.last_touch) {
      return { ok: true }
    }
    return { ok: true, value: parsed }
  } catch (err) {
    const message =
      err instanceof AttributionInputError ? err.message : 'Invalid attribution'
    return {
      ok: false,
      response: jsonBffResponse({ code: 'INVALID_INPUT', message }, { status: 400 }),
    }
  }
}

function cookieSecretUnavailableResponse(): Response {
  return jsonBffResponse(
    {
      code: 'COOKIE_SECRET_UNAVAILABLE',
      message: 'Storefront session configuration is unavailable.',
    },
    { status: 503 }
  )
}

function isConfirmedSessionRevocation(
  request: Request,
  status: number,
  body: Record<string, unknown>
): boolean {
  if (status !== 401) return false
  const authCookies = readAuthCookies(request)
  if (!authCookies.accessToken && !authCookies.refreshToken) return false
  return body.code === 'SESSION_REVOKED' || isSessionAuth401(status, body)
}

function buildSessionRevokedResponse(
  secure: boolean,
  env?: Record<string, string | undefined>
): Response {
  const message = 'Your session has ended. Please sign in again.'
  return jsonBffResponse(
    {
      code: 'SESSION_REVOKED',
      revoked: true,
      message,
      error: message,
    },
    {
      status: 401,
      setCookies: buildClearSessionAndCommerceCookieHeaders({ secure, env }),
    }
  )
}

function normalizeErrorPayload(
  body: Record<string, unknown>,
  status: number,
  fallbackMessage: string
): Record<string, unknown> {
  const code =
    typeof body.code === 'string' && body.code.trim()
      ? body.code.trim()
      : typeof body.type === 'string' && body.type.trim()
        ? body.type.trim().toUpperCase()
        : `HTTP_${status}`
  const message =
    typeof body.message === 'string' && body.message.trim()
      ? body.message.trim()
      : fallbackMessage
  return {
    code,
    message,
    ...(typeof body.cart_revision === 'string' && body.cart_revision
      ? { cart_revision: body.cart_revision }
      : {}),
  }
}

// --- 1. GET & DELETE /account/api/cart ---

export const handleCartGet = cartEndpoint(async (request, options) => {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()

  const cookies = parseCookieHeader(request.headers.get('cookie'))
  // <1ms fast-path: ZERO Medusa calls and ZERO auth refresh when cart cookie is absent!
  if (!cookies[CART_COOKIE_NAME]) {
    return jsonBffResponse({ cart: null }, { status: 200 })
  }

  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { cart: null },
      {
        status: 200,
        setCookies: buildClearCartAndCheckoutHeaders(secure),
      }
    )
  }

  const fetched = await fetchRawCart(request, parsedCartCookie.payload.cart_id, options)
  if (!fetched.ok) {
    if (isConfirmedSessionRevocation(request, fetched.status, fetched.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    if ((fetched.status === 404 && !options.recoveryAttempted) || fetched.staleAccountBound) {
      return jsonBffResponse(
        { cart: null },
        {
          status: 200,
          setCookies: fetched.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
        }
      )
    }
    const extraClear = fetched.ownershipConflict
      ? buildClearCartAndCheckoutHeaders(secure)
      : []
    return jsonBffResponse(
      normalizeErrorPayload(fetched.body, fetched.status, 'Unable to load shopping bag.'),
      { status: fetched.status, setCookies: extraClear }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(fetched.cart) },
    { status: 200 }
  )
})

export async function handleCartDelete(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: false,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()

  const secure = isSecureCookieRequest(request, options.env)
  const setCookies = buildClearCartAndCheckoutHeaders(secure)
  // P2-3: Cart drafts use a dedicated cookie (__Secure-d4u_cart_draft_v1), physically isolated
  // from card/invoice/deposit drafts (__Secure-d4u_checkout_draft_v1). Clearing the cart
  // immediately expires only the cart draft cookie and can NEVER clobber card/invoice drafts.
  setCookies.push(cartDraftCookie(''))
  return jsonBffResponse(
    { cleared: true },
    {
      status: 200,
      setCookies,
    }
  )
}

// --- 2. POST /account/api/cart/items ---

export const handleCartAddItem = cartEndpoint(async (request, options) => {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, [
    'variant_id',
    'quantity',
    'attribution',
    'sales_channel_id',
    'product_handle',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const variantIdCheck = validatePathId(
    typeof bodyResult.body.variant_id === 'string'
      ? bodyResult.body.variant_id
      : '',
    'variant_id'
  )
  if (!variantIdCheck.ok) return variantIdCheck.response

  const qtyRaw = bodyResult.body.quantity
  if (
    typeof qtyRaw !== 'number' ||
    !Number.isInteger(qtyRaw) ||
    qtyRaw < 1 ||
    qtyRaw > 20
  ) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Quantity must be an integer between 1 and 20.' },
      { status: 400 }
    )
  }

  let requestedSalesChannelId: string | null = null
  if (bodyResult.body.sales_channel_id !== undefined && bodyResult.body.sales_channel_id !== null) {
    if (
      typeof bodyResult.body.sales_channel_id !== 'string' ||
      !SAFE_SALES_CHANNEL_PATTERN.test(bodyResult.body.sales_channel_id.trim())
    ) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Invalid sales_channel_id.' },
        { status: 400 }
      )
    }
    requestedSalesChannelId = bodyResult.body.sales_channel_id.trim()
  }

  let requestedProductHandle: string | null = null
  if (bodyResult.body.product_handle !== undefined && bodyResult.body.product_handle !== null) {
    if (
      typeof bodyResult.body.product_handle !== 'string' ||
      !SAFE_PRODUCT_HANDLE_PATTERN.test(bodyResult.body.product_handle.trim())
    ) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Invalid product_handle.' },
        { status: 400 }
      )
    }
    requestedProductHandle = bodyResult.body.product_handle.trim()
  }

  const attrCheck = parseOptionalAttributionField(bodyResult.body.attribution)
  if (!attrCheck.ok) return attrCheck.response

  const existingCookie = readSignedCartCookie(request, secret, nowMs)
  let cartId = existingCookie.payload?.cart_id ?? null
  let cartSalesChannelId = existingCookie.payload?.sales_channel_id ?? null
  let regionCountries: RegionCountryOption[] = []
  let createdNewCart = false

  // Verify existing cart is still active (not completed/deleted) before adding
  if (cartId) {
    const probe = await fetchRawCart(request, cartId, options)
    if (!probe.ok) {
      if (isConfirmedSessionRevocation(request, probe.status, probe.body)) {
        return buildSessionRevokedResponse(secure, options.env)
      }
      if (probe.status === 404 && probe.body.code === 'CART_NOT_FOUND' && !options.recoveryAttempted) {
        cartId = null
        cartSalesChannelId = null
      } else if (probe.staleAccountBound || probe.ownershipConflict) {
        return jsonBffResponse(
          normalizeErrorPayload(
            probe.body,
            probe.status,
            probe.ownershipConflict
              ? 'This shopping bag belongs to another account. Please start a fresh bag.'
              : 'Your previous account shopping bag requires signing in again.'
          ),
          {
            status: probe.status,
            setCookies: buildClearCartAndCheckoutHeaders(secure),
          }
        )
      } else {
        return jsonBffResponse(
          normalizeErrorPayload(probe.body, probe.status, 'Unable to access shopping bag.'),
          { status: probe.status }
        )
      }
    } else {
      const existingChannel =
        typeof probe.cart.sales_channel_id === 'string' &&
        SAFE_SALES_CHANNEL_PATTERN.test(probe.cart.sales_channel_id.trim())
          ? probe.cart.sales_channel_id.trim()
          : cartSalesChannelId
      cartSalesChannelId = existingChannel
      if (
        requestedSalesChannelId &&
        existingChannel &&
        requestedSalesChannelId !== existingChannel
      ) {
        return jsonBffResponse(
          {
            code: 'CART_SALES_CHANNEL_MISMATCH',
            message:
              'This piece is fulfilled through a different storefront channel than your current shopping bag. Please complete or clear your current bag first.',
          },
          { status: 409 }
        )
      }
    }
  }

  if (!cartId) {
    const contextResult = await resolveCanonicalCatalogContext(request, options)
    if (!contextResult.ok) return contextResult.response
    const ctx = contextResult.context
    regionCountries = ctx.region.countries

    let resolvedChannel = requestedSalesChannelId
    if (resolvedChannel && !ctx.sales_channel_ids.includes(resolvedChannel)) {
      return jsonBffResponse(
        {
          code: 'CART_SALES_CHANNEL_MISMATCH',
          message: 'Selected product channel is not enabled for this storefront.',
        },
        { status: 409 }
      )
    }

    if (!resolvedChannel && requestedProductHandle) {
      const detailRes = await callMedusaStore(request, {
        ...options,
        method: 'GET',
        path: `/store/catalog/products/${encodeURIComponent(requestedProductHandle)}`,
        authMode: 'none',
      })
      const detailProd =
        detailRes.ok &&
        detailRes.body.product &&
        typeof detailRes.body.product === 'object'
          ? (detailRes.body.product as Record<string, unknown>)
          : null
      const candidateChannel =
        typeof detailProd?.sales_channel_id === 'string'
          ? detailProd.sales_channel_id.trim()
          : ''
      if (candidateChannel && ctx.sales_channel_ids.includes(candidateChannel)) {
        resolvedChannel = candidateChannel
      }
    }

    const chosenSalesChannelId = resolvedChannel ?? ctx.default_sales_channel_id

    const createPayload: Record<string, unknown> = {
      region_id: ctx.region.id,
      sales_channel_id: chosenSalesChannelId,
      ...(attrCheck.value
        ? { metadata: { d4u_attribution_v1: attrCheck.value } }
        : {}),
    }
    const created = await callMedusaStore(request, {
      ...options,
      method: 'POST',
      path: '/store/carts',
      body: createPayload,
      authMode: 'optional',
    })
    if (!created.ok) {
      if (isConfirmedSessionRevocation(request, created.status, created.body)) {
        return buildSessionRevokedResponse(secure, options.env)
      }
      return jsonBffResponse(
        normalizeErrorPayload(created.body, created.status, 'Unable to create shopping bag.'),
        { status: created.status }
      )
    }
    const createdCart =
      created.body.cart && typeof created.body.cart === 'object'
        ? (created.body.cart as Record<string, unknown>)
        : null
    if (!createdCart || typeof createdCart.id !== 'string' || !/^[A-Za-z0-9_-]{4,128}$/.test(createdCart.id)) {
      return jsonBffResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Created cart is missing an ID.' },
        { status: 502 }
      )
    }
    cartId = createdCart.id
    cartSalesChannelId =
      typeof createdCart.sales_channel_id === 'string' &&
      SAFE_SALES_CHANNEL_PATTERN.test(createdCart.sales_channel_id.trim())
        ? createdCart.sales_channel_id.trim()
        : chosenSalesChannelId
    createdNewCart = true
  }

  const addRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: '/line-items',
    body: {
      variant_id: variantIdCheck.value,
      quantity: qtyRaw,
    },
  })
  if (!addRes.ok) {
    if (isConfirmedSessionRevocation(request, addRes.status, addRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      !createdNewCart &&
      (isStaleCartForbidden(addRes.status, addRes.body) ||
        isStaleAccountCartError(request, addRes.status, addRes.body))
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(addRes.body, addRes.status, 'Unable to add item to bag.'),
      { status: addRes.status, setCookies: extraClear }
    )
  }

  // A late response on an existing bag must not overwrite a concurrent bind.
  if (createdNewCart && (!options.targetId || options.targetId === cartId) && cartSalesChannelId) {
    options.cartCookies = switchCartCookies(request, options, cartId, cartSalesChannelId)
  }

  const refreshRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: '/refresh',
    body: {},
  })
  if (!refreshRes.ok) {
    if (isConfirmedSessionRevocation(request, refreshRes.status, refreshRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(
          refreshRes.body,
          refreshRes.status,
          'Item was added, but we could not refresh bag totals. Please reload your bag.'
        ),
        cart_mutated: true,
      },
      {
        status: refreshRes.status,
      }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  if (!finalCart.ok) {
    if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(
          finalCart.body,
          finalCart.status,
          'Item was added, but we could not read back your shopping bag. Please reload your bag.'
        ),
        cart_mutated: true,
      },
      {
        status: finalCart.status,
      }
    )
  }

  return jsonBffResponse({ cart: projectStorefrontCart(finalCart.cart, regionCountries) })
})

// --- 3. PATCH & DELETE /account/api/cart/items/[lineId] ---

export async function handleCartUpdateItem(
  request: Request,
  params: { lineId?: string },
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return runCartRequest(request, options, scope => handleCartUpdateItemScoped(request, params, scope))
}

async function handleCartUpdateItemScoped(
  request: Request,
  params: { lineId?: string },
  options: CartRequestOptions
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)

  const lineIdCheck = validatePathId(params.lineId, 'lineId')
  if (!lineIdCheck.ok) return lineIdCheck.response

  const bodyResult = await readAllowedJsonBody(request, ['quantity'])
  if (!bodyResult.ok) return bodyResult.response

  const qtyRaw = bodyResult.body.quantity
  if (
    typeof qtyRaw !== 'number' ||
    !Number.isInteger(qtyRaw) ||
    qtyRaw < 0 ||
    qtyRaw > 20
  ) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Quantity must be an integer between 0 and 20.' },
      { status: 400 }
    )
  }

  const nowMs = (options.nowMs ?? Date.now)()
  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Shopping bag not found.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const currentCart = await fetchRawCart(request, cartId, options)
  if (!currentCart.ok) {
    if (isConfirmedSessionRevocation(request, currentCart.status, currentCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      normalizeErrorPayload(currentCart.body, currentCart.status, 'Shopping bag not found.'),
      {
        status: currentCart.status,
        setCookies: currentCart.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  const itemsList = Array.isArray(currentCart.cart.items)
    ? currentCart.cart.items
    : []
  const ownsLine = itemsList.some(
    (item) =>
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).id === lineIdCheck.value
  )
  if (!ownsLine) {
    return jsonBffResponse(
      { code: 'LINE_ITEM_NOT_FOUND', message: 'That item is no longer in your shopping bag.' },
      { status: 404 }
    )
  }

  const mutRes =
    qtyRaw === 0
      ? await callCartStore(request, options, cartId, {
          method: 'DELETE',
          path: `/line-items/${encodeURIComponent(lineIdCheck.value)}`,
        })
      : await callCartStore(request, options, cartId, {
          method: 'POST',
          path: `/line-items/${encodeURIComponent(lineIdCheck.value)}`,
          body: { quantity: qtyRaw },
        })
  if (!mutRes.ok) {
    if (isConfirmedSessionRevocation(request, mutRes.status, mutRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(mutRes.status, mutRes.body) ||
      isStaleAccountCartError(request, mutRes.status, mutRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(mutRes.body, mutRes.status, 'Unable to update item quantity.'),
      { status: mutRes.status, setCookies: extraClear }
    )
  }

  const refreshRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: '/refresh',
    body: {},
  })
  if (!refreshRes.ok) {
    if (isConfirmedSessionRevocation(request, refreshRes.status, refreshRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(refreshRes.status, refreshRes.body) ||
      isStaleAccountCartError(request, refreshRes.status, refreshRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(
          refreshRes.body,
          refreshRes.status,
          'Quantity was updated, but we could not refresh bag totals.'
        ),
        cart_mutated: true,
      },
      { status: refreshRes.status, setCookies: extraClear }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  if (!finalCart.ok) {
    if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        cart_mutated: true,
      },
      {
        status: finalCart.status,
        setCookies: finalCart.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart) },
    { status: 200 }
  )
}

export async function handleCartDeleteItem(
  request: Request,
  params: { lineId?: string },
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return runCartRequest(request, options, scope => handleCartDeleteItemScoped(request, params, scope))
}

async function handleCartDeleteItemScoped(
  request: Request,
  params: { lineId?: string },
  options: CartRequestOptions
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: false,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const lineIdCheck = validatePathId(params.lineId, 'lineId')
  if (!lineIdCheck.ok) return lineIdCheck.response

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Shopping bag not found.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const currentCart = await fetchRawCart(request, cartId, options)
  if (!currentCart.ok) {
    if (isConfirmedSessionRevocation(request, currentCart.status, currentCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      normalizeErrorPayload(currentCart.body, currentCart.status, 'Shopping bag not found.'),
      {
        status: currentCart.status,
        setCookies: currentCart.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  const itemsList = Array.isArray(currentCart.cart.items)
    ? currentCart.cart.items
    : []
  const ownsLine = itemsList.some(
    (item) =>
      item &&
      typeof item === 'object' &&
      (item as Record<string, unknown>).id === lineIdCheck.value
  )
  if (!ownsLine) {
    return jsonBffResponse(
      { code: 'LINE_ITEM_NOT_FOUND', message: 'That item is no longer in your shopping bag.' },
      { status: 404 }
    )
  }

  const delRes = await callCartStore(request, options, cartId, {
    method: 'DELETE',
    path: `/line-items/${encodeURIComponent(lineIdCheck.value)}`,
  })
  if (!delRes.ok) {
    if (isConfirmedSessionRevocation(request, delRes.status, delRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(delRes.status, delRes.body) ||
      isStaleAccountCartError(request, delRes.status, delRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(delRes.body, delRes.status, 'Unable to remove item from bag.'),
      { status: delRes.status, setCookies: extraClear }
    )
  }

  const refreshRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: '/refresh',
    body: {},
  })
  if (!refreshRes.ok) {
    if (isConfirmedSessionRevocation(request, refreshRes.status, refreshRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(refreshRes.status, refreshRes.body) ||
      isStaleAccountCartError(request, refreshRes.status, refreshRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(
          refreshRes.body,
          refreshRes.status,
          'Item was removed, but we could not refresh bag totals.'
        ),
        cart_mutated: true,
      },
      { status: refreshRes.status, setCookies: extraClear }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  if (!finalCart.ok) {
    if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      {
        ...normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        cart_mutated: true,
      },
      {
        status: finalCart.status,
        setCookies: finalCart.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart) },
    { status: 200 }
  )
}

// --- 4. POST & DELETE /account/api/cart/promotions ---

async function handleCartPromotionMutation(
  request: Request,
  action: 'add' | 'remove',
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return runCartRequest(request, options, scope => handleCartPromotionMutationScoped(request, action, scope))
}

async function handleCartPromotionMutationScoped(
  request: Request,
  action: 'add' | 'remove',
  options: CartRequestOptions
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, ['code'])
  if (!bodyResult.ok) return bodyResult.response

  const rawCode =
    typeof bodyResult.body.code === 'string' ? bodyResult.body.code.trim() : ''
  if (!rawCode || !PROMO_CODE_PATTERN.test(rawCode)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please enter a valid promo code.' },
      { status: 400 }
    )
  }

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const promoRes = await callCartStore(request, options, cartId, {
    method: action === 'add' ? 'POST' : 'DELETE',
    path: '/promotions',
    body: { promo_codes: [rawCode] },
  })
  if (!promoRes.ok) {
    if (isConfirmedSessionRevocation(request, promoRes.status, promoRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(promoRes.status, promoRes.body) ||
      isStaleAccountCartError(request, promoRes.status, promoRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(
        promoRes.body,
        promoRes.status,
        action === 'add'
          ? 'That promo code is invalid or cannot be applied.'
          : 'Unable to remove promo code.'
      ),
      { status: promoRes.status, setCookies: extraClear }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  if (!finalCart.ok) {
    if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      {
        status: finalCart.status,
        setCookies: finalCart.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  const projected = projectStorefrontCart(finalCart.cart)
  if (action === 'add') {
    const applied = projected.promotions.some(
      (p) => p.code.toLowerCase() === rawCode.toLowerCase()
    )
    if (!applied) {
      return jsonBffResponse(
        {
          code: 'PROMO_CODE_INVALID',
          message: 'That promo code is invalid or does not apply to your bag.',
          cart: projected,
        },
        { status: 400 }
      )
    }
  }

  return jsonBffResponse({ cart: projected }, { status: 200 })
}

export async function handleCartAddPromotion(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return handleCartPromotionMutation(request, 'add', options)
}

export async function handleCartRemovePromotion(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return handleCartPromotionMutation(request, 'remove', options)
}

// --- 5. POST /account/api/cart/bind (Authenticated-Only) ---

export const handleCartBind = cartEndpoint(async (request, options) => {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, [])
  if (!bodyResult.ok) return bodyResult.response

  const authCookies = readAuthCookies(request)
  if (!authCookies.accessToken && !authCookies.refreshToken) {
    return jsonBffResponse(
      { code: 'AUTH_REQUIRED', message: 'Please sign in to attach your bag.' },
      { status: 401 }
    )
  }

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  const cartId = parsedCartCookie.payload?.cart_id

  const activeCart = () => callMedusaStore(request, {
    ...options, method: 'GET', path: '/store/customers/me/active-cart', authMode: 'required',
  })
  let restoring = !cartId
  options.recoveryAttempted = true
  let bindRes = cartId ? await callMedusaStore(request, {
    ...options, method: 'POST', path: `/store/carts/${encodeURIComponent(cartId)}/customer`,
    body: {}, authMode: 'required',
  }) : await activeCart()
  if (cartId && bindRes.status === 404 && bindRes.body.code === 'CART_NOT_FOUND') {
    restoring = true
    bindRes = await activeCart()
  }
  if (!bindRes.ok) {
    if (isConfirmedSessionRevocation(request, bindRes.status, bindRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(bindRes.status, bindRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(
        bindRes.body,
        bindRes.status,
        'Unable to attach this shopping bag to your account.'
      ),
      { status: bindRes.status, setCookies: extraClear }
    )
  }

  const result = bindRes.body
  if (restoring && result.cart_id === null && result.cart === null) {
    return jsonBffResponse(
      { cart_id: null, cart: null, bound: false, merged: false },
      {
        status: 200,
        setCookies: parsedCartCookie.present ? buildClearCartAndCheckoutHeaders(secure) : [],
      }
    )
  }

  // Older deployments returned only { cart }. Keep the legacy projection
  // fetch on the same refresh context until all backends return cart_id.
  let raw = result.cart as Record<string, unknown> | undefined
  if (!restoring && cartId && result.cart_id === undefined) {
    const legacy = await fetchRawCart(request, cartId, options)
    if (!legacy.ok) {
      if (isConfirmedSessionRevocation(request, legacy.status, legacy.body)) {
        return buildSessionRevokedResponse(secure, options.env)
      }
      return jsonBffResponse(
        normalizeErrorPayload(legacy.body, legacy.status, 'Unable to refresh shopping bag.'),
        { status: legacy.status, setCookies: legacy.clearCartCookie ? buildClearCartAndCheckoutHeaders(secure) : [] }
      )
    }
    raw = legacy.cart
  }
  const target = validatedBinding(!restoring && result.cart_id === undefined ? cartId : result.cart_id, raw)
  if (!target) {
    return jsonBffResponse(
      { code: 'INVALID_CART_RESPONSE', message: 'Unable to load shopping bag.' },
      { status: 502 }
    )
  }
  if (target.id !== cartId) {
    options.cartCookies = switchCartCookies(request, options, target.id, target.channel)
  }
  return jsonBffResponse(
    {
      cart_id: target.id,
      cart: projectStorefrontCart(target.cart),
      bound: true,
      merged: result.merged === true,
      merged_from_cart_id: result.merged_from_cart_id ?? null,
      merge_summary: result.merge_summary,
    },
    { status: 200 }
  )
})

// --- 6. POST /account/api/checkout/address ---

const ADDRESS_ALLOWED_KEYS = [
  'first_name',
  'last_name',
  'company',
  'address_1',
  'address_2',
  'city',
  'province',
  'postal_code',
  'country_code',
  'phone',
] as const

function validateCheckoutAddressInput(
  raw: unknown,
  label: string,
  allowedCountries: Set<string>,
  shippingOnly = false
):
  | { ok: true; value: Record<string, string> }
  | { ok: false; message: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, message: `Please provide a complete ${label}.` }
  }
  const rec = raw as Record<string, unknown>
  for (const key of Object.keys(rec)) {
    if (!(ADDRESS_ALLOWED_KEYS as readonly string[]).includes(key)) {
      return { ok: false, message: `Unsupported ${label} field: ${key}` }
    }
  }
  const allowedList = [...allowedCountries].map((iso_2) => ({ iso_2 }))
  if (rec.company !== undefined && rec.company !== null && rec.company !== '') {
    if (
      typeof rec.company !== 'string' ||
      /[\u0000-\u001f\u007f]/.test(rec.company) ||
      codePointLength(rec.company.trim()) > 200
    ) {
      return { ok: false, message: 'Enter a valid company name.' }
    }
  }

  const trimStr = (key: (typeof ADDRESS_ALLOWED_KEYS)[number]) =>
    typeof rec[key] === 'string' ? rec[key].trim() : ''

  if (shippingOnly) {
    const countryErr = validatePaymentCountryCode(rec.country_code, {
      allowedCountries: allowedList,
    })
    if (countryErr) return { ok: false, message: countryErr }
    const country_code = trimStr('country_code').toLowerCase()
    const cityErr = validatePaymentCity(rec.city)
    if (cityErr) return { ok: false, message: cityErr }
    const provinceErr = validatePaymentProvince(rec.province, country_code)
    if (provinceErr) return { ok: false, message: provinceErr }
    const usOrCa = country_code === 'us' || country_code === 'ca'
    const postalErr = validatePaymentPostalCode(rec.postal_code, country_code, {
      required: usOrCa,
    })
    if (postalErr) return { ok: false, message: postalErr }
    return {
      ok: true,
      value: {
        city: trimStr('city'),
        province: trimStr('province'),
        postal_code: trimStr('postal_code'),
        country_code,
      },
    }
  }

  const errors = validatePaymentAddress(rec, {
    postalRequiredMode: 'us_ca',
    allowedCountries: allowedList,
  })
  const firstError = Object.values(errors).find(Boolean)
  if (firstError) {
    return { ok: false, message: firstError }
  }

  const normalizedCountry = trimStr('country_code').toLowerCase()
  const rawPhone = trimStr('phone')
  const normalizedPhone = normalizePaymentPhoneToE164(rawPhone, normalizedCountry) ?? rawPhone

  return {
    ok: true,
    value: {
      city: trimStr('city'),
      province: trimStr('province'),
      postal_code: trimStr('postal_code'),
      country_code: normalizedCountry,
      first_name: trimStr('first_name'),
      last_name: trimStr('last_name'),
      company: trimStr('company'),
      address_1: trimStr('address_1'),
      address_2: trimStr('address_2'),
      phone: normalizedPhone,
    },
  }
}

export const handleCheckoutAddress = cartEndpoint(async (request, options) => {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, [
    'email',
    'shipping_only',
    'shipping_address',
    'billing_address',
    'same_as_shipping',
    'order_note',
    'order_notification_consent',
    'attribution',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const shippingOnly = bodyResult.body.shipping_only === true
  if ('shipping_only' in bodyResult.body && (!shippingOnly ||
      Object.keys(bodyResult.body).some(key => key !== 'shipping_only' && key !== 'shipping_address'))) {
    return jsonBffResponse({ code: 'INVALID_INPUT', message: 'Invalid delivery request.' }, { status: 400 })
  }
  if (!shippingOnly) {
    const emailErr = validatePaymentEmail(bodyResult.body.email)
    if (emailErr) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: emailErr },
        { status: 400 }
      )
    }
  }
  const rawEmail =
    typeof bodyResult.body.email === 'string'
      ? bodyResult.body.email.trim().toLowerCase()
      : ''

  const sameAsShipping =
    bodyResult.body.same_as_shipping === undefined
      ? true
      : bodyResult.body.same_as_shipping
  if (typeof sameAsShipping !== 'boolean') {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Invalid same_as_shipping flag.' },
      { status: 400 }
    )
  }

  const attrCheck = parseOptionalAttributionField(bodyResult.body.attribution)
  if (!attrCheck.ok) return attrCheck.response

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const contextResult = await resolveCanonicalCatalogContext(request, options)
  if (!contextResult.ok) return contextResult.response

  const allowedCountryCodes = new Set(
    contextResult.context.region.countries.map((c) => c.iso_2.toLowerCase())
  )

  const shippingCheck = validateCheckoutAddressInput(
    bodyResult.body.shipping_address,
    'shipping address',
    allowedCountryCodes,
    shippingOnly
  )
  if (!shippingCheck.ok) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: shippingCheck.message },
      { status: 400 }
    )
  }

  let billingValue = shippingCheck.value
  if (!sameAsShipping) {
    const billingCheck = validateCheckoutAddressInput(
      bodyResult.body.billing_address,
      'billing address',
      allowedCountryCodes
    )
    if (!billingCheck.ok) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: billingCheck.message },
        { status: 400 }
      )
    }
    billingValue = billingCheck.value
  }

  const orderNote = bodyResult.body.order_note
  if (orderNote !== undefined && (typeof orderNote !== 'string' || orderNote.length > 500 || /[<>\u0000]/.test(orderNote))) {
    return jsonBffResponse({ code: 'INVALID_INPUT', message: 'Please check your order note.' }, { status: 400 })
  }
  const rawOrderConsent = bodyResult.body.order_notification_consent
  if (rawOrderConsent !== undefined && typeof rawOrderConsent !== 'boolean') {
    return jsonBffResponse({ code: 'INVALID_INPUT', message: 'Invalid notification preference.' }, { status: 400 })
  }
  const consentMeta =
    typeof rawOrderConsent === 'boolean'
      ? buildOrderNotificationConsentRecord(rawOrderConsent, { sourcePath: '/checkout' })
      : undefined
  const updateBody: Record<string, unknown> = {
    shipping_address: shippingCheck.value,
    ...(!shippingOnly && { email: rawEmail, billing_address: billingValue }),
    ...((attrCheck.value || orderNote !== undefined || consentMeta !== undefined) && { metadata: {
      ...(attrCheck.value && { d4u_attribution_v1: attrCheck.value }),
      ...(typeof orderNote === 'string' && { checkout_note: orderNote.trim() }),
      ...(consentMeta !== undefined && { order_notification_consent: consentMeta }),
    } }),
  }

  const updateRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: `?fields=${CART_FETCH_FIELDS}`,
    body: updateBody,
  })
  if (!updateRes.ok) {
    if (isConfirmedSessionRevocation(request, updateRes.status, updateRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(updateRes.status, updateRes.body) ||
      isStaleAccountCartError(request, updateRes.status, updateRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(updateRes.body, updateRes.status, 'Unable to save checkout address.'),
      { status: updateRes.status, setCookies: extraClear }
    )
  }

  const returnedCart =
    updateRes.body.cart && typeof updateRes.body.cart === 'object'
      ? (updateRes.body.cart as Record<string, unknown>)
      : null

  const shippingRes = await callCartStore(request, options, cartId, { method: 'GET', path: '/shipping-options' })
  if (!shippingRes.ok && isConfirmedSessionRevocation(request, shippingRes.status, shippingRes.body)) {
    return buildSessionRevokedResponse(secure, options.env)
  }

  let cartForProjection = options.targetId && returnedCart?.id !== options.targetId ? null : returnedCart
  if (!cartForProjection) {
    const finalCart = await fetchRawCart(request, cartId, options)
    if (!finalCart.ok) {
      if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
        return buildSessionRevokedResponse(secure, options.env)
      }
      return jsonBffResponse(
        normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        { status: finalCart.status }
      )
    }
    cartForProjection = finalCart.cart
  }

  const projectedCart = projectStorefrontCart(
    cartForProjection,
    contextResult.context.region.countries
  )
  const shippingOptions = shippingRes.ok
    ? projectShippingOptions(
        shippingRes.body.shipping_options,
        projectedCart.currency_code
      )
    : []

  return jsonBffResponse(
    {
      cart: projectedCart,
      shipping_options: shippingOptions,
    },
    { status: 200 }
  )
})

// --- 7. GET & POST /account/api/checkout/shipping ---

export const handleCheckoutShippingGet = cartEndpoint(async (request, options) => {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const res = await callCartStore(request, options, cartId, { method: 'GET', path: '/shipping-options' })
  if (!res.ok) {
    if (isConfirmedSessionRevocation(request, res.status, res.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(res.status, res.body) ||
      isStaleAccountCartError(request, res.status, res.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(res.body, res.status, 'Unable to load shipping options.'),
      { status: res.status, setCookies: extraClear }
    )
  }

  return jsonBffResponse(
    {
      shipping_options: projectShippingOptions(res.body.shipping_options, 'usd'),
    },
    { status: 200 }
  )
})

export const handleCheckoutShippingPost = cartEndpoint(async (request, options) => {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, ['option_id'])
  if (!bodyResult.ok) return bodyResult.response

  const optionIdCheck = validatePathId(
    typeof bodyResult.body.option_id === 'string'
      ? bodyResult.body.option_id
      : '',
    'option_id'
  )
  if (!optionIdCheck.ok) return optionIdCheck.response

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  // Re-verify option_id exists in the current filtered shipping options list (forwarding customer bearer!)
  const optionsRes = await callCartStore(request, options, cartId, { method: 'GET', path: '/shipping-options' })
  if (!optionsRes.ok) {
    if (isConfirmedSessionRevocation(request, optionsRes.status, optionsRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(optionsRes.status, optionsRes.body) ||
      isStaleAccountCartError(request, optionsRes.status, optionsRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(
        optionsRes.body,
        optionsRes.status,
        'Unable to verify shipping options.'
      ),
      { status: optionsRes.status, setCookies: extraClear }
    )
  }
  const currentOptions = projectShippingOptions(
    optionsRes.body.shipping_options,
    'usd'
  )
  if (!currentOptions.some((o) => o.id === optionIdCheck.value)) {
    return jsonBffResponse(
      {
        code: 'SHIPPING_OPTION_UNAVAILABLE',
        message: 'Selected delivery option is no longer available. Please choose another method.',
        shipping_options: currentOptions,
      },
      { status: 409 }
    )
  }

  const addShipRes = await callCartStore(request, options, cartId, {
    method: 'POST',
    path: `/shipping-methods?fields=${CART_FETCH_FIELDS}`,
    body: { option_id: optionIdCheck.value },
  })
  if (!addShipRes.ok) {
    if (isConfirmedSessionRevocation(request, addShipRes.status, addShipRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(addShipRes.status, addShipRes.body) ||
      isStaleAccountCartError(request, addShipRes.status, addShipRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(
        addShipRes.body,
        addShipRes.status,
        'Unable to select shipping method.'
      ),
      { status: addShipRes.status, setCookies: extraClear }
    )
  }

  let cartForProjection =
    addShipRes.body.cart && typeof addShipRes.body.cart === 'object'
      ? (addShipRes.body.cart as Record<string, unknown>)
      : null
  if (!cartForProjection) {
    const finalCart = await fetchRawCart(request, cartId, options)
    if (!finalCart.ok) {
      if (isConfirmedSessionRevocation(request, finalCart.status, finalCart.body)) {
        return buildSessionRevokedResponse(secure, options.env)
      }
      return jsonBffResponse(
        normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        { status: finalCart.status }
      )
    }
    cartForProjection = finalCart.cart
  }

  return jsonBffResponse(
    {
      cart: projectStorefrontCart(cartForProjection),
      shipping_options: currentOptions,
    },
    { status: 200 }
  )
})

// --- 8. GET /account/api/checkout/payment-methods ---

export async function handleCheckoutPaymentMethodsGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()

  const contextResult = await resolveCanonicalCatalogContext(request, options)
  if (!contextResult.ok) return contextResult.response

  const [policyRes, providersRes] = await Promise.all([
    callMedusaStore(request, {
      ...options,
      method: 'GET',
      path: '/store/payment-policy',
      authMode: 'none',
    }),
    callMedusaStore(request, {
      ...options,
      method: 'GET',
      path: `/store/payment-providers?region_id=${encodeURIComponent(contextResult.context.region.id)}`,
      authMode: 'none',
    }),
  ])

  if (!policyRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        policyRes.body,
        policyRes.status,
        'Payment methods are temporarily unavailable.'
      ),
      { status: policyRes.status }
    )
  }
  if (!providersRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        providersRes.body,
        providersRes.status,
        'Payment providers are temporarily unavailable.'
      ),
      { status: providersRes.status }
    )
  }

  const rawRegionProviders = Array.isArray(providersRes.body.payment_providers)
    ? providersRes.body.payment_providers
    : []
  const enabledRegionProviderIds = new Set<string>()
  for (const entry of rawRegionProviders) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    if (typeof rec.id === 'string' && rec.is_enabled !== false) {
      enabledRegionProviderIds.add(rec.id)
    }
  }

  const rawPolicyMethods = Array.isArray(policyRes.body.methods)
    ? policyRes.body.methods
    : []
  const methods: StorefrontPaymentMethodView[] = []
  for (const entry of rawPolicyMethods) {
    if (!entry || typeof entry !== 'object') continue
    const rec = entry as Record<string, unknown>
    const id = typeof rec.id === 'string' ? rec.id : ''
    if (
      !(ALLOWED_STOREFRONT_PROVIDERS as readonly string[]).includes(id)
    ) {
      continue
    }
    const enabled =
      rec.enabled === true && enabledRegionProviderIds.has(id)
    methods.push({
      id: id as StorefrontProviderId,
      label:
        typeof rec.label === 'string' && rec.label.trim()
          ? rec.label.trim()
          : id,
      enabled,
    })
  }

  const rawOcean =
    policyRes.body.ocean && typeof policyRes.body.ocean === 'object'
      ? (policyRes.body.ocean as Record<string, unknown>)
      : {}
  const oceanThreshold =
    typeof rawOcean.threshold === 'number' && Number.isFinite(rawOcean.threshold)
      ? rawOcean.threshold
      : 1000
  const oceanCurrency =
    typeof rawOcean.currency === 'string' && rawOcean.currency.trim()
      ? rawOcean.currency.trim().toLowerCase()
      : 'usd'

  const applepayEnabled =
    policyRes.body.applepay_enabled === true &&
    methods.some(
      (m) =>
        m.id === 'pp_oceanpayment-applepay_oceanpayment' && m.enabled === true
    )

  const responsePayload: StorefrontPaymentMethodsResponse = {
    revision:
      typeof policyRes.body.revision === 'number' ? policyRes.body.revision : 0,
    methods,
    ocean: {
      // Older checkout bundles still read this flag to decide whether to show the limit.
      enabled: false,
      threshold: oceanThreshold,
      currency: oceanCurrency,
    },
    ocean_sandbox: policyRes.body.ocean_sandbox === true,
    applepay_enabled: applepayEnabled,
    ...(applepayEnabled && policyRes.body.applepay_hosted === true && { applepay_hosted: true }),
  }

  return jsonBffResponse(responsePayload, { status: 200 })
}

// --- 9. POST /account/api/checkout/prepare & POST /account/api/checkout/payment ---

async function parseCheckoutPaymentInput(
  request: Request
): Promise<
  | { ok: true; providerId: StorefrontProviderId; cartRevision: string }
  | { ok: false; response: Response }
> {
  // Strictly accept ONLY { provider_id, cart_revision } — reject client amount, return_url, billing_address, etc.
  const bodyResult = await readAllowedJsonBody(request, [
    'provider_id',
    'cart_revision',
  ])
  if (!bodyResult.ok) return bodyResult

  const providerId =
    typeof bodyResult.body.provider_id === 'string'
      ? bodyResult.body.provider_id.trim()
      : ''
  if (!(ALLOWED_STOREFRONT_PROVIDERS as readonly string[]).includes(providerId)) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Unsupported payment provider.' },
        { status: 400 }
      ),
    }
  }

  const cartRevision =
    typeof bodyResult.body.cart_revision === 'string'
      ? bodyResult.body.cart_revision.trim()
      : ''
  if (!SHA256_HEX_PATTERN.test(cartRevision)) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Invalid cart revision.' },
        { status: 400 }
      ),
    }
  }

  return {
    ok: true,
    providerId: providerId as StorefrontProviderId,
    cartRevision,
  }
}

function matchesCheckoutEpoch(cookie: CheckoutCookiePayload, epoch: number, secret: string): boolean {
  if (cookie.attempt_epoch !== undefined) return cookie.attempt_epoch === epoch

  // Older prepares stored the epoch in their derived credentials only. The pre-epoch
  // format used a random idempotency key and belonged to the initial epoch.
  const derived = deriveCheckoutAttemptCredentials(secret, cookie.cart_id, epoch, cookie.cart_revision, cookie.provider_id)
  return cookie.capability_token === derived.capability_token ||
    cookie.idempotency_key === derived.idempotency_key ||
    (epoch === 0 && cookie.idempotency_key.startsWith('chk_idem_'))
}

/**
 * Step 1 of the two-step acknowledged checkout flow (`POST /account/api/checkout/prepare`):
 * Derives deterministic epoch-scoped `(idempotency_key, capability_token)` from the server-only
 * `STOREFRONT_COOKIE_SECRET` + `(cart_id, attempt_epoch, cart_revision, provider_id)` so two
 * simultaneous first `prepare` calls across tabs converge to the exact same credentials.
 * Never overwrites an active unsettled `attempt_ref` binding until backend authoritatively confirms
 * `safe_to_retry === true` for that reference.
 */
export async function handleCheckoutPreparePost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const input = await parseCheckoutPaymentInput(request)
  if (!input.ok) return input.response

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartPayload = parsedCartCookie.payload
  const cartId = cartPayload.cart_id
  const currentEpoch = getCartAttemptEpoch(cartPayload)
  const nowIso = new Date(nowMs).toISOString()

  const existingChk = readSignedCheckoutCookie(request, secret, nowMs).payload
  const sameCart = existingChk?.cart_id === cartId
  const sameEpoch = sameCart && matchesCheckoutEpoch(existingChk, currentEpoch, secret)
  const sameBinding = sameEpoch && existingChk.cart_revision === input.cartRevision &&
    existingChk.provider_id === input.providerId
  if (sameBinding && !existingChk.attempt_ref) {
    return jsonBffResponse({ prepared: true, reused: true }, { status: 200 })
  }

  let targetEpoch = currentEpoch
  let rotatedCartCookieHeader: string | null = null
  let preservedCapabilityToken: string | null = null
  let priorBindings: CheckoutBinding[] = []
  let previousKey: string | undefined

  if (sameCart) {
    if (existingChk.attempt_ref) {
      // Query read-only attempt status before allowing replacement of an existing attempt_ref.
      const statusRes = await callMedusaStore(request, {
        ...options,
        method: 'GET',
        path: `/store/checkout/attempts/${encodeURIComponent(existingChk.attempt_ref)}`,
        extraHeaders: {
          'X-D4U-Checkout-Capability': existingChk.capability_token,
        },
        authMode: 'none',
      })

      if (statusRes.status === 503 && statusRes.body.code === 'PAYPAL_EVIDENCE_UNAVAILABLE') {
        return jsonBffResponse({ code: statusRes.body.code }, { status: 503 })
      }
      let safeToRotate = false
      let canAutoCancel = false
      if (statusRes.status === 200) {
        try {
          const existingView = parseStorefrontCheckoutAttemptView(statusRes.body)
          const sameAttempt =
            existingView.attempt_ref === existingChk.attempt_ref &&
            existingView.cart_id === cartId &&
            existingView.cart_revision === existingChk.cart_revision &&
            existingView.provider_id === existingChk.provider_id
          safeToRotate = sameAttempt && existingView.safe_to_retry === true
          canAutoCancel =
            sameAttempt &&
            (!sameBinding || existingView.state === 'expired') &&
            existingView.safe_to_retry === false &&
            ['awaiting_provider', 'expired', 'initiating', 'verifying'].includes(existingView.state) &&
            !existingView.klarna_approved &&
            !existingView.afterpay_approved
        } catch {
          safeToRotate = false
        }
      }

      // Rotate a confirmed expired reference even when the method and total
      // are unchanged. A lost response then has a fresh acknowledged prepare.
      if (sameBinding && !safeToRotate && !canAutoCancel) {
        return jsonBffResponse({ prepared: true, reused: true }, { status: 200 })
      }
      if (!safeToRotate && canAutoCancel) {
        const cancelRes = await callMedusaStore(request, {
          ...options,
          method: 'POST',
          path: `/store/checkout/attempts/${encodeURIComponent(existingChk.attempt_ref)}/cancel`,
          body: {},
          extraHeaders: {
            'X-D4U-Checkout-Capability': existingChk.capability_token,
          },
          authMode: 'none',
        })
        if (cancelRes.status === 503 && cancelRes.body.code === 'PAYPAL_EVIDENCE_UNAVAILABLE') {
          return jsonBffResponse({ code: cancelRes.body.code }, { status: 503 })
        }
        if (cancelRes.status === 200) {
          try {
            const cancelledView = parseStorefrontCheckoutAttemptView(cancelRes.body)
            safeToRotate =
              cancelledView.safe_to_retry === true &&
              cancelledView.attempt_ref === existingChk.attempt_ref &&
              cancelledView.cart_id === cartId &&
              cancelledView.cart_revision === existingChk.cart_revision &&
              cancelledView.provider_id === existingChk.provider_id
          } catch {
            safeToRotate = false
          }
        }
      }

      if (!safeToRotate) {
        const msg =
          'An active payment attempt is still in progress for this bag. Please verify or complete it before switching payment methods or updating your bag.'
        return jsonBffResponse(
          {
            code: 'CHECKOUT_ALREADY_IN_PROGRESS',
            message: msg,
            error: msg,
          },
          { status: 409 }
        )
      }

      targetEpoch = currentEpoch + 1
      rotatedCartCookieHeader = buildUpdatedCartCookieHeader(
        cartPayload,
        targetEpoch,
        { nowMs, secure, secret }
      )
    } else if (sameEpoch) {
      // No attempt_ref recorded yet: keep the SAME epoch & capability_token so any
      // in-flight / lost-response payment from another tab can still be recovered cleanly.
      preservedCapabilityToken = existingChk.capability_token
      const { cart_revision, provider_id, idempotency_key } = existingChk
      const history = [{ cart_revision, provider_id, idempotency_key }, ...(existingChk.prior_bindings ?? [])]
      const preparingAgain = (binding: CheckoutBinding) =>
        binding.cart_revision === input.cartRevision && binding.provider_id === input.providerId
      previousKey = history.find(preparingAgain)?.idempotency_key
      priorBindings = history.filter(binding => !preparingAgain(binding))
        .slice(0, MAX_PRIOR_BINDINGS)
    }
  }

  const derived = deriveCheckoutAttemptCredentials(
    secret,
    cartId,
    targetEpoch,
    input.cartRevision,
    input.providerId
  )

  const preparedPayload: CheckoutCookiePayload = {
    cart_id: cartId,
    cart_revision: input.cartRevision,
    provider_id: input.providerId,
    attempt_epoch: targetEpoch,
    ...(priorBindings.length > 0 && { prior_bindings: priorBindings }),
    idempotency_key: previousKey ?? derived.idempotency_key,
    capability_token: preservedCapabilityToken ?? derived.capability_token,
    updated_at: nowIso,
    ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS, nowMs),
  }

  const preparedCookieHeader = buildSetSignedCookieHeader(
    CHECKOUT_COOKIE_NAME,
    preparedPayload,
    { maxAge: CHECKOUT_COOKIE_MAX_AGE_SECONDS, secure, secret }
  )

  const setCookies = rotatedCartCookieHeader
    ? [rotatedCartCookieHeader, preparedCookieHeader]
    : [preparedCookieHeader]

  return jsonBffResponse(
    { prepared: true },
    { status: 200, setCookies }
  )
}

export const handleCheckoutPaymentPost = cartEndpoint(async (request, options) => {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const input = await parseCheckoutPaymentInput(request)
  if (!input.ok) return input.response

  const parsedCartCookie = readSignedCartCookie(request, secret, nowMs)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      {
        status: 404,
        setCookies: parsedCartCookie.present
          ? buildClearCartAndCheckoutHeaders(secure)
          : [],
      }
    )
  }
  const cartPayload = parsedCartCookie.payload
  const cartId = cartPayload.cart_id
  const currentEpoch = getCartAttemptEpoch(cartPayload)
  const typedProvider = input.providerId
  const cartRevision = input.cartRevision
  const nowIso = new Date(nowMs).toISOString()

  // Strictly require an acknowledged, matching `d4u_web_chk_v1` binding from `POST /checkout/prepare`
  // BEFORE making any upstream attempt creation call!
  const existingChk = readSignedCheckoutCookie(request, secret, nowMs).payload
  const hasPreparedBinding = Boolean(
    existingChk &&
      existingChk.cart_id === cartId &&
      matchesCheckoutEpoch(existingChk, currentEpoch, secret) &&
      existingChk.cart_revision === cartRevision &&
      existingChk.provider_id === typedProvider
  )
  if (!hasPreparedBinding || !existingChk) {
    const msg = 'Please retry checkout preparation before submitting payment.'
    return jsonBffResponse(
      {
        code: 'CHECKOUT_NOT_PREPARED',
        message: msg,
        error: msg,
      },
      { status: 409 }
    )
  }

  const capabilityToken = existingChk.capability_token
  const postAttempt = (binding: CheckoutBinding) => callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: '/store/checkout/attempts',
    body: {
      cart_id: cartId,
      provider_id: binding.provider_id,
      cart_revision: binding.cart_revision,
      return_profile: 'next_storefront',
    },
    extraHeaders: {
      'Idempotency-Key': binding.idempotency_key,
      'X-D4U-Checkout-Capability': capabilityToken,
    },
    authMode: 'optional',
  })

  let binding: CheckoutBinding = existingChk
  let attemptRes = await postAttempt(binding)
  // Replaying the original key returns its terminal result. A verified expired
  // attempt gets one fresh key, shared across tabs and lost-response retries.
  // Keep the pre-issued capability so the status route can still recover it.
  if (attemptRes.ok && attemptRes.body.safe_to_retry === true) {
    let prior: StorefrontCheckoutAttemptView
    try {
      prior = parseStorefrontCheckoutAttemptView(attemptRes.body)
    } catch {
      return jsonBffResponse({ code: 'INVALID_UPSTREAM_RESPONSE' }, { status: 502 })
    }
    if (prior.cart_id === cartId && prior.cart_revision === cartRevision && prior.provider_id === typedProvider &&
        CHECKOUT_REF_PATTERN.test(prior.attempt_ref) && (!existingChk.attempt_ref || existingChk.attempt_ref === prior.attempt_ref) &&
        (prior.state === 'expired' || (prior.state === 'cancelled' && Date.parse(prior.expires_at) <= nowMs))) {
      const key = createHmac('sha256', secret)
        .update(`d4u-chk-retry-v1|${existingChk.idempotency_key}|${prior.attempt_ref}`).digest('hex')
      binding = { provider_id: typedProvider, cart_revision: cartRevision, idempotency_key: 'chk_' + key.slice(0, 48) }
      attemptRes = await postAttempt(binding)
    }
  }
  if (
    !existingChk.attempt_ref &&
    attemptRes.status === 409 &&
    attemptRes.body.code === 'CHECKOUT_ALREADY_IN_PROGRESS'
  ) {
    for (const prior of existingChk.prior_bindings ?? []) {
      const replay = await postAttempt(prior)
      if (replay.status === 404 && replay.body.code === 'ATTEMPT_NOT_FOUND') continue
      if (replay.status === 409 && (
        replay.body.code === 'CHECKOUT_ALREADY_IN_PROGRESS' ||
        replay.body.code === 'CART_CHANGED' ||
        replay.body.code === 'IDEMPOTENCY_CONFLICT'
      )) continue
      binding = prior
      attemptRes = replay
      break
    }
  }

  if (!attemptRes.ok) {
    if (isConfirmedSessionRevocation(request, attemptRes.status, attemptRes.body)) {
      return buildSessionRevokedResponse(secure, options.env)
    }
    const extraClear =
      isStaleCartForbidden(attemptRes.status, attemptRes.body) ||
      isStaleAccountCartError(request, attemptRes.status, attemptRes.body)
        ? buildClearCartAndCheckoutHeaders(secure)
        : []
    return jsonBffResponse(
      normalizeErrorPayload(
        attemptRes.body,
        attemptRes.status,
        'Unable to initiate checkout payment.'
      ),
      {
        status: attemptRes.status,
        setCookies: extraClear,
      }
    )
  }

  let view: StorefrontCheckoutAttemptView
  let actualBinding: CheckoutBinding
  try {
    view = parseStorefrontCheckoutAttemptView(attemptRes.body)
    if (view.cart_id !== cartId || !CHECKOUT_REF_PATTERN.test(view.attempt_ref)) {
      throw new StorefrontContractError('Invalid checkout identity')
    }
    if (binding !== existingChk && (
      (attemptRes.status !== 200 && attemptRes.status !== 201) ||
      view.cart_revision !== binding.cart_revision || view.provider_id !== binding.provider_id
    )) {
      throw new StorefrontContractError('Invalid recovered attempt')
    }
    actualBinding = bindingForAttempt(view, binding, currentEpoch, secret)
  } catch {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Checkout service returned an invalid attempt payload.',
      },
      {
        status: 502,

      }
    )
  }

  const setCookies: string[] = []
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          attempt_ref: view.attempt_ref,
          cart_id: view.cart_id,
          completed_at: nowIso,
          ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS, nowMs),
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure }),
      cartDraftCookie('')
    )
  } else if (view.safe_to_retry === true) {
    // Authoritative Wave 1 `safe_to_retry: true`: clear `d4u_web_chk_v1` AND increment
    // `attempt_epoch` on `d4u_web_cart_v1` so the next `prepare` starts a clean epoch.
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure }),
      buildUpdatedCartCookieHeader(cartPayload, currentEpoch + 1, {
        nowMs,
        secure,
        secret,
      })
    )
  } else {
    // `safe_to_retry === false`: retain & bind attempt_ref + capability_token for reconciliation.
    const boundCookie: CheckoutCookiePayload = {
      cart_id: view.cart_id,
      ...actualBinding,
      attempt_epoch: currentEpoch,
      attempt_ref: view.attempt_ref,
      capability_token: view.capability_token ?? capabilityToken,
      updated_at: nowIso,
      ...buildCookieTimestamps(CHECKOUT_COOKIE_MAX_AGE_SECONDS, nowMs),
    }
    setCookies.push(
      buildSetSignedCookieHeader(CHECKOUT_COOKIE_NAME, boundCookie, {
        maxAge: CHECKOUT_COOKIE_MAX_AGE_SECONDS,
        secure,
        secret,
      })
    )
  }

  return jsonBffResponse(toPublicCheckoutAttemptView(view), {
    status: 200,
    setCookies,
  })
})

// A signed-in shopper may start PayPal and get back an earlier Klarna attempt.
// Keep the original key only when it actually belongs to the returned payment.
function bindingForAttempt(
  view: StorefrontCheckoutAttemptView, previous: CheckoutBinding, epoch: number, secret: string
): CheckoutBinding {
  const provider = ALLOWED_STOREFRONT_PROVIDERS.find(id => id === view.provider_id)
  if (!provider || !SHA256_HEX_PATTERN.test(view.cart_revision)) {
    throw new StorefrontContractError('Invalid checkout binding')
  }
  const same = previous.provider_id === provider && previous.cart_revision === view.cart_revision
  return {
    provider_id: provider,
    cart_revision: view.cart_revision,
    idempotency_key: same ? previous.idempotency_key : deriveCheckoutAttemptCredentials(
      secret, view.cart_id, epoch, view.cart_revision, provider
    ).idempotency_key,
  }
}

// A late return may still have its signed checkout while another bag is active.
export function completedReturnCleanup(
  request: Request, secret: string, secure: boolean, nowMs: number, paidCartId: string
): string[] {
  const cart = readSignedCartCookie(request, secret, nowMs).payload
  if (cart && cart.cart_id !== paidCartId) {
    return [buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })]
  }
  return [...buildClearCartAndCheckoutHeaders(secure), cartDraftCookie('')]
}

// --- 10. GET /account/api/checkout/status & POST /account/api/checkout/complete ---

function resolveBoundAttemptFromCookie(
  request: Request,
  secret: string,
  secure: boolean,
  nowMs: number,
  optionalRef?: string | null
):
  | { ok: true; attempt_ref: string; capability_token: string; checkout: CheckoutCookiePayload }
  | { ok: false; response: Response } {
  const parsedChk = readSignedCheckoutCookie(request, secret, nowMs)
  if (!parsedChk.payload || !parsedChk.payload.attempt_ref) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'CHECKOUT_SESSION_MISSING',
          message:
            'No active checkout session was found on this browser. If you completed payment, check your email or Order History.',
        },
        {
          status: 404,
          setCookies:
            parsedChk.present && !parsedChk.payload
              ? [buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })]
              : [],
        }
      ),
    }
  }

  if (optionalRef !== undefined && optionalRef !== null && optionalRef !== '') {
    const trimmed = optionalRef.trim()
    if (!CHECKOUT_REF_PATTERN.test(trimmed) || trimmed !== parsedChk.payload.attempt_ref) {
      return {
        ok: false,
        response: jsonBffResponse(
          {
            code: 'ATTEMPT_NOT_FOUND',
            message: 'Checkout reference does not match this browser session.',
          },
          { status: 404 }
        ),
      }
    }
  }

  return {
    ok: true,
    attempt_ref: parsedChk.payload.attempt_ref,
    capability_token: parsedChk.payload.capability_token,
    checkout: parsedChk.payload,
  }
}

async function readBoundStatus(
  request: Request, options: BffRuntimeOptions, checkout: CheckoutCookiePayload, expectedRef?: string | null
): Promise<StorefrontCheckoutAttemptView | Response> {
  const status = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: checkout.attempt_ref
      ? `/store/checkout/attempts/${encodeURIComponent(checkout.attempt_ref)}`
      : `/store/checkout/attempts?cart_id=${encodeURIComponent(checkout.cart_id)}`,
    extraHeaders: { 'X-D4U-Checkout-Capability': checkout.capability_token },
    authMode: 'none',
  })
  if (!status.ok) {
    return jsonBffResponse(normalizeErrorPayload(status.body, status.status, 'Unable to verify checkout status.'),
      { status: status.status })
  }
  try {
    const view = parseStorefrontCheckoutAttemptView(status.body)
    if (!CHECKOUT_REF_PATTERN.test(view.attempt_ref) || view.cart_id !== checkout.cart_id ||
        (checkout.attempt_ref && (view.attempt_ref !== checkout.attempt_ref || view.cart_revision !== checkout.cart_revision)) ||
        (!checkout.attempt_ref && (!SHA256_HEX_PATTERN.test(view.cart_revision) ||
          !ALLOWED_STOREFRONT_PROVIDERS.some(id => id === view.provider_id)))) {
      throw new StorefrontContractError('Checkout mismatch')
    }
    if (expectedRef && expectedRef !== view.attempt_ref) {
      return jsonBffResponse({ code: 'ATTEMPT_NOT_FOUND' }, { status: 404 })
    }
    return view
  } catch {
    return jsonBffResponse({ code: 'INVALID_UPSTREAM_RESPONSE',
      message: 'Checkout status response was malformed.' }, { status: 502 })
  }
}

export async function handleCheckoutStatusGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  let refParam: string | null = null
  try {
    refParam = new URL(request.url).searchParams.get('ref')
  } catch {
    refParam = null
  }

  const resolved = resolveBoundAttemptFromCookie(request, secret, secure, nowMs, refParam)
  // Only a status read can bind a lost create response. The signed prepare and
  // the current bag must agree. A return URL alone never grants payment access.
  let checkout: CheckoutCookiePayload
  if (resolved.ok) {
    checkout = resolved.checkout
  } else {
    const prepared = readSignedCheckoutCookie(request, secret, nowMs).payload
    const cart = readSignedCartCookie(request, secret, nowMs).payload
    if (!prepared || prepared.attempt_ref || !cart || prepared.cart_id !== cart.cart_id ||
        !matchesCheckoutEpoch(prepared, getCartAttemptEpoch(cart), secret) ||
        (refParam && !CHECKOUT_REF_PATTERN.test(refParam))) return resolved.response
    checkout = prepared
  }

  const view = await readBoundStatus(request, options, checkout, refParam?.trim())
  if (view instanceof Response) return view

  const nowIso = new Date(nowMs).toISOString()
  const setCookies: string[] = []
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          attempt_ref: view.attempt_ref,
          cart_id: view.cart_id,
          completed_at: nowIso,
          ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS, nowMs),
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      ...completedReturnCleanup(request, secret, secure, nowMs, view.cart_id)
    )
  } else if (view.safe_to_retry === true) {
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
    const parsedCart = readSignedCartCookie(request, secret, nowMs).payload
    if (parsedCart && parsedCart.cart_id === view.cart_id) {
      setCookies.push(
        buildUpdatedCartCookieHeader(
          parsedCart,
          getCartAttemptEpoch(parsedCart) + 1,
          { nowMs, secure, secret }
        )
      )
    }
  } else if (!checkout.attempt_ref ||
      (ALLOWED_STOREFRONT_PROVIDERS.some(id => id === view.provider_id) && view.provider_id !== checkout.provider_id)) {
    // Repair already open tabs on the next verified status read, without
    // changing the original checkout's capability or its expiry.
    const cart = readSignedCartCookie(request, secret, nowMs).payload
    const epoch = getCartAttemptEpoch(cart)
    if (cart?.cart_id === view.cart_id && matchesCheckoutEpoch(checkout, epoch, secret)) {
      const repaired = { ...checkout, ...bindingForAttempt(view, checkout, epoch, secret), attempt_ref: view.attempt_ref }
      setCookies.push(buildSetSignedCookieHeader(CHECKOUT_COOKIE_NAME, repaired, {
        maxAge: repaired.exp - Math.floor(nowMs / 1000), secure, secret,
      }))
    }
  }

  return jsonBffResponse(toPublicCheckoutAttemptView(view), {
    status: 200,
    setCookies,
  })
}

export async function handleCheckoutCompletePost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return mutateBoundAttempt(request, options, 'complete')
}

export async function handleCheckoutCancelPost(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  return mutateBoundAttempt(request, options, 'cancel')
}

async function mutateBoundAttempt(
  request: Request,
  options: BffRuntimeOptions,
  operation: 'complete' | 'cancel'
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const bodyResult = await readAllowedJsonBody(request, operation === 'cancel' ? ['ref', 'provider_id'] : ['ref'])
  if (!bodyResult.ok) return bodyResult.response

  let optionalRef: string | null = null
  if (bodyResult.body.ref !== undefined) {
    if (
      typeof bodyResult.body.ref !== 'string' ||
      !CHECKOUT_REF_PATTERN.test(bodyResult.body.ref.trim())
    ) {
      return jsonBffResponse(
        { code: 'INVALID_INPUT', message: 'Invalid checkout reference.' },
        { status: 400 }
      )
    }
    optionalRef = bodyResult.body.ref.trim()
  }

  const resolved = resolveBoundAttemptFromCookie(request, secret, secure, nowMs, optionalRef)
  if (!resolved.ok) return resolved.response

  let cancelProvider: string | undefined
  if (operation === 'cancel') {
    const checkout = resolved.checkout
    const cart = readSignedCartCookie(request, secret, nowMs).payload
    if (!optionalRef || !cart || checkout.cart_id !== cart.cart_id ||
        !matchesCheckoutEpoch(checkout, getCartAttemptEpoch(cart), secret)) {
      return jsonBffResponse({ code: 'ATTEMPT_NOT_FOUND' }, { status: 404 })
    }
    // A previously issued cookie may still name the shopper's newer selection.
    // Verify the original signed reference with Medusa before attempting closure.
    const current = await readBoundStatus(request, options, checkout)
    if (current instanceof Response) return current
    // Legacy clients only support installment cancellation. A new method must
    // match the shopper's explicit selection and the authenticated attempt.
    const expected = bodyResult.body.provider_id
    if (!ALLOWED_STOREFRONT_PROVIDERS.some(id => id === current.provider_id) ||
        (expected === undefined ? !installmentMethod(current.provider_id) : expected !== current.provider_id)) {
      return jsonBffResponse({ code: 'CANCELLATION_UNCONFIRMED' }, { status: 409 })
    }
    cancelProvider = current.provider_id
  }
  const completeRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/checkout/attempts/${encodeURIComponent(resolved.attempt_ref)}/${operation}`,
    body: {},
    extraHeaders: {
      'X-D4U-Checkout-Capability': resolved.capability_token,
    },
    authMode: 'none',
  })

  if (!completeRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        completeRes.body,
        completeRes.status,
        'Unable to finalize checkout order.'
      ),
      { status: completeRes.status }
    )
  }

  let view: StorefrontCheckoutAttemptView
  try {
    view = parseStorefrontCheckoutAttemptView(completeRes.body)
    if (view.attempt_ref !== resolved.attempt_ref || view.cart_id !== resolved.checkout.cart_id ||
        view.cart_revision !== resolved.checkout.cart_revision ||
        (operation === 'cancel' && (view.provider_id !== cancelProvider ||
          (view.safe_to_retry && !['cancelled', 'declined'].includes(view.state))))) {
      throw new StorefrontContractError('Invalid checkout mutation response')
    }
  } catch {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Checkout completion response was malformed.',
      },
      { status: 502 }
    )
  }

  const nowIso = new Date(nowMs).toISOString()
  const setCookies: string[] = []
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          attempt_ref: view.attempt_ref,
          cart_id: view.cart_id,
          completed_at: nowIso,
          ...buildCookieTimestamps(RECEIPT_COOKIE_MAX_AGE_SECONDS, nowMs),
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      ...completedReturnCleanup(request, secret, secure, nowMs, view.cart_id)
    )
  } else if (view.safe_to_retry === true) {
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
    const parsedCart = readSignedCartCookie(request, secret, nowMs).payload
    if (parsedCart && parsedCart.cart_id === view.cart_id) {
      setCookies.push(
        buildUpdatedCartCookieHeader(
          parsedCart,
          getCartAttemptEpoch(parsedCart) + 1,
          { nowMs, secure, secret }
        )
      )
    }
  }

  return jsonBffResponse(toPublicCheckoutAttemptView(view), {
    status: 200,
    setCookies,
  })
}

// --- 11. GET /account/api/checkout/receipt ---

export async function handleCheckoutReceiptGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)
  const nowMs = (options.nowMs ?? Date.now)()

  const parsed = readSignedReceiptCookie(request, secret, nowMs)
  if (!parsed.payload) {
    return jsonBffResponse(
      {
        code: 'RECEIPT_NOT_FOUND',
        message: 'No recent order confirmation was found on this browser.',
      },
      {
        status: 404,
        setCookies: parsed.present
          ? [buildClearStorefrontCookieHeader(RECEIPT_COOKIE_NAME, { secure })]
          : [],
      }
    )
  }

  return jsonBffResponse({ order: parsed.payload }, { status: 200 })
}

export type CheckoutReturnSummary = Pick<PublicCheckoutAttemptView,
  'state' | 'amount' | 'currency_code' | 'safe_to_retry' | 'klarna_approved' | 'afterpay_approved' | 'retry_after_seconds'> & {
  order?: Pick<CheckoutOrderSummary, 'display_id' | 'total' | 'currency_code' | 'status'>
}

// Rebuild the response here as well. Never proxy an upstream error, action or receipt cookie.
function parseReturnSummary(body: Record<string, unknown>): CheckoutReturnSummary {
  const state = parseNonEmptyString(body.state, 'state')
  const currency = parseNonEmptyString(body.currency_code, 'currency_code', 3)
  if (!VALID_CHECKOUT_STATES.has(state) || !/^[a-z]{3}$/i.test(currency) ||
      typeof body.safe_to_retry !== 'boolean' ||
      (body.safe_to_retry && !['cancelled', 'declined', 'expired'].includes(state))) {
    throw new StorefrontContractError('Invalid checkout status')
  }
  const summary: CheckoutReturnSummary = {
    state: state as CheckoutState, amount: parseMajorDecimal(body.amount, 'amount'), currency_code: currency,
    safe_to_retry: body.safe_to_retry,
    ...(body.klarna_approved === true && { klarna_approved: true }),
    ...(body.afterpay_approved === true && { afterpay_approved: true }),
    ...(typeof body.retry_after_seconds === 'number' && Number.isSafeInteger(body.retry_after_seconds) &&
      { retry_after_seconds: body.retry_after_seconds }),
  }
  if (state === 'completed') {
    const order = body.order as Record<string, unknown>
    const display = parseNonEmptyString(order?.display_id, 'display_id')
    const status = parseNonEmptyString(order?.status, 'status')
    if (!/^\d+$/.test(display) || !/^[a-z_]{1,32}$/.test(status) || order.currency_code !== currency)
      throw new StorefrontContractError('Invalid order')
    summary.order = { display_id: display, total: parseMajorDecimal(order.total, 'total'), currency_code: currency, status }
  }
  return summary
}

export async function handleCheckoutReturnConfirmPost(request: Request, options: BffRuntimeOptions = {}) {
  const secure = (response: Response) => {
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    return response
  }
  const csrfError = validateMutationRequest(request, { requireJson: true, env: options.env })
  if (csrfError) return secure(csrfError)
  const input = await readAllowedJsonBody(request, ['rt', 'provider_token', 'cancelled'])
  if (!input.ok) return secure(input.response)
  const { rt, provider_token, cancelled } = input.body
  if (typeof rt !== 'string' || !checkoutReturnToken.test(rt) ||
      (provider_token !== undefined && (typeof provider_token !== 'string' || !checkoutProviderToken.test(provider_token))) ||
      (cancelled !== undefined && typeof cancelled !== 'boolean'))
    return secure(jsonBffResponse({ code: 'INVALID_INPUT' }, { status: 400 }))
  const result = await callMedusaStore(request, {
    ...options, method: 'POST', path: '/store/checkout/attempts/return-confirm',
    authMode: 'none', stateless: true, body: { rt, provider_token, cancelled },
  })
  if (!result.ok) return secure(jsonBffResponse({
    code: result.status === 404 ? 'ATTEMPT_NOT_FOUND' : 'CONFIRMATION_UNAVAILABLE',
  }, { status: result.status }))
  try {
    return secure(jsonBffResponse(parseReturnSummary(result.body)))
  } catch {
    return secure(jsonBffResponse({ code: 'INVALID_UPSTREAM_RESPONSE' }, { status: 502 }))
  }
}

// --- 12. /checkout/callback 303 Redirect Builder ---

/**
 * Builds a strict same-origin relative redirect target for `/checkout/callback`
 * (`GET` and `POST` cross-site PSP redirects from PayPal / Oceanpayment).
 * NEVER trusts client `Host`, `X-Forwarded-Host`, arbitrary `next`, or form amount/status.
 */
export function buildCheckoutCallbackRedirectLocation(
  searchParams: URLSearchParams
): string {
  const out = new URLSearchParams()
  for (const [key, pattern] of [
    ['ref', CHECKOUT_REF_PATTERN], ['rt', checkoutReturnToken],
    ['token', checkoutProviderToken], ['PayerID', checkoutProviderToken], ['cancelled', /^1$/],
  ] as const) {
    const values = searchParams.getAll(key)
    if (values.length === 1 && pattern.test(values[0])) out.set(key, values[0])
  }
  return '/checkout/return' + (out.size ? '?' + out.toString() : '')
}

export function handleCheckoutCallbackRedirect(request: Request): Response {
  let searchParams: URLSearchParams
  try {
    searchParams = new URL(request.url).searchParams
  } catch {
    searchParams = new URLSearchParams()
  }
  const location = buildCheckoutCallbackRedirectLocation(searchParams)
  return new Response(null, {
    status: 303,
    headers: {
      Location: location,
      'Cache-Control': 'no-store, max-age=0',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
