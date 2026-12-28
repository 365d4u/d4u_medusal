/**
 * Hard-isolated payment, checkout, checkout-resume, preview, and tracking routes
 * where the storefront contact-channels hub MUST NEVER fetch `/shop/api/contact-channels`,
 * issue `_d4u_sms_seed`, or load session data. Progress pages use only static contact links.
 */
export const CONTACT_CHANNELS_EXCLUDED_PATH_PREFIXES = [
  '/pay',
  '/payit',
  '/checkout',
  '/account/checkout-resume',
  '/account/preview-orders',
  '/preview/landing',
  '/preview/category',
  '/track',
  '/tracking',
] as const

export function normalizeContactChannelsPathname(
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

function matchesRoutePrefix(normalizedPath: string, prefix: string): boolean {
  return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
}

/**
 * Returns `true` on hard-isolated payment, checkout, checkout-resume, preview,
 * and tracking routes (`/pay*`, `/payit*`, `/checkout*`, `/account/checkout-resume*`,
 * `/account/preview-orders*`, `/preview/landing*`, `/preview/category*`, `/tracking*`).
 */
export function isContactChannelsExcludedRoute(
  pathname: string | null | undefined
): boolean {
  const normalized = normalizeContactChannelsPathname(pathname)
  if (!normalized) return false
  return CONTACT_CHANNELS_EXCLUDED_PATH_PREFIXES.some((prefix) =>
    matchesRoutePrefix(normalized, prefix)
  )
}
