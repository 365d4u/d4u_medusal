// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractErrorCode, ContractValidationError, isNonEmptyString } from './errors'

/** All monetary values in custom orders & billing are exact integer cents. */
export type Cents = number

/** Basis points (10000 bps = 100.00%). Always represented as exact integers. */
export type BasisPoints = number

export type CurrencyCode = 'usd' | (string & {})

export const DEFAULT_CURRENCY_CODE: CurrencyCode = 'usd'

/** Oceanpayment card/Apple Pay limit: amounts >= $1,000.00 (100,000 cents) require waiver or PayPal. */
export const OCEAN_LIMIT_THRESHOLD_CENTS: Cents = 100_000

/** Maximum order value in minor currency units (USD 1,000,000). */
export const MAX_ORDER_CENTS: Cents = 100_000_000

/** Default fixed deposit for Stage 1 (Concept Design): $100.00 (10,000 cents). */
export const DEFAULT_FIXED_DEPOSIT_CENTS: Cents = 10_000

export function isIntegerCents(value: unknown): value is Cents {
  return typeof value === 'number' && Number.isSafeInteger(value)
}

export function assertNonNegativeCents(value: unknown, fieldName: string): Cents {
  if (!isIntegerCents(value) || value < 0 || value > MAX_ORDER_CENTS) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_AMOUNT_CENTS,
      `${fieldName} must be a non-negative integer in cents up to ${MAX_ORDER_CENTS}`,
      { field: fieldName, received: value }
    )
  }
  return value
}

export function assertPositiveCents(value: unknown, fieldName: string): Cents {
  if (!isIntegerCents(value) || value <= 0 || value > MAX_ORDER_CENTS) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_AMOUNT_CENTS,
      `${fieldName} must be a positive integer in cents up to ${MAX_ORDER_CENTS}`,
      { field: fieldName, received: value }
    )
  }
  return value
}

export function assertCurrencyCode(value: unknown, fieldName = 'currency_code'): CurrencyCode {
  if (value === undefined) {
    return DEFAULT_CURRENCY_CODE
  }
  if (!isNonEmptyString(value) || !/^[a-zA-Z]{3}$/.test(value.trim())) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_CURRENCY_CODE,
      `${fieldName} must be a 3-letter ISO currency code`,
      { field: fieldName, received: value }
    )
  }
  return value.trim().toLowerCase()
}

/**
 * Checks whether a single payment amount triggers the Oceanpayment $1,000 limit (>= 100,000 cents).
 * Matches existing 365D4U rule: >= $1,000 blocks Ocean credit card & Apple Pay unless explicit waiver.
 */
export function requiresOceanLimitWaiver(
  amountCents: Cents,
  limitCents: Cents = OCEAN_LIMIT_THRESHOLD_CENTS
): boolean {
  // A combined charge can cover several orders, each subject to MAX_ORDER_CENTS.
  if (!isIntegerCents(amountCents) || amountCents < 0) {
    throw new ContractValidationError(ContractErrorCode.INVALID_AMOUNT_CENTS, 'amountCents must be non-negative safe integer cents')
  }
  assertPositiveCents(limitCents, 'limitCents')
  return amountCents >= limitCents
}

/**
 * Pure integer arithmetic percentage (basis points) calculation with half-up rounding.
 * Example: roundRatioCents(150_000, 2000) === 30_000 ($1,500 * 20% = $300).
 */
export function roundRatioCents(baseCents: Cents, ratioBps: BasisPoints): Cents {
  assertNonNegativeCents(baseCents, 'baseCents')
  if (!Number.isSafeInteger(ratioBps) || ratioBps < 0 || ratioBps > 10_000) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_THRESHOLD_POLICY,
      'ratioBps must be an integer between 0 and 10000 basis points',
      { received: ratioBps }
    )
  }
  return Math.floor((baseCents * ratioBps + 5_000) / 10_000)
}

/**
 * Computes exact integer basis points (paid / total) with half-up rounding.
 * 10000 bps = 100.00%.
 */
export function computeRatioBps(numeratorCents: Cents, denominatorCents: Cents): BasisPoints {
  assertNonNegativeCents(numeratorCents, 'numeratorCents')
  assertNonNegativeCents(denominatorCents, 'denominatorCents')
  if (denominatorCents === 0) {
    return 10_000
  }
  return Math.floor((numeratorCents * 10_000 + Math.floor(denominatorCents / 2)) / denominatorCents)
}

/**
 * Formats integer cents as a fixed 2-decimal string using pure integer arithmetic (zero float drift).
 * Example: 153500 -> "1535.00", 500 -> "5.00", -125 -> "-1.25".
 */
export function formatCentsToMajorString(cents: Cents): string {
  if (!isIntegerCents(cents)) {
    throw new ContractValidationError(
      ContractErrorCode.INVALID_AMOUNT_CENTS,
      'cents must be a safe integer',
      { received: cents }
    )
  }
  const sign = cents < 0 ? '-' : ''
  const abs = Math.abs(cents)
  const dollars = Math.floor(abs / 100)
  const remainder = abs % 100
  return `${sign}${dollars}.${String(remainder).padStart(2, '0')}`
}

export function formatCentsUsd(cents: Cents): string {
  const formatted = formatCentsToMajorString(Math.abs(cents))
  return cents < 0 ? `-$${formatted}` : `$${formatted}`
}
