import { FLOATING_CONTACT_TRIGGER_HASH } from './floating-contact-bus'

export const CONTACT_URL_QUERY_PARAM = 'contact' as const
export const CONTACT_URL_QUERY_VALUE = '1' as const
export const CONTACT_URL_OPEN_SOURCE = 'url' as const

/**
 * Exact viewport breakpoint matching `MobileBottomTabBar` (`md:hidden` / `< 768px`).
 * Keeps URL auto-open handoff 100% aligned with the tab bar's visible range so
 * `768px-1023px` never falls into a gap and `< 768px` never double-opens.
 */
export const MOBILE_BOTTOM_TABBAR_MAX_WIDTH_PX = 767 as const
export const MOBILE_BOTTOM_TABBAR_MEDIA_QUERY =
  `(max-width: ${MOBILE_BOTTOM_TABBAR_MAX_WIDTH_PX}px)` as const
export const MOBILE_BOTTOM_TABBAR_SELECTOR =
  '[data-testid="mobile-bottom-tabbar"]' as const

/**
 * Routes where `?contact=1` / `#open-contact` MUST NEVER auto-open the
 * floating `Message Us` menu.
 */
export const AUTO_OPEN_CONTACT_EXCLUDED_PREFIXES = [
  '/checkout',
  '/pay',
  '/payit',
  '/account',
  '/cart',
  '/preview',
  '/track',
  '/tracking',
  '/sms-consent',
  '/_not-found',
  '/404',
] as const

export interface ContactUrlLocationLike {
  pathname: string
  search: string
  hash: string
}

export interface ContactUrlHistoryLike {
  state: unknown
  replaceState: (data: unknown, unused: string, url?: string | URL | null) => void
}

export interface ContactUrlWindowLike {
  location: ContactUrlLocationLike
  history: ContactUrlHistoryLike
}

export interface ContactUrlTriggerParseResult {
  triggered: boolean
  hasQueryTrigger: boolean
  hasHashTrigger: boolean
  cleanedUrl: string
}

export interface AutoOpenFloatingContactInput {
  mounted: boolean
  layoutMode: string
  routerPathname: string | null | undefined
  browserPathname: string | null | undefined
  location: ContactUrlLocationLike | null | undefined
  liveChatDrawerOpen?: boolean
  noticeDrawerActiveOrPending?: boolean
  isNotFoundDocument?: boolean
}

export function normalizeAutoOpenPathname(
  pathname: string | null | undefined
): string {
  if (typeof pathname !== 'string') return ''
  const trimmed = pathname.trim().toLowerCase()
  if (!trimmed) return ''
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? ''
  if (!withoutQuery) return ''
  const withLeadingSlash = (
    withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`
  ).replace(/\/{2,}/g, '/')
  if (withLeadingSlash === '/') return '/'
  return withLeadingSlash.replace(/\/+$/, '') || '/'
}

function matchesPrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` when `pathname` is on the strict exclusion list for URL-driven
 * auto-opening of the `Message Us` menu.
 */
export function isAutoOpenContactExcludedPath(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeAutoOpenPathname(pathname)
  if (!normalized) return true
  return AUTO_OPEN_CONTACT_EXCLUDED_PREFIXES.some((prefix) =>
    matchesPrefix(normalized, prefix)
  )
}

/**
 * Detects whether a URL carries `?contact=1` (preferred) or `#open-contact`
 * (compatible alias) and builds the cleaned relative URL that removes ONLY the
 * trigger parameter(s) while preserving 100% of attribution/other query params
 * (`utm_*`, `fbclid`, `gclid`, `epik`, etc.) and any unrelated `#hash`.
 */
export function parseContactUrlTrigger(
  location: ContactUrlLocationLike | null | undefined
): ContactUrlTriggerParseResult {
  if (!location) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: '',
    }
  }

  const pathname = location.pathname || '/'
  const search = location.search || ''
  const hash = location.hash || ''

  const params = new URLSearchParams(search)
  const hasQueryTrigger =
    params.get(CONTACT_URL_QUERY_PARAM) === CONTACT_URL_QUERY_VALUE
  const hasHashTrigger =
    hash.trim().toLowerCase() === FLOATING_CONTACT_TRIGGER_HASH
  const triggered = hasQueryTrigger || hasHashTrigger

  if (!triggered) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: `${pathname}${search}${hash}`,
    }
  }

  let nextSearch = search
  if (hasQueryTrigger) {
    params.delete(CONTACT_URL_QUERY_PARAM)
    const serialized = params.toString()
    nextSearch = serialized ? `?${serialized}` : ''
  }

  const nextHash = hasHashTrigger ? '' : hash

  return {
    triggered: true,
    hasQueryTrigger,
    hasHashTrigger,
    cleanedUrl: `${pathname}${nextSearch}${nextHash}`,
  }
}

/**
 * Performs a one-shot silent `window.history.replaceState` to remove
 * `?contact=1` and/or `#open-contact` while preserving all other query params
 * and unrelated hashes.
 */
export function cleanContactUrlTrigger(
  win?: ContactUrlWindowLike | null
): ContactUrlTriggerParseResult {
  const target =
    win !== undefined ? win : typeof window !== 'undefined' ? window : null
  if (!target) {
    return {
      triggered: false,
      hasQueryTrigger: false,
      hasHashTrigger: false,
      cleanedUrl: '',
    }
  }

  const parsed = parseContactUrlTrigger(target.location)
  if (parsed.triggered) {
    try {
      target.history.replaceState(target.history.state, '', parsed.cleanedUrl)
    } catch {
      // Non-fatal in restricted/opaque origin contexts.
    }
  }
  return parsed
}

/**
 * Pure gate deciding whether `FloatingContactWidget` should auto-open from URL.
 */
export function shouldAutoOpenFloatingContact(
  input: AutoOpenFloatingContactInput
): boolean {
  if (!input.mounted) return false
  if (input.layoutMode === 'hidden') return false
  if (input.isNotFoundDocument) return false
  if (isAutoOpenContactExcludedPath(input.routerPathname)) return false
  if (
    input.browserPathname &&
    isAutoOpenContactExcludedPath(input.browserPathname)
  ) {
    return false
  }
  if (input.liveChatDrawerOpen || input.noticeDrawerActiveOrPending) {
    return false
  }
  return parseContactUrlTrigger(input.location).triggered
}

/**
 * Returns `false` for URL-driven auto-opens (`source === 'url'`) so they never
 * pollute manual `open_contact_widget` / Meta `OpenContactWidget` metrics.
 */
export function shouldTrackFloatingContactOpen(
  source?: string | null
): boolean {
  return source !== CONTACT_URL_OPEN_SOURCE
}

/**
 * Returns `true` when `MobileBottomTabBar` should claim a `365d4u:floating-contact:open`
 * event (from any source: URL trigger, HeroBanner, catalog quote cards, etc.) and open
 * the native mobile bottom drawer/sheet instead of letting `FloatingContactWidget` open
 * the desktop floating card.
 */
export function shouldMobileTabBarClaimContactOpen(input: {
  visible: boolean
  source?: string | null
}): boolean {
  return Boolean(input.visible)
}

/**
 * Returns `true` when `FloatingContactWidget` must yield a `365d4u:floating-contact:open`
 * event (from any source) so it never opens a desktop floating card over (or instead of)
 * the mounted mobile bottom tab bar on `< 768px` viewports.
 */
export function shouldFloatingContactYieldToMobileTabBar(input: {
  defaultPrevented: boolean
  source?: string | null
  isMobileViewport: boolean
  hideTriggerForMobileTabBar: boolean
  mobileTabBarMounted: boolean
}): boolean {
  if (input.defaultPrevented) return true
  return (
    input.isMobileViewport &&
    input.hideTriggerForMobileTabBar &&
    input.mobileTabBarMounted
  )
}
