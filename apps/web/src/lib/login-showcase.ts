import { fetchProductDetailByHandle } from './catalog-api.ts'
import { toSafeImageUrl } from './media-url.ts'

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
