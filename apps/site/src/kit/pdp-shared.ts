/**
 * Pure client-safe PDP types, swatch/pricing resolvers, and same-origin feedback API
 * helpers shared between SSR (`pdp-api.ts`) and `src/sections/pdp/*`.
 * Zero Zod or server-only imports.
 */

import { canQuerySameOriginStorefrontApi } from './contact-channels'
import type { StoreCustomProductPricing } from './catalog-shared'

export interface StructuredContentBlock {
  type: 'heading' | 'paragraph' | 'list' | 'kv'
  text?: string
  items?: string[]
  rows?: Array<{ label: string; value: string }>
}

export interface ProductMediaItem {
  id: string
  type: 'image' | 'video'
  url: string
  posterUrl: string | null
  alt: string
}

export interface ProductOptionValueItem {
  value: string
  label: string
}

export interface ProductOptionGroup {
  id: string
  title: string
  values: ProductOptionValueItem[]
}

export interface ProductVariantView {
  id: string
  title: string
  sku: string | null
  price: string
  compareAtPrice: string | null
  currencyCode: string
  inStock: boolean
  inventoryQuantity: number | null
  image: string | null
  options: Record<string, string>
}

export interface ProductDetailView {
  id: string
  legacyId: string | null
  handle: string
  title: string
  subtitle: string | null
  salesChannelId: string | null
  regionId: string | null
  descriptionBlocks: StructuredContentBlock[]
  shortDescriptionBlocks: StructuredContentBlock[]
  specificationBlocks: StructuredContentBlock[]
  media: ProductMediaItem[]
  categories: Array<{ id: string; handle: string; name: string }>
  tags: Array<{ id: string; value: string }>
  isCustomQuote: boolean
  customPricing: StoreCustomProductPricing | null
  isReadyToShip: boolean
  isSemiCustom: boolean
  isFlashSale: boolean
  saleLabel: string | null
  favoritesCount: number
  currencyCode: string
  minPrice: string | null
  maxPrice: string | null
  optionGroups: ProductOptionGroup[]
  defaultSelection: Record<string, string>
  variants: ProductVariantView[]
}

export interface PolicyFaqItem {
  question: string
  answerBlocks: StructuredContentBlock[]
}

export interface GlobalPoliciesView {
  processStandard: StructuredContentBlock[]
  processCustom: StructuredContentBlock[]
  processFlashSale?: StructuredContentBlock[]
  processSemiDeposit?: StructuredContentBlock[]
  faqDescription?: StructuredContentBlock[]
  shipping: StructuredContentBlock[]
  refundReturns: StructuredContentBlock[]
  faqs: PolicyFaqItem[]
  readyToShipFaqs: PolicyFaqItem[]
}

export interface PublicMediaAttachment {
  type: 'image' | 'video'
  url: string
  previewUrl: string | null
}

export interface PublicStoreReview {
  id: string
  reviewerName: string
  rating: number | null
  title: string | null
  content: string
  reviewDate: string | null
  sourcePlatform?: string | null
  media: PublicMediaAttachment[]
  helpfulCount: number
}

export interface PublicReviewsPage {
  reviews: PublicStoreReview[]
  total: number
  currentPage: number
  maxPages: number
}

export interface ProductDiscussionComment {
  id: string
  productId: string
  parentId: string | null
  reviewerName: string
  isOfficial?: boolean
  content: string
  reviewDate: string | null
  media: PublicMediaAttachment[]
  children: ProductDiscussionComment[]
}

export interface ProductDiscussionPage {
  threads: ProductDiscussionComment[]
  total: number
  currentPage: number
  maxPages: number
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

export type PdpPriceState =
  | {
      kind: 'custom_quote'
      label: string
      customPricingDisplay: CustomProductPricingDisplay | null
      estimatedPriceNote: string | null
    }
  | {
      kind: 'priced'
      unitAmount: string
      unitFormatted: string
      totalFormatted: string
      compareAtFormatted: string | null
      discountPercent: number | null
    }
  | {
      kind: 'unavailable'
      label: string
    }

export function formatMoney(amount: string | number, currencyCode = 'USD'): string {
  const num = typeof amount === 'number' ? amount : Number(amount)
  if (!Number.isFinite(num)) return typeof amount === 'string' ? amount : '$0.00'
  const currency = /^[A-Z]{3}$/.test(currencyCode.toUpperCase())
    ? currencyCode.toUpperCase()
    : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: num % 1 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(num)
  } catch {
    return `$${num.toFixed(2)}`
  }
}

export function resolveCustomPricingDisplay(
  pricing: StoreCustomProductPricing | null | undefined,
): CustomProductPricingDisplay | null {
  if (!pricing || pricing.pricing_mode !== 'custom_quote') return null
  const currency = /^[A-Z]{3}$/.test(pricing.currency_code) ? pricing.currency_code : 'USD'
  const money = (cents: number) =>
    new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: cents % 100 ? 2 : 0,
      maximumFractionDigits: 2,
    }).format(cents / 100)

  const deposit = pricing.deposit_cents !== null ? money(pricing.deposit_cents) : null
  const min = pricing.estimated_total_min_cents
  const max = pricing.estimated_total_max_cents
  const estimate = min ?? max
  const isRange = min !== null && max !== null && min !== max
  const label = isRange
    ? `${money(min)} – ${money(max)}`
    : estimate !== null
      ? money(estimate)
      : null

  return {
    kind: isRange ? 'range' : label ? 'single' : deposit ? 'deposit_only' : 'quote_only',
    primary_label: label ? `Est. ${label}` : 'Custom Quote',
    range_label: label,
    deposit_label: deposit ? `Start with ${deposit} Deposit` : null,
    deposit_amount_label: deposit,
    deposit_credit_note: deposit ? '100% credited toward your final piece' : null,
    card_secondary_label: !deposit
      ? 'Made to order · Request a quote'
      : label
        ? `${deposit} deposit to start`
        : `Start with ${deposit} deposit`,
  }
}

export function resolvePdpPriceState(input: {
  isCustomQuote: boolean
  customPricing?: StoreCustomProductPricing | null
  selectedVariantPrice?: string | null
  selectedVariantCompareAtPrice?: string | null
  minPrice?: string | null
  currencyCode?: string
  quantity?: number
}): PdpPriceState {
  const currency = (input.currencyCode || 'USD').toUpperCase()
  if (input.isCustomQuote || input.customPricing?.pricing_mode === 'custom_quote') {
    const display = resolveCustomPricingDisplay(input.customPricing)
    return {
      kind: 'custom_quote',
      label: display?.primary_label ?? 'Custom Quote',
      customPricingDisplay: display,
      estimatedPriceNote: input.customPricing?.estimated_price_note ?? null,
    }
  }

  const rawPrice = input.selectedVariantPrice ?? input.minPrice ?? null
  if (!rawPrice) {
    return { kind: 'unavailable', label: 'Unavailable' }
  }
  const unit = Number(rawPrice)
  if (!Number.isFinite(unit) || unit <= 0) {
    return { kind: 'unavailable', label: 'Unavailable' }
  }

  const qty = Math.max(1, Math.min(20, Math.floor(input.quantity ?? 1)))
  const unitFormatted = formatMoney(unit, currency)
  const totalFormatted = formatMoney(unit * qty, currency)

  let compareAtFormatted: string | null = null
  let discountPercent: number | null = null
  if (input.selectedVariantCompareAtPrice) {
    const comp = Number(input.selectedVariantCompareAtPrice)
    if (Number.isFinite(comp) && comp > unit + 0.005) {
      compareAtFormatted = formatMoney(comp, currency)
      const pct = Math.round(((comp - unit) / comp) * 100)
      if (pct >= 1 && pct < 100) discountPercent = pct
    }
  }

  return {
    kind: 'priced',
    unitAmount: unit.toFixed(2),
    unitFormatted,
    totalFormatted,
    compareAtFormatted,
    discountPercent,
  }
}

export function findMatchingVariant(
  variants: readonly ProductVariantView[],
  selection: Record<string, string>,
): ProductVariantView | null {
  const entries = Object.entries(selection)
  if (entries.length === 0) return variants[0] ?? null
  return (
    variants.find((v) => entries.every(([optId, val]) => v.options[optId] === val)) ?? null
  )
}

export function isOptionValueAvailableForSelection(
  variants: readonly ProductVariantView[],
  selection: Record<string, string>,
  optionId: string,
  candidateValue: string,
): boolean {
  const nextSelection = { ...selection, [optionId]: candidateValue }
  const exact = findMatchingVariant(variants, nextSelection)
  if (exact) return exact.inStock
  // Fallback: at least one in-stock variant carries this option value
  return variants.some((v) => v.options[optionId] === candidateValue && v.inStock)
}

export interface ColorSwatchVisual {
  kind: 'white-gold' | 'yellow-gold' | 'rose-gold' | 'two-tone' | 'tri-tone' | 'black-gold'
  background: string
  borderColor: string
  finishName: string
}

const SWATCH_STYLES: Record<string, ColorSwatchVisual> = {
  whiteGold: {
    kind: 'white-gold',
    background: 'linear-gradient(135deg, #f7f8fa 0%, #dcdfe6 38%, #b3bac5 72%, #eceff4 100%)',
    borderColor: 'rgba(17, 17, 17, 0.16)',
    finishName: 'White Gold / Silver',
  },
  yellowGold: {
    kind: 'yellow-gold',
    background: 'linear-gradient(135deg, #f8e6ab 0%, #e7c265 40%, #c69636 75%, #f1d98c 100%)',
    borderColor: 'rgba(153, 112, 34, 0.28)',
    finishName: 'Yellow Gold',
  },
  roseGold: {
    kind: 'rose-gold',
    background: 'linear-gradient(135deg, #f4d4c3 0%, #e4aa8f 42%, #c9856b 76%, #ecc2ad 100%)',
    borderColor: 'rgba(163, 98, 74, 0.26)',
    finishName: 'Rose Gold',
  },
  blackGold: {
    kind: 'black-gold',
    background: 'linear-gradient(135deg, #5d6169 0%, #2a2c31 44%, #111215 76%, #3f4249 100%)',
    borderColor: 'rgba(17, 17, 17, 0.34)',
    finishName: 'Black / Gunmetal',
  },
  twoToneRoseSilver: {
    kind: 'two-tone',
    background:
      'linear-gradient(135deg, #f2ccb8 0%, #d8967c 47.5%, #ffffff 49.5%, #e4e7ed 51.5%, #b8bfca 100%)',
    borderColor: 'rgba(17, 17, 17, 0.2)',
    finishName: 'White & Rose Two-Tone',
  },
  twoToneGoldSilver: {
    kind: 'two-tone',
    background:
      'linear-gradient(135deg, #f5df9c 0%, #d4a644 47.5%, #ffffff 49.5%, #e4e7ed 51.5%, #b8bfca 100%)',
    borderColor: 'rgba(17, 17, 17, 0.2)',
    finishName: 'Gold & Silver Two-Tone',
  },
  twoToneGoldRose: {
    kind: 'two-tone',
    background:
      'linear-gradient(135deg, #f5df9c 0%, #d4a644 47.5%, #ffffff 49.5%, #e8b097 51.5%, #c9856b 100%)',
    borderColor: 'rgba(163, 98, 74, 0.26)',
    finishName: 'Yellow & Rose Two-Tone',
  },
  triTone: {
    kind: 'tri-tone',
    background:
      'linear-gradient(135deg, #e5e8ee 0%, #bfc5d0 32%, #e7c265 34%, #cf9f3e 65%, #e4aa8f 67%, #c9856b 100%)',
    borderColor: 'rgba(17, 17, 17, 0.22)',
    finishName: 'Tri-Tone Metallic',
  },
}

const COLOR_TITLE_RE = /\b(?:color|colour|finish|tone|plating|plated|shade)\b/i
const NON_COLOR_TITLE_RE =
  /\b(?:material|base|purity|karat|size|length|width|chain|carat|stone|gem|letter|number|font|style|type|weight|inch|mm)\b/i

export function resolveColorSwatch(rawValue: string): ColorSwatchVisual | null {
  if (typeof rawValue !== 'string') return null
  const normalized = rawValue.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  if (!normalized) return null

  if (/\b(?:tri\s*tone|three\s*tone|3\s*tone|multi\s*tone)\b/.test(normalized)) {
    return SWATCH_STYLES.triTone!
  }
  const hasWhite = /\b(?:white|silver|platinum|rhodium|ice\s*white)\b/.test(normalized)
  const hasRose = /\b(?:rose|pink\s*gold|copper)\b/.test(normalized)
  const hasYellow = /\b(?:yellow|10k|14k|18k|22k|24k|champagne)\b/.test(normalized)
  const hasGold = /\bgold\b/.test(normalized)
  const hasBlack = /\b(?:black|gunmetal|obsidian|ruthenium|oxidized)\b/.test(normalized)
  const hasTwoTone = /\b(?:two\s*tone|bi\s*color|dual\s*tone|2\s*tone)\b/.test(normalized)

  if (hasTwoTone || (hasWhite && hasRose) || (hasWhite && hasYellow) || (hasRose && hasYellow)) {
    if (hasWhite && hasRose) return SWATCH_STYLES.twoToneRoseSilver!
    if (hasRose && hasYellow) return SWATCH_STYLES.twoToneGoldRose!
    if (hasWhite && (hasYellow || hasGold)) return SWATCH_STYLES.twoToneGoldSilver!
    return SWATCH_STYLES.twoToneRoseSilver!
  }
  if (hasRose) return SWATCH_STYLES.roseGold!
  if (hasBlack) return SWATCH_STYLES.blackGold!
  if (hasWhite) return SWATCH_STYLES.whiteGold!
  if (hasYellow || hasGold) return SWATCH_STYLES.yellowGold!
  return null
}

export function isColorOptionGroup(
  title: string,
  values: readonly ProductOptionValueItem[],
): boolean {
  if (NON_COLOR_TITLE_RE.test(title)) return false
  if (!COLOR_TITLE_RE.test(title)) return false
  return values.some((v) => resolveColorSwatch(v.label) !== null || resolveColorSwatch(v.value) !== null)
}

export function shouldUseSegmentedOptionBar(group: ProductOptionGroup): boolean {
  if (group.values.length < 2 || group.values.length > 3) return false
  if (isColorOptionGroup(group.title, group.values)) return false
  return group.values.every((v) => v.label.length <= 20)
}

export function formatOptionValueDisplayLabel(rawValue: string): string {
  const clean = rawValue.trim()
  if (!clean) return ''
  return clean
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
}

export async function submitProductReview(input: {
  authenticated: boolean
  name: string
  email?: string
  rating: number
  content: string
}): Promise<{ ok: boolean; message: string }> {
  if (!canQuerySameOriginStorefrontApi()) {
    return {
      ok: false,
      message: 'Review submissions are enabled on www.365d4u.com.',
    }
  }
  const endpoint = input.authenticated ? '/account/api/reviews' : '/shop/api/reviews'
  const body = input.authenticated
    ? {
        ...(input.name.trim() ? { name: input.name.trim() } : {}),
        rating: input.rating,
        content: input.content.trim(),
        media: [],
      }
    : {
        type: 'review',
        name: input.name.trim(),
        email: (input.email || '').trim().toLowerCase(),
        rating: input.rating,
        content: input.content.trim(),
        media: [],
      }

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
    })
    const json = (await res.json().catch(() => null)) as {
      success?: boolean
      message?: string
      error?: string
    } | null
    if (!res.ok) {
      return {
        ok: false,
        message: json?.message || json?.error || 'Could not submit your review. Please try again.',
      }
    }
    return {
      ok: true,
      message:
        json?.message ||
        'Thank you! Your review has been received and will appear once verified.',
    }
  } catch {
    return { ok: false, message: 'Network error while submitting review. Please try again.' }
  }
}

export async function submitProductQuestion(input: {
  productId: string
  name?: string
  content: string
  parentId?: string | null
}): Promise<{ ok: boolean; requiresAuth?: boolean; message: string }> {
  if (!canQuerySameOriginStorefrontApi()) {
    return {
      ok: false,
      message: 'Question submissions are enabled on www.365d4u.com.',
    }
  }
  try {
    const res = await fetch('/account/api/discussion', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        product_id: input.productId,
        ...(input.name?.trim() ? { name: input.name.trim() } : {}),
        content: input.content.trim(),
        ...(input.parentId ? { parent_id: input.parentId } : {}),
        media: [],
      }),
    })
    if (res.status === 401) {
      return {
        ok: false,
        requiresAuth: true,
        message: 'Please sign in to post a question.',
      }
    }
    const json = (await res.json().catch(() => null)) as {
      success?: boolean
      message?: string
      error?: string
    } | null
    if (!res.ok) {
      return {
        ok: false,
        message: json?.message || json?.error || 'Could not submit your question. Please try again.',
      }
    }
    return {
      ok: true,
      message: json?.message || 'Your question has been submitted to our jewelers.',
    }
  } catch {
    return { ok: false, message: 'Network error while posting question. Please try again.' }
  }
}
