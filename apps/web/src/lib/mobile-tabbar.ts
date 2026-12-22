export type MobileTabId = 'home' | 'orders' | 'messages' | 'me'

export interface MobileTabItemConfig {
  readonly id: MobileTabId
  readonly label: 'Home' | 'Orders' | 'Messages' | 'Me'
  readonly href: '/' | '/account/orders' | '/account/chat-history' | '/account'
  readonly prefetch?: false
}

export const MOBILE_TABBAR_HOME_ROUTE = '/' as const
export const MOBILE_TABBAR_ORDERS_ROUTE = '/account/orders' as const
export const MOBILE_TABBAR_CHAT_HISTORY_ROUTE = '/account/chat-history' as const
export const MOBILE_TABBAR_ACCOUNT_ROUTE = '/account' as const

export const MOBILE_TABBAR_ITEMS: readonly MobileTabItemConfig[] = Object.freeze([
  Object.freeze({
    id: 'home' as const,
    label: 'Home' as const,
    href: MOBILE_TABBAR_HOME_ROUTE,
  }),
  Object.freeze({
    id: 'orders' as const,
    label: 'Orders' as const,
    href: MOBILE_TABBAR_ORDERS_ROUTE,
    prefetch: false as const,
  }),
  Object.freeze({
    id: 'messages' as const,
    label: 'Messages' as const,
    href: MOBILE_TABBAR_CHAT_HISTORY_ROUTE,
    prefetch: false as const,
  }),
  Object.freeze({
    id: 'me' as const,
    label: 'Me' as const,
    href: MOBILE_TABBAR_ACCOUNT_ROUTE,
    prefetch: false as const,
  }),
])

/**
 * Route prefixes where the mobile Floating Solid Pill Dock must auto-hide so it
 * never collides with PDP sticky purchase bars, checkout/payment forms, auth
 * flows, or admin read-only iframe previews.
 */
export const MOBILE_TABBAR_HIDDEN_PREFIXES = [
  '/product',
  '/checkout',
  '/pay',
  '/payit',
  '/account/login',
  '/account/forgot-password',
  '/account/reset-password',
  '/reset-password',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/tracking',
  '/_not-found',
] as const

export function normalizeMobileTabPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  if (withoutQuery === '/') return '/'
  return withoutQuery.replace(/\/+$/, '') || '/'
}

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` when the mobile bottom Floating Solid Pill Dock should render
 * for the given pathname (`< 768px` only via CSS `md:hidden`).
 */
export function shouldShowMobileBottomTabBar(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeMobileTabPathname(pathname)
  if (!normalized) return false
  return !MOBILE_TABBAR_HIDDEN_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}

/**
 * Dual-source client route visibility guard combining Next.js `usePathname()`
 * and `window.location.pathname` so static 404 fallbacks served on hidden
 * routes (e.g. `/pay/bad`, `/account/preview-orders/v1`) also stay hidden.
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
 * Resolves which of the 4 mobile bottom tabs should highlight as active:
 * - `home`: exact `/`
 * - `orders`: `/account/orders*` and `/account/custom-orders*`
 * - `messages`: `/account/chat-history*`
 * - `me`: `/account` and all other visible `/account/*` subpages (wishlist, addresses, profile, products)
 * - `null`: hidden routes or non-tab public browsing routes (`/shop`, `/about`, etc.)
 */
export function getActiveMobileTabId(
  pathname: string | null | undefined
): MobileTabId | null {
  const normalized = normalizeMobileTabPathname(pathname)
  if (!shouldShowMobileBottomTabBar(normalized)) return null

  if (normalized === '/') return 'home'
  if (
    matchesRoutePrefix(normalized, MOBILE_TABBAR_ORDERS_ROUTE) ||
    matchesRoutePrefix(normalized, '/account/custom-orders')
  ) {
    return 'orders'
  }
  if (matchesRoutePrefix(normalized, MOBILE_TABBAR_CHAT_HISTORY_ROUTE)) {
    return 'messages'
  }
  if (matchesRoutePrefix(normalized, MOBILE_TABBAR_ACCOUNT_ROUTE)) {
    return 'me'
  }
  return null
}

/**
 * Rule 1 (Mobile Declutter): Hide the redundant floating `Find my order`
 * (`OrderHelp`) widget on mobile (`< 768px`) whenever the Mobile Bottom TabBar
 * is visible (since `Orders` is directly accessible in the pill dock).
 * Desktop (`>= 768px`) and mobile pages without the TabBar (e.g. `/product/*`)
 * keep `OrderHelp` unchanged.
 */
export function shouldHideOrderHelpOnMobile(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  return resolveMobileBottomTabBarVisibility(pathname, browserPathname)
}

/**
 * Rule 2 (Mobile Declutter): Hide the floating `Official update` video pill
 * (`StatementVideo`) on `/account` and `/account/*` pages on mobile (`< 768px`)
 * so it never obscures Orders filter controls or Chat History bubbles.
 * Desktop (`>= 768px`) and non-account mobile pages (`/`, `/shop`, `/product/*`)
 * keep `StatementVideo` unchanged.
 */
export function shouldHideStatementVideoOnMobile(
  pathname: string | null | undefined,
  browserPathname?: string | null | undefined
): boolean {
  const normalizedRouter = normalizeMobileTabPathname(pathname)
  const normalizedBrowser = normalizeMobileTabPathname(browserPathname)
  return (
    (Boolean(normalizedRouter) &&
      matchesRoutePrefix(normalizedRouter, MOBILE_TABBAR_ACCOUNT_ROUTE)) ||
    (Boolean(normalizedBrowser) &&
      matchesRoutePrefix(normalizedBrowser, MOBILE_TABBAR_ACCOUNT_ROUTE))
  )
}

