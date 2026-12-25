// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { CatalogProductCard } from './storefront'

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
