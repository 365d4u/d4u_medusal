import { toSafeHttpUrl } from './format.ts'

export type CustomProvider =
  | 'paypal_ppcp'
  | 'paypal_pay_in_4'
  | 'ocean_card'
  | 'ocean_applepay'

export type PaymentMode = 'full' | 'partial' | 'installment'

export type CustomOrderDbStatus = 'draft' | 'active' | 'completed' | 'cancelled'

export type PaymentCardEffectiveStatus =
  | 'open'
  | 'processing'
  | 'paid'
  | 'cancelled'
  | 'expired'

export type CombinedCardConflictReason =
  | 'ORDER_NOT_FOUND'
  | 'ORDER_ALREADY_PAID_IN_FULL'
  | 'ORDER_ALREADY_PROMOTED'
  | 'ORDER_CANCELLED'
  | 'AMOUNT_EXCEEDS_REMAINING_BALANCE'
  | 'CURRENCY_MISMATCH'
  | 'CUSTOMER_MISMATCH'
  | 'CARD_NOT_PAYABLE'
  | 'REMAINING_BALANCE_CHANGED'
  | 'CARD_EXPIRED'
  | 'DUPLICATE_ORDER_IN_CARD'

export interface CombinedPaymentConflictItem {
  custom_order_id?: string
  reason: CombinedCardConflictReason | string
}

/**
 * Strictly matches backend `billingKeys` in apps/backend/src/workflows/customization/intents.ts.
 * Note: `email` and `ip` are derived server-side from the target order/card and request IP.
 */
export interface BillingAddressInput {
  first_name: string
  last_name: string
  address_1: string
  address_2?: string
  phone: string
  country_code: string
  province?: string
  city?: string
  postal_code?: string
}

export interface PublicCustomOrder {
  id: string
  order_no: string
  bundle_group_no: string | null
  title: string
  status: CustomOrderDbStatus
  current_stage: 1 | 2 | 3 | 4
  stage_started: boolean
  sku: string
  currency_code: string
  product_total_cents: number
  shipping_fee_cents: number
  paid_total_cents: number
  refunded_total_cents: number
  version: number
}

export interface PublicOrderStage {
  stage_no: 1 | 2 | 3 | 4
  label: string
  unlock_threshold_cents: number
  is_already_unlocked: boolean
  is_threshold_met: boolean
  shortfall_cents: number
}

export interface PublicArtifact {
  id: string
  stage: 1 | 2 | 3 | 4
  kind: string
  title: string
  media_urls: string[]
  customer_confirmed_at: string | null
}

export interface CustomerPaymentRecord {
  id: string
  amount_cents: number
  currency_code: string
  provider: string
  payment_method: string
  status: string
  paid_at: string
  metadata_json?: {
    mode?: string
    installment?: {
      bnpl_provider?: string
      merchant_settled_full_upfront?: boolean
    }
    note?: string
  } | null
}

export interface CustomerQuoteRevision {
  id: string
  revision_no: number
  previous_product_total_cents: number
  new_product_total_cents: number
  previous_shipping_fee_cents: number
  new_shipping_fee_cents: number
  revision_reason: string
  created_at: string
}

export interface CustomerOrderListResponse {
  orders: PublicCustomOrder[]
  count: number
  limit: number
  offset: number
}

export interface CustomerOrderDetailResponse {
  order: PublicCustomOrder
  stages: PublicOrderStage[]
  remaining_balance_cents: number
  artifacts: PublicArtifact[]
  payments?: CustomerPaymentRecord[]
  quote_revisions?: CustomerQuoteRevision[]
}

export interface PublicPaymentCardItem {
  custom_order_no: string
  custom_order_id: string
  amount_cents: number
  suggested_amount_cents: number
  allow_amount_edit: boolean
  allow_customer_deselect: boolean
  item_kind?: 'new_draft_deposit' | 'active_order_installment' | 'active_order_balance'
  label?: string
}

export interface PublicSettledItem {
  custom_order_id: string
  custom_order_no: string
  allocated_amount_cents: number
}

export interface PublicPaymentCard {
  card_no: string
  status: PaymentCardEffectiveStatus
  effective_status: PaymentCardEffectiveStatus
  currency_code: string
  total_amount_cents: number
  suggested_total_cents: number
  expires_at: string | null
  ocean_over_limit: boolean
  ocean_exempt?: boolean
  allow_item_deselect?: boolean
  allow_amount_edit?: boolean
  items: PublicPaymentCardItem[]
  settled_total_cents?: number
  settled_items?: PublicSettledItem[]
  deselected_order_ids?: string[]
  executed_at?: string | null
  settled_ocean_over_limit?: boolean | null
}

export interface PaymentIntentSession {
  order_id?: string
  approval_url?: string
  checkout_url?: string
  funding_source?: 'paypal' | 'paylater'
  fields?: Record<string, string>
  sandbox?: boolean
  method?: 'Credit Card' | 'ApplePay'
}

export interface PaymentIntentResponse {
  id: string
  intent_no: string
  status:
    | 'created'
    | 'pending_gateway'
    | 'captured_pending_allocation'
    | 'settled'
    | 'unallocated_needs_refund'
    | 'failed'
    | 'cancelled'
    | 'expired'
  amount_cents: number
  currency_code: string
  payment_provider: CustomProvider
  expires_at: string
  session?: PaymentIntentSession
}

export interface SingleOrderCaptureReceipt {
  tranche_id: string
  order: PublicCustomOrder
  remaining_balance_cents: number
  is_fully_paid: boolean
  highest_threshold_met_stage_no: number
}

export interface CombinedCardCaptureReceipt {
  card: PublicPaymentCard
  total_charged_cents: number
  receipts: SingleOrderCaptureReceipt[]
}

export type CaptureIntentResponse =
  | SingleOrderCaptureReceipt
  | CombinedCardCaptureReceipt

export function isCombinedCardCaptureReceipt(
  receipt: CaptureIntentResponse
): receipt is CombinedCardCaptureReceipt {
  return 'card' in receipt && Array.isArray(receipt.receipts)
}

export class StoreApiError extends Error {
  public readonly status: number
  public readonly code: string
  public readonly conflicts?: CombinedPaymentConflictItem[]

  constructor(
    status: number,
    code: string,
    message: string,
    conflicts?: CombinedPaymentConflictItem[]
  ) {
    super(message)
    this.name = 'StoreApiError'
    this.status = status
    this.code = code
    this.conflicts = conflicts
  }
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface PendingPaymentContext {
  intent_id: string
  intent_no?: string
  ref: string
  target: 'card' | 'order'
  card_token?: string
  card_no?: string
  order_id?: string
  order_no?: string
  amount_cents: number
  currency_code: string
  payment_provider: CustomProvider
  created_at: string
}

const CUSTOMER_TOKEN_KEY = 'd4u_custom_customer_jwt'
const CUSTOMER_EMAIL_KEY = 'd4u_custom_customer_email'
const PAYMENT_CTX_INTENT_PREFIX = 'd4u_pi_ctx:'
const PAYMENT_CTX_REF_PREFIX = 'd4u_pi_ref:'
const PAYMENT_CTX_LATEST_KEY = 'd4u_pi_latest'
const IDEMPOTENCY_PREFIX = 'd4u_idem:'

function defaultSessionStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

function getBackendBaseUrl(): string {
  const raw =
    process.env.NEXT_PUBLIC_MEDUSA_BACKEND_URL?.trim() || 'http://localhost:9000'
  return raw.replace(/\/+$/, '')
}

function getPublishableApiKey(): string {
  return process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim() || ''
}

export function isOceanProvider(provider: CustomProvider): boolean {
  return provider === 'ocean_card' || provider === 'ocean_applepay'
}

export function resolveOceanCheckoutUrl(sandbox = false): string {
  return sandbox
    ? 'https://test-secure.oceanpayment.com/gateway/service/pay'
    : 'https://secure.oceanpayment.com/gateway/service/pay'
}

export function isAllowedOceanEndpoint(rawUrl: string): boolean {
  const safe = toSafeHttpUrl(rawUrl)
  if (!safe) return false
  try {
    const parsed = new URL(safe)
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'secure.oceanpayment.com' ||
        parsed.hostname === 'test-secure.oceanpayment.com')
    )
  } catch {
    return false
  }
}

/**
 * Generates a short non-secret client return reference used to correlate
 * gateway redirects back to sessionStorage without placing sensitive tokens in URLs.
 */
export function createClientReturnRef(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `ref_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
  }
  return `ref_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
}

/**
 * Builds a same-origin relative return path guaranteed to exclude any private card token.
 */
export function buildSafeReturnPath(
  target: 'card' | 'order',
  ref: string,
  options?: { cardToken?: string; orderId?: string }
): string {
  const cleanRef = ref.replace(/[^A-Za-z0-9_-]/g, '')
  if (!cleanRef) {
    throw new Error('A valid return reference is required')
  }
  const params = new URLSearchParams()
  params.set('target', target)
  params.set('ref', cleanRef)
  if (target === 'order' && options?.orderId) {
    params.set('order_id', options.orderId)
  }
  const path = `/payment/return?${params.toString()}`
  if (options?.cardToken && path.includes(options.cardToken)) {
    throw new Error('Return path must never contain a payment card token')
  }
  if (!/^\/(?!\/)/.test(path) || /[\\\s\x00-\x1f\x7f]/.test(path)) {
    throw new Error('Invalid same-origin return path')
  }
  return path
}

/**
 * Strips unknown fields and trims values to strictly match backend `billingKeys`.
 */
export function sanitizeBillingAddress(
  input: Partial<BillingAddressInput>
): BillingAddressInput {
  const allowedKeys: (keyof BillingAddressInput)[] = [
    'first_name',
    'last_name',
    'address_1',
    'address_2',
    'phone',
    'country_code',
    'province',
    'city',
    'postal_code',
  ]
  const out: Record<string, string> = {}
  for (const key of allowedKeys) {
    const val = input[key]
    if (typeof val === 'string') {
      const trimmed = val.trim().slice(0, 250)
      if (trimmed) {
        out[key] = key === 'country_code' ? trimmed.toUpperCase() : trimmed
      }
    }
  }
  return {
    first_name: out.first_name ?? '',
    last_name: out.last_name ?? '',
    address_1: out.address_1 ?? '',
    phone: out.phone ?? '',
    country_code: out.country_code ?? 'US',
    ...(out.address_2 ? { address_2: out.address_2 } : {}),
    ...(out.city ? { city: out.city } : {}),
    ...(out.province ? { province: out.province } : {}),
    ...(out.postal_code ? { postal_code: out.postal_code } : {}),
  }
}

export function validateBillingAddress(
  input: Partial<BillingAddressInput>
): string | null {
  const clean = sanitizeBillingAddress(input)
  if (!clean.first_name) return 'Please enter the cardholder first name.'
  if (!clean.last_name) return 'Please enter the cardholder last name.'
  if (!clean.address_1) return 'Please enter your billing street address.'
  if (!clean.phone) return 'Please enter a contact phone number for verification.'
  if (!/^[A-Z]{2}$/.test(clean.country_code)) {
    return 'Please select a valid 2-letter billing country.'
  }
  return null
}

// --- SessionStorage: Customer Bearer JWT (Zero Cookie) ---

export function saveCustomerSession(
  token: string,
  email?: string,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  storage.setItem(CUSTOMER_TOKEN_KEY, token)
  if (email) storage.setItem(CUSTOMER_EMAIL_KEY, email.trim().toLowerCase())
}

export function getCustomerToken(
  storage: StorageLike | null = defaultSessionStorage()
): string | null {
  if (!storage) return null
  const token = storage.getItem(CUSTOMER_TOKEN_KEY)
  return token && token.trim() ? token.trim() : null
}

export function getCustomerEmail(
  storage: StorageLike | null = defaultSessionStorage()
): string | null {
  if (!storage) return null
  return storage.getItem(CUSTOMER_EMAIL_KEY)
}

export function clearCustomerSession(
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  storage.removeItem(CUSTOMER_TOKEN_KEY)
  storage.removeItem(CUSTOMER_EMAIL_KEY)
}

// --- SessionStorage: Pending Payment Context ---

export function savePaymentContext(
  ctx: PendingPaymentContext,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  const serialized = JSON.stringify(ctx)
  storage.setItem(PAYMENT_CTX_INTENT_PREFIX + ctx.intent_id, serialized)
  if (ctx.ref) {
    storage.setItem(PAYMENT_CTX_REF_PREFIX + ctx.ref, serialized)
  }
  storage.setItem(PAYMENT_CTX_LATEST_KEY, serialized)
}

function parseStoredContext(raw: string | null): PendingPaymentContext | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<PendingPaymentContext>
    if (
      !parsed ||
      typeof parsed.intent_id !== 'string' ||
      !parsed.intent_id ||
      (parsed.target !== 'card' && parsed.target !== 'order')
    ) {
      return null
    }
    return parsed as PendingPaymentContext
  } catch {
    return null
  }
}

export function resolvePaymentContext(
  lookup: { intentId?: string | null; ref?: string | null },
  storage: StorageLike | null = defaultSessionStorage()
): PendingPaymentContext | null {
  if (!storage) return null
  if (lookup.intentId) {
    const byIntent = parseStoredContext(
      storage.getItem(PAYMENT_CTX_INTENT_PREFIX + lookup.intentId)
    )
    if (byIntent) return byIntent
  }
  if (lookup.ref) {
    const byRef = parseStoredContext(
      storage.getItem(PAYMENT_CTX_REF_PREFIX + lookup.ref)
    )
    if (byRef) return byRef
  }
  const latest = parseStoredContext(storage.getItem(PAYMENT_CTX_LATEST_KEY))
  if (!latest) return null
  if (lookup.intentId && latest.intent_id !== lookup.intentId) return null
  if (lookup.ref && latest.ref && latest.ref !== lookup.ref) return null
  return latest
}

export function clearPaymentContext(
  ctx: Pick<PendingPaymentContext, 'intent_id' | 'ref'>,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  storage.removeItem(PAYMENT_CTX_INTENT_PREFIX + ctx.intent_id)
  if (ctx.ref) storage.removeItem(PAYMENT_CTX_REF_PREFIX + ctx.ref)
  const latest = parseStoredContext(storage.getItem(PAYMENT_CTX_LATEST_KEY))
  if (latest && latest.intent_id === ctx.intent_id) {
    storage.removeItem(PAYMENT_CTX_LATEST_KEY)
  }
}

// --- SessionStorage: Stable Idempotency Key Lifecycle ---

interface StoredIdempotencyRecord {
  fingerprint: string
  key: string
  return_ref: string
}

function generateIdempotencyKey(prefix: string): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 14)}`
  return `${prefix}_${rand}`.slice(0, 120)
}

/**
 * Reuses the exact same idempotency_key + return_ref when retrying an identical
 * payment attempt (e.g., after an ambiguous network drop), while issuing a fresh
 * key whenever selection, amounts, or provider changes.
 */
export function getOrCreatePaymentAttempt(
  scopeKey: string,
  fingerprint: string,
  storage: StorageLike | null = defaultSessionStorage()
): { idempotencyKey: string; returnRef: string } {
  const storageKey = IDEMPOTENCY_PREFIX + scopeKey
  if (storage) {
    try {
      const raw = storage.getItem(storageKey)
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredIdempotencyRecord>
        if (
          parsed.fingerprint === fingerprint &&
          typeof parsed.key === 'string' &&
          parsed.key.length > 0 &&
          typeof parsed.return_ref === 'string' &&
          parsed.return_ref.length > 0
        ) {
          return { idempotencyKey: parsed.key, returnRef: parsed.return_ref }
        }
      }
    } catch {
      // Ignore malformed storage entry and generate a new record.
    }
  }

  const next: StoredIdempotencyRecord = {
    fingerprint,
    key: generateIdempotencyKey('d4u_web'),
    return_ref: createClientReturnRef(),
  }
  if (storage) {
    storage.setItem(storageKey, JSON.stringify(next))
  }
  return { idempotencyKey: next.key, returnRef: next.return_ref }
}

export function clearPaymentAttempt(
  scopeKey: string,
  storage: StorageLike | null = defaultSessionStorage()
): void {
  if (!storage) return
  storage.removeItem(IDEMPOTENCY_PREFIX + scopeKey)
}

// --- Error & Conflict Copy Mapping (North American Fine Jewelry Tone) ---

export function describeConflictReason(reason: string): string {
  switch (reason) {
    case 'ORDER_ALREADY_PAID_IN_FULL':
      return 'This bespoke piece has already been paid in full.'
    case 'ORDER_ALREADY_PROMOTED':
      return 'This custom design has already received its initial payment and moved into studio tracking.'
    case 'ORDER_CANCELLED':
      return 'This bespoke order has been cancelled and is no longer payable.'
    case 'AMOUNT_EXCEEDS_REMAINING_BALANCE':
      return 'The entered payment amount exceeds the latest remaining balance on this piece.'
    case 'REMAINING_BALANCE_CHANGED':
      return 'The balance on this custom order was updated after this card was issued.'
    case 'CARD_EXPIRED':
      return 'This concierge payment card has expired.'
    case 'CARD_NOT_PAYABLE':
      return 'This payment card is no longer open for payment.'
    case 'CURRENCY_MISMATCH':
      return 'The order currency does not match this payment card.'
    case 'CUSTOMER_MISMATCH':
      return 'Order ownership could not be matched to this payment card.'
    case 'ORDER_NOT_FOUND':
      return 'One of the bespoke pieces on this card could not be found.'
    case 'DUPLICATE_ORDER_IN_CARD':
      return 'A duplicate custom order appeared in the payment selection.'
    default:
      return 'Order details have changed since this card was prepared. Please refresh to view the latest balances.'
  }
}

export function describeStoreError(error: unknown): string {
  if (error instanceof StoreApiError) {
    switch (error.code) {
      case 'UNAUTHORIZED':
        return 'Your private studio session has expired. Please sign in to continue.'
      case 'OCEAN_LIMIT_EXCEEDED':
        return 'This payment amount exceeds the single-transaction limit for Credit Card and Apple Pay. Please select PayPal or PayPal Pay Later, or contact your jewelry concierge.'
      case 'COMBINED_PAYMENT_CONFLICT':
        return 'One or more pieces on this payment card have updated balances or statuses. Review the details below and refresh before retrying.'
      case 'PAYMENT_PENDING':
        return 'Your payment is still being confirmed by the payment provider. Please wait a moment and retry verification.'
      case 'SESSION_NOT_READY':
        return 'Your secure checkout session is still initializing. Please try again in a few seconds.'
      case 'UNALLOCATED_NEEDS_REFUND':
        return 'Your payment was captured securely, but one or more order details changed during checkout. Our jewelry concierge and finance team have been notified automatically and will prioritize your refund or adjustment.'
      case 'CAPTURE_REFUNDED':
        return 'This unallocated payment has already been refunded to your original payment method.'
      case 'PROVIDER_DISABLED':
        return 'This payment method is currently unavailable. Please choose another payment option.'
      case 'PAYMENT_CONFIG_UNAVAILABLE':
      case 'GATEWAY_UNAVAILABLE':
      case 'SESSION_FAILED':
        return 'We could not connect to the payment provider right now. Your card has not been charged—please retry in a moment.'
      case 'CARD_EXPIRED':
        return 'This concierge payment card has expired. Please contact your jewelry advisor for a fresh link.'
      case 'INVALID_INTENT':
        return error.message || 'Please review your payment details and billing address, then try again.'
      case 'CONFLICT':
        return error.message || 'This order was recently updated. Please refresh to load the latest balance.'
      default:
        return error.message || 'We could not complete your request right now. Please try again.'
    }
  }
  if (error instanceof Error && error.message) {
    return error.message
  }
  return 'A network error occurred. Please check your connection and try again.'
}

// --- Core Fetch Wrapper ---

interface RequestOptions {
  method?: 'GET' | 'POST'
  body?: Record<string, unknown>
  bearerToken?: string
  cardToken?: string
  includePublishableKey?: boolean
  fetchImpl?: typeof fetch
}

async function storeRequest<T>(
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const {
    method = 'GET',
    body,
    bearerToken,
    cardToken,
    includePublishableKey = true,
    fetchImpl = fetch,
  } = options

  const headers: Record<string, string> = {
    Accept: 'application/json',
  }

  if (includePublishableKey) {
    const publishableKey = getPublishableApiKey()
    if (publishableKey) {
      headers['x-publishable-api-key'] = publishableKey
    }
  }
  if (bearerToken) {
    headers.Authorization = `Bearer ${bearerToken}`
  }
  if (cardToken) {
    headers['X-Custom-Payment-Card-Token'] = cardToken
  }
  if (method === 'POST') {
    headers['Content-Type'] = 'application/json'
  }

  const url = `${getBackendBaseUrl()}${path}`
  const response = await fetchImpl(url, {
    method,
    headers,
    cache: 'no-store',
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>
    } catch {
      parsed = {}
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string'
        ? parsed.code
        : response.status === 401
          ? 'UNAUTHORIZED'
          : response.status === 404
            ? 'NOT_FOUND'
            : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : `Request failed with status ${response.status}`
    const conflicts = Array.isArray(parsed.conflicts)
      ? (parsed.conflicts as CombinedPaymentConflictItem[])
      : undefined
    throw new StoreApiError(response.status, code, message, conflicts)
  }

  return parsed as T
}

// --- Public Store Endpoints ---

export async function loginCustomer(
  email: string,
  password: string,
  fetchImpl?: typeof fetch
): Promise<{ token: string }> {
  const res = await storeRequest<{ token?: string }>(
    '/auth/customer/emailpass',
    {
      method: 'POST',
      body: { email: email.trim().toLowerCase(), password },
      includePublishableKey: false,
      fetchImpl,
    }
  )
  if (!res.token || typeof res.token !== 'string') {
    throw new StoreApiError(
      401,
      'UNAUTHORIZED',
      'Sign-in did not return an access token.'
    )
  }
  return { token: res.token }
}

export async function fetchPaymentCard(
  token: string,
  fetchImpl?: typeof fetch
): Promise<PublicPaymentCard> {
  return storeRequest<PublicPaymentCard>(
    `/store/custom-orders/payment-cards/${encodeURIComponent(token)}`,
    {
      method: 'GET',
      cardToken: token,
      fetchImpl,
    }
  )
}

export interface CreateCardPaymentIntentPayload {
  payment_provider: CustomProvider
  payment_mode: PaymentMode
  currency_code: string
  selected_order_ids: string[]
  amount_overrides_cents?: Record<string, number>
  idempotency_key: string
  return_path: string
  billing_address?: BillingAddressInput
}

export async function createCardPaymentIntent(
  cardToken: string,
  payload: CreateCardPaymentIntentPayload,
  fetchImpl?: typeof fetch
): Promise<PaymentIntentResponse> {
  if (payload.return_path.includes(cardToken)) {
    throw new StoreApiError(
      400,
      'INVALID_INTENT',
      'Return path must never contain a payment card token.'
    )
  }

  const body: Record<string, unknown> = {
    payment_provider: payload.payment_provider,
    payment_mode: payload.payment_mode,
    currency_code: payload.currency_code,
    selected_order_ids: payload.selected_order_ids,
    idempotency_key: payload.idempotency_key,
    return_path: payload.return_path,
  }
  if (
    payload.amount_overrides_cents &&
    Object.keys(payload.amount_overrides_cents).length > 0
  ) {
    body.amount_overrides_cents = payload.amount_overrides_cents
  }
  if (payload.billing_address && isOceanProvider(payload.payment_provider)) {
    body.billing_address = sanitizeBillingAddress(payload.billing_address)
  }

  return storeRequest<PaymentIntentResponse>(
    `/store/custom-orders/payment-cards/${encodeURIComponent(cardToken)}/payment-intents`,
    {
      method: 'POST',
      cardToken,
      body,
      fetchImpl,
    }
  )
}

export async function fetchCustomerOrders(
  bearerToken: string,
  params?: { limit?: number; offset?: number },
  fetchImpl?: typeof fetch
): Promise<CustomerOrderListResponse> {
  const qs = new URLSearchParams()
  if (params?.limit !== undefined) qs.set('limit', String(params.limit))
  if (params?.offset !== undefined) qs.set('offset', String(params.offset))
  const suffix = qs.toString() ? `?${qs.toString()}` : ''
  return storeRequest<CustomerOrderListResponse>(
    `/store/custom-orders${suffix}`,
    {
      method: 'GET',
      bearerToken,
      fetchImpl,
    }
  )
}

export async function fetchCustomerOrderDetail(
  bearerToken: string,
  orderId: string,
  fetchImpl?: typeof fetch
): Promise<CustomerOrderDetailResponse> {
  return storeRequest<CustomerOrderDetailResponse>(
    `/store/custom-orders/${encodeURIComponent(orderId)}`,
    {
      method: 'GET',
      bearerToken,
      fetchImpl,
    }
  )
}

export interface CreateOrderPaymentIntentPayload {
  payment_provider: CustomProvider
  payment_mode: PaymentMode
  currency_code: string
  amount_cents: number
  expected_version: number
  idempotency_key: string
  return_path: string
  billing_address?: BillingAddressInput
}

export async function createOrderPaymentIntent(
  bearerToken: string,
  orderId: string,
  payload: CreateOrderPaymentIntentPayload,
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
    body.billing_address = sanitizeBillingAddress(payload.billing_address)
  }

  return storeRequest<PaymentIntentResponse>(
    `/store/custom-orders/${encodeURIComponent(orderId)}/payment-intents`,
    {
      method: 'POST',
      bearerToken,
      body,
      fetchImpl,
    }
  )
}

export type CaptureAuth =
  | { kind: 'card'; cardToken: string }
  | { kind: 'customer'; bearerToken: string }

/**
 * Verifies and settles a payment intent strictly on the server.
 * Note: Backend `capture` endpoint enforces `acceptedFields = new Set()`, so body is always `{}`.
 */
export async function capturePaymentIntent(
  intentId: string,
  auth: CaptureAuth,
  fetchImpl?: typeof fetch
): Promise<CaptureIntentResponse> {
  return storeRequest<CaptureIntentResponse>(
    `/store/custom-orders/payment-intents/${encodeURIComponent(intentId)}/capture`,
    {
      method: 'POST',
      body: {},
      ...(auth.kind === 'card'
        ? { cardToken: auth.cardToken }
        : { bearerToken: auth.bearerToken }),
      fetchImpl,
    }
  )
}

/**
 * Helper to submit Oceanpayment hosted checkout form parameters via POST
 * to strictly allowlisted Oceanpayment hosts.
 */
export function submitOceanCheckoutForm(
  fields: Record<string, string>,
  sandbox = false
): void {
  const actionUrl = resolveOceanCheckoutUrl(sandbox)
  if (!isAllowedOceanEndpoint(actionUrl)) {
    throw new Error('Blocked unverified Oceanpayment checkout endpoint')
  }
  const form = document.createElement('form')
  form.method = 'POST'
  form.action = actionUrl
  form.style.display = 'none'
  for (const [key, value] of Object.entries(fields)) {
    const input = document.createElement('input')
    input.type = 'hidden'
    input.name = key
    input.value = String(value)
    form.appendChild(input)
  }
  document.body.appendChild(form)
  form.submit()
}
