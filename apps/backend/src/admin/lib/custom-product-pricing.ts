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
  CustomOrderApiError,
  MAX_CUSTOM_ORDER_AMOUNT_CENTS,
  formatCentsToMajor,
  formatCurrencyCode,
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
  targetCurrencyCode: string
  currencyMismatch: boolean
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
  const currencyLabel = formatCurrencyCode(currencyCode)

  const depositParsed = parseOptionalPositiveUsd(form.deposit_major)
  if (!depositParsed.valid) {
    errors.deposit = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidDeposit',
      { currency: currencyLabel, max: maxFormatted },
      locale
    )
  }

  const minParsed = parseOptionalPositiveUsd(form.estimated_min_major)
  if (!minParsed.valid) {
    errors.estimated_min = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidMin',
      { currency: currencyLabel, max: maxFormatted },
      locale
    )
  }

  const maxParsed = parseOptionalPositiveUsd(form.estimated_max_major)
  if (!maxParsed.valid) {
    errors.estimated_max = translateAdmin(
      'd4u.widgets.customPricing.validation.invalidMax',
      { currency: currencyLabel, max: maxFormatted },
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
  display?: CustomProductPricingDisplay | null,
  targetCurrencyCode = 'usd'
): DraftReferencePricingSuggestion {
  const targetCurrency = (targetCurrencyCode || 'usd').trim().toLowerCase() || 'usd'
  if (!pricing || pricing.pricing_mode !== 'custom_quote') {
    const sourceCurrency = (pricing?.currency_code || targetCurrency).trim().toLowerCase() || targetCurrency
    return {
      isCustomQuote: false,
      currencyCode: sourceCurrency,
      targetCurrencyCode: targetCurrency,
      currencyMismatch: false,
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
  const currencyMismatch = normalized.currency_code !== targetCurrency

  return {
    isCustomQuote: true,
    currencyCode: normalized.currency_code,
    targetCurrencyCode: targetCurrency,
    currencyMismatch,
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

  const canAutoFill = suggestion.isCustomQuote && !suggestion.currencyMismatch

  let nextDepositValue = current.depositValue
  let depositAutoFilled = false
  if (!preserveManualDeposit) {
    if (canAutoFill && suggestion.depositCents !== null) {
      nextDepositValue = formatCentsToMajor(suggestion.depositCents)
      depositAutoFilled = true
    } else {
      nextDepositValue = ''
    }
  }

  let nextProductTotalValue = current.productTotalValue
  let productTotalAutoFilled = false
  if (!preserveManualTotal) {
    if (canAutoFill && suggestion.singleEstimateCents !== null) {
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
  spec: StoreCustomProductPricing | null | undefined,
  locale?: string | null
): string | null {
  if (!spec || spec.pricing_mode !== 'custom_quote') return null
  const display = formatCustomProductPricingDisplay(normalizeCustomProductPricingInput(spec))
  if (display.range_label && display.deposit_amount_label) {
    return translateAdmin(
      'd4u.customOrders.csBilling.summaryEstimateDeposit',
      { estimate: display.range_label, deposit: display.deposit_amount_label },
      locale
    )
  }
  if (display.range_label) {
    return translateAdmin(
      'd4u.customOrders.csBilling.summaryEstimateOnly',
      { estimate: display.range_label },
      locale
    )
  }
  if (display.deposit_amount_label) {
    return translateAdmin(
      'd4u.customOrders.csBilling.summaryDepositOnly',
      { deposit: display.deposit_amount_label },
      locale
    )
  }
  return translateAdmin('d4u.customOrders.csBilling.summaryQuoteOnly', undefined, locale)
}

export function getProductPricingGuidanceExamples(currencyCode?: string | null): {
  rangeExample: string
  singleExample: string
} {
  const normalizedCurrency = (currencyCode || 'usd').trim().toLowerCase() || 'usd'
  try {
    const rangeDisplay = formatCustomProductPricingDisplay(
      normalizeCustomProductPricingInput({
        pricing_mode: 'custom_quote',
        currency_code: normalizedCurrency,
        estimated_total_min_cents: 95000,
        estimated_total_max_cents: 150000,
      })
    )
    const singleDisplay = formatCustomProductPricingDisplay(
      normalizeCustomProductPricingInput({
        pricing_mode: 'custom_quote',
        currency_code: normalizedCurrency,
        estimated_total_min_cents: 120000,
        estimated_total_max_cents: 120000,
      })
    )
    return {
      rangeExample: rangeDisplay.range_label ?? '$950 – $1,500',
      singleExample: singleDisplay.range_label ?? '$1,200',
    }
  } catch {
    return {
      rangeExample: '$950 – $1,500',
      singleExample: '$1,200',
    }
  }
}

export type ReferenceCatalogErrorKind = 'unavailable_503' | 'network' | 'generic'
export type ReferenceSpecErrorKind =
  | 'not_found'
  | 'forbidden'
  | 'unavailable_503'
  | 'network'
  | 'generic'

export function classifyReferenceCatalogError(err: unknown): ReferenceCatalogErrorKind {
  if (err instanceof CustomOrderApiError) {
    if (
      err.status === 503 ||
      err.code === 'IAM_UNAVAILABLE' ||
      err.code === 'CUSTOMIZATION_UNAVAILABLE'
    ) {
      return 'unavailable_503'
    }
    return 'generic'
  }
  return 'network'
}

export function classifyReferenceSpecError(err: unknown): ReferenceSpecErrorKind {
  if (err instanceof CustomOrderApiError) {
    if (err.status === 404 || err.code === 'NOT_FOUND') return 'not_found'
    if (err.status === 403 || err.code === 'FORBIDDEN') return 'forbidden'
    if (
      err.status === 503 ||
      err.code === 'IAM_UNAVAILABLE' ||
      err.code === 'CUSTOMIZATION_UNAVAILABLE'
    ) {
      return 'unavailable_503'
    }
    return 'generic'
  }
  return 'network'
}

export function getReferenceCatalogErrorMessage(
  kind: ReferenceCatalogErrorKind,
  locale?: string | null
): string {
  switch (kind) {
    case 'unavailable_503':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductCatalogUnavailable503',
        undefined,
        locale
      )
    case 'network':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductCatalogNetworkError',
        undefined,
        locale
      )
    case 'generic':
    default:
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductCatalogError',
        undefined,
        locale
      )
  }
}

export function getReferenceSpecErrorMessage(
  kind: ReferenceSpecErrorKind,
  locale?: string | null
): string {
  switch (kind) {
    case 'not_found':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductNotFound',
        undefined,
        locale
      )
    case 'forbidden':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductForbidden',
        undefined,
        locale
      )
    case 'unavailable_503':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductUnavailable503',
        undefined,
        locale
      )
    case 'network':
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductNetworkError',
        undefined,
        locale
      )
    case 'generic':
    default:
      return translateAdmin(
        'd4u.customOrders.csBilling.referenceProductLoadError',
        undefined,
        locale
      )
  }
}
