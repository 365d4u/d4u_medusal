// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { ContractErrorCode, ContractValidationError } from './errors'
import { assertCurrencyCode, assertPositiveCents, type Cents, type CurrencyCode } from './money'

export const MAX_ESTIMATED_PRICE_NOTE_LENGTH = 240
export type CustomProductPricingMode = 'standard' | 'custom_quote'

export interface StoreCustomProductPricing {
  pricing_mode: CustomProductPricingMode
  currency_code: CurrencyCode
  deposit_cents: Cents | null
  estimated_total_min_cents: Cents | null
  estimated_total_max_cents: Cents | null
  estimated_price_note: string | null
  self_serve_deposit_enabled: boolean
}

export interface CustomProductPricingSpec extends StoreCustomProductPricing {
  product_id: string
  updated_by: string | null
  updated_at: string
}

export interface CustomProductPricingDisplay {
  kind: 'range' | 'single' | 'deposit_only' | 'quote_only'
  primary_label: string
  range_label: string | null
  deposit_label: string | null
  deposit_amount_label: string | null
  deposit_credit_note: string | null
  card_secondary_label: string
}

function invalid(message: string): never {
  throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, message)
}

function cents(value: unknown, field: string) {
  return value == null ? null : assertPositiveCents(value, field)
}

/** Full replacement. Explicitly project public fields so audit data never reaches Store. */
export function normalizeCustomProductPricingInput(input: unknown): StoreCustomProductPricing {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a pricing object')
  const data = input as Record<string, unknown>
  const { pricing_mode } = data
  if (pricing_mode !== 'standard' && pricing_mode !== 'custom_quote') invalid('Expected standard or custom_quote pricing_mode')
  const currency_code = assertCurrencyCode(data.currency_code)
  if (pricing_mode === 'standard') return {
    pricing_mode, currency_code, deposit_cents: null, estimated_total_min_cents: null,
    estimated_total_max_cents: null, estimated_price_note: null, self_serve_deposit_enabled: false,
  }

  const deposit = cents(data.deposit_cents, 'deposit_cents')
  const min = cents(data.estimated_total_min_cents, 'estimated_total_min_cents')
  const max = cents(data.estimated_total_max_cents, 'estimated_total_max_cents')
  if (min !== null && max !== null && min > max) invalid('Estimated minimum must not exceed the maximum')
  const lower = min ?? max
  if (deposit !== null && lower !== null && deposit > lower) invalid('Deposit must not exceed the estimated minimum')
  const note = data.estimated_price_note
  if (note != null && typeof note !== 'string') invalid('estimated_price_note must be text')
  const trimmed = note?.trim() || null
  if (trimmed && Array.from(trimmed).length > MAX_ESTIMATED_PRICE_NOTE_LENGTH)
    invalid(`estimated_price_note must be at most ${MAX_ESTIMATED_PRICE_NOTE_LENGTH} characters`)
  const { self_serve_deposit_enabled = deposit !== null } = data
  if (typeof self_serve_deposit_enabled !== 'boolean') invalid('self_serve_deposit_enabled must be a boolean')
  return {
    pricing_mode, currency_code, deposit_cents: deposit, estimated_total_min_cents: lower,
    estimated_total_max_cents: max ?? min, estimated_price_note: trimmed,
    self_serve_deposit_enabled: deposit !== null && self_serve_deposit_enabled,
  }
}

/** Only custom quotes use this presentation. Standard retail prices come from Medusa. */
export function formatCustomProductPricingDisplay(pricing: StoreCustomProductPricing): CustomProductPricingDisplay {
  const { currency_code, deposit_cents, estimated_total_min_cents: min, estimated_total_max_cents: max } = pricing
  const money = (amount: Cents) => new Intl.NumberFormat('en-US', {
    style: 'currency', currency: currency_code, minimumFractionDigits: amount % 100 ? 2 : 0, maximumFractionDigits: 2,
  }).format(amount / 100)
  const deposit = deposit_cents === null ? null : money(deposit_cents)
  const estimate = min ?? max
  const range = min !== null && max !== null && min !== max
  const label = range ? `${money(min)} – ${money(max)}` : estimate === null ? null : money(estimate)
  return {
    kind: range ? 'range' : label ? 'single' : deposit ? 'deposit_only' : 'quote_only',
    primary_label: label ? 'Est. ' + label : 'Custom Quote',
    range_label: label,
    deposit_label: deposit ? `Start with ${deposit} Deposit` : null,
    deposit_amount_label: deposit,
    deposit_credit_note: deposit ? '100% credited toward your final piece' : null,
    card_secondary_label: !deposit ? 'Made to order · Request a quote'
      : label ? `${deposit} deposit to start` : `Start with ${deposit} deposit`,
  }
}
