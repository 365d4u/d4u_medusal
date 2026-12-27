// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { storefrontHttpsUrl, type CatalogProductCard } from './storefront'

const mediaHosts: ReadonlySet<string> = new Set(['img.3654u.top','img.365d4u.com'])

/** CDN object keys may contain public SKUs and UTF-8 filenames. Validate the
 * original segments before URL parsing can normalize away dot segments. */
export function highCustomPinMediaUrl(value: unknown, hosts = mediaHosts): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[?#]/.test(value)) return null
  const url = storefrontHttpsUrl(value)
  if (!url || !hosts.has(url.hostname) || !mediaHosts.has(url.hostname) || url.port ||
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

export const highCustomPinScopes = [
  'all','pendant','chain','ring','bracelet','earrings','grillz','watch','glasses','group-product',
] as const
export type PinScope = typeof highCustomPinScopes[number]
export function pinScope(category:unknown = 'all'):PinScope | null {
  return highCustomPinScopes.find(scope => scope === category) ?? null
}
export const maxHighCustomPins = 60

export type PinProductInput = { kind:'product'; pin_id?:string } & (
  | { product_id:string; product_handle?:string|null }
  | { product_handle:string; product_id?:string|null }
)
export interface PinDailyInput {
  kind:'daily_story'
  pin_id?:string
  daily_record_id?:string|number|null
  media_index?:number|null
  title?:string|null
  cover_image_url?:string|null
  cover_video_url?:string|null
  full_video_url?:string|null
  cover_image_width?:number|null
  cover_image_height?:number|null
  cover_video_width?:number|null
  cover_video_height?:number|null
  full_video_width?:number|null
  full_video_height?:number|null
  duration_sec?:number|null
  deposit_hint?:string|null
}
export type PinInput = PinProductInput | PinDailyInput
export type PinItem = { pin_id:string; position:number } & (
  | { kind:'product'; product_id:string; product_handle:string }
  | (PinDailyInput & { from_daily?:true })
)
export interface PinsLocks { expected_revision?:number; expected_live_version?:number|null }
export interface PinsValidateRequest { items:PinInput[] }
export interface PinsValidateResponse { valid:true; items:PinItem[]; count:number }
export type PinsDraftRequest = PinsValidateRequest & PinsLocks
export interface PinsPrependRequest extends PinsDraftRequest {
  dry_run?:boolean
  publish?:boolean
  idempotency_key?:string
}
export interface PinsRemoveRequest extends PinsLocks { id:string; publish?:boolean }
export type PinsPublishRequest = PinsLocks
export type PinsResetRequest = PinsLocks
export type PinsRevokeRequest = PinsLocks
export interface PinsRollbackRequest extends PinsLocks { version:number }
export type PinsListRequest = Record<string,never>
export interface PinsGetRequest { scope:PinScope }
export type PinsDiffRequest = PinsGetRequest
export type PinsHistoryRequest = PinsGetRequest
export interface PinsState { scope:PinScope; version:number|null; revision:number }
export interface PinsDetailResponse extends PinsState {
  items:PinItem[]
  draft:{items:PinItem[]; updated_at:string; updated_by:string}|null
  updated_at:string|null
}
export interface PinsListResponse {
  scopes:Array<PinsState & {count:number; draft_count:number|null; updated_at:string|null}>
}
export interface PinsDiffResponse extends PinsState {
  has_draft:boolean
  before:string[]
  after:string[]
  added:string[]
  removed:string[]
  changed:string[]
}
export interface PinsHistoryResponse {
  scope:PinScope
  versions:Array<{version:number; summary:string; count:number; published_at:string; published_by:string}>
}
export interface PinsMutationResponse extends PinsState {
  count:number
  summary:string
  publish:boolean
  dry_run:boolean
  replayed:boolean
  revalidation?:'succeeded'|'disabled'|'degraded'
}
export type PinsDraftResponse = PinsMutationResponse
export type PinsPrependResponse = PinsMutationResponse
export type PinsRemoveResponse = PinsMutationResponse
export type PinsPublishResponse = PinsMutationResponse
export type PinsResetResponse = PinsMutationResponse
export type PinsRevokeResponse = PinsMutationResponse
export type PinsRollbackResponse = PinsMutationResponse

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

export const sensitivePinText = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Cc}\p{Cf}]|c[dt]\d{2}|(?:^|[^a-z0-9])c[dt][ _-]+\d{2}|(?:^|[^a-z0-9])(?:ai(?:generated|prompt|tags?|labels?|score|title|caption)?|daily[_ -]?record[_ -]?id|internal|prompt|adme)(?![a-z0-9])/iu

export function publicText(value: unknown) {
  if (typeof value !== 'string' || value.length > 240 || sensitivePinText.test(value.normalize('NFKC')) ||
      /[<>]|%[\da-f]{2}|&#/i.test(value)) return ''
  return value.trim()
}
