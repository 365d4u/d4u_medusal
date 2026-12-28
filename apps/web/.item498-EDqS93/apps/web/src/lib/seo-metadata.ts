import type { Metadata } from 'next'
import { metaProductContentId } from '../../../../packages/contracts/src/tracking.ts'
import { toSafeImageUrl } from './media-url.ts'

export const SITE_ORIGIN = 'https://www.365d4u.com'
export const SITE_NAME = '365D4U'

/**
 * Verified obsidian-velvet studio photograph of the 365D4U 360 Cross Pendant
 * hosted on our allowlisted public R2 CDN. Guaranteed raster JPEG, never a
 * video/HLS path, and legible across light and dark social link previews.
 */
export const DEFAULT_BRAND_OG_IMAGE_URL =
  'https://img.3654u.top/c365/2026/03/CD26JAN1013%E5%9B%BE%E7%89%87-6.jpg'

export const DEFAULT_BRAND_OG_IMAGE_ALT =
  '365D4U Custom Fine Jewelry & Iced Out Chains'

const MAX_SEO_IMAGE_URL_LENGTH = 2000
const RASTER_IMAGE_EXT_PATTERN = /\.(?:jpe?g|png|webp|gif|avif|tiff?|bmp)$/i
const PRIVATE_MEDIA_PATH_PATTERN =
  /(?:^|[./_-])(?:secret|token|access_token|bearer|api_key|sk_live|sk_test)[_.=-]|\/(?:pending-(?:media|video)|medusa-private)\//i

/**
 * Strictly validates a public HTTPS raster image URL on the 365D4U CDN for
 * Open Graph, Twitter Cards, and Schema.org JSON-LD.
 * Rejects videos (`.mp4`, `.mov`, `.webm`, `.m4v`), HLS/DASH manifests
 * (`.m3u8`, `.mpd`), SVGs, query strings, private paths, and untrusted hosts.
 */
export function toPublicSeoImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_SEO_IMAGE_URL_LENGTH) return null
  const safe = toSafeImageUrl(trimmed)
  if (!safe) return null
  try {
    const parsed = new URL(safe)
    if (!RASTER_IMAGE_EXT_PATTERN.test(parsed.pathname)) {
      return null
    }
    const decodedPath = decodeURIComponent(parsed.pathname)
    if (
      PRIVATE_MEDIA_PATH_PATTERN.test(decodedPath) ||
      /[@\\?#\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(decodedPath)
    ) {
      return null
    }
    return safe
  } catch {
    return null
  }
}

export function collectPublicProductImages(
  media: ReadonlyArray<{ type: 'image' | 'video'; url: string }>,
  limit = 10
): string[] {
  const images: string[] = []
  const seen = new Set<string>()
  for (const item of media) {
    if (item.type !== 'image') continue
    const safe = toPublicSeoImageUrl(item.url)
    if (!safe || seen.has(safe)) continue
    seen.add(safe)
    images.push(safe)
    if (images.length >= limit) break
  }
  return images
}

export function toCanonicalSiteUrl(path: `/${string}`): string {
  if (path === '/') return `${SITE_ORIGIN}/`
  return `${SITE_ORIGIN}${path}`
}

export interface BreadcrumbJsonLdItem {
  label: string
  href?: string
}

/**
 * Builds Schema.org `BreadcrumbList` JSON-LD so catalog and product pages
 * preserve full search-engine breadcrumb hierarchy without rendering a visible
 * breadcrumb bar above the fold.
 */
export function buildBreadcrumbListJsonLd(
  items: ReadonlyArray<BreadcrumbJsonLdItem>,
  currentPath?: string
): Record<string, unknown> | null {
  const normalized = items
    .map((item) => ({
      label: item.label.trim(),
      href: item.href?.trim(),
    }))
    .filter((item) => item.label.length > 0)

  if (normalized.length === 0) return null

  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: normalized.map((crumb, idx) => {
      const isLast = idx === normalized.length - 1
      const pathCandidate = crumb.href ?? (isLast ? currentPath : undefined)
      const resolvedUrl =
        pathCandidate && pathCandidate.startsWith('/')
          ? toCanonicalSiteUrl(pathCandidate as `/${string}`)
          : undefined
      return {
        '@type': 'ListItem',
        position: idx + 1,
        name: crumb.label,
        ...(resolvedUrl ? { item: resolvedUrl } : {}),
      }
    }),
  }
}

export interface StorefrontPageMetadataInput {
  title: Metadata['title']
  ogTitle: string
  description: string
  ogDescription?: string
  canonicalPath: `/${string}`
  imageUrl?: string | null
  imageAlt?: string
  type?: 'website' | 'article'
}

/**
 * Builds complete Open Graph + Twitter `summary_large_image` metadata with
 * explicit canonical URL and a guaranteed real non-video public HTTPS image.
 * Always supplies full `openGraph` and `twitter` objects so Next.js shallow
 * metadata merging never drops `images`, `siteName`, or `card`.
 */
export function buildStorefrontPageMetadata(
  input: StorefrontPageMetadataInput
): Metadata {
  const canonicalUrl = toCanonicalSiteUrl(input.canonicalPath)
  const ogDescription = input.ogDescription ?? input.description
  const resolvedImageUrl =
    toPublicSeoImageUrl(input.imageUrl) ?? DEFAULT_BRAND_OG_IMAGE_URL
  const resolvedImageAlt =
    input.imageAlt?.trim() || DEFAULT_BRAND_OG_IMAGE_ALT
  const ogImage = {
    url: resolvedImageUrl,
    alt: resolvedImageAlt,
  }

  return {
    title: input.title,
    description: input.description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: input.ogTitle,
      description: ogDescription,
      url: canonicalUrl,
      siteName: SITE_NAME,
      type: input.type ?? 'website',
      images: [ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title: input.ogTitle,
      description: ogDescription,
      images: [ogImage],
    },
  }
}

export function selectCategoryOgImage(
  products: ReadonlyArray<{
    image?: string | null
    hoverImage?: string | null
  }>
): string {
  for (const product of products) {
    const candidate =
      toPublicSeoImageUrl(product.image) ??
      toPublicSeoImageUrl(product.hoverImage)
    if (candidate) {
      return candidate
    }
  }
  return DEFAULT_BRAND_OG_IMAGE_URL
}

/**
 * Mirrors `ProductDetailClient.findMatchingVariant(variants, selection)` exactly:
 * empty selection returns the first variant; otherwise returns the variant whose
 * option map satisfies every selected `(optionId, value)` pair.
 */
export function findMatchingProductVariant<
  T extends { options?: Record<string, string> },
>(
  variants: ReadonlyArray<T>,
  selection: Record<string, string> | null | undefined
): T | null {
  const entries = Object.entries(selection ?? {})
  if (entries.length === 0) return variants[0] ?? null
  return (
    variants.find((variant) =>
      entries.every(([optId, val]) => variant.options?.[optId] === val)
    ) ?? null
  )
}

export interface ProductSeoVariantInput {
  id: string
  title?: string
  sku?: string | null
  price: string
  compareAtPrice?: string | null
  currencyCode: string
  inStock: boolean
  image?: string | null
  options?: Record<string, string>
}

export function isValidPayableSeoVariant(variant: {
  id?: unknown
  price?: unknown
  currencyCode?: unknown
  inStock?: unknown
}): boolean {
  if (
    typeof variant.id !== 'string' ||
    variant.id.length === 0 ||
    variant.id.length > 50 ||
    metaProductContentId(variant.id) !== variant.id
  ) {
    return false
  }
  if (
    typeof variant.price !== 'string' ||
    !/^(?:0|[1-9]\d*)\.\d{2}$/.test(variant.price) ||
    !(Number(variant.price) > 0) ||
    Number(variant.price) > Number.MAX_SAFE_INTEGER / 100
  ) {
    return false
  }
  if (
    typeof variant.currencyCode !== 'string' ||
    !/^[A-Za-z]{3}$/.test(variant.currencyCode)
  ) {
    return false
  }
  return typeof variant.inStock === 'boolean'
}

export interface ProductMetadataInput {
  id: string
  handle: string
  title: string
  subtitle: string | null
  media: ReadonlyArray<{ type: 'image' | 'video'; url: string }>
  isCustomQuote: boolean
  customPricing?: { pricing_mode?: string } | null
  currencyCode: string
  defaultSelection: Record<string, string>
  variants: ReadonlyArray<ProductSeoVariantInput>
}

export function resolveDefaultStandardVariant(
  product: Pick<
    ProductMetadataInput,
    'isCustomQuote' | 'customPricing' | 'defaultSelection' | 'variants'
  >
): ProductSeoVariantInput | null {
  const isCustomQuote =
    product.isCustomQuote ||
    product.customPricing?.pricing_mode === 'custom_quote'
  if (isCustomQuote) return null

  const matched = findMatchingProductVariant(
    product.variants,
    product.defaultSelection
  )
  return matched && isValidPayableSeoVariant(matched) ? matched : null
}

export function resolveProductSeoDescription(
  product: Pick<ProductMetadataInput, 'title' | 'subtitle' | 'isCustomQuote' | 'customPricing'>
): string {
  const trimmedSubtitle = product.subtitle?.trim()
  if (trimmedSubtitle) return trimmedSubtitle
  const isCustomQuote =
    product.isCustomQuote ||
    product.customPricing?.pricing_mode === 'custom_quote'
  return isCustomQuote
    ? `${product.title} — Bespoke made-to-order fine jewelry crafted by 365D4U. Request a custom quote.`
    : `${product.title} — Hand-set fine jewelry from 365D4U with 1.5-year free warranty and insured worldwide delivery.`
}

// Next 15 doesn't support openGraph.type = 'product' and renders metadata.other
// with name= instead of property=. The PDP renders these as React <meta> tags
// alongside its JSON-LD, using the same selection as the visible product.
export function productOpenGraphProperties(
  product: ProductMetadataInput
): Record<string, string> {
  const variant = resolveDefaultStandardVariant(product)
  if (!variant) return { 'og:type': 'website' }
  return {
    'og:type': 'product',
    'product:brand': SITE_NAME,
    'product:condition': 'new',
    'product:retailer_item_id': variant.id,
    'product:price:amount': variant.price,
    'product:price:currency': variant.currencyCode.toUpperCase(),
    'product:availability': variant.inStock ? 'in stock' : 'out of stock',
  }
}

export function buildProductPageMetadata(
  product: ProductMetadataInput
): Metadata {
  const canonicalUrl = toCanonicalSiteUrl(
    `/product/${encodeURIComponent(product.handle)}`
  )
  const socialTitle = `${product.title} | ${SITE_NAME}`
  const description = resolveProductSeoDescription(product)
  const productImages = collectPublicProductImages(product.media, 1)
  const ogImage = {
    url: productImages[0] ?? DEFAULT_BRAND_OG_IMAGE_URL,
    alt: product.title,
  }

  return {
    title: product.title,
    description,
    alternates: {
      canonical: canonicalUrl,
    },
    openGraph: {
      title: socialTitle,
      description,
      url: canonicalUrl,
      siteName: SITE_NAME,
      images: [ogImage],
    },
    twitter: {
      card: 'summary_large_image',
      title: socialTitle,
      description,
      images: [ogImage],
    },
  }
}
