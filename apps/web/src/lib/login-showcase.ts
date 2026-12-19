import { sanitizeAccountNextPath } from './account-api.ts'
import { fetchProductDetailByHandle } from './catalog-api.ts'
import { toSafeImageUrl } from './media-url.ts'

export interface LoginBackLink {
  href: string
  label: string
}

const DEFAULT_LOGIN_BACK_LINK: LoginBackLink = {
  href: '/',
  label: 'Back to Store',
}

const SAFE_PRODUCT_BACK_PATH = /^\/product\/[A-Za-z0-9._-]{1,160}$/

/**
 * Returns `true` strictly for the standalone full-viewport `/account/login`
 * luxury Atelier experience where storefront `SiteHeader` and `SiteFooter`
 * chrome are suppressed. Every other route preserves full storefront chrome.
 */
export function isStandaloneAuthPath(
  pathname: string | null | undefined
): boolean {
  return pathname === '/account/login'
}

/**
 * Resolves the context-aware back link on the standalone `/account/login` page
 * strictly through `sanitizeAccountNextPath` so open redirects are impossible:
 * - `/checkout` or `/account/checkout-resume` -> `{ href: '/checkout', label: 'Back to Checkout' }`
 * - Safe `/product/<handle>` (stripping any `?wishlist=pending`) -> `{ href: '/product/<handle>', label: 'Back to Piece' }`
 * - Everything else (including unsafe/external URLs) -> `{ href: '/', label: 'Back to Store' }`
 */
export function resolveLoginBackLink(
  nextParam: string | null | undefined
): LoginBackLink {
  const sanitized = sanitizeAccountNextPath(nextParam, '')
  if (!sanitized) {
    return DEFAULT_LOGIN_BACK_LINK
  }
  if (sanitized === '/account/checkout-resume') {
    return { href: '/checkout', label: 'Back to Checkout' }
  }
  const pathnameOnly = sanitized.split('?')[0] ?? ''
  if (SAFE_PRODUCT_BACK_PATH.test(pathnameOnly)) {
    return { href: pathnameOnly, label: 'Back to Piece' }
  }
  return DEFAULT_LOGIN_BACK_LINK
}

export const LOGIN_SHOWCASE_PRODUCT_HANDLE =
  '1-5-inch-fully-iced-360-cross-pendant'

/**
 * Verified dark-velvet studio photograph of the 365D4U 360 Cross Pendant
 * on our allowlisted R2 CDN. Used as a guaranteed non-empty fallback when
 * Medusa is slow or temporarily unreachable.
 */
export const LOGIN_SHOWCASE_FALLBACK_IMAGE =
  'https://img.3654u.top/c365/2026/03/CD26JAN1013%E5%9B%BE%E7%89%87-6.jpg'

export const LOGIN_SHOWCASE_ALT =
  '365D4U Fully Iced 360 Cross Pendant on obsidian velvet'

const PREFERRED_DARK_STUDIO_PATTERN = /-6\.(?:jpg|jpeg|png|webp)$/i

/**
 * Selects the best allowlisted R2 studio photograph from candidate URLs,
 * preferring the pitch-black velvet bust studio frame (`-6.jpg`) and always
 * falling back to `LOGIN_SHOWCASE_FALLBACK_IMAGE` validated via `toSafeImageUrl`.
 */
export function selectLoginShowcaseImage(
  candidates: ReadonlyArray<string | null | undefined>
): string {
  const safeUrls: string[] = []
  for (const candidate of candidates) {
    const safe = toSafeImageUrl(candidate)
    if (safe) {
      safeUrls.push(safe)
    }
  }

  const preferred = safeUrls.find((url) =>
    PREFERRED_DARK_STUDIO_PATTERN.test(url)
  )
  if (preferred) {
    return preferred
  }

  const fallback = toSafeImageUrl(LOGIN_SHOWCASE_FALLBACK_IMAGE)
  if (safeUrls.length > 0 && !fallback) {
    return safeUrls[0]
  }
  return safeUrls[0] ?? fallback ?? LOGIN_SHOWCASE_FALLBACK_IMAGE
}

/**
 * Server-side resolver for the `/account/login` Atelier showcase photograph.
 * Queries live Medusa catalog with a bounded timeout and degrades cleanly to
 * the verified static safe-R2 dark-velvet studio image.
 */
export async function resolveLoginShowcaseImage(): Promise<string> {
  const safeFallback =
    toSafeImageUrl(LOGIN_SHOWCASE_FALLBACK_IMAGE) ??
    LOGIN_SHOWCASE_FALLBACK_IMAGE
  try {
    const result = await fetchProductDetailByHandle(
      LOGIN_SHOWCASE_PRODUCT_HANDLE,
      { timeoutMs: 1200 }
    )
    if (result.kind !== 'match') {
      return safeFallback
    }
    const candidates = result.product.media
      .filter((item) => item.type === 'image')
      .map((item) => item.url)
    return selectLoginShowcaseImage(candidates)
  } catch {
    return safeFallback
  }
}
