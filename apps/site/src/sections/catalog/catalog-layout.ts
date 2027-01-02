/**
 * Pure presentation & masonry distribution helpers for `src/sections/catalog/`.
 * Zero network calls, zero sensitive state.
 */

import { CARD_STYLE_PRESETS } from '../../kit/contracts/card-style-presets'
import type { CategoryCardStyleConfig } from '../../kit/contracts/category-page'
import type {
  CatalogProductItem,
  HighCustomPinItem,
  ShopBrowseParams,
  StoreCustomProductPricing,
} from '../../kit/catalog-shared'

export type CardStylePresetName = keyof typeof CARD_STYLE_PRESETS
export type CardAspectRatioOption = 'natural' | '1:1' | '4:5' | '3:4'
export type CardSurfaceOption = 'frameless' | 'hairline'
export type CardRadiusOption = 'none' | 'sm' | 'md' | 'lg'
export type CardCoverVideoMode = 'autoplay_in_view' | 'hover_only' | 'poster_only'
export type CollectionLayoutMode = 'waterfall' | 'grid'
export type CollectionDensity = 'compact' | 'balanced' | 'airy'
export type CollectionPaginationMode = 'infinite_scroll' | 'load_more_button'

export interface CollectionColumns {
  mobile: 1 | 2
  tablet: 2 | 3
  desktop: 3 | 4 | 5
}

export interface ResolvedProductCardStyle {
  preset: CardStylePresetName
  aspect_ratio: CardAspectRatioOption
  surface: CardSurfaceOption
  radius: CardRadiusOption
  title_lines: 1 | 2
  media_behavior: {
    hover_secondary_image: boolean
    cover_video_mode: CardCoverVideoMode
  }
  visibility: {
    show_title: boolean
    show_price: boolean
    show_deposit_hint: boolean
    show_compare_at: boolean
    show_badges: boolean
    show_rating: boolean
    show_favorites: boolean
    show_quote_cta: boolean
  }
}

export type ProductCardStyleInput =
  | Partial<CategoryCardStyleConfig>
  | ResolvedProductCardStyle
  | null
  | undefined

export const DEFAULT_COLLECTION_COLUMNS: Readonly<CollectionColumns> = Object.freeze({
  mobile: 2,
  tablet: 3,
  desktop: 4,
})

export function resolveProductCardStyle(
  input?: ProductCardStyleInput,
): ResolvedProductCardStyle {
  const presetName: CardStylePresetName =
    input?.preset && Object.prototype.hasOwnProperty.call(CARD_STYLE_PRESETS, input.preset)
      ? input.preset
      : 'atelier_default'
  const base = CARD_STYLE_PRESETS[presetName]

  return {
    preset: presetName,
    aspect_ratio: input?.aspect_ratio ?? base.aspect_ratio,
    surface: input?.surface ?? base.surface,
    radius: input?.radius ?? base.radius,
    title_lines: input?.title_lines ?? base.title_lines,
    media_behavior: {
      hover_secondary_image:
        input?.media_behavior?.hover_secondary_image ??
        base.media_behavior.hover_secondary_image,
      cover_video_mode:
        input?.media_behavior?.cover_video_mode ??
        base.media_behavior.cover_video_mode,
    },
    visibility: {
      show_title: input?.visibility?.show_title ?? base.visibility.show_title,
      show_price: input?.visibility?.show_price ?? base.visibility.show_price,
      show_deposit_hint:
        input?.visibility?.show_deposit_hint ?? base.visibility.show_deposit_hint,
      show_compare_at:
        input?.visibility?.show_compare_at ?? base.visibility.show_compare_at,
      show_badges: input?.visibility?.show_badges ?? base.visibility.show_badges,
      show_rating: input?.visibility?.show_rating ?? base.visibility.show_rating,
      show_favorites:
        input?.visibility?.show_favorites ?? base.visibility.show_favorites,
      show_quote_cta:
        input?.visibility?.show_quote_cta ?? base.visibility.show_quote_cta,
    },
  }
}

export interface CustomProductPricingDisplay {
  kind: 'range' | 'single' | 'deposit_only' | 'quote_only'
  primary_label: string
  deposit_label: string | null
  card_secondary_label: string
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
    deposit_label: deposit ? `Start with ${deposit} Deposit` : null,
    card_secondary_label: !deposit
      ? 'Made to order · Request a quote'
      : label
        ? `${deposit} deposit to start`
        : `Start with ${deposit} deposit`,
  }
}

export function formatCatalogMoney(amount: string, currencyCode = 'USD'): string {
  const num = Number(amount)
  if (!Number.isFinite(num)) return amount.startsWith('$') ? amount : `$${amount}`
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

export function computeCardAspectRatio(
  item: {
    image_width?: number | null
    image_height?: number | null
    cover_video_width?: number | null
    cover_video_height?: number | null
    video_width?: number | null
    video_height?: number | null
    cover_video_url?: string | null
    video_url?: string | null
  },
  mode: CardAspectRatioOption = 'natural',
): { ratio: number; cssAspectRatio: string } {
  if (mode === '1:1') return { ratio: 1, cssAspectRatio: '1 / 1' }
  if (mode === '4:5') return { ratio: 0.8, cssAspectRatio: '4 / 5' }
  if (mode === '3:4') return { ratio: 0.75, cssAspectRatio: '3 / 4' }

  let w: number | null = null
  let h: number | null = null
  if (item.cover_video_url && item.cover_video_width && item.cover_video_height) {
    w = item.cover_video_width
    h = item.cover_video_height
  } else if (item.video_url && item.video_width && item.video_height) {
    w = item.video_width
    h = item.video_height
  } else if (item.image_width && item.image_height) {
    w = item.image_width
    h = item.image_height
  }

  if (w && h && w > 0 && h > 0) {
    const clamped = Math.max(0.56, Math.min(1.5, w / h))
    return { ratio: clamped, cssAspectRatio: `${Math.round(clamped * 1000)} / 1000` }
  }

  // Natural balanced jewelry default when dimensions aren't supplied
  return { ratio: 0.85, cssAspectRatio: '4 / 5' }
}

export function getWaterfallColumnCount(
  viewportWidth: number,
  columns: Partial<CollectionColumns> = DEFAULT_COLLECTION_COLUMNS,
): 1 | 2 | 3 | 4 | 5 {
  const mobile = columns.mobile ?? DEFAULT_COLLECTION_COLUMNS.mobile
  const tablet = columns.tablet ?? DEFAULT_COLLECTION_COLUMNS.tablet
  const desktop = columns.desktop ?? DEFAULT_COLLECTION_COLUMNS.desktop
  if (!Number.isFinite(viewportWidth) || viewportWidth < 768) return mobile
  if (viewportWidth < 1024) return tablet
  return desktop
}

export function getWaterfallGapClass(density: CollectionDensity = 'balanced'): string {
  if (density === 'compact') return 'gap-2.5 sm:gap-3 lg:gap-3.5'
  if (density === 'airy') return 'gap-4 sm:gap-5 lg:gap-6'
  return 'gap-3 sm:gap-4 lg:gap-5'
}

export function distributeIntoMasonryColumns<T>(
  items: readonly T[],
  columnCount: number,
  getAspect: (item: T) => number,
): Array<Array<{ item: T; index: number; ratio: number }>> {
  const safeCols = Math.max(1, Math.min(5, Math.floor(columnCount)))
  const buckets: Array<Array<{ item: T; index: number; ratio: number }>> = Array.from(
    { length: safeCols },
    () => [],
  )
  const heights = new Array<number>(safeCols).fill(0)

  items.forEach((item, index) => {
    let shortest = 0
    for (let i = 1; i < safeCols; i += 1) {
      if (heights[i]! < heights[shortest]!) {
        shortest = i
      }
    }
    const ratio = Math.max(0.56, Math.min(1.5, getAspect(item)))
    buckets[shortest]!.push({ item, index, ratio })
    heights[shortest] = heights[shortest]! + 1 / ratio + 0.34
  })

  return buckets
}

export interface WaterfallFilterState {
  activeCount: number
  isSubcategory: boolean
  hasNonDefaultSort: boolean
  hasResettableQueryFilters: boolean
  resetHref: string
}

export function getWaterfallFilterState(
  basePath: string,
  params: Pick<ShopBrowseParams, 'sort' | 'feed' | 'tag' | 'collection' | 'q' | 'category'>,
): WaterfallFilterState {
  const cleanPath = basePath.split(/[?#]/, 1)[0] ?? ''
  const segments = cleanPath.startsWith('/product-category/')
    ? cleanPath.slice('/product-category/'.length).split('/').filter(Boolean)
    : []
  const isSubcategory = segments.length >= 2
  const hasNonDefaultSort = Boolean(params.sort && params.sort !== 'menu_order')
  const hasFeed = Boolean(params.feed)
  const hasTag = Boolean(params.tag)
  const hasCollection = Boolean(params.collection)
  const hasQuery = Boolean(params.q)
  const hasCategoryParam =
    !cleanPath.startsWith('/product-category/') && Boolean(params.category)

  const hasResettableQueryFilters =
    hasNonDefaultSort || hasFeed || hasTag || hasCollection || hasQuery || hasCategoryParam

  let activeCount = 0
  if (isSubcategory) activeCount += 1
  if (hasNonDefaultSort) activeCount += 1
  if (hasFeed) activeCount += 1
  if (hasTag) activeCount += 1
  if (hasCollection) activeCount += 1
  if (hasQuery) activeCount += 1
  if (hasCategoryParam) activeCount += 1

  return {
    activeCount,
    isSubcategory,
    hasNonDefaultSort,
    hasResettableQueryFilters,
    resetHref: hasResettableQueryFilters ? cleanPath || '/shop' : '/shop',
  }
}

export type HighCustomFeedItem =
  | { kind: 'product'; key: string; product: CatalogProductItem }
  | { kind: 'daily_story'; key: string; story: Extract<HighCustomPinItem, { kind: 'daily_story' }> }

export function buildHighCustomFeedItems(
  pinnedItems: readonly HighCustomPinItem[],
  products: readonly CatalogProductItem[],
): HighCustomFeedItem[] {
  const result: HighCustomFeedItem[] = []
  const seenProdIds = new Set<string>()

  for (const pin of pinnedItems) {
    if (pin.kind === 'product') {
      if (seenProdIds.has(pin.product.id)) continue
      seenProdIds.add(pin.product.id)
      result.push({ kind: 'product', key: `pin:${pin.pin_id}`, product: pin.product })
    } else {
      result.push({ kind: 'daily_story', key: `pin:${pin.pin_id}`, story: pin })
    }
  }

  for (const product of products) {
    if (seenProdIds.has(product.id)) continue
    seenProdIds.add(product.id)
    result.push({ kind: 'product', key: product.id, product })
  }

  return result
}
