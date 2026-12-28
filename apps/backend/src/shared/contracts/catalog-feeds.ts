// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import type { CatalogFeedItem } from './storefront'

export const CATALOG_FEED_PLATFORMS = ['google','meta','pinterest'] as const
export type CatalogFeedPlatform = typeof CATALOG_FEED_PLATFORMS[number]
export type CatalogFeedExclusionReason =
  | 'not_published' | 'placeholder_custom_product' | 'legacy_semi_custom'
  | 'custom_quote_excluded' | 'custom_missing_estimate' | 'missing_usd_price'
  | 'missing_valid_image' | 'missing_handle' | 'out_of_stock_excluded'

// Standard PDP/cart/receipt item_id is the Medusa variant ID, even for one
// variant. Quote PDPs have no selected variant. SKUs never replace valid IDs.
export const CATALOG_FEED_ID_STRATEGY =
  'Standard g:id = variant.id (one item per variant), custom_quote g:id = product.id (one per PDP), g:item_group_id = product.id.'
export interface CatalogFeedPlatformStatus {
  platform: CatalogFeedPlatform
  feed_path: string
  feed_url: string
  item_count: number
  product_count: number
  excluded_count: number
  exclusion_breakdown: Record<string,number>
  content_id_strategy: string
  include_custom_default: boolean
  cached: boolean
  generated_at: string
  cache_ttl_seconds: number
  etag: string
}
export interface CatalogFeedAuditItem {
  product_id: string
  handle: string
  title: string
  reason: CatalogFeedExclusionReason
  detail: string
}
export interface CatalogFeedAuditReport extends CatalogFeedPlatformStatus {
  include_custom: boolean
  /** Fractions in [0,1] over listed products, sale_count counts offers. */
  health: { image_rate:number; multi_image_rate:number; sale_count:number; category_coverage:number }
  excluded: CatalogFeedAuditItem[]
  limit: number
}
export interface CatalogFeedSampleItem extends Omit<CatalogFeedItem,'availability'|'sku'> {
  availability: 'in_stock' | 'out_of_stock'
  identifier_exists: 'no'
  shipping: { country:'US'; price:string }
  custom_label_0: 'ready_to_ship' | 'custom_jewelry'
  custom_label_1: string
  custom_label_2: 'under_300' | '300_to_1000' | 'over_1000'
  custom_label_3: 'on_sale' | 'regular'
  custom_label_4: 'featured' | 'standard'
}
export interface CatalogFeedSampleResponse {
  platform: CatalogFeedPlatform
  include_custom: boolean
  item_count: number
  items: CatalogFeedSampleItem[]
}
export interface CatalogFeedStatusResponse { platforms: CatalogFeedPlatformStatus[] }
export interface CatalogFeedRefreshResponse extends CatalogFeedStatusResponse {
  revalidation: { status:'succeeded'|'degraded'|'disabled'; elapsed_ms?:number }
}
