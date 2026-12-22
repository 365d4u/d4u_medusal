import { isStorefrontPreviewPath } from './preview-orders-path.ts'

export type MobileTabId = 'home' | 'bag' | 'message' | 'orders' | 'me'

export const MOBILE_TABBAR_HOME_HREF = '/' as const
export const MOBILE_TABBAR_BAG_HREF = '/cart' as const
export const MOBILE_TABBAR_MESSAGE_HREF = '/account/chat-history' as const
// Single-line destination config for the 4th tab (Products / Flow Orders page).
export const MOBILE_TABBAR_ORDERS_HREF = '/account/products' as const
export const MOBILE_TABBAR_PRODUCTS_HREF = MOBILE_TABBAR_ORDERS_HREF
export const MOBILE_TABBAR_ME_HREF = '/account' as const
export const MOBILE_TABBAR_GOOGLE_LOGIN_HREF =
  '/account/login?next=%2Faccount%2Fchat-history' as const

export const MOBILE_TABBAR_ACCOUNT_ROUTE = '/account' as const

export const MOBILE_TABBAR_HIDDEN_PREFIXES = [
  '/product',
  '/checkout',
  '/pay',
  '/payit',
  '/account/login',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/tracking',
  '/_not-found',
] as const

const ORDERS_ACTIVE_PREFIXES = [
  '/account/products',
  '/account/custom-orders/studio',
  '/account/orders',
  '/account/custom-orders',
] as const

export interface MobileTabBarItemDefinition {
  readonly id: MobileTabId
  readonly label: string
  readonly href?: string
  readonly kind: 'link' | 'bag' | 'message'
}

export const MOBILE_TABBAR_ITEMS: readonly MobileTabBarItemDefinition[] = [
  { id: 'home', label: 'Home', href: MOBILE_TABBAR_HOME_HREF, kind: 'link' },
  { id: 'bag', label: 'Bag', href: MOBILE_TABBAR_BAG_HREF, kind: 'bag' },
  {
    id: 'message',
    label: 'Message',
    href: MOBILE_TABBAR_MESSAGE_HREF,
    kind: 'message',
  },
  {
    id: 'orders',
    label: 'Products',
    href: MOBILE_TABBAR_ORDERS_HREF,
    kind: 'link',
  },
  { id: 'me', label: 'Me', href: MOBILE_TABBAR_ME_HREF, kind: 'link' },
] as const

/**
 * Normalizes a router or browser pathname for deterministic mobile TabBar route checks.
 */
export function normalizeMobileTabPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const collapsed = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (collapsed === '/') return '/'
  return collapsed.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Single-source pure predicate controlling where the mobile (< 768px) 5-tab bar appears.
 * Automatically hidden on:
 * - Product detail pages (`/product`, `/product/*`, while keeping `/product-category/*` visible)
 * - Checkout & payment routes (`/checkout*`, `/pay*`, `/payit*`, `/account/checkout-resume*`)
 * - Standalone login (`/account/login*`)
 * - Staff read-only storefront preview (`/account/preview-orders*`, preserving Item 445 isolation)
 * - Internal tracking & not-found fallback routes (`/tracking*`, `/_not-found`)
 */
export function shouldShowMobileBottomTabBar(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeMobileTabPathname(pathname)
  if (!normalized) return false
  if (isStorefrontPreviewPath(normalized)) return false
  return !MOBILE_TABBAR_HIDDEN_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Dual-source client route visibility guard combining Next.js `usePathname()` and
 * `window.location.pathname`, ensuring static 404 fallbacks on hidden prefixes
 * (e.g. `/pay/invalid`, `/product/missing`, `/account/preview-orders/bad`) stay hidden.
 */
export function resolveMobileBottomTabBarVisibility(
  routerPathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  const normalizedRouter = normalizeMobileTabPathname(routerPathname)
  const normalizedBrowser = normalizeMobileTabPathname(browserPathname)

  if (!normalizedRouter && !normalizedBrowser) return false
  if (normalizedRouter && !shouldShowMobileBottomTabBar(normalizedRouter)) {
    return false
  }
  if (normalizedBrowser && !shouldShowMobileBottomTabBar(normalizedBrowser)) {
    return false
  }

  return shouldShowMobileBottomTabBar(normalizedRouter || normalizedBrowser)
}

/**
 * Resolves which of the 5 bottom tabs is currently highlighted.
 */
export function getActiveMobileTabId(
  pathname: string | null | undefined,
  options?: { bagOpen?: boolean; messageMenuOpen?: boolean }
): MobileTabId | null {
  if (options?.messageMenuOpen) return 'message'
  if (options?.bagOpen) return 'bag'

  const normalized = normalizeMobileTabPathname(pathname)
  if (!normalized || !shouldShowMobileBottomTabBar(normalized)) {
    return null
  }
  if (normalized === '/') return 'home'
  if (matchesRoutePrefix(normalized, MOBILE_TABBAR_BAG_HREF)) return 'bag'
  if (matchesRoutePrefix(normalized, MOBILE_TABBAR_MESSAGE_HREF)) {
    return 'message'
  }
  if (
    ORDERS_ACTIVE_PREFIXES.some((prefix) =>
      matchesRoutePrefix(normalized, prefix)
    )
  ) {
    return 'orders'
  }
  if (matchesRoutePrefix(normalized, MOBILE_TABBAR_ACCOUNT_ROUTE)) {
    return 'me'
  }
  return null
}

export const resolveActiveTab = getActiveMobileTabId

/**
 * Mobile declutter rule 1: Hide the legacy bottom-right `FloatingContactWidget` trigger
 * on mobile (< 768px) wherever the 5-tab bar is visible (avoiding two Contact us triggers),
 * while preserving desktop (>= 768px) and mobile hidden-TabBar routes (e.g. `/product/*`).
 */
export function shouldHideFloatingContactOnMobile(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  return resolveMobileBottomTabBarVisibility(pathname, browserPathname)
}

/**
 * Mobile declutter rule 2: Simplify mobile (< 768px) top header to `Menu · 365D4U · Search`
 * (hiding duplicate Account & Bag icons) on routes where the 5-tab bar is visible.
 * Never simplifies desktop (>= 768px), hidden-TabBar routes, or Item 445 read-only preview.
 */
export function shouldSimplifyMobileHeader(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined,
  previewMode = false
): boolean {
  if (previewMode) return false
  return resolveMobileBottomTabBarVisibility(pathname, browserPathname)
}

/**
 * Mobile declutter rule 3: Hide the redundant `Find my order` (`OrderHelp`) floating card/pill
 * on mobile (< 768px) whenever the 5-tab bar is visible (since `Orders` is in the TabBar).
 */
export function shouldHideOrderHelpOnMobile(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  return resolveMobileBottomTabBarVisibility(pathname, browserPathname)
}

/**
 * Mobile declutter rule 4: Hide the floating `Official update` video pill (`StatementVideo`)
 * inside `/account`, `/account/*`, and `/cart` on mobile (< 768px) so Personal Center and
 * Shopping Bag totals / Proceed to Checkout CTA stay 100% unobstructed.
 */
export function shouldHideStatementVideoOnMobile(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  const normalizedRouter = normalizeMobileTabPathname(pathname)
  const normalizedBrowser = normalizeMobileTabPathname(browserPathname)
  const isHiddenPath = (path: string) =>
    Boolean(path) &&
    (matchesRoutePrefix(path, MOBILE_TABBAR_ACCOUNT_ROUTE) ||
      matchesRoutePrefix(path, MOBILE_TABBAR_BAG_HREF))
  return isHiddenPath(normalizedRouter) || isHiddenPath(normalizedBrowser)
}
