import { track, type TrackDispatchOptions } from './dispatcher.ts'
import { trackAddPaymentInfo, trackPaymentCardViewed } from './events.ts'
import {
  CUSTOM_DEPOSIT_PLACEMENTS,
  PAYMENT_ATTEMPT_BUCKETS,
  PAYMENT_AUTH_STATES,
  PAYMENT_CARD_VIEW_STATES,
  PAYMENT_FAILURE_CODES,
  PAYMENT_FAILURE_STAGES,
  PAYMENT_ORDER_SOURCES,
  PAYMENT_TYPES,
  sanitizeCustomDepositPlacement,
  sanitizePaymentAttemptBucket,
  sanitizePaymentAuthState,
  sanitizePaymentCardViewState,
  sanitizePaymentFailureCode,
  sanitizePaymentFailureStage,
  sanitizePaymentOrderSource,
  sanitizePaymentType,
  type CustomDepositPlacement,
  type DispatchedWebEvent,
  type PaymentAttemptBucket,
  type PaymentAuthState,
  type PaymentCardViewState,
  type PaymentFailureCode,
  type PaymentFailureStage,
  type PaymentOrderSource,
  type PaymentType,
  type TrackingItem,
  type WebTrackingItem,
} from './types.ts'

export {
  CUSTOM_DEPOSIT_PLACEMENTS,
  PAYMENT_ATTEMPT_BUCKETS,
  PAYMENT_AUTH_STATES,
  PAYMENT_CARD_VIEW_STATES,
  PAYMENT_FAILURE_CODES,
  PAYMENT_FAILURE_STAGES,
  PAYMENT_ORDER_SOURCES,
  PAYMENT_TYPES,
  sanitizeCustomDepositPlacement,
  sanitizePaymentAttemptBucket,
  sanitizePaymentAuthState,
  sanitizePaymentCardViewState,
  sanitizePaymentFailureCode,
  sanitizePaymentFailureStage,
  sanitizePaymentOrderSource,
  sanitizePaymentType,
  type CustomDepositPlacement,
  type PaymentAttemptBucket,
  type PaymentAuthState,
  type PaymentCardViewState,
  type PaymentFailureCode,
  type PaymentFailureStage,
  type PaymentOrderSource,
  type PaymentType,
}

const ATTEMPT_STORAGE_PREFIX = 'd4u_ga4_pay_att:'
const SAFE_ATTEMPT_SCOPE_PATTERN = /^(?:cart|invoice|card|deposit):[A-Za-z0-9._-]{1,64}$/
const OPAQUE_TOKEN_SEGMENT_PATTERN = /^[A-Za-z0-9_-]{36,}$/

const memoryAttemptCounts = new Map<string, number>()

/**
 * Normalizes any storefront/card/invoice payment provider identifier into the
 * canonical GA4 `payment_type` enum (`card` | `paypal` | `apple_pay` | `klarna` | `afterpay`).
 */
export function normalizePaymentType(provider: unknown): PaymentType | undefined {
  if (typeof provider !== 'string') return undefined
  const normalized = provider.trim().toLowerCase()
  if (!normalized) return undefined

  if (
    normalized === 'card' ||
    normalized === 'credit_card' ||
    normalized === 'debit_card' ||
    normalized === 'credit card' ||
    normalized === 'ocean_card' ||
    normalized === 'oceanpayment_card' ||
    normalized === 'pp_oceanpayment_oceanpayment'
  ) {
    return 'card'
  }
  if (
    normalized === 'paypal' ||
    normalized === 'paypal_ppcp' ||
    normalized === 'paypal_pay_in_4' ||
    normalized === 'pp_paypal_paypal'
  ) {
    return 'paypal'
  }
  if (
    normalized === 'apple_pay' ||
    normalized === 'applepay' ||
    normalized === 'apple pay' ||
    normalized === 'applepay_hosted' ||
    normalized === 'ocean_applepay' ||
    normalized === 'oceanpayment_applepay' ||
    normalized === 'pp_oceanpayment-applepay_oceanpayment'
  ) {
    return 'apple_pay'
  }
  if (
    normalized === 'klarna' ||
    normalized === 'oceanpayment_klarna' ||
    normalized === 'pp_oceanpayment-klarna_oceanpayment'
  ) {
    return 'klarna'
  }
  if (
    normalized === 'afterpay' ||
    normalized === 'oceanpayment_afterpay' ||
    normalized === 'pp_oceanpayment-afterpay_oceanpayment'
  ) {
    return 'afterpay'
  }
  return undefined
}

export function resolveAttemptBucket(count: number): PaymentAttemptBucket {
  if (!Number.isFinite(count) || count <= 1) return '1'
  if (count === 2) return '2'
  return '3_plus'
}

function sanitizeAttemptScopeKey(scopeKey: unknown): string | null {
  if (typeof scopeKey !== 'string') return null
  const trimmed = scopeKey.trim()
  if (!trimmed || !SAFE_ATTEMPT_SCOPE_PATTERN.test(trimmed)) return null
  const suffix = trimmed.slice(trimmed.indexOf(':') + 1)
  if (OPAQUE_TOKEN_SEGMENT_PATTERN.test(suffix)) return null
  return trimmed
}

function readStoredAttemptCount(scopeKey: string): number {
  let count = memoryAttemptCounts.get(scopeKey) ?? 0
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const raw = window.sessionStorage.getItem(`${ATTEMPT_STORAGE_PREFIX}${scopeKey}`)
      if (raw !== null) {
        const parsed = Number.parseInt(raw, 10)
        if (Number.isSafeInteger(parsed) && parsed > count) {
          count = parsed
        }
      }
    }
  } catch {
    // Private browsing / restricted WebView: degrade silently to in-memory Map.
  }
  return count
}

function writeStoredAttemptCount(scopeKey: string, count: number): void {
  memoryAttemptCounts.set(scopeKey, count)
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(`${ATTEMPT_STORAGE_PREFIX}${scopeKey}`, String(count))
    }
  } catch {
    // Private browsing / restricted WebView: retain in-memory count only.
  }
}

export function incrementPaymentAttemptBucket(
  scopeKey?: string | null,
  carryOverScopeKey?: string | null
): PaymentAttemptBucket {
  try {
    const cleanPrimary = sanitizeAttemptScopeKey(scopeKey)
    const cleanCarryOver = sanitizeAttemptScopeKey(carryOverScopeKey)
    if (!cleanPrimary && !cleanCarryOver) return '1'

    const prevPrimary = cleanPrimary ? readStoredAttemptCount(cleanPrimary) : 0
    const prevCarryOver = cleanCarryOver ? readStoredAttemptCount(cleanCarryOver) : 0
    const next = Math.max(prevPrimary, prevCarryOver) + 1

    if (cleanPrimary) writeStoredAttemptCount(cleanPrimary, next)
    if (cleanCarryOver && cleanCarryOver !== cleanPrimary) {
      writeStoredAttemptCount(cleanCarryOver, next)
    }
    return resolveAttemptBucket(next)
  } catch {
    return '1'
  }
}

export function peekPaymentAttemptBucket(
  scopeKey?: string | null,
  carryOverScopeKey?: string | null
): PaymentAttemptBucket | undefined {
  try {
    const cleanPrimary = sanitizeAttemptScopeKey(scopeKey)
    const cleanCarryOver = sanitizeAttemptScopeKey(carryOverScopeKey)
    const count = Math.max(
      cleanPrimary ? readStoredAttemptCount(cleanPrimary) : 0,
      cleanCarryOver ? readStoredAttemptCount(cleanCarryOver) : 0
    )
    return count > 0 ? resolveAttemptBucket(count) : undefined
  } catch {
    return undefined
  }
}

export function resetPaymentAnalyticsForTests(): void {
  memoryAttemptCounts.clear()
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const toRemove: string[] = []
      for (let i = 0; i < window.sessionStorage.length; i += 1) {
        const key = window.sessionStorage.key(i)
        if (key && key.startsWith(ATTEMPT_STORAGE_PREFIX)) {
          toRemove.push(key)
        }
      }
      for (const key of toRemove) {
        window.sessionStorage.removeItem(key)
      }
    }
  } catch {
    // Ignore restricted sessionStorage in tests.
  }
}

export function resolveCardOrderSource(params: {
  isPendingDeposit?: boolean
  isSingleCustomDeposit?: boolean
  isSelfServeDepositReceipt?: boolean
  cardId?: string | null
  isShippingOnly?: boolean
  isMixed?: boolean
  hasFlowMilestone?: boolean
}): PaymentOrderSource {
  if (
    params.isPendingDeposit ||
    params.isSingleCustomDeposit ||
    params.isSelfServeDepositReceipt ||
    (typeof params.cardId === 'string' && params.cardId.startsWith('cc_ss_'))
  ) {
    return 'custom_deposit'
  }
  if (params.isShippingOnly) return 'shipping_fee_bill'
  if (params.isMixed) return 'custom_mixed'
  if (params.hasFlowMilestone) return 'flow_milestone'
  return 'custom_card'
}

export function resolveCardViewState(params: {
  kind: 'custom' | 'invoice'
  status: string | null | undefined
  hasReceipt?: boolean
  isGatewayReturn?: boolean
}): PaymentCardViewState {
  const status = (params.status ?? '').trim().toLowerCase()
  if (status === 'paid' || params.hasReceipt) return 'paid_revisit'
  if (params.kind === 'custom') {
    if (status === 'open') {
      return params.isGatewayReturn ? 'gateway_return' : 'first_open'
    }
    return 'closed_revisit'
  }
  if (status === 'unpaid') {
    return params.isGatewayReturn ? 'gateway_return' : 'first_open'
  }
  if (status === 'failed' && params.isGatewayReturn) {
    return 'gateway_return'
  }
  return 'closed_revisit'
}

export function mapValidationFieldToFailureCode(
  fieldId: string | null | undefined
): PaymentFailureCode {
  if (typeof fieldId !== 'string' || !fieldId.trim()) return 'invalid_form'
  const lower = fieldId.trim().toLowerCase()
  if (lower.includes('email')) return 'invalid_email'
  if (lower.includes('first-name') || lower.includes('last-name') || lower.includes('first_name') || lower.includes('last_name')) {
    return 'invalid_name'
  }
  if (lower.includes('phone')) return 'invalid_phone'
  if (lower.includes('deposit-brief') || lower.includes('brief')) return 'invalid_deposit_brief'
  if (lower.includes('terms')) return 'terms_unchecked'
  if (
    lower.includes('country') ||
    lower.includes('address') ||
    lower.includes('city') ||
    lower.includes('province') ||
    lower.includes('postal') ||
    lower.includes('delivery')
  ) {
    return 'invalid_address'
  }
  return 'invalid_form'
}

export function classifySessionInitFailureCode(err: unknown): 'network_error' | 'session_error' {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return 'network_error'
    }
    if (err && typeof err === 'object') {
      const record = err as { name?: unknown; message?: unknown; status?: unknown; code?: unknown }
      if (typeof record.status === 'number' && record.status >= 400) {
        return 'session_error'
      }
      if (err instanceof TypeError) {
        return 'network_error'
      }
      const text = `${String(record.name ?? '')} ${String(record.message ?? '')}`
      if (/network|failed to fetch|load failed|offline|timeout|aborted/i.test(text)) {
        return 'network_error'
      }
    }
  } catch {
    // Fall through cleanly.
  }
  return 'session_error'
}

export function classifyCardFrameFailure(
  rawMessage: string | null | undefined,
  options: { isApplePay?: boolean; clearAttempt?: boolean } = {}
): { failureStage: PaymentFailureStage; failureCode: PaymentFailureCode } {
  const msg = typeof rawMessage === 'string' ? rawMessage : ''
  if (
    options.isApplePay &&
    !options.clearAttempt &&
    /sheet\s*was\s*closed|wallet.*closed|apple\s*pay.*closed|closed/i.test(msg)
  ) {
    return { failureStage: 'wallet_closed', failureCode: 'wallet_closed' }
  }
  if (/card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty|required/i.test(msg)) {
    return { failureStage: 'client_validation', failureCode: 'incomplete_card' }
  }
  if (/unable to start/i.test(msg)) {
    return { failureStage: 'session_init', failureCode: 'session_error' }
  }
  return { failureStage: 'gateway_declined', failureCode: 'declined' }
}

function safeNonNegativeCents(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined
  const rounded = Math.round(value)
  return Number.isSafeInteger(rounded) ? rounded : undefined
}

function safeCurrencyCode(value: unknown): string {
  if (typeof value === 'string' && /^[A-Za-z]{3}$/.test(value.trim())) {
    return value.trim().toUpperCase()
  }
  return 'USD'
}

export function safeTrackCustomDepositStart(
  input: {
    placement: CustomDepositPlacement
    authState: PaymentAuthState
    productId: string
    title?: string | null
    pricingMode?: 'custom_quote' | 'standard'
    depositCents?: number | null
    currency?: string | null
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  try {
    const placement = sanitizeCustomDepositPlacement(input.placement)
    const authState = sanitizePaymentAuthState(input.authState)
    if (!placement || !authState) return null

    const safeDepositCents = safeNonNegativeCents(input.depositCents)
    const currency = safeCurrencyCode(input.currency)
    const pricingMode = input.pricingMode === 'standard' ? 'standard' : 'custom_quote'
    const items: WebTrackingItem[] = input.productId
      ? [
          {
            item_id: input.productId,
            quantity: 1,
            ...(input.title ? { item_name: input.title } : {}),
            ...(safeDepositCents !== undefined ? { price_cents: safeDepositCents } : {}),
          },
        ]
      : []

    return track(
      {
        event_name: 'custom_deposit_start',
        isolated_attribution: true,
        items,
        metadata: {
          page_type: 'pdp_custom',
        },
        properties: {
          order_source: 'custom_deposit',
          placement,
          pricing_mode: pricingMode,
          auth_state: authState,
        },
        currency,
        ...(safeDepositCents !== undefined ? { value_cents: safeDepositCents } : {}),
      },
      options
    )
  } catch {
    return null
  }
}

export function safeTrackPaymentCardViewed(
  input: {
    kind: 'custom' | 'invoice'
    cardRef: string
    cardNo?: string | null
    amountCents?: number | null
    currency?: string | null
    items?: TrackingItem[]
    orderSource: PaymentOrderSource
    cardViewState: PaymentCardViewState
    authState?: PaymentAuthState
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  try {
    const orderSource = sanitizePaymentOrderSource(input.orderSource)
    const cardViewState = sanitizePaymentCardViewState(input.cardViewState)
    const authState = sanitizePaymentAuthState(input.authState)
    const safeAmount = safeNonNegativeCents(input.amountCents)
    return trackPaymentCardViewed(
      {
        kind: input.kind,
        cardRef: input.cardRef,
        cardNo: input.cardNo,
        amountCents: safeAmount,
        currency: safeCurrencyCode(input.currency),
        items: input.items,
        properties: {
          ...(orderSource ? { order_source: orderSource } : {}),
          ...(cardViewState ? { card_view_state: cardViewState } : {}),
          ...(authState ? { auth_state: authState } : {}),
        },
      },
      options
    )
  } catch {
    return null
  }
}

export function safeTrackPaymentMethodSelected(
  input: {
    orderSource: PaymentOrderSource
    nextProvider: unknown
    previousProvider: unknown
    pageType?: 'checkout' | 'payment_card_custom' | 'payment_card_invoice'
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  try {
    const orderSource = sanitizePaymentOrderSource(input.orderSource)
    const nextType = normalizePaymentType(input.nextProvider)
    const previousType = normalizePaymentType(input.previousProvider)
    if (!orderSource || !nextType || !previousType || nextType === previousType) {
      return null
    }
    const pageType =
      input.pageType ??
      (orderSource === 'standard'
        ? 'checkout'
        : orderSource === 'invoice'
          ? 'payment_card_invoice'
          : 'payment_card_custom')

    return track(
      {
        event_name: 'payment_method_selected',
        isolated_attribution: true,
        metadata: { page_type: pageType },
        properties: {
          order_source: orderSource,
          payment_type: nextType,
          previous_payment_type: previousType,
        },
      },
      options
    )
  } catch {
    return null
  }
}

export function safeTrackPaymentSubmit(
  input: {
    kind?: 'custom' | 'invoice'
    orderSource: PaymentOrderSource
    provider: unknown
    amountCents: number | null | undefined
    currency?: string | null
    attemptScopeKey?: string | null
    carryOverAttemptScopeKey?: string | null
    authState?: PaymentAuthState
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  try {
    const safeAmount = safeNonNegativeCents(input.amountCents)
    if (safeAmount === undefined) return null

    const orderSource = sanitizePaymentOrderSource(input.orderSource)
    const paymentType = normalizePaymentType(input.provider)
    const attemptBucket = incrementPaymentAttemptBucket(
      input.attemptScopeKey,
      input.carryOverAttemptScopeKey
    )
    const authState = sanitizePaymentAuthState(input.authState)

    return trackAddPaymentInfo(
      {
        ...(input.kind ? { kind: input.kind } : {}),
        amountCents: safeAmount,
        currency: safeCurrencyCode(input.currency),
        properties: {
          ...(orderSource ? { order_source: orderSource } : {}),
          ...(paymentType ? { payment_type: paymentType } : {}),
          attempt_bucket: attemptBucket,
          ...(authState ? { auth_state: authState } : {}),
        },
      },
      options
    )
  } catch {
    return null
  }
}

export function safeTrackPaymentAttemptFailed(
  input: {
    orderSource: PaymentOrderSource
    provider?: unknown
    failureStage: PaymentFailureStage
    failureCode: PaymentFailureCode
    amountCents?: number | null
    currency?: string | null
    attemptScopeKey?: string | null
    carryOverAttemptScopeKey?: string | null
    authState?: PaymentAuthState
    pageType?: 'checkout' | 'payment_card_custom' | 'payment_card_invoice'
  },
  options?: TrackDispatchOptions
): DispatchedWebEvent | null {
  try {
    const orderSource = sanitizePaymentOrderSource(input.orderSource)
    const failureStage = sanitizePaymentFailureStage(input.failureStage)
    const failureCode = sanitizePaymentFailureCode(input.failureCode)
    if (!orderSource || !failureStage || !failureCode) return null

    const paymentType = normalizePaymentType(input.provider)
    const authState = sanitizePaymentAuthState(input.authState)
    const attemptBucket = peekPaymentAttemptBucket(
      input.attemptScopeKey,
      input.carryOverAttemptScopeKey
    )
    const safeAmount = safeNonNegativeCents(input.amountCents)
    const pageType =
      input.pageType ??
      (orderSource === 'standard'
        ? 'checkout'
        : orderSource === 'invoice'
          ? 'payment_card_invoice'
          : 'payment_card_custom')

    return track(
      {
        event_name: 'payment_attempt_failed',
        isolated_attribution: true,
        metadata: { page_type: pageType },
        properties: {
          order_source: orderSource,
          ...(paymentType ? { payment_type: paymentType } : {}),
          failure_stage: failureStage,
          failure_code: failureCode,
          ...(attemptBucket ? { attempt_bucket: attemptBucket } : {}),
          ...(authState ? { auth_state: authState } : {}),
        },
        ...(safeAmount !== undefined
          ? { currency: safeCurrencyCode(input.currency), value_cents: safeAmount }
          : {}),
      },
      options
    )
  } catch {
    return null
  }
}
