// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { storefrontHttpsUrl, type CatalogProductCard } from './storefront'

const mediaHosts: ReadonlySet<string> = new Set(['img.3654u.top','img.365d4u.com'])

/** CDN object keys may contain public SKUs and UTF-8 filenames. Validate the
 * original segments before URL parsing can normalize away dot segments. */
export function highCustomPinMediaUrl(value: unknown, hosts = mediaHosts): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[?#]/.test(value)) return null
  const url = storefrontHttpsUrl(value)
  if (!url || !hosts.has(url.hostname) || url.hostname === 'adme.365d4u.com' || url.port ||
      /^[\d.]+$/.test(url.hostname) || url.hostname.includes(':') || !value.startsWith(url.origin + '/')) return null
  try {
    for (const raw of value.slice(url.origin.length + 1).split('/')) {
      const part = decodeURIComponent(raw).normalize('NFKC')
      if (!part || part === '.' || part === '..' || /^pending-/i.test(part) ||
          /[\\/%?#\p{Cc}\p{Cf}]/u.test(part)) return null
    }
  } catch { return null }
  return url.href
}

export function highCustomPinProductMedia(product: Record<string,unknown> | CatalogProductCard, hosts = mediaHosts) {
  const thumbnail = highCustomPinMediaUrl(product.thumbnail,hosts)
  const cover_video_url = highCustomPinMediaUrl(product.cover_video_url,hosts)
  const video_url = highCustomPinMediaUrl(product.video_url,hosts)
  return {
    thumbnail,hover_image:highCustomPinMediaUrl(product.hover_image,hosts),cover_video_url,video_url,
    ...(!thumbnail && {image_width:null,image_height:null}),
    ...(!cover_video_url && {cover_video_width:null,cover_video_height:null}),
    ...(!video_url && {video_width:null,video_height:null,detail_video_width:null,detail_video_height:null}),
  }
}

export type StorefrontCatalogProductCard = CatalogProductCard

interface AdmePin {
  pin_id: string | number
  position: number
  category?: string | null
  categories?: string[]
  title?: string | null
  updated_at?: string
}

export type AdmeProductPin = AdmePin & {
  kind: 'product'
  product_url?: string
} & (
  | { product_id: string; product_handle?: string | null }
  | { product_id?: string | null; product_handle: string }
)

export type AdmeDailyStoryPin = AdmePin & {
  kind: 'daily_story'
  daily_record_id: string | number
  cover_image_url?: string | null
  cover_video_url?: string | null
  full_video_url?: string | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  cover_image_width?: number | null
  cover_image_height?: number | null
  full_video_width?: number | null
  full_video_height?: number | null
  duration_sec?: number | null
  quote_cta?: boolean
  deposit_hint?: string | null
} & ({cover_image_url:string} | {cover_video_url:string} | {full_video_url:string})

export type AdmeHighCustomPin = AdmeProductPin | AdmeDailyStoryPin
export type AdmeHighCustomPinsResponse = AdmeHighCustomPin[] | {
  version?: string | number
  generated_at?: string
  category?: string | null
  skipped_non_cdn_count?: number
  items: AdmeHighCustomPin[]
}

export interface HighCustomPinnedProductEntry {
  pin_id: string
  position: number
  kind: 'product'
  product: StorefrontCatalogProductCard
}

export interface HighCustomPinnedDailyStoryEntry {
  pin_id: string
  position: number
  kind: 'daily_story'
  id: string
  category: string | null
  title: string
  cover_image_url: string | null
  cover_video_url: string | null
  full_video_url: string | null
  cover_video_width: number | null
  cover_video_height: number | null
  cover_image_width: number | null
  cover_image_height: number | null
  full_video_width: number | null
  full_video_height: number | null
  duration_sec: number | null
  quote_cta: true
  deposit_hint: string
}

export interface StoreHighCustomPinsResponse {
  enabled: boolean
  degraded: boolean
  category: string | null
  pinned_product_ids: string[]
  pinned_product_handles: string[]
  items: Array<HighCustomPinnedProductEntry | HighCustomPinnedDailyStoryEntry>
}
