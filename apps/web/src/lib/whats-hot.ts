import { catalogShelfHref, isNewArrivalTag } from './catalog-shelf-query.ts'
import {
  resolveCustomProductPricingDisplay,
  type CustomProductPricingDisplay,
} from './custom-product-pricing.ts'
import type {
  HighCustomPinItem,
  HighCustomPinnedDailyStoryItem,
} from './high-custom-pins-api.ts'
import type { CatalogProductCard } from './storefront-api.ts'

export const WHATS_HOT_SHELF_LIMIT = 12

export type WhatsHotShelfItem =
  | {
      readonly kind: 'product'
      readonly key: string
      readonly product: CatalogProductCard
    }
  | {
      readonly kind: 'daily_story'
      readonly key: string
      readonly story: HighCustomPinnedDailyStoryItem
    }

const DAILY_STORY_CATEGORY_HEADINGS: Readonly<Record<string, string>> = {
  pendant: 'Custom Pendant',
  chain: 'Custom Chain',
  ring: 'Custom Ring',
  bracelet: 'Custom Bracelet',
  earrings: 'Custom Earrings',
  grillz: 'Custom Grillz',
  watch: 'Custom Watch',
  glasses: 'Custom Glasses',
}

export function resolveDailyStoryCardHeading(
  story: Pick<HighCustomPinnedDailyStoryItem, 'title' | 'category'>
): string {
  const cleanTitle = typeof story.title === 'string' ? story.title.trim() : ''
  if (cleanTitle) return cleanTitle
  const slug = typeof story.category === 'string' ? story.category.trim().toLowerCase() : ''
  if (slug && DAILY_STORY_CATEGORY_HEADINGS[slug]) {
    return DAILY_STORY_CATEGORY_HEADINGS[slug]
  }
  return 'Custom Jewelry'
}

export function wrapProductsAsShelfItems(
  products: readonly CatalogProductCard[]
): WhatsHotShelfItem[] {
  return products.map((product) => ({
    kind: 'product',
    key: product.id,
    product,
  }))
}

export function extractShelfProducts(
  items: readonly WhatsHotShelfItem[]
): CatalogProductCard[] {
  const out: CatalogProductCard[] = []
  for (const item of items) {
    if (item.kind === 'product') {
      out.push(item.product)
    }
  }
  return out
}

/**
 * Composes the homepage What's Hot "New Arrival" mixed rail in exact 1:1 parity
 * with `/product-category/high-custom`:
 * 1) Preserves the exact ordered top `limit` entries from `high-custom-pins`
 *    (`scope='all'`), retaining both pinned `product` and `daily_story` items.
 * 2) When pins are fewer than `limit` (or disabled/degraded), backfills from
 *    newest `high-custom` category products deduplicated by `product.id`.
 */
export function composeNewArrivalShelfItems(
  pins: readonly HighCustomPinItem[],
  fallbackProducts: readonly CatalogProductCard[],
  limit = WHATS_HOT_SHELF_LIMIT
): WhatsHotShelfItem[] {
  const maxItems = Math.max(0, Math.floor(limit))
  if (maxItems === 0) return []

  const items: WhatsHotShelfItem[] = []
  const seenProductIds = new Set<string>()
  const seenStoryIds = new Set<string>()

  const orderedPins = pins
    .map((pin, idx) => ({ pin, idx }))
    .sort((a, b) =>
      a.pin.position !== b.pin.position
        ? a.pin.position - b.pin.position
        : a.idx - b.idx
    )

  for (const { pin } of orderedPins) {
    if (items.length >= maxItems) break
    if (pin.kind === 'product') {
      if (seenProductIds.has(pin.product.id)) continue
      seenProductIds.add(pin.product.id)
      items.push({
        kind: 'product',
        key: `pin:${pin.pin_id}`,
        product: pin.product,
      })
    } else {
      if (seenStoryIds.has(pin.id)) continue
      seenStoryIds.add(pin.id)
      items.push({
        kind: 'daily_story',
        key: `pin:${pin.pin_id}`,
        story: pin,
      })
    }
  }

  for (const product of fallbackProducts) {
    if (items.length >= maxItems) break
    if (seenProductIds.has(product.id)) continue
    seenProductIds.add(product.id)
    items.push({
      kind: 'product',
      key: product.id,
      product,
    })
  }

  return items
}

export function normalizeWhatsHotShelfResponse(payload: {
  items?: unknown
  products?: unknown
}): WhatsHotShelfItem[] {
  if (Array.isArray(payload.items)) {
    const out: WhatsHotShelfItem[] = []
    for (const raw of payload.items) {
      if (!raw || typeof raw !== 'object') continue
      const entry = raw as Partial<WhatsHotShelfItem>
      if (
        entry.kind === 'product' &&
        entry.product &&
        typeof entry.product === 'object' &&
        typeof entry.product.id === 'string'
      ) {
        out.push({
          kind: 'product',
          key:
            typeof entry.key === 'string' && entry.key.trim()
              ? entry.key
              : entry.product.id,
          product: entry.product,
        })
      } else if (
        entry.kind === 'daily_story' &&
        entry.story &&
        typeof entry.story === 'object' &&
        typeof entry.story.id === 'string'
      ) {
        out.push({
          kind: 'daily_story',
          key:
            typeof entry.key === 'string' && entry.key.trim()
              ? entry.key
              : `story:${entry.story.id}`,
          story: entry.story,
        })
      }
    }
    return out
  }

  if (Array.isArray(payload.products)) {
    return wrapProductsAsShelfItems(payload.products as CatalogProductCard[])
  }

  return []
}

export interface WhatsHotTabItem {
  id: string
  key: string
  label: string
  moreHref: string
}

export interface WhatsHotMicroTag {
  label: string
  tone: 'flash' | 'muted'
}

export type WhatsHotPriceDisplay =
  | {
      kind: 'priced'
      primaryText: string
      compareAtText: string | null
      isSale: boolean
    }
  | {
      kind: 'custom_quote'
      primaryText: string
      secondaryText?: string | null
      customPricingKind?: CustomProductPricingDisplay['kind']
      compareAtText: null
      isSale: false
    }
  | {
      kind: 'unavailable'
      primaryText: 'Unavailable'
      compareAtText: null
      isSale: false
    }

const TAB_SLUG_MICRO_TAGS: Record<string, string> = {
  'new-arrival-2026': 'NEW ARRIVAL',
  lady: 'FOR HER',
  'under-500': 'UNDER $500',
  'best-sellers': 'BEST SELLER',
  'flash-sale': 'FLASH DROP',
}

/**
 * Cleans legacy CMS hot-tag display labels (e.g. "New Arrival 2026!!" -> "New Arrival 2026",
 * "under $500" -> "Under $500") while leaving intentional casing like "For HER" intact.
 */
export function formatWhatsHotTabLabel(rawLabel: string): string {
  const trimmed = rawLabel.trim().replace(/!+$/g, '').trim()
  if (!trimmed) return ''
  if (/^[a-z]/.test(trimmed)) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
  }
  return trimmed
}

/**
 * Derives a truthful micro-eyebrow tag strictly from real product state and the
 * currently selected What's Hot tab — never fabricates badges or fake discounts.
 */
export function deriveWhatsHotMicroTag(
  product: Pick<
    CatalogProductCard,
    | 'isFlashSale'
    | 'sale'
    | 'discountPercent'
    | 'requiresQuote'
    | 'isReadyToShip'
    | 'badge'
    | 'primaryTag'
  >,
  activeTab: Pick<WhatsHotTabItem, 'key' | 'label'> | null,
  fallbackLabel?: string | null
): WhatsHotMicroTag | null {
  const isSaleActive = Boolean(product.isFlashSale || product.sale?.active)
  const discount =
    typeof product.discountPercent === 'number' &&
    Number.isFinite(product.discountPercent) &&
    product.discountPercent >= 1
      ? Math.round(product.discountPercent)
      : null

  if (isSaleActive) {
    if (discount !== null) {
      return { label: `FLASH -${discount}%`, tone: 'flash' }
    }
    if (product.sale?.label) {
      const cleaned = formatWhatsHotTabLabel(product.sale.label)
      if (cleaned) {
        return { label: cleaned.toUpperCase(), tone: 'flash' }
      }
    }
    return {
      label: product.sale?.isLive ? 'LIVE OFFER' : 'FLASH DROP',
      tone: 'flash',
    }
  }

  if (discount !== null && discount >= 5) {
    return { label: `SAVE ${discount}%`, tone: 'flash' }
  }

  if (product.requiresQuote) {
    return null
  }

  const tabSlug = activeTab?.key.trim().toLowerCase() ?? ''
  if (tabSlug && TAB_SLUG_MICRO_TAGS[tabSlug]) {
    return { label: TAB_SLUG_MICRO_TAGS[tabSlug], tone: 'muted' }
  }

  if (activeTab?.label) {
    const cleanedTab = formatWhatsHotTabLabel(activeTab.label)
    if (cleanedTab) {
      return { label: cleanedTab.toUpperCase(), tone: 'muted' }
    }
  }

  if (fallbackLabel) {
    const cleanedFallback = formatWhatsHotTabLabel(fallbackLabel)
    if (cleanedFallback) {
      return { label: cleanedFallback.toUpperCase(), tone: 'muted' }
    }
  }

  if (product.isReadyToShip) {
    return { label: 'READY TO SHIP', tone: 'muted' }
  }

  if (product.badge) {
    const cleanedBadge = formatWhatsHotTabLabel(product.badge)
    if (cleanedBadge) {
      return { label: cleanedBadge.toUpperCase(), tone: 'muted' }
    }
  }

  if (product.primaryTag?.name) {
    const cleanedTag = formatWhatsHotTabLabel(product.primaryTag.name)
    if (cleanedTag) {
      return { label: cleanedTag.toUpperCase(), tone: 'muted' }
    }
  }

  return { label: 'FEATURED', tone: 'muted' }
}

function formatCatalogMoney(amount: number, currencyCode: string): string {
  const currency = /^[A-Z]{3}$/.test(currencyCode.toUpperCase())
    ? currencyCode.toUpperCase()
    : 'USD'
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(amount)
  } catch {
    return `$${amount.toFixed(2)}`
  }
}

function parseNonNegativePrice(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value : null
  }
  const trimmed = value.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 ? num : null
}

/**
 * Enforces strict storefront pricing invariants for What's Hot cards:
 * - requiresQuote === true -> "Custom Quote"
 * - requiresQuote === false && price === null -> "Unavailable"
 * - price === 0 / "0" / "0.00" -> "$0.00" (valid non-null zero price)
 * - sale compareAtPrice strictly greater than effective price -> strikethrough
 */
export function resolveWhatsHotPriceDisplay(
  product: Pick<
    CatalogProductCard,
    | 'requiresQuote'
    | 'customPricing'
    | 'price'
    | 'compareAtPrice'
    | 'currencyCode'
    | 'hasFromPrefix'
    | 'isFlashSale'
    | 'sale'
  >
): WhatsHotPriceDisplay {
  if (product.requiresQuote || product.customPricing?.pricing_mode === 'custom_quote') {
    const customDisplay = resolveCustomProductPricingDisplay(product.customPricing)
    if (customDisplay) {
      return {
        kind: 'custom_quote',
        primaryText: customDisplay.primary_label,
        secondaryText: customDisplay.card_secondary_label,
        customPricingKind: customDisplay.kind,
        compareAtText: null,
        isSale: false,
      }
    }
    return {
      kind: 'custom_quote',
      primaryText: 'Custom Quote',
      compareAtText: null,
      isSale: false,
    }
  }

  const parsedPrice = parseNonNegativePrice(product.price)
  if (parsedPrice === null) {
    return {
      kind: 'unavailable',
      primaryText: 'Unavailable',
      compareAtText: null,
      isSale: false,
    }
  }

  const formattedPrice = formatCatalogMoney(parsedPrice, product.currencyCode || 'USD')
  const primaryText = product.hasFromPrefix ? `From ${formattedPrice}` : formattedPrice

  const parsedCompareAt = parseNonNegativePrice(product.compareAtPrice)
  const compareAtText =
    parsedCompareAt !== null && parsedCompareAt > parsedPrice + 0.005
      ? formatCatalogMoney(parsedCompareAt, product.currencyCode || 'USD')
      : null

  const isSale = Boolean(
    product.isFlashSale || product.sale?.active || compareAtText !== null
  )

  return {
    kind: 'priced',
    primaryText,
    compareAtText,
    isSale,
  }
}

export function resolveWhatsHotViewAllHref(
  activeTab: Pick<WhatsHotTabItem, 'key' | 'moreHref'> | null,
  defaultHref: string,
  shelfKind: 'tag' | 'collection' = 'tag'
): string {
  if (shelfKind === 'tag' && activeTab && isNewArrivalTag(activeTab.key)) {
    return catalogShelfHref(shelfKind, activeTab.key)
  }
  if (activeTab?.moreHref) return activeTab.moreHref
  if (activeTab?.key) return catalogShelfHref(shelfKind, activeTab.key)
  return defaultHref || '/shop'
}
