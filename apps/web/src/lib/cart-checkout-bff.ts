import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  buildAuthSetCookieHeaders,
  buildClearAuthSetCookieHeaders,
  isLocalDirectHttpRequest,
  isSecureCookieRequest,
  isSessionAuth401,
  jsonBffResponse,
  MAX_UPSTREAM_PROXY_RESPONSE_BYTES,
  parseCookieHeader,
  readAllowedJsonBody,
  readAuthCookies,
  refreshWithSingleFlight,
  resolveBffUpstreamConfig,
  sha256Hex,
  UPSTREAM_FETCH_TIMEOUT_MS,
  validateMutationRequest,
  validatePathId,
  type BffRuntimeOptions,
} from './bff-auth.ts'
import {
  AttributionInputError,
  parseAttributionV1,
  type AttributionV1,
} from './attribution.ts'
import { parseMajorToCents } from './format.ts'
import { toSafeImageUrl } from './media-url.ts'

export const CART_COOKIE_NAME = 'd4u_web_cart_v1'
export const CHECKOUT_COOKIE_NAME = 'd4u_web_chk_v1'
export const RECEIPT_COOKIE_NAME = 'd4u_web_rcpt_v1'

export const CART_COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60 // 30 days
export const CHECKOUT_COOKIE_MAX_AGE_SECONDS = 60 * 60 // 60 minutes
export const RECEIPT_COOKIE_MAX_AGE_SECONDS = 30 * 60 // 30 minutes
export const CART_UPSTREAM_TIMEOUT_MS = 45_000
const REGION_CACHE_TTL_MS = 5 * 60 * 1000

export const FREE_INTL_SHIPPING_THRESHOLD_CENTS = 30_000 // USD 300.00

export const ALLOWED_STOREFRONT_PROVIDERS = [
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
  | { kind: 'paypal_redirect'; approval_url: string }
  | {
      kind: 'ocean_embedded'
      method: 'Credit Card' | 'ApplePay'
      sandbox: boolean
      fields: Record<string, string>
    }

export interface CheckoutOrderSummary {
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
  updated_at: string
}

export interface CheckoutCookiePayload {
  cart_id: string
  cart_revision: string
  provider_id: StorefrontProviderId
  idempotency_key: string
  capability_token: string
  attempt_ref?: string
  updated_at: string
}

export interface OrderReceiptCookiePayload {
  id: string
  display_id: string
  total: string
  currency_code: string
  status: string
  completed_at: string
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
}

export class StorefrontContractError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorefrontContractError'
  }
}

const CHECKOUT_REF_PATTERN = /^chk_[A-Za-z0-9_-]{8,128}$/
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
  id: string
  region_id: string
  sales_channel_id: string
  customer_id?: string | null
  customer?: { id?: string } | null
  email?: string | null
  currency_code: string
  total: unknown
  shipping_address?: Record<string, unknown> | null
  billing_address?: Record<string, unknown> | null
  items: { id: string; variant_id: string; quantity: unknown; unit_price: unknown }[]
  promotions?: { code: string }[]
  shipping_methods: { shipping_option_id: string; amount: unknown }[]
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

  const sorted = (rows: string[][]) =>
    rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))

  return JSON.stringify([
    cart.id,
    cart.region_id,
    cart.sales_channel_id,
    cart.customer_id ?? cart.customer?.id ?? null,
    cart.email ?? null,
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
    (cart.promotions ?? []).map((p) => p.code).sort(),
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
  const r = assertRecordKeys(value, ['kind', 'method', 'sandbox', 'fields'])
  if (
    kind !== 'ocean_embedded' ||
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
    kind: 'ocean_embedded',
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
  const result: StorefrontCheckoutAttemptView = {
    attempt_ref: parseNonEmptyString(r.attempt_ref, 'attempt_ref'),
    state: state as CheckoutState,
    provider_id: parseNonEmptyString(r.provider_id, 'provider_id'),
    cart_id: parseNonEmptyString(r.cart_id, 'cart_id'),
    cart_revision: parseNonEmptyString(r.cart_revision, 'cart_revision'),
    amount: parseMajorDecimal(r.amount, 'amount'),
    currency_code: parseNonEmptyString(r.currency_code, 'currency_code', 3),
    expires_at: parseTimestamp(r.expires_at, 'expires_at'),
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
      'id',
      'display_id',
      'total',
      'currency_code',
      'status',
    ])
    result.order = {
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

export function resolveCookieSigningSecret(
  request: Request,
  env: Record<string, string | undefined> = process.env
): string | null {
  const configured = env.STOREFRONT_COOKIE_SECRET?.trim()
  if (configured && configured.length >= 16) {
    return configured
  }
  const isStrictProduction =
    env.NODE_ENV === 'production' &&
    !(env.ALLOW_LOCAL_HTTP_AUTH_COOKIES === '1' && isLocalDirectHttpRequest(request))
  if (isStrictProduction) {
    return null
  }
  const seed =
    env.MEDUSA_PUBLISHABLE_KEY?.trim() ||
    env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim() ||
    'd4u-local-storefront-dev'
  return sha256Hex(`d4u-local-cookie-secret-v1:${seed}`)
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

export function readSignedCartCookie(
  request: Request,
  secret: string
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
    !/^[A-Za-z0-9_-]{4,128}$/.test(verified.cart_id)
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

export function readSignedCheckoutCookie(
  request: Request,
  secret: string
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
    typeof verified.cart_revision !== 'string' ||
    !SHA256_HEX_PATTERN.test(verified.cart_revision) ||
    !ALLOWED_STOREFRONT_PROVIDERS.includes(verified.provider_id) ||
    typeof verified.idempotency_key !== 'string' ||
    !IDEMPOTENCY_KEY_PATTERN.test(verified.idempotency_key) ||
    typeof verified.capability_token !== 'string' ||
    !CAPABILITY_TOKEN_PATTERN.test(verified.capability_token) ||
    (verified.attempt_ref !== undefined &&
      (typeof verified.attempt_ref !== 'string' ||
        !CHECKOUT_REF_PATTERN.test(verified.attempt_ref)))
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

export function readSignedReceiptCookie(
  request: Request,
  secret: string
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
    typeof verified.status !== 'string'
  ) {
    return { present: true, payload: null }
  }
  return { present: true, payload: verified }
}

// --- Upstream Medusa Request Helpers (Guest + Optional Verified Customer Bearer) ---

interface MedusaCallOptions extends BffRuntimeOptions {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE'
  path: string
  body?: unknown
  extraHeaders?: Record<string, string>
  /**
   * 'none': never forward customer cookies or refresh.
   * 'optional': forward verified customer bearer ONLY when d4u_cust_* cookies exist.
   * 'required': require authenticated customer (401 AUTH_REQUIRED when guest).
   */
  authMode?: 'none' | 'optional' | 'required'
}

interface MedusaCallResult {
  status: number
  ok: boolean
  body: Record<string, unknown>
  authSetCookies: string[]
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
    let text = ''
    if (res.body) {
      const reader = res.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          total += value.byteLength
          if (total > maxBytes) {
            void reader.cancel().catch(() => {})
            throw new Error('UPSTREAM_TOO_LARGE')
          }
          chunks.push(value)
        }
      } finally {
        try {
          reader.releaseLock()
        } catch {
          // ignore
        }
      }
      if (total > 0) {
        const buf = new Uint8Array(total)
        let offset = 0
        for (const chunk of chunks) {
          buf.set(chunk, offset)
          offset += chunk.byteLength
        }
        text = new TextDecoder('utf-8').decode(buf)
      }
    } else {
      text = await res.text()
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error('UPSTREAM_TOO_LARGE')
      }
    }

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
    if (timedOut) {
      throw new Error('UPSTREAM_TIMEOUT')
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
      authSetCookies: [],
      retryAfter: null,
    }
  }

  const { backendUrl, publishableKey } = configResult.config
  const fetchImpl = options.fetchImpl ?? fetch
  const authMode = options.authMode ?? 'optional'
  const secure = isSecureCookieRequest(request, options.env)
  const nowFn = options.nowMs ?? Date.now

  let currentAccessToken: string | null = null
  let currentRefreshToken: string | null = null
  let currentDeviceId: string | null = null
  let authSetCookies: string[] = []
  let didRefresh = false

  if (authMode !== 'none') {
    const authCookies = readAuthCookies(request)
    currentAccessToken = authCookies.accessToken
    currentRefreshToken = authCookies.refreshToken
    currentDeviceId = authCookies.deviceId

    if (authMode === 'required' && !currentAccessToken && !currentRefreshToken) {
      return {
        status: 401,
        ok: false,
        body: {
          code: 'AUTH_REQUIRED',
          message: 'Please sign in to continue.',
        },
        authSetCookies: [],
        retryAfter: null,
      }
    }
  }

  const doRefresh = async (): Promise<MedusaCallResult | null> => {
    if (!currentRefreshToken) {
      return {
        status: 401,
        ok: false,
        body: {
          code: 'SESSION_REVOKED',
          message: 'Your session has expired. Please sign in again.',
        },
        authSetCookies: buildClearAuthSetCookieHeaders({ secure }),
        retryAfter: null,
      }
    }
    didRefresh = true
    const refreshed = await refreshWithSingleFlight(
      currentRefreshToken,
      currentDeviceId,
      request,
      options
    )
    if (!refreshed.ok) {
      return {
        status: refreshed.status,
        ok: false,
        body: {
          code: refreshed.code,
          message: refreshed.message,
        },
        authSetCookies: refreshed.clearCookies
          ? buildClearAuthSetCookieHeaders({ secure })
          : [],
        retryAfter: refreshed.retryAfter ?? null,
      }
    }
    currentAccessToken = refreshed.access_token
    currentRefreshToken = refreshed.refresh_token
    currentDeviceId = refreshed.device_id
    authSetCookies = buildAuthSetCookieHeaders(refreshed, {
      secure,
      nowMs: nowFn(),
    })
    return null
  }

  if (authMode !== 'none' && !currentAccessToken && currentRefreshToken) {
    const refreshFailure = await doRefresh()
    if (refreshFailure) return refreshFailure
  }

  const sendOnce = async () => {
    const hasBody = options.body !== undefined
    const headers = buildForwardedHeaders(request, {
      'x-publishable-api-key': publishableKey,
      ...(currentAccessToken
        ? { Authorization: `Bearer ${currentAccessToken}` }
        : {}),
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(options.extraHeaders ?? {}),
    })

    return fetchJsonBounded(
      fetchImpl,
      `${backendUrl}${options.path}`,
      {
        method: options.method,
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
      authMode !== 'none' &&
      (currentAccessToken || currentRefreshToken) &&
      isSessionAuth401(res.status, res.body) &&
      !didRefresh &&
      currentRefreshToken
    ) {
      const refreshFailure = await doRefresh()
      if (refreshFailure) return refreshFailure
      res = await sendOnce()
    }

    if (
      authMode !== 'none' &&
      (currentAccessToken || currentRefreshToken) &&
      isSessionAuth401(res.status, res.body)
    ) {
      if (!currentRefreshToken || didRefresh) {
        authSetCookies = buildClearAuthSetCookieHeaders({ secure })
      }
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
        authSetCookies,
        retryAfter: res.headers.get('retry-after'),
      }
    }

    return {
      status: res.status,
      ok: res.ok,
      body: res.body,
      authSetCookies,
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
        authSetCookies,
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
        authSetCookies,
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
      authSetCookies,
      retryAfter: null,
    }
  }
}

// --- Region & Cart Projection Helpers ---

interface ResolvedUsdRegion {
  id: string
  currency_code: string
  countries: RegionCountryOption[]
}

const regionCache = new Map<string, { expiresAt: number; region: ResolvedUsdRegion }>()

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

async function resolveEarliestUsdRegion(
  request: Request,
  options: BffRuntimeOptions
): Promise<{ ok: true; region: ResolvedUsdRegion } | { ok: false; response: Response }> {
  const cfg = resolveBffUpstreamConfig(options.env)
  const cacheKey =
    !options.fetchImpl && cfg.ok
      ? `${cfg.config.backendUrl}\0${cfg.config.publishableKey}`
      : null
  const now = (options.nowMs ?? Date.now)()
  if (cacheKey) {
    const cached = regionCache.get(cacheKey)
    if (cached && cached.expiresAt > now) {
      return { ok: true, region: cached.region }
    }
  }

  const res = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: '/store/regions',
    authMode: 'none',
  })
  if (!res.ok) {
    return {
      ok: false,
      response: jsonBffResponse(res.body, { status: res.status }),
    }
  }
  const regions = Array.isArray(res.body.regions) ? res.body.regions : []
  const usdRegions = regions
    .filter((r): r is Record<string, unknown> => {
      if (!r || typeof r !== 'object') return false
      const rec = r as Record<string, unknown>
      return (
        typeof rec.id === 'string' &&
        typeof rec.currency_code === 'string' &&
        rec.currency_code.trim().toLowerCase() === 'usd'
      )
    })
    .sort((a, b) => {
      const ta = Date.parse(String(a.created_at ?? '')) || 0
      const tb = Date.parse(String(b.created_at ?? '')) || 0
      if (ta !== tb) return ta - tb
      return String(a.id).localeCompare(String(b.id))
    })

  const chosen = usdRegions[0]
  if (!chosen) {
    return {
      ok: false,
      response: jsonBffResponse(
        { code: 'REGION_NOT_FOUND', message: 'USD storefront region is unavailable.' },
        { status: 503 }
      ),
    }
  }

  const resolved: ResolvedUsdRegion = {
    id: String(chosen.id),
    currency_code: 'usd',
    countries: projectRegionCountries(chosen.countries),
  }
  if (cacheKey) {
    regionCache.set(cacheKey, {
      expiresAt: now + REGION_CACHE_TTL_MS,
      region: resolved,
    })
  }
  return { ok: true, region: resolved }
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

  // Authoritative pre-discount subtotal (voucher-free item subtotal) for USD $300.00 intl threshold.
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
  const remainingIntlCents = Math.max(
    0,
    FREE_INTL_SHIPPING_THRESHOLD_CENTS - preDiscountCents
  )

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

  const cartRevision = computeCartRevision({
    id: String(rawCart.id ?? ''),
    region_id: String(rawCart.region_id ?? ''),
    sales_channel_id: String(rawCart.sales_channel_id ?? ''),
    customer_id: customerId,
    email: typeof rawCart.email === 'string' ? rawCart.email : null,
    currency_code: String(rawCart.currency_code ?? 'usd'),
    total: safeStorefrontAmount(rawCart.total, '0.00'),
    shipping_address:
      rawCart.shipping_address && typeof rawCart.shipping_address === 'object'
        ? (rawCart.shipping_address as Record<string, unknown>)
        : null,
    billing_address:
      rawCart.billing_address && typeof rawCart.billing_address === 'object'
        ? (rawCart.billing_address as Record<string, unknown>)
        : null,
    items: items.map((i) => ({
      id: i.id,
      variant_id: i.variant_id,
      quantity: i.quantity,
      unit_price: i.unit_price,
    })),
    promotions: promotions.map((p) => ({ code: p.code })),
    shipping_methods: shippingMethods.map((m) => ({
      shipping_option_id: m.shipping_option_id,
      amount: m.amount,
    })),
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
    free_intl_shipping_remaining: formatCentsToMajorDecimal(remainingIntlCents),
    cart_revision: cartRevision,
    region_countries: regionCountries,
  }
}

const CART_FETCH_FIELDS = encodeURIComponent('+shipping_methods.name')

async function fetchRawCart(
  request: Request,
  cartId: string,
  options: BffRuntimeOptions
): Promise<
  | { ok: true; cart: Record<string, unknown>; authSetCookies: string[] }
  | { ok: false; status: number; body: Record<string, unknown>; authSetCookies: string[]; clearCartCookie: boolean }
> {
  const res = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: `/store/carts/${encodeURIComponent(cartId)}?fields=${CART_FETCH_FIELDS}`,
    authMode: 'optional',
  })
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      body: res.body,
      authSetCookies: res.authSetCookies,
      clearCartCookie: res.status === 404,
    }
  }
  const cartObj =
    res.body.cart && typeof res.body.cart === 'object'
      ? (res.body.cart as Record<string, unknown>)
      : null
  if (!cartObj || cartObj.completed_at) {
    return {
      ok: false,
      status: 404,
      body: { code: 'CART_NOT_FOUND', message: 'Shopping bag is no longer active.' },
      authSetCookies: res.authSetCookies,
      clearCartCookie: true,
    }
  }
  return { ok: true, cart: cartObj, authSetCookies: res.authSetCookies }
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

// --- 1. GET /account/api/cart ---

export async function handleCartGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const cookies = parseCookieHeader(request.headers.get('cookie'))
  // <1ms fast-path: ZERO Medusa calls and ZERO auth refresh when cart cookie is absent!
  if (!cookies[CART_COOKIE_NAME]) {
    return jsonBffResponse({ cart: null }, { status: 200 })
  }

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { cart: null },
      {
        status: 200,
        setCookies: [buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure })],
      }
    )
  }

  const fetched = await fetchRawCart(request, parsedCartCookie.payload.cart_id, options)
  if (!fetched.ok) {
    if (fetched.clearCartCookie) {
      return jsonBffResponse(
        { cart: null },
        {
          status: 200,
          setCookies: [
            ...fetched.authSetCookies,
            buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
          ],
        }
      )
    }
    return jsonBffResponse(
      normalizeErrorPayload(fetched.body, fetched.status, 'Unable to load shopping bag.'),
      { status: fetched.status, setCookies: fetched.authSetCookies }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(fetched.cart) },
    { status: 200, setCookies: fetched.authSetCookies }
  )
}

// --- 2. POST /account/api/cart/items ---

export async function handleCartAddItem(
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

  const bodyResult = await readAllowedJsonBody(request, [
    'variant_id',
    'quantity',
    'attribution',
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

  const attrCheck = parseOptionalAttributionField(bodyResult.body.attribution)
  if (!attrCheck.ok) return attrCheck.response

  const existingCookie = readSignedCartCookie(request, secret)
  let cartId = existingCookie.payload?.cart_id ?? null
  let authSetCookies: string[] = []
  let regionCountries: RegionCountryOption[] = []

  // Verify existing cart is still active (not completed/deleted) before adding
  if (cartId) {
    const probe = await fetchRawCart(request, cartId, options)
    authSetCookies = [...authSetCookies, ...probe.authSetCookies]
    if (!probe.ok) {
      if (probe.clearCartCookie) {
        cartId = null
      } else {
        return jsonBffResponse(
          normalizeErrorPayload(probe.body, probe.status, 'Unable to access shopping bag.'),
          { status: probe.status, setCookies: authSetCookies }
        )
      }
    }
  }

  if (!cartId) {
    const regionResult = await resolveEarliestUsdRegion(request, options)
    if (!regionResult.ok) return regionResult.response
    regionCountries = regionResult.region.countries

    const createPayload: Record<string, unknown> = {
      region_id: regionResult.region.id,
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
    authSetCookies = [...authSetCookies, ...created.authSetCookies]
    if (!created.ok) {
      return jsonBffResponse(
        normalizeErrorPayload(created.body, created.status, 'Unable to create shopping bag.'),
        { status: created.status, setCookies: authSetCookies }
      )
    }
    const createdCart =
      created.body.cart && typeof created.body.cart === 'object'
        ? (created.body.cart as Record<string, unknown>)
        : null
    if (!createdCart || typeof createdCart.id !== 'string') {
      return jsonBffResponse(
        { code: 'INVALID_UPSTREAM_RESPONSE', message: 'Created cart is missing an ID.' },
        { status: 502, setCookies: authSetCookies }
      )
    }
    cartId = createdCart.id
  }

  const addRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/line-items`,
    body: {
      variant_id: variantIdCheck.value,
      quantity: qtyRaw,
    },
    authMode: 'optional',
  })
  authSetCookies = [...authSetCookies, ...addRes.authSetCookies]
  if (!addRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(addRes.body, addRes.status, 'Unable to add item to bag.'),
      { status: addRes.status, setCookies: authSetCookies }
    )
  }

  const refreshRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/refresh`,
    body: {},
    authMode: 'optional',
  })
  authSetCookies = [...authSetCookies, ...refreshRes.authSetCookies]

  const finalCart = await fetchRawCart(request, cartId, options)
  authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
  if (!finalCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      { status: finalCart.status, setCookies: authSetCookies }
    )
  }

  const cartCookieHeader = buildSetSignedCookieHeader(
    CART_COOKIE_NAME,
    {
      cart_id: cartId,
      updated_at: new Date((options.nowMs ?? Date.now)()).toISOString(),
    } satisfies CartCookiePayload,
    { maxAge: CART_COOKIE_MAX_AGE_SECONDS, secure, secret }
  )

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart, regionCountries) },
    {
      status: 200,
      setCookies: [...authSetCookies, cartCookieHeader],
    }
  )
}

// --- 3. PATCH & DELETE /account/api/cart/items/[lineId] ---

export async function handleCartUpdateItem(
  request: Request,
  params: { lineId?: string },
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

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Shopping bag not found.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const currentCart = await fetchRawCart(request, cartId, options)
  if (!currentCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(currentCart.body, currentCart.status, 'Shopping bag not found.'),
      {
        status: currentCart.status,
        setCookies: [
          ...currentCart.authSetCookies,
          ...(currentCart.clearCartCookie
            ? [buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure })]
            : []),
        ],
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
      { status: 404, setCookies: currentCart.authSetCookies }
    )
  }

  let authSetCookies = [...currentCart.authSetCookies]
  const mutRes =
    qtyRaw === 0
      ? await callMedusaStore(request, {
          ...options,
          method: 'DELETE',
          path: `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineIdCheck.value)}`,
          authMode: 'optional',
        })
      : await callMedusaStore(request, {
          ...options,
          method: 'POST',
          path: `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineIdCheck.value)}`,
          body: { quantity: qtyRaw },
          authMode: 'optional',
        })
  authSetCookies = [...authSetCookies, ...mutRes.authSetCookies]
  if (!mutRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(mutRes.body, mutRes.status, 'Unable to update item quantity.'),
      { status: mutRes.status, setCookies: authSetCookies }
    )
  }

  const refreshRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/refresh`,
    body: {},
    authMode: 'optional',
  })
  authSetCookies = [...authSetCookies, ...refreshRes.authSetCookies]

  const finalCart = await fetchRawCart(request, cartId, options)
  authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
  if (!finalCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      { status: finalCart.status, setCookies: authSetCookies }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart) },
    { status: 200, setCookies: authSetCookies }
  )
}

export async function handleCartDeleteItem(
  request: Request,
  params: { lineId?: string },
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

  const lineIdCheck = validatePathId(params.lineId, 'lineId')
  if (!lineIdCheck.ok) return lineIdCheck.response

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Shopping bag not found.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const currentCart = await fetchRawCart(request, cartId, options)
  if (!currentCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(currentCart.body, currentCart.status, 'Shopping bag not found.'),
      {
        status: currentCart.status,
        setCookies: [
          ...currentCart.authSetCookies,
          ...(currentCart.clearCartCookie
            ? [buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure })]
            : []),
        ],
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
      { status: 404, setCookies: currentCart.authSetCookies }
    )
  }

  let authSetCookies = [...currentCart.authSetCookies]
  const delRes = await callMedusaStore(request, {
    ...options,
    method: 'DELETE',
    path: `/store/carts/${encodeURIComponent(cartId)}/line-items/${encodeURIComponent(lineIdCheck.value)}`,
    authMode: 'optional',
  })
  authSetCookies = [...authSetCookies, ...delRes.authSetCookies]
  if (!delRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(delRes.body, delRes.status, 'Unable to remove item from bag.'),
      { status: delRes.status, setCookies: authSetCookies }
    )
  }

  const refreshRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/refresh`,
    body: {},
    authMode: 'optional',
  })
  authSetCookies = [...authSetCookies, ...refreshRes.authSetCookies]

  const finalCart = await fetchRawCart(request, cartId, options)
  authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
  if (!finalCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      { status: finalCart.status, setCookies: authSetCookies }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart) },
    { status: 200, setCookies: authSetCookies }
  )
}

// --- 4. POST & DELETE /account/api/cart/promotions ---

async function handleCartPromotionMutation(
  request: Request,
  action: 'add' | 'remove',
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()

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

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const promoRes = await callMedusaStore(request, {
    ...options,
    method: action === 'add' ? 'POST' : 'DELETE',
    path: `/store/carts/${encodeURIComponent(cartId)}/promotions`,
    body: { promo_codes: [rawCode] },
    authMode: 'optional',
  })
  let authSetCookies = [...promoRes.authSetCookies]
  if (!promoRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        promoRes.body,
        promoRes.status,
        action === 'add'
          ? 'That promo code is invalid or cannot be applied.'
          : 'Unable to remove promo code.'
      ),
      { status: promoRes.status, setCookies: authSetCookies }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
  if (!finalCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      { status: finalCart.status, setCookies: authSetCookies }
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
        { status: 400, setCookies: authSetCookies }
      )
    }
  }

  return jsonBffResponse({ cart: projected }, { status: 200, setCookies: authSetCookies })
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

export async function handleCartBind(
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

  const bodyResult = await readAllowedJsonBody(request, [])
  if (!bodyResult.ok) return bodyResult.response

  const authCookies = readAuthCookies(request)
  if (!authCookies.accessToken && !authCookies.refreshToken) {
    return jsonBffResponse(
      { code: 'AUTH_REQUIRED', message: 'Please sign in to attach your bag.' },
      { status: 401 }
    )
  }

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse({ cart: null, bound: false }, { status: 200 })
  }
  const cartId = parsedCartCookie.payload.cart_id

  const bindRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/customer`,
    body: {},
    authMode: 'required',
  })
  let authSetCookies = [...bindRes.authSetCookies]
  if (!bindRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        bindRes.body,
        bindRes.status,
        'Unable to attach this shopping bag to your account.'
      ),
      { status: bindRes.status, setCookies: authSetCookies }
    )
  }

  const finalCart = await fetchRawCart(request, cartId, options)
  authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
  if (!finalCart.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
      { status: finalCart.status, setCookies: authSetCookies }
    )
  }

  return jsonBffResponse(
    { cart: projectStorefrontCart(finalCart.cart), bound: true },
    { status: 200, setCookies: authSetCookies }
  )
}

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
  allowedCountries: Set<string>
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
  const str = (key: (typeof ADDRESS_ALLOWED_KEYS)[number], max = 200) => {
    const val = rec[key]
    if (val === undefined || val === null) return ''
    if (typeof val !== 'string') return ''
    return val.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max)
  }

  const first_name = str('first_name', 100)
  const last_name = str('last_name', 100)
  const company = str('company', 120)
  const address_1 = str('address_1', 300)
  const address_2 = str('address_2', 200)
  const city = str('city', 120)
  const province = str('province', 100)
  const postal_code = str('postal_code', 50)
  const country_code = str('country_code', 10).toLowerCase()
  const phone = str('phone', 50)

  if (!first_name || !last_name) {
    return { ok: false, message: `Please enter first and last name for ${label}.` }
  }
  if (!address_1) {
    return { ok: false, message: `Please enter a street address for ${label}.` }
  }
  if (!city) {
    return { ok: false, message: `Please enter a city for ${label}.` }
  }
  if (!phone) {
    return { ok: false, message: `Please enter a phone number for ${label}.` }
  }
  if (!/^[a-z]{2}$/.test(country_code)) {
    return { ok: false, message: `Please select a valid country for ${label}.` }
  }
  if (allowedCountries.size > 0 && !allowedCountries.has(country_code)) {
    return {
      ok: false,
      message: `Selected country (${country_code.toUpperCase()}) is not currently supported in this shipping region.`,
    }
  }
  if ((country_code === 'us' || country_code === 'ca') && !province) {
    return {
      ok: false,
      message: `Please enter a state or province for ${label}.`,
    }
  }

  return {
    ok: true,
    value: {
      first_name,
      last_name,
      company,
      address_1,
      address_2,
      city,
      province,
      postal_code,
      country_code,
      phone,
    },
  }
}

export async function handleCheckoutAddress(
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

  const bodyResult = await readAllowedJsonBody(request, [
    'email',
    'shipping_address',
    'billing_address',
    'same_as_shipping',
    'attribution',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const rawEmail =
    typeof bodyResult.body.email === 'string'
      ? bodyResult.body.email.trim().toLowerCase()
      : ''
  if (!rawEmail || rawEmail.length > 254 || !SIMPLE_EMAIL_PATTERN.test(rawEmail)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Please enter a valid email address.' },
      { status: 400 }
    )
  }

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

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const regionResult = await resolveEarliestUsdRegion(request, options)
  if (!regionResult.ok) return regionResult.response

  const allowedCountryCodes = new Set(
    regionResult.region.countries.map((c) => c.iso_2.toLowerCase())
  )

  const shippingCheck = validateCheckoutAddressInput(
    bodyResult.body.shipping_address,
    'shipping address',
    allowedCountryCodes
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

  const updateBody: Record<string, unknown> = {
    email: rawEmail,
    shipping_address: shippingCheck.value,
    billing_address: billingValue,
    ...(attrCheck.value
      ? { metadata: { d4u_attribution_v1: attrCheck.value } }
      : {}),
  }

  const updateRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}?fields=${CART_FETCH_FIELDS}`,
    body: updateBody,
    authMode: 'optional',
  })
  let authSetCookies = [...updateRes.authSetCookies]
  if (!updateRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(updateRes.body, updateRes.status, 'Unable to save checkout address.'),
      { status: updateRes.status, setCookies: authSetCookies }
    )
  }

  const returnedCart =
    updateRes.body.cart && typeof updateRes.body.cart === 'object'
      ? (updateRes.body.cart as Record<string, unknown>)
      : null

  const shippingRes = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: `/store/shipping-options?cart_id=${encodeURIComponent(cartId)}`,
    authMode: 'none',
  })

  let cartForProjection = returnedCart
  if (!cartForProjection) {
    const finalCart = await fetchRawCart(request, cartId, options)
    authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
    if (!finalCart.ok) {
      return jsonBffResponse(
        normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        { status: finalCart.status, setCookies: authSetCookies }
      )
    }
    cartForProjection = finalCart.cart
  }

  const projectedCart = projectStorefrontCart(
    cartForProjection,
    regionResult.region.countries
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
    { status: 200, setCookies: authSetCookies }
  )
}

// --- 7. GET & POST /account/api/checkout/shipping ---

export async function handleCheckoutShippingGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  const res = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: `/store/shipping-options?cart_id=${encodeURIComponent(cartId)}`,
    authMode: 'none',
  })
  if (!res.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(res.body, res.status, 'Unable to load shipping options.'),
      { status: res.status }
    )
  }

  return jsonBffResponse(
    {
      shipping_options: projectShippingOptions(res.body.shipping_options, 'usd'),
    },
    { status: 200 }
  )
}

export async function handleCheckoutShippingPost(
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

  const bodyResult = await readAllowedJsonBody(request, ['option_id'])
  if (!bodyResult.ok) return bodyResult.response

  const optionIdCheck = validatePathId(
    typeof bodyResult.body.option_id === 'string'
      ? bodyResult.body.option_id
      : '',
    'option_id'
  )
  if (!optionIdCheck.ok) return optionIdCheck.response

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id

  // Re-verify option_id exists in the current filtered shipping options list
  const optionsRes = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: `/store/shipping-options?cart_id=${encodeURIComponent(cartId)}`,
    authMode: 'none',
  })
  if (!optionsRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        optionsRes.body,
        optionsRes.status,
        'Unable to verify shipping options.'
      ),
      { status: optionsRes.status }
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

  const addShipRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/carts/${encodeURIComponent(cartId)}/shipping-methods?fields=${CART_FETCH_FIELDS}`,
    body: { option_id: optionIdCheck.value },
    authMode: 'optional',
  })
  let authSetCookies = [...addShipRes.authSetCookies]
  if (!addShipRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        addShipRes.body,
        addShipRes.status,
        'Unable to select shipping method.'
      ),
      { status: addShipRes.status, setCookies: authSetCookies }
    )
  }

  let cartForProjection =
    addShipRes.body.cart && typeof addShipRes.body.cart === 'object'
      ? (addShipRes.body.cart as Record<string, unknown>)
      : null
  if (!cartForProjection) {
    const finalCart = await fetchRawCart(request, cartId, options)
    authSetCookies = [...authSetCookies, ...finalCart.authSetCookies]
    if (!finalCart.ok) {
      return jsonBffResponse(
        normalizeErrorPayload(finalCart.body, finalCart.status, 'Unable to refresh shopping bag.'),
        { status: finalCart.status, setCookies: authSetCookies }
      )
    }
    cartForProjection = finalCart.cart
  }

  return jsonBffResponse(
    {
      cart: projectStorefrontCart(cartForProjection),
      shipping_options: currentOptions,
    },
    { status: 200, setCookies: authSetCookies }
  )
}

// --- 8. GET /account/api/checkout/payment-methods ---

export async function handleCheckoutPaymentMethodsGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const regionResult = await resolveEarliestUsdRegion(request, options)
  if (!regionResult.ok) return regionResult.response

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
      path: `/store/payment-providers?region_id=${encodeURIComponent(regionResult.region.id)}`,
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
  const oceanEnabled = rawOcean.enabled !== false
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
      enabled: oceanEnabled,
      threshold: oceanThreshold,
      currency: oceanCurrency,
    },
    ocean_sandbox: policyRes.body.ocean_sandbox === true,
    applepay_enabled: applepayEnabled,
  }

  return jsonBffResponse(responsePayload, { status: 200 })
}

// --- 9. POST /account/api/checkout/payment ---

export async function handleCheckoutPaymentPost(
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

  // Strictly accept ONLY { provider_id, cart_revision } — reject client amount, return_url, billing_address, etc.
  const bodyResult = await readAllowedJsonBody(request, [
    'provider_id',
    'cart_revision',
  ])
  if (!bodyResult.ok) return bodyResult.response

  const providerId =
    typeof bodyResult.body.provider_id === 'string'
      ? bodyResult.body.provider_id.trim()
      : ''
  if (!(ALLOWED_STOREFRONT_PROVIDERS as readonly string[]).includes(providerId)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Unsupported payment provider.' },
      { status: 400 }
    )
  }

  const cartRevision =
    typeof bodyResult.body.cart_revision === 'string'
      ? bodyResult.body.cart_revision.trim()
      : ''
  if (!SHA256_HEX_PATTERN.test(cartRevision)) {
    return jsonBffResponse(
      { code: 'INVALID_INPUT', message: 'Invalid cart revision.' },
      { status: 400 }
    )
  }

  const parsedCartCookie = readSignedCartCookie(request, secret)
  if (!parsedCartCookie.payload) {
    return jsonBffResponse(
      { code: 'CART_NOT_FOUND', message: 'Your shopping bag is empty.' },
      { status: 404 }
    )
  }
  const cartId = parsedCartCookie.payload.cart_id
  const typedProvider = providerId as StorefrontProviderId
  const nowIso = new Date((options.nowMs ?? Date.now)()).toISOString()

  const existingChk = readSignedCheckoutCookie(request, secret).payload
  const canReuseExisting =
    existingChk &&
    existingChk.cart_id === cartId &&
    existingChk.cart_revision === cartRevision &&
    existingChk.provider_id === typedProvider

  const idempotencyKey = canReuseExisting
    ? existingChk.idempotency_key
    : `chk_idem_${randomBytes(18).toString('base64url')}`
  const capabilityToken = canReuseExisting
    ? existingChk.capability_token
    : randomBytes(32).toString('base64url')

  const preboundPayload: CheckoutCookiePayload = {
    cart_id: cartId,
    cart_revision: cartRevision,
    provider_id: typedProvider,
    idempotency_key: idempotencyKey,
    capability_token: capabilityToken,
    ...(canReuseExisting && existingChk.attempt_ref
      ? { attempt_ref: existingChk.attempt_ref }
      : {}),
    updated_at: nowIso,
  }

  const preboundCookieHeader = buildSetSignedCookieHeader(
    CHECKOUT_COOKIE_NAME,
    preboundPayload,
    { maxAge: CHECKOUT_COOKIE_MAX_AGE_SECONDS, secure, secret }
  )

  const attemptRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: '/store/checkout/attempts',
    body: {
      cart_id: cartId,
      provider_id: typedProvider,
      cart_revision: cartRevision,
      return_profile: 'next_storefront',
    },
    extraHeaders: {
      'Idempotency-Key': idempotencyKey,
      'X-D4U-Checkout-Capability': capabilityToken,
    },
    authMode: 'optional',
  })

  if (!attemptRes.ok) {
    // On indeterminate upstream errors (5xx), still persist the pre-bound cookie
    // so retrying can recover the lost first response with the same idempotency key & capability token.
    // On 409 CHECKOUT_ALREADY_IN_PROGRESS / PAYMENT_SESSION_ALREADY_EXISTS, do NOT overwrite an existing active cookie.
    const shouldPersistPrebound =
      attemptRes.status >= 500 && !(existingChk && existingChk.attempt_ref)
    return jsonBffResponse(
      normalizeErrorPayload(
        attemptRes.body,
        attemptRes.status,
        'Unable to initiate checkout payment.'
      ),
      {
        status: attemptRes.status,
        setCookies: [
          ...attemptRes.authSetCookies,
          ...(shouldPersistPrebound ? [preboundCookieHeader] : []),
        ],
      }
    )
  }

  let view: StorefrontCheckoutAttemptView
  try {
    view = parseStorefrontCheckoutAttemptView(attemptRes.body)
  } catch {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Checkout service returned an invalid attempt payload.',
      },
      {
        status: 502,
        setCookies: [...attemptRes.authSetCookies, preboundCookieHeader],
      }
    )
  }

  const setCookies = [...attemptRes.authSetCookies]
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          completed_at: nowIso,
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
  } else if (view.state === 'declined' || view.state === 'cancelled') {
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
  } else {
    const boundCookie: CheckoutCookiePayload = {
      ...preboundPayload,
      attempt_ref: view.attempt_ref,
      capability_token: view.capability_token ?? capabilityToken,
      updated_at: nowIso,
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
}

// --- 10. GET /account/api/checkout/status & POST /account/api/checkout/complete ---

function resolveBoundAttemptFromCookie(
  request: Request,
  secret: string,
  optionalRef?: string | null
):
  | { ok: true; attempt_ref: string; capability_token: string }
  | { ok: false; response: Response } {
  const parsedChk = readSignedCheckoutCookie(request, secret).payload
  if (!parsedChk || !parsedChk.attempt_ref) {
    return {
      ok: false,
      response: jsonBffResponse(
        {
          code: 'CHECKOUT_SESSION_MISSING',
          message:
            'No active checkout session was found on this browser. If you completed payment, check your email or Order History.',
        },
        { status: 404 }
      ),
    }
  }

  if (optionalRef !== undefined && optionalRef !== null && optionalRef !== '') {
    const trimmed = optionalRef.trim()
    if (!CHECKOUT_REF_PATTERN.test(trimmed) || trimmed !== parsedChk.attempt_ref) {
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
    attempt_ref: parsedChk.attempt_ref,
    capability_token: parsedChk.capability_token,
  }
}

export async function handleCheckoutStatusGet(
  request: Request,
  options: BffRuntimeOptions = {}
): Promise<Response> {
  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)

  let refParam: string | null = null
  try {
    refParam = new URL(request.url).searchParams.get('ref')
  } catch {
    refParam = null
  }

  const resolved = resolveBoundAttemptFromCookie(request, secret, refParam)
  if (!resolved.ok) return resolved.response

  const statusRes = await callMedusaStore(request, {
    ...options,
    method: 'GET',
    path: `/store/checkout/attempts/${encodeURIComponent(resolved.attempt_ref)}`,
    extraHeaders: {
      'X-D4U-Checkout-Capability': resolved.capability_token,
    },
    authMode: 'none',
  })

  if (!statusRes.ok) {
    return jsonBffResponse(
      normalizeErrorPayload(
        statusRes.body,
        statusRes.status,
        'Unable to verify checkout status.'
      ),
      { status: statusRes.status }
    )
  }

  let view: StorefrontCheckoutAttemptView
  try {
    view = parseStorefrontCheckoutAttemptView(statusRes.body)
  } catch {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Checkout status response was malformed.',
      },
      { status: 502 }
    )
  }

  const nowIso = new Date((options.nowMs ?? Date.now)()).toISOString()
  const setCookies: string[] = []
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          completed_at: nowIso,
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
  } else if (view.state === 'declined' || view.state === 'cancelled') {
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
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
  const csrfError = validateMutationRequest(request, {
    requireJson: true,
    env: options.env,
  })
  if (csrfError) return csrfError

  const secret = resolveCookieSigningSecret(request, options.env)
  if (!secret) return cookieSecretUnavailableResponse()
  const secure = isSecureCookieRequest(request, options.env)

  const bodyResult = await readAllowedJsonBody(request, ['ref'])
  if (!bodyResult.ok) return bodyResult.response

  const optionalRef =
    typeof bodyResult.body.ref === 'string' ? bodyResult.body.ref : null
  const resolved = resolveBoundAttemptFromCookie(request, secret, optionalRef)
  if (!resolved.ok) return resolved.response

  const completeRes = await callMedusaStore(request, {
    ...options,
    method: 'POST',
    path: `/store/checkout/attempts/${encodeURIComponent(resolved.attempt_ref)}/complete`,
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
  } catch {
    return jsonBffResponse(
      {
        code: 'INVALID_UPSTREAM_RESPONSE',
        message: 'Checkout completion response was malformed.',
      },
      { status: 502 }
    )
  }

  const nowIso = new Date((options.nowMs ?? Date.now)()).toISOString()
  const setCookies: string[] = []
  if (view.state === 'completed' && view.order) {
    setCookies.push(
      buildSetSignedCookieHeader(
        RECEIPT_COOKIE_NAME,
        {
          ...view.order,
          completed_at: nowIso,
        } satisfies OrderReceiptCookiePayload,
        { maxAge: RECEIPT_COOKIE_MAX_AGE_SECONDS, secure, secret }
      ),
      buildClearStorefrontCookieHeader(CART_COOKIE_NAME, { secure }),
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
  } else if (view.state === 'declined' || view.state === 'cancelled') {
    setCookies.push(
      buildClearStorefrontCookieHeader(CHECKOUT_COOKIE_NAME, { secure })
    )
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

  const parsed = readSignedReceiptCookie(request, secret)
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

// --- 12. /checkout/callback 303 Redirect Builder ---

/**
 * Builds a strict same-origin relative redirect target for `/checkout/callback`
 * (`GET` and `POST` cross-site PSP redirects from PayPal / Oceanpayment).
 * NEVER trusts client `Host`, `X-Forwarded-Host`, arbitrary `next`, or form amount/status.
 */
export function buildCheckoutCallbackRedirectLocation(
  searchParams: URLSearchParams
): string {
  const rawRef = searchParams.get('ref')?.trim() ?? ''
  if (rawRef && CHECKOUT_REF_PATTERN.test(rawRef)) {
    return `/checkout/return?ref=${encodeURIComponent(rawRef)}`
  }
  return '/checkout/return'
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
