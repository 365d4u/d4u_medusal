// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { normalizeCustomProductPricingInput, type StoreCustomProductPricing } from './custom-product-pricing'
import { normalizeComparableVideoUrl, storefrontHttpsUrl, storefrontProductVideoUrl } from './storefront'
import { ContractValidationError, ContractErrorCode } from './errors'
import { validUploadDimensions, type UploadDimensions } from './media-upload'
import type { StaffPermission } from './staff-access'

export type CliDomain = 'catalog' | 'reviews' | 'daily'
export interface CliStaffUser {
  user_id: string
  name: string
  open_id: string
  department_names: string[]
  is_super_admin: boolean
  permissions: StaffPermission[]
  cli_domains: (CliDomain | 'content_read')[]
}
export interface CliWhoami extends CliStaffUser {
  environment: string
  admin_origin: string
  storefront_origin: string
}
export interface CliLoginStart {
  poll_id: string
  poll_secret: string
  authorize_url: string
  expires_in: number
}
export type CliLoginResult =
  | { status: 'pending' }
  | { status: 'expired' | 'failed'; message: string }
  | { status: 'approved'; access_token: string; expires_at: string; user: CliStaffUser }

export const CATALOG_CLI_VIDEO_MAX_BYTES = 50 * 1024 * 1024
export const D4U_CLI_MIN_VERSION = '0.10.0'
export const D4U_CLI_LATEST_VERSION = '0.10.0'
export const DEFAULT_CLI_MIN_VERSION = D4U_CLI_MIN_VERSION
export const DEFAULT_CLI_LATEST_VERSION = D4U_CLI_LATEST_VERSION
export const CATALOG_CLI_DEFAULT_MIN_VERSION = DEFAULT_CLI_MIN_VERSION
export const CATALOG_CLI_VERSION_HEADER = 'x-d4u-cli-version'

// Only stable, unprefixed releases can satisfy the catalog API minimum.
export function isCatalogCliVersion(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/.test(value)
}

export function compareSemver(a: unknown, b: unknown): number {
  if (!isCatalogCliVersion(a)) return isCatalogCliVersion(b) ? -1 : 0
  if (!isCatalogCliVersion(b)) return 1
  const left = a.split('.'), right = b.split('.')
  for (let i = 0; i < 3; i++) {
    const x = left[i], y = right[i]
    if (x !== y) return x.length === y.length ? (x < y ? -1 : 1) : Math.sign(x.length - y.length)
  }
  return 0
}

export const CATALOG_CLI_CHANNEL = '365D4U Storefront'
export interface CatalogCliVariant {
  sku: string
  title?: string
  options: Record<string, string>
  price_usd: number
  sale_price_usd?: number
  stocked_quantity: number
}
interface CatalogCliBase {
  handle: string
  title: string
  description?: string
  subtitle?: string
  status?: 'draft'
  categories?: string[]
  tags?: string[]
  collection?: string | null
  images?: string[]
  thumbnail?: string | null
  cover_video_width?: number | null
  cover_video_height?: number | null
  detail_video_width?: number | null
  detail_video_height?: number | null
  image_width?: number | null
  image_height?: number | null
  video_width?: number | null
  video_height?: number | null
  gallery_images?: ({ url: string } & UploadDimensions)[]
  fresh_drops_weight?: number
  catalog_cover_video?: string | null
  video?: string | null
}
export type CatalogCliProductManifest = CatalogCliBase & (
  | { mode: 'standard'; options: { title: string; values: string[] }[]; variants: CatalogCliVariant[]
      seckill?: { total?: number; end_ts?: number; for_live?: boolean } }
  | ({ mode: 'custom_quote' } & Partial<Omit<StoreCustomProductPricing, 'pricing_mode' | 'currency_code'>>)
)
// Identical JSON shape after local paths have been replaced with CDN URLs.
export type CatalogCliUpsertPayload = CatalogCliProductManifest
export interface CatalogCliPublishPayload { handles?: string[]; product_ids?: string[]; confirm: true }
export interface CatalogCliTaxonomyResponse {
  categories: { id: string; name: string; handle: string; parent_category_id: string | null }[]
  tags: { id: string; value: string }[]
  collections: { id: string; handle: string; title: string }[]
  sales_channel: { id: string; name: string }
  default_location: { id: string; name: string }
  fields: Record<string, string>
}
export interface CatalogCliStatusItem extends Pick<CatalogCliBase,'image_width'|'image_height'|
  'cover_video_width'|'cover_video_height'|'detail_video_width'|'detail_video_height'|'video_width'|'video_height'> {
  product_id: string
  handle: string
  title: string
  status: string
  mode: CatalogCliProductManifest['mode']
  price_usd: number | null
  deposit_cents: number | null
  variant_count: number
  image_count: number
  has_cover_video: boolean
  has_detail_video: boolean
  admin_url: string
  storefront_url: string
}
export type CatalogCliUpsertResult = CatalogCliStatusItem & { action: 'created' | 'updated'; gallery_images?: CatalogCliBase['gallery_images'] }
export interface CatalogCliPublishResult {
  published: CatalogCliStatusItem[]
  failed: { handle?: string; product_id?: string; message: string }[]
}

function invalid(message: string): never {
  throw new ContractValidationError(ContractErrorCode.INVALID_SPECS_REQUEST, message)
}
function object(value: unknown, field: string, keys?: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('Expected object: ' + field)
  if (keys) for (const key of Object.keys(value)) if (!keys.includes(key)) invalid('Unexpected field: ' + field + '.' + key)
}
function text(value: unknown, field: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim() || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value))
    invalid('Expected nonempty text: ' + field)
}
function list(value: unknown, field: string): asserts value is string[] {
  if (!Array.isArray(value)) invalid('Expected array: ' + field)
  for (const item of value) text(item, field)
  if (new Set(value).size !== value.length) invalid('Duplicate value: ' + field)
}
function quantity(value: unknown, field: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) invalid('Expected non-negative integer: ' + field)
}
function price(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || Math.round(value * 100) / 100 !== value)
    invalid('Expected positive USD with up to two decimal places: ' + field)
}
export function validateCatalogCliHandle(value: unknown): string {
  text(value, 'handle')
  // Match Medusa's URL-safe handle alphabet and the storefront detail length limit.
  if (value.length > 255 || !/^[\p{Ll}\p{Lo}\p{Lm}\p{N}]+(?:-[\p{Ll}\p{Lo}\p{Lm}\p{N}]+)*$/u.test(value))
    invalid('Invalid product handle: ' + value)
  return value
}
function media(value: unknown, video: boolean, local: boolean) {
  if (value == null) return
  text(value, video ? 'video' : 'image')
  if (video ? storefrontProductVideoUrl(value) : storefrontHttpsUrl(value)) return
  if (!local || /^(?:[a-z][\w+.-]*:|[/\\])|(?:^|[/\\])\.\.(?:[/\\]|$)/i.test(value))
    invalid(video ? 'Expected store HTTPS MP4 video or local file' : 'Expected HTTPS image or local file')
}
function standard(input: Record<string, unknown>) {
  if (!Array.isArray(input.options) || !input.options.length) invalid('Provide product options')
  const options = new Map<string, string[]>()
  for (const option of input.options) {
    object(option, 'option', ['title', 'values'])
    text(option.title, 'option.title')
    list(option.values, 'option.values')
    if (!option.values.length || options.has(option.title) || ['__proto__','constructor','prototype'].includes(option.title))
      invalid('Invalid or duplicate option: ' + option.title)
    options.set(option.title, option.values)
  }
  if (!Array.isArray(input.variants) || !input.variants.length) invalid('Provide standard variants')
  const skus = new Set<string>(), combinations = new Set<string>()
  let hasSale = false
  for (const variant of input.variants) {
    object(variant, 'variant', ['title','sku','options','price_usd','sale_price_usd','stocked_quantity'])
    text(variant.sku, 'sku')
    if (variant.title !== undefined) text(variant.title, 'variant.title')
    price(variant.price_usd, 'price_usd')
    quantity(variant.stocked_quantity, 'stocked_quantity')
    if (variant.sale_price_usd !== undefined) {
      price(variant.sale_price_usd, 'sale_price_usd')
      if (variant.sale_price_usd >= variant.price_usd) invalid('sale_price_usd must be below price_usd')
      hasSale = true
    }
    const values = variant.options
    object(values, 'variant.options', [...options.keys()])
    for (const [name, allowed] of options) {
      const value = values[name]
      if (typeof value !== 'string' || !allowed.includes(value)) invalid('Invalid variant option: ' + name)
    }
    const key = JSON.stringify([...options.keys()].map(k => values[k]))
    if (skus.has(variant.sku) || combinations.has(key)) invalid('Duplicate SKU or options: ' + variant.sku)
    skus.add(variant.sku)
    combinations.add(key)
  }
  if (input.seckill !== undefined) {
    if (!hasSale) invalid('seckill requires sale_price_usd')
    object(input.seckill, 'seckill', ['total','end_ts','for_live'])
    const { total, end_ts, for_live } = input.seckill
    if (total !== undefined) quantity(total, 'seckill.total')
    if (end_ts !== undefined) {
      quantity(end_ts, 'seckill.end_ts')
      if (Number(end_ts) > 253402300799) invalid('Use Unix seconds for seckill.end_ts')
    }
    if (for_live !== undefined && typeof for_live !== 'boolean') invalid('Expected boolean: for_live')
  }
}

export function validateCatalogCliProductManifest(value: unknown, local = true): CatalogCliProductManifest {
  object(value, 'product')
  const common = ['mode','handle','title','status','subtitle','description','categories','tags','collection',
    'images','thumbnail','catalog_cover_video','video','fresh_drops_weight','gallery_images',
    ...['image','cover_video','detail_video','video'].flatMap(k => [k+'_width',k+'_height'])]
  const fields = value.mode === 'standard' ? ['options','variants','seckill'] : ['deposit_cents',
    'estimated_total_min_cents','estimated_total_max_cents','estimated_price_note','self_serve_deposit_enabled']
  object(value, 'product', [...common,...fields])
  validateCatalogCliHandle(value.handle)
  text(value.title, 'title')
  if (value.status !== undefined && value.status !== 'draft') invalid('Only draft is allowed. Use catalog publish to publish.')
  for (const key of ['subtitle','description']) if (value[key] !== undefined && typeof value[key] !== 'string') invalid('Expected text: ' + key)
  for (const key of ['categories','tags','images']) if (value[key] !== undefined) list(value[key], key)
  if (value.collection != null) text(value.collection, 'collection')
  if (value.fresh_drops_weight !== undefined) quantity(value.fresh_drops_weight, 'fresh_drops_weight')
  for (const image of (value.images as string[] | undefined) ?? []) media(image, false, local)
  for (const k of ['image','cover_video','detail_video','video']) {
    if (!validUploadDimensions({width:value[k+'_width'],height:value[k+'_height']})) invalid('Invalid dimensions: '+k)
  }
  if (value.gallery_images !== undefined) {
    if (!Array.isArray(value.gallery_images)) invalid('Expected gallery_images array')
    for (const item of value.gallery_images) {
      object(item,'gallery image',['url','width','height'])
      text(item.url,'gallery image')
      media(item.url,false,local)
      if (!validUploadDimensions(item)) invalid('Invalid gallery dimensions')
    }
  }
  if (value.thumbnail != null) text(value.thumbnail, 'thumbnail')
  media(value.thumbnail, false, local)
  const { catalog_cover_video: cover, video } = value
  media(cover, true, local)
  media(video, true, local)
  if (cover && video && (normalizeComparableVideoUrl(cover) ?? cover) === (normalizeComparableVideoUrl(video) ?? video))
    invalid('Cover and detail videos must be different')
  if (value.mode === 'standard') standard(value)
  else if (value.mode === 'custom_quote') {
    const pricing = normalizeCustomProductPricingInput({ ...value, pricing_mode: value.mode })
    if (value.self_serve_deposit_enabled && !pricing.deposit_cents) invalid('Self-serve deposit requires deposit_cents')
  } else invalid('Expected mode standard or custom_quote')
  return value as unknown as CatalogCliProductManifest
}
export const validateCatalogCliUpsertPayload = (value: unknown): CatalogCliUpsertPayload =>
  validateCatalogCliProductManifest(value, false)

export function validateCatalogCliPublishPayload(value: unknown): CatalogCliPublishPayload {
  object(value, 'publish', ['handles','product_ids','confirm'])
  if (value.confirm !== true) invalid('Explicit confirm: true is required')
  const { handles = [], product_ids = [] } = value
  list(handles, 'handles')
  list(product_ids, 'product_ids')
  if (!handles.length && !product_ids.length) invalid('Specify handles or product_ids')
  handles.forEach(validateCatalogCliHandle)
  return { handles, product_ids, confirm: true }
}
