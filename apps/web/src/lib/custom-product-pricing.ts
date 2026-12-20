import {
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  formatCustomProductPricingDisplay,
  normalizeCustomProductPricingInput,
  type CustomProductPricingDisplay,
  type CustomProductPricingMode,
  type StoreCustomProductPricing,
} from '../../../../packages/contracts/src/custom-product-pricing.ts'

export {
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  formatCustomProductPricingDisplay,
  normalizeCustomProductPricingInput,
}
export type {
  CustomProductPricingDisplay,
  CustomProductPricingMode,
  StoreCustomProductPricing,
}

/**
 * Detects whether a raw upstream `custom_pricing` object declares
 * `pricing_mode === 'custom_quote'` (even if other fields are incomplete),
 * allowing callers to fail closed on contract-violating payloads where
 * `requires_quote === false` conflicts with `custom_pricing.pricing_mode === 'custom_quote'`.
 */
export function hasConflictingCustomQuotePricing(
  requiresQuote: boolean,
  rawCustomPricing: unknown
): boolean {
  if (requiresQuote || rawCustomPricing == null || typeof rawCustomPricing !== 'object' || Array.isArray(rawCustomPricing)) {
    return false
  }
  return (rawCustomPricing as Record<string, unknown>).pricing_mode === 'custom_quote'
}

/**
 * Safely validates and projects Store API `custom_pricing` using the shared
 * `packages/contracts` contract. Returns `null` for standard items, missing
 * fields (unmigrated legacy responses), or malformed payloads so callers
 * cleanly degrade to standard pricing or legacy `Custom Quote`.
 */
export function parseStoreCustomProductPricing(
  raw: unknown
): StoreCustomProductPricing | null {
  if (raw == null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  try {
    const rawRec = raw as Record<string, unknown>
    // Fail closed on read when an unmigrated payload omits `self_serve_deposit_enabled`:
    // storefront UI must only enable self-serve checkout when Store explicitly sends `true`.
    const normalizedInput =
      rawRec.self_serve_deposit_enabled === undefined
        ? { ...rawRec, self_serve_deposit_enabled: false }
        : raw
    const normalized = normalizeCustomProductPricingInput(normalizedInput)
    if (normalized.pricing_mode !== 'custom_quote') {
      return null
    }
    return normalized
  } catch {
    return null
  }
}

export interface SelfServeDepositEligibilityInput {
  isCustomQuote?: boolean
  requiresQuote?: boolean
  customPricing?: StoreCustomProductPricing | null
}

/**
 * Single eligibility gate for Custom PDP self-serve deposit checkout:
 * enabled ONLY when the product is a custom-quote piece (`isCustomQuote` or `requiresQuote`),
 * `customPricing.pricing_mode === 'custom_quote'`, `deposit_cents` is a positive integer,
 * and `customPricing.self_serve_deposit_enabled === true`.
 */
export function isSelfServeDepositEligible(
  product: SelfServeDepositEligibilityInput | null | undefined
): boolean {
  if (!product) return false
  const isQuote =
    product.isCustomQuote === true || product.requiresQuote === true
  if (!isQuote) return false
  const cp = product.customPricing
  if (!cp || cp.pricing_mode !== 'custom_quote') return false
  if (
    typeof cp.deposit_cents !== 'number' ||
    !Number.isInteger(cp.deposit_cents) ||
    cp.deposit_cents <= 0
  ) {
    return false
  }
  return cp.self_serve_deposit_enabled === true
}

/**
 * Single storefront display resolver delegating 100% of custom-product label
 * formatting to `packages/contracts#formatCustomProductPricingDisplay`.
 * Returns `null` for standard products or unpopulated legacy records.
 */
export function resolveCustomProductPricingDisplay(
  customPricing: StoreCustomProductPricing | null | undefined
): CustomProductPricingDisplay | null {
  if (!customPricing || customPricing.pricing_mode !== 'custom_quote') {
    return null
  }
  return formatCustomProductPricingDisplay(customPricing)
}

export interface ProductJsonLdInput {
  title: string
  subtitle: string | null
  media: ReadonlyArray<{ type: 'image' | 'video'; url: string }>
  isCustomQuote: boolean
  customPricing?: StoreCustomProductPricing | null
  currencyCode: string
  minPrice: string | null
  maxPrice: string | null
  variants: ReadonlyArray<{ inStock: boolean }>
}

/**
 * Builds Schema.org Product JSON-LD while strictly enforcing custom-quote SEO safety:
 * - Standard items emit `Offer` or `AggregateOffer` when `minPrice !== null`.
 * - Custom-quote items (`isCustomQuote === true` OR `customPricing.pricing_mode === 'custom_quote'`)
 *   NEVER emit `offers.price`, `offers.lowPrice`, or `deposit_cents` so Google Search / Shopping
 *   never misrepresents a $50/$100 starter deposit as the retail price of a bespoke piece.
 */
export function buildProductJsonLd(
  product: ProductJsonLdInput
): Record<string, unknown> {
  const primaryImage = product.media.find((m) => m.type === 'image')?.url
  const isQuoteProduct =
    product.isCustomQuote || product.customPricing?.pricing_mode === 'custom_quote'

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    ...(product.subtitle ? { description: product.subtitle } : {}),
    ...(primaryImage ? { image: [primaryImage] } : {}),
    brand: {
      '@type': 'Brand',
      name: '365D4U',
    },
    ...(!isQuoteProduct && product.minPrice !== null
      ? {
          offers: {
            '@type':
              product.maxPrice && product.maxPrice !== product.minPrice
                ? 'AggregateOffer'
                : 'Offer',
            priceCurrency: product.currencyCode,
            ...(product.maxPrice && product.maxPrice !== product.minPrice
              ? { lowPrice: product.minPrice, highPrice: product.maxPrice }
              : { price: product.minPrice }),
            availability: product.variants.some((v) => v.inStock)
              ? 'https://schema.org/InStock'
              : 'https://schema.org/OutOfStock',
          },
        }
      : {}),
  }
}
