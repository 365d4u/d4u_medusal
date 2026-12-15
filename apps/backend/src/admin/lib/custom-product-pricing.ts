import {
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  formatCustomProductPricingDisplay,
  normalizeCustomProductPricingInput,
  type CustomProductPricingDisplay,
  type CustomProductPricingMode,
  type CustomProductPricingSpec,
  type StoreCustomProductPricing,
} from '../../shared/contracts/custom-product-pricing'
import { translateAdmin } from './admin-i18n'
import {
  MAX_CUSTOM_ORDER_AMOUNT_CENTS,
  formatCentsToMajor,
  formatMoney,
  parseMajorToCents,
  type SemanticBadgeColor,
} from './custom-orders-api'

export { MAX_ESTIMATED_PRICE_NOTE_LENGTH }

export type ProductPricingSpecSource = 'spec' | 'legacy_heuristic' | 'default_standard'

export interface ProductPricingSpecResponse {
  product_id: string
  spec: CustomProductPricingSpec | null
  resolved_pricing: StoreCustomProductPricing
  display: CustomProductPricingDisplay | null
  source: ProductPricingSpecSource
}

export interface UpdateProductPricingSpecResponse {
  product_id: string
  spec: CustomProductPricingSpec
  display: CustomProductPricingDisplay | null
}

export interface ProductPricingSpecBatchResponse {
  specs: Record<string, CustomProductPricingSpec>
}

export interface ProductPricingFormState {
  pricing_mode: CustomProductPricingMode
  currency_code: string
  deposit_major: string
  estimated_min_major: string
  estimated_max_major: string
  estimated_price_note: string
  self_serve_deposit_enabled: boolean
}

export type ProductPricingFieldErrorKey =
  | 'deposit'
  | 'estimated_min'
  | 'estimated_max'
  | 'range'
  | 'deposit_exceeds_min'
  | 'note'

export interface ProductPricingValidationResult {
  valid: boolean
  payload: StoreCustomProductPricing | null
  display: CustomProductPricingDisplay | null
  noteLength: number
  errors: Partial<Record<ProductPricingFieldErrorKey, string>>
}

export interface DraftReferencePricingSuggestion {
  isCustomQuote: boolean
  currencyCode: string
  depositCents: number | null
  singleEstimateCents: number | null
  rangeMinCents: number | null
  rangeMaxCents: number | null
  display: CustomProductPricingDisplay | null
  priceNote: string | null
}

export interface DraftReferenceAutoFillInput {
  depositValue: string
  depositTouched: boolean
  productTotalValue: string
  productTotalTouched: boolean
}

export interface DraftReferenceAutoFillResult {
  nextDepositValue: string
  depositAutoFilled: boolean
  nextProductTotalValue: string
  productTotalAutoFilled: boolean
}

export function formatCentsForPricingInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return ''
  const rounded = Math.trunc(cents)
  if (rounded <= 0) return ''
  if (rounded % 100 === 0) {
    return String(rounded / 100)
  }
  return formatCentsToMajor(rounded)
}

export function buildProductPricingFormState(
  pricing: StoreCustomProductPricing
): ProductPricingFormState {
  const currency = (pricing.currency_code || 'usd').trim().toLowerCase() || 'usd'
  return {
    pricing_mode: pricing.pricing_mode === 'custom_quote' ? 'custom_quote' : 'standard',
    currency_code: currency,
    deposit_major: formatCentsForPricingInput(pricing.deposit_cents),
    estimated_min_major: formatCentsForPricingInput(pricing.estimated_total_min_cents),
    estimated_max_major: formatCentsForPricingInput(pricing.estimated_total_max_cents),
    estimated_price_note: pricing.estimated_price_note ?? '',
    self_serve_deposit_enabled: false,
  }
}

export function getProductPricingSourceMeta(
  source: ProductPricingSpecSource,
  locale?: string | null
): { label: string; color: SemanticBadgeColor } {
  switch (source) {
    case 'spec':
      return {
        label: translateAdmin('d4u.widgets.customPricing.sources.spec', undefined, locale),
        color: 'green',
      }
    case 'legacy_heuristic':
      return {
        label: translateAdmin(
          'd4u.widgets.customPricing.sources.legacy_heuristic',
          undefined,
          locale
        ),
        color: 'orange',
      }
    case 'default_standard':
    default:
      return {
        label: translateAdmin(
          'd4u.widgets.customPricing.sources.default_standard',
          undefined,
          locale
        ),
        color: 'grey',
      }
  }
}

export function getProductPricingDisplayKindLabel(
  kind: CustomProductPricingDisplay['kind'],
  locale?: string | null
): string {
  switch (kind) {
    case 'range':
      return translateAdmin('d4u.widgets.customPricing.previewKinds.range', undefined, locale)
    case 'single':
      return translateAdmin('d4u.widgets.customPricing.previewKinds.single', undefined, locale)
    case 'deposit_only':
      return translateAdmin('d4u.widgets.customPricing.previewKinds.deposit_only', undefined, locale)
    case 'quote_only':
    default:
      return translateAdmin('d4u.widgets.customPricing.previewKinds.quote_only', undefined, locale)
  }
}

function parseOptionalPositiveUsd(raw: string): { valid: boolean; cents: number | null } {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: true, cents: null }
  const parsed = parseMajorToCents(trimmed, {
    allowZero: false,
    maxCents: MAX_CUSTOM_ORDER_AMOUNT_CENTS,
  })
  if (parsed === null) return { valid: false, cents: null }
  return { valid: true, cents: parsed }
}

export function validateAndBuildProductPricingPayload(
  form: ProductPricingFormState,
  locale?: string | null
): ProductPricingValidationResult {
  const currencyCode = (form.currency_code || 'usd').trim().toLowerCase() || 'usd'
  const trimmedNote = form.estimated_price_note.trim()
  const noteLength = Array.from(trimmedNote).length

  if (form.pricing_mode === 'standard') {
    const payload = normalizeCustomProductPricingInput({
      pricing_mode: 'standard',
      currency_code: currencyCode,
      deposit_cents: null,
      estimated_total_min_cents: null,
      estimated_total_max_cents: null,
      estimated_price_note: null,
      self_serve_deposit_enabled: false,
    })
    return {
      valid: true,
      payload,
      display: null,
      noteLength: 0,
      errors: {},
    }
  }

  const errors: Partial<Record<ProductPricingFieldErrorKey, string>> = {}
  const maxFormatted = formatMoney(MAX_CUSTOM_ORDER_AMOUNT_CENTS, currencyCode)

  const depositParsed = parseOptionalPositiveUsd(form.deposit_major)
  if (!depositParsed.valid) {
    errors.deposit = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidDeposit',
      { max: maxFormatted },
      locale
    )
  }

  const minParsed = parseOptionalPositiveUsd(form.estimated_min_major)
  if (!minParsed.valid) {
    errors.estimated_min = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidMin',
      { max: maxFormatted },
      locale
    )
  }

  const maxParsed = parseOptionalPositiveUsd(form.estimated_max_major)
  if (!maxParsed.valid) {
    errors.estimated_max = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidMax',
      { max: maxFormatted },
      locale
    )
  }

  if (
    minParsed.valid &&
    maxParsed.valid &&
    minParsed.cents !== null &&
    maxParsed.cents !== null &&
    minParsed.cents > maxParsed.cents
  ) {
    errors.range = translateAdmin(
      'd4u.widgets.customPricing.validation.minExceedsMax',
      undefined,
      locale
    )
  }

  const effectiveLower =
    minParsed.valid && minParsed.cents !== null
      ? minParsed.cents
      : maxParsed.valid && maxParsed.cents !== null
        ? maxParsed.cents
        : null

  if (
    depositParsed.valid &&
    depositParsed.cents !== null &&
    effectiveLower !== null &&
    !errors.range &&
    depositParsed.cents > effectiveLower
  ) {
    errors.deposit_exceeds_min = translateAdmin(
      'd4u.widgets.customPricing.validation.depositExceedsMin',
      { min: formatMoney(effectiveLower, currencyCode) },
      locale
    )
  }

  if (noteLength > MAX_ESTIMATED_PRICE_NOTE_LENGTH) {
    errors.note = translateAdmin(
      'd4u.widgets.customPricing.validation.noteTooLong',
      { max: MAX_ESTIMATED_PRICE_NOTE_LENGTH, count: noteLength },
      locale
    )
  }

  if (Object.keys(errors).length > 0) {
    return {
      valid: false,
      payload: null,
      display: null,
      noteLength,
      errors,
    }
  }

  const payload = normalizeCustomProductPricingInput({
    pricing_mode: 'custom_quote',
    currency_code: currencyCode,
    deposit_cents: depositParsed.cents,
    estimated_total_min_cents: minParsed.cents,
    estimated_total_max_cents: maxParsed.cents,
    estimated_price_note: trimmedNote || null,
    self_serve_deposit_enabled: false,
  })

  return {
    valid: true,
    payload,
    display: formatCustomProductPricingDisplay(payload),
    noteLength,
    errors: {},
  }
}

export function resolveDraftReferencePricingSuggestion(
  pricing: StoreCustomProductPricing | null | undefined,
  display?: CustomProductPricingDisplay | null
): DraftReferencePricingSuggestion {
  if (!pricing || pricing.pricing_mode !== 'custom_quote') {
    return {
      isCustomQuote: false,
      currencyCode: (pricing?.currency_code || 'usd').trim().toLowerCase() || 'usd',
      depositCents: null,
      singleEstimateCents: null,
      rangeMinCents: null,
      rangeMaxCents: null,
      display: null,
      priceNote: null,
    }
  }

  const normalized = normalizeCustomProductPricingInput(pricing)
  const resolvedDisplay = display ?? formatCustomProductPricingDisplay(normalized)
  const min = normalized.estimated_total_min_cents
  const max = normalized.estimated_total_max_cents
  const isRange = min !== null && max !== null && min < max

  return {
    isCustomQuote: true,
    currencyCode: normalized.currency_code,
    depositCents: normalized.deposit_cents,
    singleEstimateCents: !isRange ? (min ?? max ?? null) : null,
    rangeMinCents: isRange ? min : null,
    rangeMaxCents: isRange ? max : null,
    display: resolvedDisplay,
    priceNote: normalized.estimated_price_note,
  }
}

export function applyDraftReferencePricingSuggestion(
  current: DraftReferenceAutoFillInput,
  suggestion: DraftReferencePricingSuggestion
): DraftReferenceAutoFillResult {
  const preserveManualDeposit = current.depositTouched && current.depositValue.trim() !== ''
  const preserveManualTotal =
    current.productTotalTouched && current.productTotalValue.trim() !== ''

  let nextDepositValue = current.depositValue
  let depositAutoFilled = false
  if (!preserveManualDeposit) {
    if (suggestion.isCustomQuote && suggestion.depositCents !== null) {
      nextDepositValue = formatCentsToMajor(suggestion.depositCents)
      depositAutoFilled = true
    } else {
      nextDepositValue = ''
    }
  }

  let nextProductTotalValue = current.productTotalValue
  let productTotalAutoFilled = false
  if (!preserveManualTotal) {
    if (suggestion.isCustomQuote && suggestion.singleEstimateCents !== null) {
      nextProductTotalValue = formatCentsToMajor(suggestion.singleEstimateCents)
      productTotalAutoFilled = true
    } else {
      nextProductTotalValue = ''
    }
  }

  return {
    nextDepositValue,
    depositAutoFilled,
    nextProductTotalValue,
    productTotalAutoFilled,
  }
}

export function formatProductSpecShortSummary(
  spec: StoreCustomProductPricing | null | undefined
): string | null {
  if (!spec || spec.pricing_mode !== 'custom_quote') return null
  const display = formatCustomProductPricingDisplay(normalizeCustomProductPricingInput(spec))
  if (display.deposit_amount_label && display.range_label) {
    return `${display.primary_label} · ${display.card_secondary_label}`
  }
  if (display.deposit_amount_label) {
    return display.card_secondary_label
  }
  return display.primary_label
}
