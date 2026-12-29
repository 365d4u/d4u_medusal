import {
  MAX_ESTIMATED_PRICE_NOTE_LENGTH,
  formatCustomProductPricingDisplay,
  normalizeCustomProductPricingInput,
  type CustomProductPricingDisplay,
  type CustomProductPricingMode,
  type StoreCustomProductPricing,
} from '../../../../packages/contracts/src/custom-product-pricing.ts'
import { formatVariantTitleDisplay } from '../../../../packages/contracts/src/product-option-display.ts'
import { metaProductContentId } from '../../../../packages/contracts/src/tracking.ts'
import {
  collectPublicProductImages,
  isValidPayableSeoVariant,
  resolveProductSeoDescription,
  SITE_NAME,
  toCanonicalSiteUrl,
  toPublicSeoImageUrl,
} from './seo-metadata.ts'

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

export interface ProductJsonLdVariantInput {
  id?: string
  title?: string
  sku?: string | null
  price?: string
  compareAtPrice?: string | null
  currencyCode?: string
  inStock: boolean
  image?: string | null
  options?: Record<string, string>
}

export interface ProductJsonLdOptionGroupInput {
  id: string
  title: string
  values: ReadonlyArray<{ value: string; label: string }>
}

export interface ProductJsonLdInput {
  id?: string
  handle?: string
  title: string
  subtitle: string | null
  media: ReadonlyArray<{ type: 'image' | 'video'; url: string }>
  isCustomQuote: boolean
  customPricing?: StoreCustomProductPricing | null
  currencyCode: string
  minPrice: string | null
  maxPrice: string | null
  optionGroups?: ReadonlyArray<ProductJsonLdOptionGroupInput>
  defaultSelection?: Record<string, string>
  variants: ReadonlyArray<ProductJsonLdVariantInput>
}

type SchemaVariantAttrKey = 'color' | 'size' | 'material'

const SCHEMA_VARIANT_ATTR_URIS: ReadonlyArray<
  readonly [SchemaVariantAttrKey, string]
> = [
  ['color', 'https://schema.org/color'],
  ['size', 'https://schema.org/size'],
  ['material', 'https://schema.org/material'],
]

function sanitizeSchemaSku(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 100) return undefined
  return metaProductContentId(trimmed) === trimmed ? trimmed : undefined
}

function sanitizeSchemaProductId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 50) return undefined
  return metaProductContentId(trimmed) === trimmed ? trimmed : undefined
}

function classifySchemaOptionKey(title: string): SchemaVariantAttrKey | null {
  const normalized = title.toLowerCase().replace(/[_-]+/g, ' ').trim()
  if (!normalized) return null
  if (/\bcolou?r\b/.test(normalized)) return 'color'
  if (/\b(?:material|metal)\b/.test(normalized)) return 'material'
  if (/\b(?:size|length|width|diameter)\b/.test(normalized)) return 'size'
  return null
}

function extractVariantSchemaAttrs(
  variant: ProductJsonLdVariantInput,
  optionGroups: ReadonlyArray<ProductJsonLdOptionGroupInput> | undefined
): Partial<Record<SchemaVariantAttrKey, string>> {
  const attrs: Partial<Record<SchemaVariantAttrKey, string>> = {}
  if (!variant.options || !optionGroups?.length) return attrs

  for (const group of optionGroups) {
    const attrKey = classifySchemaOptionKey(group.title)
    if (!attrKey || attrs[attrKey]) continue
    const rawVal = variant.options[group.id]
    if (!rawVal) continue
    const matched = group.values.find((entry) => entry.value === rawVal)
    const label = (matched?.label || rawVal).trim()
    if (!label || /^(?:default(?: title)?|any|n\/a)$/i.test(label)) continue
    attrs[attrKey] = label
  }

  return attrs
}

function buildVariantSchemaName(
  productTitle: string,
  variant: ProductJsonLdVariantInput,
  attrs: Partial<Record<SchemaVariantAttrKey, string>>
): string {
  const rawTitle = formatVariantTitleDisplay(variant.title)
  const attrSummary = Object.values(attrs).filter(Boolean).join(' / ')
  const label =
    rawTitle && !/^(?:default(?: title)?|full(?: payment)?)$/i.test(rawTitle)
      ? rawTitle
      : attrSummary
  if (!label) return productTitle
  const lowerTitle = productTitle.toLowerCase()
  const lowerLabel = label.toLowerCase()
  if (lowerLabel.startsWith(lowerTitle)) return label
  if (lowerTitle.includes(lowerLabel)) return productTitle
  return `${productTitle} - ${label}`
}

/**
 * Builds Schema.org Product / ProductGroup JSON-LD while strictly enforcing
 * Meta/Google variant alignment and custom-quote SEO safety:
 * - Custom-quote items (`isCustomQuote === true` OR `customPricing.pricing_mode === 'custom_quote'`)
 *   emit descriptive `Product` metadata ONLY and NEVER emit `offers`, `price`,
 *   `lowPrice`, `availability`, `productID`, or `deposit_cents`.
 * - Standard items with a single payable variant emit `@type: "Product"` with
 *   `productID: variant.id`, optional `sku`, canonical `url`, non-video `image`,
 *   and a single `Offer` carrying the active price, currency, NewCondition, and stock.
 * - Standard items with multiple payable variants emit `@type: "ProductGroup"` with
 *   `productGroupID: product.id`, relevant `variesBy`, and `hasVariant` entries
 *   carrying each variant's `productID`, optional `sku`, option values, and `Offer`.
 */
export function buildProductJsonLd(
  product: ProductJsonLdInput
): Record<string, unknown> {
  const productImages = collectPublicProductImages(product.media)
  const canonicalUrl = product.handle
    ? toCanonicalSiteUrl(`/product/${encodeURIComponent(product.handle)}`)
    : undefined
  const isQuoteProduct =
    product.isCustomQuote || product.customPricing?.pricing_mode === 'custom_quote'
  const description = product.subtitle?.trim()
    ? product.subtitle.trim()
    : canonicalUrl
      ? resolveProductSeoDescription({
          title: product.title,
          subtitle: product.subtitle,
          isCustomQuote: product.isCustomQuote,
          customPricing: product.customPricing,
        })
      : undefined
  const brand = {
    '@type': 'Brand',
    name: SITE_NAME,
  }

  if (isQuoteProduct) {
    return {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      ...(description ? { description } : {}),
      ...(canonicalUrl ? { url: canonicalUrl } : {}),
      ...(productImages.length > 0 ? { image: productImages } : {}),
      brand,
    }
  }

  const hasStructuredVariants = product.variants.some(
    (variant) =>
      typeof variant.id === 'string' || typeof variant.price === 'string'
  )

  if (hasStructuredVariants) {
    const payableVariants = product.variants.filter((variant) =>
      isValidPayableSeoVariant({
        id: variant.id,
        price: variant.price,
        currencyCode: variant.currencyCode ?? product.currencyCode,
        inStock: variant.inStock,
      })
    )

    const buildOffer = (variant: ProductJsonLdVariantInput) => ({
      '@type': 'Offer',
      ...(canonicalUrl ? { url: canonicalUrl } : {}),
      priceCurrency: (
        variant.currencyCode ?? product.currencyCode
      ).toUpperCase(),
      price: variant.price!,
      itemCondition: 'https://schema.org/NewCondition',
      availability: variant.inStock
        ? 'https://schema.org/InStock'
        : 'https://schema.org/OutOfStock',
    })

    if (payableVariants.length === 1) {
      const variant = payableVariants[0]
      const sku = sanitizeSchemaSku(variant.sku)
      const attrs = extractVariantSchemaAttrs(variant, product.optionGroups)
      const variantImage = toPublicSeoImageUrl(variant.image)
      const images =
        variantImage && !productImages.includes(variantImage)
          ? [variantImage, ...productImages]
          : productImages

      return {
        '@context': 'https://schema.org',
        '@type': 'Product',
        productID: variant.id!,
        ...(sku ? { sku } : {}),
        name: product.title,
        ...(description ? { description } : {}),
        ...(canonicalUrl ? { url: canonicalUrl } : {}),
        ...(images.length > 0 ? { image: images } : {}),
        brand,
        ...attrs,
        offers: buildOffer(variant),
      }
    }

    if (payableVariants.length > 1) {
      const variantEntries = payableVariants.map((variant) => {
        const sku = sanitizeSchemaSku(variant.sku)
        const attrs = extractVariantSchemaAttrs(variant, product.optionGroups)
        const variantImage = toPublicSeoImageUrl(variant.image)
        const images =
          variantImage && !productImages.includes(variantImage)
            ? [variantImage, ...productImages]
            : productImages
        return {
          attrs,
          jsonLd: {
            '@type': 'Product',
            productID: variant.id!,
            ...(sku ? { sku } : {}),
            name: buildVariantSchemaName(product.title, variant, attrs),
            ...(description ? { description } : {}),
            ...(canonicalUrl ? { url: canonicalUrl } : {}),
            ...(images.length > 0 ? { image: images } : {}),
            brand,
            ...attrs,
            offers: buildOffer(variant),
          },
        }
      })

      const variesBy: string[] = []
      for (const [attrKey, schemaUri] of SCHEMA_VARIANT_ATTR_URIS) {
        const distinct = new Set(
          variantEntries
            .map((entry) => entry.attrs[attrKey])
            .filter((val): val is string => Boolean(val))
        )
        if (distinct.size >= 2) {
          variesBy.push(schemaUri)
        }
      }

      const productGroupId = sanitizeSchemaProductId(product.id)

      return {
        '@context': 'https://schema.org',
        '@type': 'ProductGroup',
        ...(productGroupId ? { productGroupID: productGroupId } : {}),
        name: product.title,
        ...(description ? { description } : {}),
        ...(canonicalUrl ? { url: canonicalUrl } : {}),
        ...(productImages.length > 0 ? { image: productImages } : {}),
        brand,
        ...(variesBy.length > 0 ? { variesBy } : {}),
        hasVariant: variantEntries.map((entry) => entry.jsonLd),
      }
    }

    // Structured standard product with zero valid payable variants: fail closed without offers
    return {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: product.title,
      ...(description ? { description } : {}),
      ...(canonicalUrl ? { url: canonicalUrl } : {}),
      ...(productImages.length > 0 ? { image: productImages } : {}),
      brand,
    }
  }

  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.title,
    ...(description ? { description } : {}),
    ...(canonicalUrl ? { url: canonicalUrl } : {}),
    ...(productImages.length > 0 ? { image: productImages } : {}),
    brand,
    ...(product.minPrice !== null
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
