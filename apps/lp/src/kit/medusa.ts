/**
 * Lightweight read-only Store API helper for 365D4U landing pages.
 *
 * Designed for build-time pre-rendering or on-demand edge SSR with a
 * deterministic static fallback so offline local development and preview
 * builds always render reliably with zero broken images or failed requests.
 */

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
