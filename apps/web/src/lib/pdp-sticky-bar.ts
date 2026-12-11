import type { PdpPriceDisplayState } from './pdp-option-swatches.ts'

export const PDP_STICKY_BAR_SCROLL_PAST_BOTTOM_THRESHOLD_PX = 88

export interface PdpStickyBarVisibilityInput {
  primaryCtaScrolledPast: boolean
  footerVisible: boolean
  lightboxOpen: boolean
  cartDrawerOpen: boolean
}

export interface PrimaryCtaIntersectionLike {
  isIntersecting: boolean
  boundingClientRect: {
    bottom: number
    width?: number
    height?: number
  }
}

/**
 * Pure helper confirming the primary CTA sentinel has scrolled ABOVE the viewport
 * (behind the top sticky header), NOT merely sitting below the fold at y = 0.
 */
export function isPrimaryCtaScrolledPast(
  entry: PrimaryCtaIntersectionLike,
  thresholdPx = PDP_STICKY_BAR_SCROLL_PAST_BOTTOM_THRESHOLD_PX
): boolean {
  const { bottom, width, height } = entry.boundingClientRect
  if (
    width !== undefined &&
    height !== undefined &&
    width === 0 &&
    height === 0
  ) {
    return false
  }
  return !entry.isIntersecting && bottom <= thresholdPx
}

/**
 * Deterministic visibility gate for the PDP sticky bottom action bar.
 * Shown ONLY after the primary CTA scrolls past the viewport top, while neither
 * the footer, gallery lightbox, nor cart drawer is visible/open.
 */
export function shouldShowPdpStickyBar({
  primaryCtaScrolledPast,
  footerVisible,
  lightboxOpen,
  cartDrawerOpen,
}: PdpStickyBarVisibilityInput): boolean {
  return (
    primaryCtaScrolledPast === true &&
    !footerVisible &&
    !lightboxOpen &&
    !cartDrawerOpen
  )
}

const NOISE_OPTION_VALUE_PATTERN = /^default(?:\s+title)?$/i

/**
 * Joins meaningful selected option values with `" · "` (skipping noise defaults
 * like `"Default"` / `"Default Title"` case-insensitively) and truncates cleanly
 * with `"…"` if exceeding `maxLength`. Returns `null` when no meaningful values exist.
 */
export function formatStickyVariantSummary(
  selectedOptions: Record<string, string>,
  maxLength = 44
): string | null {
  if (!selectedOptions || typeof selectedOptions !== 'object') {
    return null
  }

  const values: string[] = []
  for (const raw of Object.values(selectedOptions)) {
    if (typeof raw !== 'string') continue
    const cleaned = raw.trim().replace(/\s+/g, ' ')
    if (!cleaned) continue
    if (NOISE_OPTION_VALUE_PATTERN.test(cleaned)) continue
    values.push(cleaned)
  }

  if (values.length === 0) {
    return null
  }

  const joined = values.join(' · ')
  if (joined.length <= maxLength) {
    return joined
  }

  if (maxLength <= 1) {
    return '…'
  }

  const clipped = joined.slice(0, maxLength - 1).replace(/[\s·]+$/, '')
  if (clipped.length > 0) {
    return `${clipped}…`
  }
  return `${joined.slice(0, maxLength - 1).trimEnd()}…`
}

export type StickyBarPriceStateInput =
  | PdpPriceDisplayState
  | {
      kind: 'standard' | 'priced' | 'custom_quote' | 'unavailable'
      totalFormatted?: string | null
    }
  | 'standard'
  | 'priced'
  | 'custom_quote'
  | 'unavailable'

export interface StickyBarActionInput {
  priceState: StickyBarPriceStateInput
  inStock: boolean
  isSubmitting: boolean
  formattedTotal?: string | null
}

export interface StickyBarActionState {
  kind: 'add_to_bag' | 'custom_quote' | 'unavailable'
  desktopLabel: string
  mobileLabel: string
  disabled: boolean
}

/**
 * Resolves the sticky bar primary CTA kind, desktop/mobile labels, and disabled state
 * while strictly upholding high-custom quote and unavailable invariants.
 */
export function resolveStickyBarAction({
  priceState,
  inStock,
  isSubmitting,
  formattedTotal,
}: StickyBarActionInput): StickyBarActionState {
  const kind = typeof priceState === 'string' ? priceState : priceState.kind

  if (kind === 'custom_quote') {
    return {
      kind: 'custom_quote',
      desktopLabel: 'Request a Custom Quote',
      mobileLabel: 'Request Quote',
      disabled: false,
    }
  }

  if (kind === 'unavailable') {
    return {
      kind: 'unavailable',
      desktopLabel: 'Ask Atelier',
      mobileLabel: 'Ask Atelier',
      disabled: false,
    }
  }

  if (!inStock) {
    return {
      kind: 'add_to_bag',
      desktopLabel: 'Out of Stock',
      mobileLabel: 'Out of Stock',
      disabled: true,
    }
  }

  if (isSubmitting) {
    return {
      kind: 'add_to_bag',
      desktopLabel: 'Adding...',
      mobileLabel: 'Adding...',
      disabled: true,
    }
  }

  const resolvedTotal =
    formattedTotal !== undefined
      ? formattedTotal
      : typeof priceState !== 'string'
        ? (priceState.totalFormatted ?? null)
        : null
  const cleanTotal =
    typeof resolvedTotal === 'string' && resolvedTotal.trim() !== ''
      ? resolvedTotal.trim()
      : null

  return {
    kind: 'add_to_bag',
    desktopLabel: cleanTotal ? `Add to Bag — ${cleanTotal}` : 'Add to Bag',
    mobileLabel: 'Add to Bag',
    disabled: false,
  }
}
