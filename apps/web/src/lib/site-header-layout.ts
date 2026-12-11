/**
 * Pure responsive layout helpers for `SiteHeader` and its desktop Mega-Menu.
 * Kept DOM-free so breakpoint and column-count invariants are directly unit-tested.
 */

/** Minimum viewport width (Tailwind `lg`) where desktop top nav & Mega-Menu activate. */
export const DESKTOP_NAV_MIN_WIDTH = 1024

/** Minimum comfortable column width in pixels inside the desktop Mega-Menu. */
export const MEGA_MENU_MIN_COLUMN_WIDTH_PX = 160

/**
 * Viewport-height scroll safety classes for the desktop Mega-Menu panel.
 * Accounts for the sticky header height (138px at `lg`, 170px at `xl`) so
 * tall category lists never clip off-screen on shorter laptop displays.
 */
export const MEGA_MENU_SCROLL_CLASSES =
  'max-h-[calc(100dvh-144px)] xl:max-h-[calc(100dvh-176px)] overflow-y-auto overscroll-contain'

const MEGA_MENU_SUBTITLES: Record<string, string> = {
  'full-custom': 'Bespoke fine jewelry crafted to your exact specification',
  'semi-custom': 'Atelier signature silhouettes personalized to order',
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
