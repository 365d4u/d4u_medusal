import { paymentFetch } from './payment-fetch.ts'
import type { SelfServeDepositResponse } from '../../../../packages/contracts/src/self-serve-deposit.ts'
import { sanitizeAccountNextPath } from './account-api.ts'
import { parseRetryAfterSeconds, StoreApiError } from './store-api.ts'

export const SELF_SERVE_DEPOSIT_LIMITS = {
  metal_preference: 100,
  size_note: 100,
  preferred_contact: 160,
  notes: 1000,
} as const

export const SELF_SERVE_CARD_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const SELF_SERVE_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
export const SELF_SERVE_PRODUCT_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,200}$/

export interface SelfServeDepositBriefInput {
  metal_preference: string
  size_note: string
  preferred_contact: string
  notes: string
}

export type SelfServeDepositBriefField = keyof SelfServeDepositBriefInput
export type SelfServeDepositBriefErrors = Partial<
  Record<SelfServeDepositBriefField, string>
>

export interface ValidatedSelfServeDepositBrief {
  valid: boolean
  errors: SelfServeDepositBriefErrors
  sanitized: Partial<SelfServeDepositBriefInput>
}

export interface SelfServeAttemptSnapshot {
  guestEmail?: string
  productId: string
  sanitizedBrief: Partial<SelfServeDepositBriefInput>
}

const BRIEF_FIELDS_ORDER: readonly SelfServeDepositBriefField[] = [
  'metal_preference',
  'size_note',
  'preferred_contact',
  'notes',
]

/**
 * Compares two normalized self-serve checkout attempt snapshots (`productId` +
 * sanitized optional brief fields). Returns `true` ONLY when both target the same
 * product and every optional brief field matches identically after cleanup.
 */
export function areSelfServeAttemptSnapshotsEqual(
  a: SelfServeAttemptSnapshot | null | undefined,
  b: SelfServeAttemptSnapshot | null | undefined
): boolean {
  if (!a || !b) return false
  if (a.productId !== b.productId || a.guestEmail !== b.guestEmail) return false
  for (const field of BRIEF_FIELDS_ORDER) {
    if ((a.sanitizedBrief[field] ?? '') !== (b.sanitizedBrief[field] ?? '')) {
      return false
    }
  }
  return true
}

export const EMPTY_SELF_SERVE_BRIEF: SelfServeDepositBriefInput = {
  metal_preference: '',
  size_note: '',
  preferred_contact: '',
  notes: '',
}

const BRIEF_FIELD_LABELS: Record<SelfServeDepositBriefField, string> = {
  metal_preference: 'metal preference',
  size_note: 'size or length',
  preferred_contact: 'preferred contact',
  notes: 'design notes',
}

/**
 * Validates optional customization brief fields against the Wave 1 contract:
 * - Bounded by Unicode code point length BEFORE cleanup.
 * - Rejects `<` and `>` characters cleanly with friendly customer copy.
 * - Replaces control characters with spaces, trims whitespace, and omits blank values.
 */
export function validateSelfServeDepositBrief(
  input: Partial<SelfServeDepositBriefInput>
): ValidatedSelfServeDepositBrief {
  const errors: SelfServeDepositBriefErrors = {}
  const sanitized: Partial<SelfServeDepositBriefInput> = {}

  const fields: readonly SelfServeDepositBriefField[] = [
    'metal_preference',
    'size_note',
    'preferred_contact',
    'notes',
  ]

  for (const field of fields) {
    const raw = input[field]
    if (raw === undefined || raw === '') continue
    if (typeof raw !== 'string') {
      errors[field] = `Please enter plain text for ${BRIEF_FIELD_LABELS[field]}.`
      continue
    }
    const maxLen = SELF_SERVE_DEPOSIT_LIMITS[field]
    if (/[<>]/.test(raw)) {
      errors[field] = 'Please remove < or > characters.'
      continue
    }
    if (Array.from(raw).length > maxLen) {
      errors[field] = `Please keep ${BRIEF_FIELD_LABELS[field]} within ${maxLen.toLocaleString('en-US')} characters.`
      continue
    }
    const cleaned = raw
      .replace(/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/gu, ' ')
      .trim()
    if (cleaned) {
      sanitized[field] = cleaned
    }
  }

  return {
    valid: Object.keys(errors).length === 0,
    errors,
    sanitized,
  }
}

/**
 * Generates a client-side UUID key for a single deposit checkout attempt.
 * Callers MUST retain the same key across double-clicks, timeouts, 429s, and 5xx retries.
 */
export function generateSelfServeIdempotencyKey(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
      ''
    )
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `dep-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * Strictly verifies the 201 self-serve deposit response before any client navigation:
 * - `card_token` must be 43 base64url characters (`^[A-Za-z0-9_-]{43}$`)
 * - `pay_path` must equal `/pay/${card_token}` exactly (blocks open redirects / path injection)
 */
export function validateSelfServeDepositResponse(
  data: unknown
):
  | { ok: true; payPath: `/pay/${string}`; data: SelfServeDepositResponse }
  | { ok: false } {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { ok: false }
  }
  const rec = data as Record<string, unknown>
  const cardToken = rec.card_token
  const payPath = rec.pay_path
  if (
    typeof cardToken !== 'string' ||
    !SELF_SERVE_CARD_TOKEN_PATTERN.test(cardToken)
  ) {
    return { ok: false }
  }
  if (typeof payPath !== 'string' || payPath !== `/pay/${cardToken}`) {
    return { ok: false }
  }
  if (
    typeof rec.draft_id !== 'string' ||
    !rec.draft_id.trim() ||
    typeof rec.card_id !== 'string' ||
    !rec.card_id.trim()
  ) {
    return { ok: false }
  }
  return {
    ok: true,
    payPath: payPath as `/pay/${string}`,
    data: rec as unknown as SelfServeDepositResponse,
  }
}

/**
 * Builds a strict, allowlisted `/account/login?next=...` redirect URL for
 * returning to the custom product page after OTP, Google, or password sign-in.
 * Never embeds tokens, pay paths, or unvalidated paths.
 */
export function buildSelfServeDepositLoginHref(
  productHandle: string,
  reason: 'deposit' | 'expired' = 'deposit'
): string {
  const cleanHandle = typeof productHandle === 'string' ? productHandle.trim() : ''
  const candidate = cleanHandle
    ? `/product/${encodeURIComponent(cleanHandle)}`
    : '/account'
  const safeNext = sanitizeAccountNextPath(candidate, '/account')
  return `/account/login?next=${encodeURIComponent(safeNext)}&reason=${reason}`
}

export interface CreateSelfServeDepositParams {
  guestEmail?: string
  productId: string
  idempotencyKey: string
  brief?: Partial<SelfServeDepositBriefInput>
}

/**
 * Posts to the member or guest BFF to issue a self-serve design deposit
 * checkout link. Sends `Idempotency-Key` in both header and JSON body (identical values),
 * omits blank optional fields, and preserves HTTP status, domain code, and `Retry-After`.
 */
export async function createSelfServeDepositCheckout(
  params: CreateSelfServeDepositParams,
  options?: {
    fetchImpl?: typeof fetch
    signal?: AbortSignal
  }
): Promise<SelfServeDepositResponse> {
  const fetchImpl = options?.fetchImpl ?? fetch
  const productId = params.productId.trim()
  const idempotencyKey = params.idempotencyKey.trim()

  const briefResult = validateSelfServeDepositBrief(params.brief ?? {})
  const body: Record<string, unknown> = {
    ...(params.guestEmail !== undefined && { email: params.guestEmail.trim().toLowerCase() }),
    product_id: productId,
    idempotency_key: idempotencyKey,
    ...briefResult.sanitized,
  }

  const {response,rawText} = await paymentFetch(fetchImpl,
    params.guestEmail !== undefined
      ? '/pay/api/self-serve-deposit'
      : '/account/api/custom-orders/self-serve-deposit',
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      credentials: 'same-origin',
      cache: 'no-store',
      signal: options?.signal,
      body: JSON.stringify(body),
    }
  )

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
        ? parsed.code.trim()
        : response.status === 401
          ? 'AUTH_REQUIRED'
          : response.status === 404
            ? 'NOT_FOUND'
            : response.status === 409
              ? 'CONFLICT'
              : response.status === 429
                ? 'RATE_LIMITED'
                : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : 'Unable to start deposit checkout.'
    const bodyRetryAfter =
      typeof parsed.retry_after_seconds === 'number' &&
      Number.isFinite(parsed.retry_after_seconds) &&
      parsed.retry_after_seconds > 0
        ? Math.ceil(parsed.retry_after_seconds)
        : undefined
    const headerRetryAfter = parseRetryAfterSeconds(
      response.headers?.get?.('Retry-After')
    )
    const retryAfterSeconds =
      response.status === 429
        ? (bodyRetryAfter ?? headerRetryAfter)
        : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      undefined,
      retryAfterSeconds
    )
  }

  if (response.status !== 201) {
    throw new StoreApiError(
      response.status,
      'UNEXPECTED_STATUS',
      'Unexpected deposit checkout response status.'
    )
  }

  return parsed as unknown as SelfServeDepositResponse
}

export type SelfServeDepositErrorKind =
  | 'unauthenticated'
  | 'unavailable_quote_fallback'
  | 'recoverable_conflict'
  | 'rate_limited'
  | 'invalid_email'
  | 'validation'
  | 'retryable'

export interface ClassifiedSelfServeDepositError {
  kind: SelfServeDepositErrorKind
  message: string
  retryAfterSeconds: number | null
  shouldRefreshPricing: boolean
  preserveIdempotencyKey: boolean
}

const DISABLED_OR_INELIGIBLE_409_CODES = new Set([
  'SELF_SERVE_DEPOSIT_DISABLED',
  'DEPOSIT_NOT_CONFIGURED',
  'NOT_CUSTOM_QUOTE_PRODUCT',
])

/**
 * Translates any API or network failure into safe, natural customer-facing copy
 * with zero internal developer jargon.
 */
export function classifySelfServeDepositError(
  error: unknown
): ClassifiedSelfServeDepositError {
  if (error instanceof StoreApiError) {
    if (error.status === 401) {
      return {
        kind: 'unauthenticated',
        message: 'Please sign in to start your custom design deposit.',
        retryAfterSeconds: null,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: true,
      }
    }

    if (error.status === 409) {
      if (DISABLED_OR_INELIGIBLE_409_CODES.has(error.code)) {
        return {
          kind: 'unavailable_quote_fallback',
          message:
            'Online deposit checkout is currently unavailable for this piece. Request a custom quote and our concierge will assist you right away.',
          retryAfterSeconds: null,
          shouldRefreshPricing: true,
          preserveIdempotencyKey: false,
        }
      }
      if (error.code === 'CARD_EXPIRED') {
        return {
          kind: 'recoverable_conflict',
          message:
            'Your previous checkout link expired. Your details are still saved below — select Continue to Payment to open a fresh checkout link.',
          retryAfterSeconds: null,
          shouldRefreshPricing: false,
          preserveIdempotencyKey: false,
        }
      }
      return {
        kind: 'recoverable_conflict',
        message:
          'Your previous checkout session could not be reused. Your details are still saved below — select Continue to Payment to open a fresh checkout link.',
        retryAfterSeconds: null,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: false,
      }
    }

    if (error.code === 'UNEXPECTED_STATUS') {
      return {
        kind: 'retryable',
        message:
          'We received an unexpected checkout response. No payment was charged — please try again in a moment.',
        retryAfterSeconds: null,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: true,
      }
    }

    if (error.status === 429 || error.code === 'RATE_LIMITED') {
      const seconds =
        typeof error.retryAfterSeconds === 'number' &&
        Number.isFinite(error.retryAfterSeconds) &&
        error.retryAfterSeconds > 0
          ? Math.ceil(error.retryAfterSeconds)
          : null
      const waitCopy = seconds
        ? `Please wait ${seconds} second${seconds === 1 ? '' : 's'} and try again.`
        : 'Please wait a moment and try again.'
      return {
        kind: 'rate_limited',
        message: `You’ve made several attempts in a short time. ${waitCopy}`,
        retryAfterSeconds: seconds,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: true,
      }
    }

    if (error.status === 404 || error.status === 422) {
      return {
        kind: 'unavailable_quote_fallback',
        message:
          'Online deposit checkout isn’t available for this piece right now. Please request a custom quote and our concierge will assist you.',
        retryAfterSeconds: null,
        shouldRefreshPricing: true,
        preserveIdempotencyKey: false,
      }
    }

    if (error.status === 400 || error.status === 413) {
      if (error.code === 'INVALID_CUSTOMER_EMAIL') {
        return {
          kind: 'invalid_email',
          message:
            'Please add a valid email address to your account before starting a custom design deposit.',
          retryAfterSeconds: null,
          shouldRefreshPricing: false,
          preserveIdempotencyKey: true,
        }
      }
      return {
        kind: 'validation',
        message:
          'Please review your optional customization details — keep each entry concise and avoid < or > characters.',
        retryAfterSeconds: null,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: true,
      }
    }

    if (error.status === 403) {
      return {
        kind: 'retryable',
        message:
          'We couldn’t verify this request. Please refresh the page and try again.',
        retryAfterSeconds: null,
        shouldRefreshPricing: false,
        preserveIdempotencyKey: true,
      }
    }

    return {
      kind: 'retryable',
      message:
        'We couldn’t start your deposit checkout right now. No payment was charged — please try again in a moment.',
      retryAfterSeconds: null,
      shouldRefreshPricing: false,
      preserveIdempotencyKey: true,
    }
  }

  return {
    kind: 'retryable',
    message:
      'We lost connection while preparing your deposit checkout. No payment was charged — please try again.',
    retryAfterSeconds: null,
    shouldRefreshPricing: false,
    preserveIdempotencyKey: true,
  }
}
