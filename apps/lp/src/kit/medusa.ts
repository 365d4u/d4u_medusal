/**
 * Lightweight read-only Store API helper for 365D4U landing pages.
 *
 * Designed for build-time pre-rendering or on-demand edge SSR with a
 * deterministic static fallback so offline local development and preview
 * builds always render reliably with zero broken images or failed requests.
 */

import {
  isSafeLpMediaUrl,
  isSafeLpText,
  isSafeLpVideoUrl,
  type LpProductItemCard,
  type LpProductMedia,
} from '../../../../packages/contracts/src/lp-blocks'

export interface LpShowcaseProduct {
  id: string
  handle: string
  title: string
  subtitle: string
  category: 'pendant' | 'ring'
  metal: string
  stone: string
  turnaround: string
  startingPriceUsd: number
  imageUrl: string
  href: string
}

export interface LpVerifiedReview {
  id: string
  author: string
  location: string
  rating: number
  piece: string
  quote: string
  verifiedLabel: string
}

const FALLBACK_PENDANTS: readonly LpShowcaseProduct[] = [
  {
    id: 'lp_pend_crest',
    handle: 'custom-family-crest-pendant',
    title: 'Bespoke Crest Medallion',
    subtitle: 'Hand-engraved multi-level relief with micro-pavé halo',
    category: 'pendant',
    metal: '14K Solid Yellow Gold',
    stone: 'D-Color VVS Moissanite',
    turnaround: '14–18 Days',
    startingPriceUsd: 1680,
    imageUrl: '/lp/images/pendant-crest.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'lp_pend_monogram',
    handle: 'custom-3d-monogram-pendant',
    title: 'Sculpted 3D Monogram',
    subtitle: 'Architectural two-tone letterform with hidden bail',
    category: 'pendant',
    metal: '18K Solid White & Yellow Gold',
    stone: 'VVS Lab-Grown Diamond',
    turnaround: '15–20 Days',
    startingPriceUsd: 2450,
    imageUrl: '/lp/images/pendant-monogram.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'lp_pend_portrait',
    handle: 'custom-memory-portrait-pendant',
    title: 'Heirloom Portrait Frame',
    subtitle: 'Laser-sculpted bas-relief bordered in baguette cuts',
    category: 'pendant',
    metal: '925 Sterling Silver / 14K Gold',
    stone: 'Baguette & Round VVS',
    turnaround: '12–16 Days',
    startingPriceUsd: 890,
    imageUrl: '/lp/images/pendant-portrait.svg',
    href: '/product-category/high-custom',
  },
]

const FALLBACK_RINGS: readonly LpShowcaseProduct[] = [
  {
    id: 'lp_ring_signet',
    handle: 'custom-architectural-signet-ring',
    title: 'Architectural Cushion Signet',
    subtitle: 'Deep-cut custom emblem with satin-brushed shoulders',
    category: 'ring',
    metal: '14K Solid Gold',
    stone: 'Flush-Set VVS Accent',
    turnaround: '12–16 Days',
    startingPriceUsd: 1290,
    imageUrl: '/lp/images/ring-signet.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'lp_ring_eternity',
    handle: 'custom-baguette-eternity-band',
    title: 'Emerald & Baguette Eternity',
    subtitle: 'Continuous low-profile channel with crisp light return',
    category: 'ring',
    metal: '18K White Gold',
    stone: 'VVS Emerald-Cut Stones',
    turnaround: '14–18 Days',
    startingPriceUsd: 1850,
    imageUrl: '/lp/images/ring-eternity.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'lp_ring_crest',
    handle: 'custom-championship-legacy-ring',
    title: 'Legacy Milestone Ring',
    subtitle: 'Custom side engravings, dates, and bezel-set centerpiece',
    category: 'ring',
    metal: '14K Two-Tone Gold',
    stone: 'Hand-Set Micro-Pavé',
    turnaround: '16–21 Days',
    startingPriceUsd: 2150,
    imageUrl: '/lp/images/ring-legacy.svg',
    href: '/product-category/high-custom',
  },
  {
    id: 'lp_ring_sculptural',
    handle: 'custom-sculptural-ribbon-ring',
    title: 'Sculptural Initial Band',
    subtitle: 'Fluid open-bridge silhouette engineered for daily comfort',
    category: 'ring',
    metal: '14K Rose or Yellow Gold',
    stone: 'Precision Pavé Trim',
    turnaround: '10–14 Days',
    startingPriceUsd: 980,
    imageUrl: '/lp/images/ring-sculptural.svg',
    href: '/product-category/high-custom',
  },
]

const FALLBACK_REVIEWS: readonly LpVerifiedReview[] = [
  {
    id: 'rev_marcus_atl',
    author: 'Marcus T.',
    location: 'Atlanta, US',
    rating: 5,
    piece: '14K Solid Gold Custom Crest Pendant',
    quote:
      'Sent a rough sketch on Tuesday and had a photoreal 3D render by Thursday. The stone setting under natural light is cleaner than pieces I paid twice as much for locally.',
    verifiedLabel: 'Verified Bespoke Client',
  },
  {
    id: 'rev_elena_ldn',
    author: 'Elena R.',
    location: 'London, UK',
    rating: 5,
    piece: '18K Architectural Signet Ring',
    quote:
      'They adjusted the shank thickness twice during the 3D stage until the balance felt exact. Arrived hallmarked and insured ahead of our anniversary.',
    verifiedLabel: 'Verified Bespoke Client',
  },
  {
    id: 'rev_devon_tor',
    author: 'Devon K.',
    location: 'Toronto, CA',
    rating: 5,
    piece: 'Two-Tone Custom Nameplate Ring',
    quote:
      'Every milestone had real workshop photos—wax mold, raw casting, and final polish. Zero guesswork from deposit to insured delivery.',
    verifiedLabel: 'Verified Bespoke Client',
  },
]

export async function fetchLpShowcaseProducts(
  category: 'pendant' | 'ring'
): Promise<readonly LpShowcaseProduct[]> {
  const fallback = category === 'pendant' ? FALLBACK_PENDANTS : FALLBACK_RINGS
  const backendUrl = import.meta.env.PUBLIC_MEDUSA_BACKEND_URL?.trim().replace(/\/+$/, '')
  const publishableKey = import.meta.env.PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim()

  if (!backendUrl) {
    return fallback
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2500)
    const query = category === 'pendant' ? 'pendant' : 'ring'
    const res = await fetch(`${backendUrl}/store/products?limit=4&q=${encodeURIComponent(query)}`, {
      headers: {
        Accept: 'application/json',
        ...(publishableKey ? { 'x-publishable-api-key': publishableKey } : {}),
      },
      signal: controller.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return fallback

    const data = (await res.json()) as {
      products?: Array<{
        id?: string
        handle?: string
        title?: string
        subtitle?: string | null
        thumbnail?: string | null
      }>
    }
    if (!Array.isArray(data.products) || data.products.length === 0) {
      return fallback
    }

    return data.products.slice(0, fallback.length).map((item, idx) => {
      const base = fallback[idx] ?? fallback[0]!
      const safeImage =
        item.thumbnail && /^https:\/\/img\.(?:3654u\.top|365d4u\.com)\//i.test(item.thumbnail)
          ? item.thumbnail
          : base.imageUrl
      return {
        ...base,
        id: item.id || base.id,
        handle: item.handle || base.handle,
        title: item.title || base.title,
        subtitle: item.subtitle || base.subtitle,
        imageUrl: safeImage,
        href: item.handle ? `/product/${item.handle}` : base.href,
      }
    })
  } catch {
    return fallback
  }
}

export interface LpTopAnnouncement {
  text: string
  href: string | null
}

const DEFAULT_LP_TOP_ANNOUNCEMENTS: readonly LpTopAnnouncement[] = [
  {
    text: 'Bespoke High-Custom Fine Jewelry · 48h 3D CAD · Insured Worldwide Delivery',
    href: '/product-category/high-custom',
  },
] as const

function normalizeAnnouncementHref(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  try {
    const parsed = new URL(trimmed)
    if (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'www.365d4u.com' || parsed.hostname === '365d4u.com')
    ) {
      return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/'
    }
  } catch {
    // Ignore malformed href
  }
  return null
}

export async function fetchLpTopAnnouncements(): Promise<readonly LpTopAnnouncement[]> {
  const envText = import.meta.env.PUBLIC_TOP_ANNOUNCEMENT_TEXT?.trim()
  if (envText) {
    return [
      {
        text: envText,
        href: normalizeAnnouncementHref(import.meta.env.PUBLIC_TOP_ANNOUNCEMENT_HREF) ?? '/product-category/high-custom',
      },
    ]
  }

  const backendUrl = import.meta.env.PUBLIC_MEDUSA_BACKEND_URL?.trim().replace(/\/+$/, '')
  const publishableKey = import.meta.env.PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim()

  if (!backendUrl) {
    return DEFAULT_LP_TOP_ANNOUNCEMENTS
  }

  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 2000)
    const res = await fetch(`${backendUrl}/store/legacy?action=top_ads`, {
      headers: {
        Accept: 'application/json',
        ...(publishableKey ? { 'x-publishable-api-key': publishableKey } : {}),
      },
      signal: controller.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return DEFAULT_LP_TOP_ANNOUNCEMENTS

    const payload = (await res.json()) as {
      data?: { top_ads?: Array<{ text?: unknown; title?: unknown; href?: unknown; url?: unknown; link?: unknown }> }
      top_ads?: Array<{ text?: unknown; title?: unknown; href?: unknown; url?: unknown; link?: unknown }>
    }
    const rawList = Array.isArray(payload?.data?.top_ads)
      ? payload.data.top_ads
      : Array.isArray(payload?.top_ads)
        ? payload.top_ads
        : []

    const parsed: LpTopAnnouncement[] = []
    for (const item of rawList) {
      const text =
        typeof item?.text === 'string'
          ? item.text.trim()
          : typeof item?.title === 'string'
            ? item.title.trim()
            : ''
      if (!text) continue
      parsed.push({
        text,
        href: normalizeAnnouncementHref(item?.href ?? item?.url ?? item?.link),
      })
    }

    return parsed.length > 0 ? parsed : DEFAULT_LP_TOP_ANNOUNCEMENTS
  } catch {
    return DEFAULT_LP_TOP_ANNOUNCEMENTS
  }
}

export async function fetchLpVerifiedReviews(): Promise<readonly LpVerifiedReview[]> {
  return FALLBACK_REVIEWS
}

interface StoreApiProductSummary {
  handle?: string
  title?: string
  subtitle?: string | null
  thumbnail?: string | null
  cover_video_url?: string | null
  video_url?: string | null
  video?: string | null
  metadata?: {
    cover_video_url?: unknown
    catalog_cover_video?: unknown
    video_url?: unknown
    video?: unknown
    videos?: unknown
    legacy?: {
      video?: unknown
      gallery_images?: unknown
    } | null
  } | null
  images?: Array<{ url?: string | null }> | null
  variants?: Array<{
    calculated_price?: { calculated_amount?: number | null } | null
    prices?: Array<{ amount?: number | null; currency_code?: string | null }> | null
  }> | null
}

function pickSafeVideoUrl(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return isSafeLpVideoUrl(trimmed) ? trimmed : null
  }
  if (raw && typeof raw === 'object' && 'url' in raw) {
    const url = (raw as { url?: unknown }).url
    if (typeof url === 'string') {
      const trimmed = url.trim()
      return isSafeLpVideoUrl(trimmed) ? trimmed : null
    }
  }
  return null
}

function extractLiveVideoUrl(product: StoreApiProductSummary): string | null {
  const directCandidates: unknown[] = [
    product.cover_video_url,
    product.video_url,
    product.video,
    product.metadata?.cover_video_url,
    product.metadata?.catalog_cover_video,
    product.metadata?.video_url,
    product.metadata?.video,
    product.metadata?.legacy?.video,
  ]
  for (const candidate of directCandidates) {
    const safe = pickSafeVideoUrl(candidate)
    if (safe) return safe
  }

  if (Array.isArray(product.metadata?.videos)) {
    for (const entry of product.metadata.videos) {
      const safe = pickSafeVideoUrl(entry)
      if (safe) return safe
    }
  }

  if (Array.isArray(product.metadata?.legacy?.gallery_images)) {
    for (const entry of product.metadata.legacy.gallery_images) {
      const safe = pickSafeVideoUrl(entry)
      if (safe) return safe
    }
  }

  if (Array.isArray(product.images)) {
    for (const img of product.images) {
      const safe = pickSafeVideoUrl(img?.url)
      if (safe) return safe
    }
  }

  return null
}

function extractLivePriceUsd(product: StoreApiProductSummary): number | null {
  const firstVariant = Array.isArray(product.variants) ? product.variants[0] : undefined
  if (!firstVariant) return null
  const calculated = firstVariant.calculated_price?.calculated_amount
  if (typeof calculated === 'number' && Number.isFinite(calculated) && calculated > 0) {
    return calculated
  }
  const usdPrice = firstVariant.prices?.find(
    (entry) =>
      typeof entry.currency_code === 'string' &&
      entry.currency_code.toLowerCase() === 'usd' &&
      typeof entry.amount === 'number' &&
      Number.isFinite(entry.amount) &&
      entry.amount > 0,
  )
  return usdPrice && typeof usdPrice.amount === 'number' ? usdPrice.amount : null
}

/**
 * Optionally hydrates `product-item` cards with live storefront titles, media,
 * and pricing at build time when `productHandle` is configured.
 *
 * Uses a strict short timeout and degrades silently to static fallback fields
 * on any timeout, missing backend config, or network failure so builds never fail.
 */
export async function hydrateLpProductItems(
  items: readonly LpProductItemCard[],
  options?: { enabled?: boolean; timeoutMs?: number },
): Promise<LpProductItemCard[]> {
  if (options?.enabled === false || items.length === 0) {
    return [...items]
  }

  const backendUrl = import.meta.env.PUBLIC_MEDUSA_BACKEND_URL?.trim().replace(/\/+$/, '')
  const publishableKey = import.meta.env.PUBLIC_MEDUSA_PUBLISHABLE_KEY?.trim()
  if (!backendUrl) {
    return [...items]
  }

  const handles = Array.from(
    new Set(
      items
        .map((item) => item.productHandle?.trim())
        .filter((handle): handle is string => Boolean(handle)),
    ),
  )
  if (handles.length === 0) {
    return [...items]
  }

  const timeoutMs = Math.max(400, Math.min(options?.timeoutMs ?? 1800, 4000))
  const byHandle = new Map<string, StoreApiProductSummary>()

  await Promise.allSettled(
    handles.map(async (handle) => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      try {
        const res = await fetch(
          `${backendUrl}/store/products?handle=${encodeURIComponent(handle)}&limit=1`,
          {
            headers: {
              Accept: 'application/json',
              ...(publishableKey ? { 'x-publishable-api-key': publishableKey } : {}),
            },
            signal: controller.signal,
          },
        )
        if (!res.ok) return
        const payload = (await res.json()) as { products?: StoreApiProductSummary[] }
        const matched = Array.isArray(payload.products) ? payload.products[0] : undefined
        if (matched && matched.handle) {
          byHandle.set(handle, matched)
        }
      } catch {
        // Silent static fallback
      } finally {
        clearTimeout(timer)
      }
    }),
  )

  if (byHandle.size === 0) {
    return [...items]
  }

  return items.map((item) => {
    const handle = item.productHandle?.trim()
    if (!handle) return item
    const live = byHandle.get(handle)
    if (!live) return item

    const liveTitle =
      typeof live.title === 'string' && live.title.trim().length > 0 && isSafeLpText(live.title.trim())
        ? live.title.trim().slice(0, 140)
        : item.title
    const liveSubtitle =
      typeof live.subtitle === 'string' &&
      live.subtitle.trim().length > 0 &&
      isSafeLpText(live.subtitle.trim())
        ? live.subtitle.trim().slice(0, 240)
        : item.subtitle

    const safeImageUrls: string[] = []
    if (typeof live.thumbnail === 'string' && isSafeLpMediaUrl(live.thumbnail)) {
      safeImageUrls.push(live.thumbnail)
    }
    if (Array.isArray(live.images)) {
      for (const img of live.images) {
        if (
          typeof img?.url === 'string' &&
          isSafeLpMediaUrl(img.url) &&
          !safeImageUrls.includes(img.url)
        ) {
          safeImageUrls.push(img.url)
        }
      }
    }

    const primaryImage: LpProductMedia = safeImageUrls[0]
      ? { ...item.image, src: safeImageUrls[0], alt: item.image.alt || liveTitle }
      : item.image

    const hoverImage: LpProductMedia | undefined = safeImageUrls[1]
      ? {
          src: safeImageUrls[1],
          alt: item.hoverImage?.alt || `${liveTitle} alternate view`,
          ...(item.hoverImage?.width ? { width: item.hoverImage.width } : {}),
          ...(item.hoverImage?.height ? { height: item.hoverImage.height } : {}),
        }
      : item.hoverImage

    const gallery: LpProductMedia[] | undefined =
      safeImageUrls.length > 1
        ? safeImageUrls.slice(0, 8).map((src, idx) => ({
            src,
            alt: `${liveTitle} view ${idx + 1}`,
          }))
        : item.gallery

    const liveVideoUrl = extractLiveVideoUrl(live)
    const nextVideoUrl = liveVideoUrl ?? item.videoUrl

    const livePriceUsd = extractLivePriceUsd(live)
    const nextPriceUsd = livePriceUsd !== null ? livePriceUsd : item.priceUsd
    const nextCompareAtPriceUsd =
      item.compareAtPriceUsd !== undefined &&
      nextPriceUsd !== undefined &&
      item.compareAtPriceUsd >= nextPriceUsd
        ? item.compareAtPriceUsd
        : undefined

    return {
      ...item,
      title: liveTitle,
      ...(liveSubtitle ? { subtitle: liveSubtitle } : {}),
      image: primaryImage,
      ...(hoverImage ? { hoverImage } : {}),
      ...(nextVideoUrl ? { videoUrl: nextVideoUrl, preferVideo: item.preferVideo ?? true } : {}),
      ...(gallery ? { gallery } : {}),
      ...(nextPriceUsd !== undefined ? { priceUsd: nextPriceUsd } : {}),
      ...(nextCompareAtPriceUsd !== undefined ? { compareAtPriceUsd: nextCompareAtPriceUsd } : {}),
    }
  })
}
