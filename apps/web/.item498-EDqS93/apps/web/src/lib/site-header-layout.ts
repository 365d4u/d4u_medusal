import type { TopAnnouncement } from './storefront-api.ts'

/**
 * Pure responsive layout helpers for `SiteHeader` and its desktop Mega-Menu.
 * Kept DOM-free so breakpoint and column-count invariants are directly unit-tested.
 */

/** Minimum viewport width (Tailwind `lg`) where desktop top nav & Mega-Menu activate. */
export const DESKTOP_NAV_MIN_WIDTH = 1024

/** Minimum comfortable column width in pixels inside the desktop Mega-Menu. */
export const MEGA_MENU_MIN_COLUMN_WIDTH_PX = 160

/** Auto-rotation interval (ms) when multiple top announcements are configured. */
export const ANNOUNCEMENT_ROTATE_INTERVAL_MS = 5000

/**
 * CSS custom property on `document.documentElement` synced live to the rendered
 * sticky `<header>` height (including the optional top announcement bar).
 */
export const HEADER_HEIGHT_CSS_VAR = '--d4u-header-height'

/** Compact luxury white main-navigation bar heights (px) for mobile (< lg) and desktop (>= lg). */
export const HEADER_MAIN_NAV_HEIGHT_MOBILE_PX = 56
export const HEADER_MAIN_NAV_HEIGHT_DESKTOP_PX = 68

/** Responsive SSR fallback values for `--d4u-header-height` (announcement bar + main nav + 1px border). */
export const HEADER_HEIGHT_SSR_FALLBACK_PX = {
  mobile: 90,
  desktop: 105,
} as const

/**
 * Viewport-height scroll safety classes for the desktop Mega-Menu panel.
 * Dynamically tracks `--d4u-header-height` (SSR fallback 105px) so the panel
 * stays cleanly inside the viewport whether the announcement strip is visible
 * or hidden and regardless of wrapping height.
 */
export const MEGA_MENU_SCROLL_CLASSES =
  'max-h-[calc(100dvh-var(--d4u-header-height,105px)-12px)] overflow-y-auto overscroll-contain'

/**
 * Normalizes `SiteHeader` announcement props without injecting stale hardcoded fallback copy.
 * - Explicit `announcements` (including `[]`) takes precedence so empty CMS `top_ads` hides the bar.
 * - Falls back to single `announcement` only when `announcements` is omitted (`undefined`).
 */
export function resolveHeaderAnnouncements(
  announcements?: TopAnnouncement[],
  announcement?: TopAnnouncement
): TopAnnouncement[] {
  const source =
    announcements !== undefined
      ? announcements
      : announcement !== undefined
        ? [announcement]
        : []

  const normalized: TopAnnouncement[] = []
  for (const item of source) {
    if (!item || typeof item.text !== 'string') continue
    const text = item.text.trim()
    if (!text) continue
    const href =
      typeof item.href === 'string' && item.href.trim().length > 0
        ? item.href.trim()
        : null
    normalized.push({ text, href })
  }
  return normalized
}

const MEGA_MENU_SUBTITLES: Record<string, string> = {
  'full-custom': 'Bespoke fine jewelry crafted to your exact specification',
  'ready-to-ship': 'In-stock favorites with insured express dispatch',
}

/**
 * Returns true when a top-level menu has only 1–2 subcategory groups,
 * so the Mega-Menu switches to the balanced editorial-intro + compact-grid
 * composition instead of leaving an empty void across 1340px.
 */
export function isCompactMegaMenu(groupCount: number): boolean {
  return groupCount > 0 && groupCount <= 2
}

/**
 * Returns balanced Tailwind CSS Grid column classes for any subcategory group count.
 * Guarantees comfortable column widths (>= 170px) across 1024px–1440px+ viewports
 * without rigid single-row squeezing or unbalanced orphan rows.
 */
export function getMegaMenuGridClass(groupCount: number): string {
  if (groupCount <= 1) return 'grid-cols-1'
  if (groupCount === 2) return 'grid-cols-2'
  if (groupCount === 3) return 'grid-cols-3'
  if (groupCount === 4) return 'grid-cols-2 lg:grid-cols-4'
  if (groupCount === 5) return 'grid-cols-3 lg:grid-cols-5'
  if (groupCount === 6) return 'grid-cols-3 xl:grid-cols-6'
  return 'grid-cols-3 lg:grid-cols-4 xl:grid-cols-5'
}

/**
 * Pure mirror of `getMegaMenuGridClass` column count at a given desktop viewport width,
 * useful for geometry assertions across narrow (`1024px`), medium (`1180px`),
 * and wide (`1280px` / `1440px`) viewports.
 */
export function getMegaMenuColumnCountAtWidth(
  groupCount: number,
  viewportWidth: number
): number {
  if (groupCount <= 0 || viewportWidth < DESKTOP_NAV_MIN_WIDTH) return 0
  if (groupCount <= 3) return groupCount
  if (groupCount === 4) return 4
  if (groupCount === 5) return 5
  if (groupCount === 6) return viewportWidth >= 1280 ? 6 : 3
  return viewportWidth >= 1280 ? 5 : 4
}

/**
 * Optional editorial tagline shown in the Mega-Menu header strip / compact intro.
 */
export function getMegaMenuSubtitle(menuKey: string): string | null {
  return MEGA_MENU_SUBTITLES[menuKey] ?? null
}

/**
 * Maps exact parameterless top-level legacy nav shortcuts directly to their
 * canonical category routes so clicking `Custom` or `Ready To Ship` never pays
 * an extra dynamic redirect round-trip. Parameterized subcategory links
 * (e.g. `/full-custom?type=...`, `/ready-to-ship?type=...`) stay untouched.
 */
export function resolveDirectPrimaryNavHref(href: string): string {
  const trimmed = href.trim()
  if (trimmed === '/full-custom' || trimmed === '/full-custom/') {
    return '/product-category/high-custom'
  }
  if (trimmed === '/ready-to-ship' || trimmed === '/ready-to-ship/') {
    return '/product-category/ready-to-ship'
  }
  return trimmed
}

const HIGH_INTENT_PUBLIC_PREFETCH_HREFS = new Set<string>([
  '/product-category/high-custom',
  '/product-category/ready-to-ship',
  '/shop',
  '/shop?tag=woman',
  '/customer-says',
])

/**
 * Returns true only for the small curated set of high-intent public top-level
 * storefront entries allowed to use Next.js default (`auto`) prefetching.
 * Product cards and long category lists stay strictly `prefetch={false}`.
 */
export function isHighIntentPublicPrefetchHref(href: string): boolean {
  const normalized = resolveDirectPrimaryNavHref(href)
  return HIGH_INTENT_PUBLIC_PREFETCH_HREFS.has(normalized)
}
