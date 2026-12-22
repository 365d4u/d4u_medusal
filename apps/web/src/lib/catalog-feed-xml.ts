import type {
  CatalogFeedItem,
  CatalogFeedResponse,
} from '../../../../packages/contracts/src/storefront.ts'
import { metaProductContentId } from '../../../../packages/contracts/src/tracking.ts'
import { fetchStoreCatalogFeedDetailed } from './catalog-api.ts'
import { toSafeImageUrl } from './media-url.ts'
import type { StorefrontFetchOptions } from './storefront-api.ts'

export const CATALOG_FEED_CHANNEL_TITLE = '365D4U Ready-to-Ship Jewelry'
export const CATALOG_FEED_CHANNEL_LINK = 'https://www.365d4u.com/'
export const CATALOG_FEED_CHANNEL_DESCRIPTION =
  'Ready-to-ship jewelry from 365D4U'

export const CATALOG_FEED_SUCCESS_CACHE_CONTROL =
  'public, max-age=0, s-maxage=900, stale-while-revalidate=300'

const MAX_FEED_ITEMS = 10_000
const MAX_ADDITIONAL_IMAGES = 10
const MAX_URL_LENGTH = 2000
const MAX_ID_LENGTH = 50
const MAX_TITLE_CODE_POINTS = 150
const MAX_DESCRIPTION_CODE_POINTS = 5000
const MAX_TAXONOMY_CODE_POINTS = 500
const MAX_ATTRIBUTE_CODE_POINTS = 200

const RASTER_IMAGE_EXT_PATTERN = /\.(?:jpe?g|png|webp|gif|avif|tiff?|bmp)$/i
const USD_PRICE_PATTERN = /^(?:0|[1-9]\d*)\.\d{2} USD$/
const PRIVATE_PATH_OR_SECRET_PATTERN =
  /(?:^|[./_-])(?:secret|token|access_token|bearer|api_key|sk_live|sk_test)[_.=-]|\/(?:pending-(?:media|video)|medusa-private)\//i
const SAFE_PRODUCT_PATH_PATTERN = /^\/product\/[A-Za-z0-9._%-]{1,320}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

/**
 * Returns `true` when `value` contains XML 1.0 illegal control characters
 * (`U+0000`–`U+0008`, `U+000B`, `U+000C`, `U+000E`–`U+001F`), DEL (`U+007F`),
 * XML noncharacters (`U+FFFE`, `U+FFFF`), or unpaired UTF-16 surrogates.
 */
export function hasForbiddenXmlCodePoints(value: string): boolean {
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F\uFFFE\uFFFF]/.test(value)) {
    return true
  }
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (next < 0xdc00 || next > 0xdfff) {
        return true
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

/**
 * Escapes XML text content exactly once and rejects any XML 1.0 illegal
 * control characters or lone surrogates.
 */
export function escapeXmlText(value: string): string {
  if (hasForbiddenXmlCodePoints(value)) {
    throw new Error('Forbidden XML code point in catalog feed value')
  }
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function isValidFeedId(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_ID_LENGTH ||
    hasForbiddenXmlCodePoints(value)
  ) {
    return false
  }
  return metaProductContentId(value) === value
}

function validateNonEmptyText(
  value: unknown,
  maxCodePoints: number
): string | null {
  if (typeof value !== 'string' || hasForbiddenXmlCodePoints(value)) {
    return null
  }
  const trimmed = value.trim()
  if (!trimmed || Array.from(trimmed).length > maxCodePoints) {
    return null
  }
  return trimmed
}

function isValidFeedProductLink(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_URL_LENGTH ||
    hasForbiddenXmlCodePoints(value) ||
    !value.startsWith('https://www.365d4u.com/product/')
  ) {
    return false
  }
  try {
    const parsed = new URL(value)
    if (
      parsed.protocol !== 'https:' ||
      parsed.hostname !== 'www.365d4u.com' ||
      parsed.port !== '' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      !SAFE_PRODUCT_PATH_PATTERN.test(parsed.pathname)
    ) {
      return false
    }
    const rawHandle = parsed.pathname.slice('/product/'.length)
    const decodedHandle = decodeURIComponent(rawHandle)
    if (
      !decodedHandle ||
      decodedHandle === '.' ||
      decodedHandle === '..' ||
      /[/\\\s\x00-\x1f\x7f]/.test(decodedHandle) ||
      PRIVATE_PATH_OR_SECRET_PATTERN.test(decodedHandle)
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

export function isValidCatalogFeedImageUrl(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_URL_LENGTH ||
    hasForbiddenXmlCodePoints(value)
  ) {
    return false
  }
  const safe = toSafeImageUrl(value)
  if (!safe || safe !== value) {
    return false
  }
  try {
    const parsed = new URL(safe)
    if (!RASTER_IMAGE_EXT_PATTERN.test(parsed.pathname)) {
      return false
    }
    const decodedPath = decodeURIComponent(parsed.pathname)
    if (
      PRIVATE_PATH_OR_SECRET_PATTERN.test(decodedPath) ||
      /[@\\?#\x00-\x1f\x7f]|%[a-f0-9]{2}/i.test(decodedPath)
    ) {
      return false
    }
    return true
  } catch {
    return false
  }
}

function parseUsdPriceAmount(value: unknown): number | null {
  if (
    typeof value !== 'string' ||
    hasForbiddenXmlCodePoints(value) ||
    !USD_PRICE_PATTERN.test(value)
  ) {
    return null
  }
  const numeric = Number(value.slice(0, -4))
  if (
    !Number.isFinite(numeric) ||
    numeric <= 0 ||
    numeric > Number.MAX_SAFE_INTEGER / 100
  ) {
    return null
  }
  return numeric
}

function validateCatalogFeedItem(raw: unknown): CatalogFeedItem | null {
  if (!isPlainObject(raw)) return null
  if (!isValidFeedId(raw.id) || !isValidFeedId(raw.item_group_id)) return null

  const title = validateNonEmptyText(raw.title, MAX_TITLE_CODE_POINTS)
  const description = validateNonEmptyText(
    raw.description,
    MAX_DESCRIPTION_CODE_POINTS
  )
  const googleProductCategory = validateNonEmptyText(
    raw.google_product_category,
    MAX_TAXONOMY_CODE_POINTS
  )
  const productType = validateNonEmptyText(
    raw.product_type,
    MAX_TAXONOMY_CODE_POINTS
  )
  if (!title || !description || !googleProductCategory || !productType) {
    return null
  }

  if (!isValidFeedProductLink(raw.link)) return null
  if (!isValidCatalogFeedImageUrl(raw.image_link)) return null

  if (
    !Array.isArray(raw.additional_image_links) ||
    raw.additional_image_links.length > MAX_ADDITIONAL_IMAGES
  ) {
    return null
  }
  const additionalImages: string[] = []
  const seenImages = new Set<string>([raw.image_link])
  for (const extra of raw.additional_image_links) {
    if (!isValidCatalogFeedImageUrl(extra) || seenImages.has(extra)) {
      return null
    }
    seenImages.add(extra)
    additionalImages.push(extra)
  }

  if (raw.availability !== 'in stock' && raw.availability !== 'out of stock') {
    return null
  }
  if (raw.brand !== '365D4U' || raw.condition !== 'new') {
    return null
  }

  const priceAmount = parseUsdPriceAmount(raw.price)
  if (priceAmount === null) return null

  let salePrice: string | undefined
  if (raw.sale_price !== undefined) {
    const saleAmount = parseUsdPriceAmount(raw.sale_price)
    if (saleAmount === null || saleAmount >= priceAmount) {
      return null
    }
    salePrice = raw.sale_price as string
  }

  let color: string | undefined
  if (raw.color !== undefined) {
    const valid = validateNonEmptyText(raw.color, MAX_ATTRIBUTE_CODE_POINTS)
    if (!valid) return null
    color = valid
  }

  let size: string | undefined
  if (raw.size !== undefined) {
    const valid = validateNonEmptyText(raw.size, MAX_ATTRIBUTE_CODE_POINTS)
    if (!valid) return null
    size = valid
  }

  let material: string | undefined
  if (raw.material !== undefined) {
    const valid = validateNonEmptyText(raw.material, MAX_ATTRIBUTE_CODE_POINTS)
    if (!valid) return null
    material = valid
  }

  let sku: string | undefined
  if (raw.sku !== undefined) {
    const valid = validateNonEmptyText(raw.sku, MAX_ATTRIBUTE_CODE_POINTS)
    if (!valid) return null
    sku = valid
  }

  return {
    id: raw.id,
    item_group_id: raw.item_group_id,
    title,
    description,
    link: raw.link,
    image_link: raw.image_link,
    additional_image_links: additionalImages,
    availability: raw.availability,
    price: raw.price as string,
    ...(salePrice !== undefined ? { sale_price: salePrice } : {}),
    brand: '365D4U',
    condition: 'new',
    google_product_category: googleProductCategory,
    product_type: productType,
    ...(color !== undefined ? { color } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(material !== undefined ? { material } : {}),
    ...(sku !== undefined ? { sku } : {}),
  }
}

/**
 * Validates the upstream `/store/catalog-feed` JSON payload strictly.
 * Returns `null` on malformed structure, scheme mismatch, count mismatch,
 * duplicate variant IDs, invalid URLs/prices, forbidden XML code points,
 * or unexpected empty item sets (fail-closed so a live catalog is never wiped).
 */
export function validateCatalogFeedResponse(
  raw: unknown
): CatalogFeedResponse | null {
  if (!isPlainObject(raw)) return null
  if (
    typeof raw.generated_at !== 'string' ||
    hasForbiddenXmlCodePoints(raw.generated_at) ||
    !Number.isFinite(Date.parse(raw.generated_at))
  ) {
    return null
  }
  if (raw.currency !== 'USD') return null

  if (
    !isPlainObject(raw.id_scheme) ||
    raw.id_scheme.id !== 'variant_id' ||
    raw.id_scheme.item_group_id !== 'product_id' ||
    raw.id_scheme.content_type !== 'product'
  ) {
    return null
  }

  if (
    !Array.isArray(raw.items) ||
    raw.items.length === 0 ||
    raw.items.length > MAX_FEED_ITEMS
  ) {
    return null
  }
  if (
    typeof raw.item_count !== 'number' ||
    !Number.isSafeInteger(raw.item_count) ||
    raw.item_count !== raw.items.length
  ) {
    return null
  }
  if (
    typeof raw.product_count !== 'number' ||
    !Number.isSafeInteger(raw.product_count) ||
    raw.product_count <= 0
  ) {
    return null
  }

  const items: CatalogFeedItem[] = []
  const seenIds = new Set<string>()
  const groupIds = new Set<string>()

  for (const rawItem of raw.items) {
    const item = validateCatalogFeedItem(rawItem)
    if (!item || seenIds.has(item.id)) {
      return null
    }
    seenIds.add(item.id)
    groupIds.add(item.item_group_id)
    items.push(item)
  }

  if (raw.product_count !== groupIds.size) {
    return null
  }

  return {
    generated_at: raw.generated_at,
    currency: 'USD',
    item_count: items.length,
    product_count: groupIds.size,
    id_scheme: {
      id: 'variant_id',
      item_group_id: 'product_id',
      content_type: 'product',
    },
    items,
  }
}

function xmlTag(name: string, value: string): string {
  return `      <${name}>${escapeXmlText(value)}</${name}>`
}

/**
 * Pure deterministic Google Shopping RSS 2.0 XML serializer.
 * - Omits wall-clock timestamps and preserves exact ascending item order.
 * - Escapes XML once and rejects XML 1.0 illegal control chars / lone surrogates.
 * - Omits `g:mpn` and never fabricates `g:gtin`.
 */
export function serializeCatalogFeedXml(feed: CatalogFeedResponse): string {
  const validated = validateCatalogFeedResponse(feed)
  if (!validated) {
    throw new Error('Invalid catalog feed payload for XML serialization')
  }

  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">',
    '  <channel>',
    `    <title>${escapeXmlText(CATALOG_FEED_CHANNEL_TITLE)}</title>`,
    `    <link>${escapeXmlText(CATALOG_FEED_CHANNEL_LINK)}</link>`,
    `    <description>${escapeXmlText(CATALOG_FEED_CHANNEL_DESCRIPTION)}</description>`,
  ]

  for (const item of validated.items) {
    lines.push('    <item>')
    lines.push(xmlTag('g:id', item.id))
    lines.push(xmlTag('g:item_group_id', item.item_group_id))
    lines.push(xmlTag('g:title', item.title))
    lines.push(xmlTag('g:description', item.description))
    lines.push(xmlTag('g:link', item.link))
    lines.push(xmlTag('g:image_link', item.image_link))
    for (const extraImage of item.additional_image_links) {
      lines.push(xmlTag('g:additional_image_link', extraImage))
    }
    lines.push(xmlTag('g:availability', item.availability))
    lines.push(xmlTag('g:price', item.price))
    if (item.sale_price !== undefined) {
      lines.push(xmlTag('g:sale_price', item.sale_price))
    }
    lines.push(xmlTag('g:brand', item.brand))
    lines.push(xmlTag('g:condition', item.condition))
    lines.push(xmlTag('g:google_product_category', item.google_product_category))
    lines.push(xmlTag('g:product_type', item.product_type))
    if (item.color !== undefined) {
      lines.push(xmlTag('g:color', item.color))
    }
    if (item.size !== undefined) {
      lines.push(xmlTag('g:size', item.size))
    }
    if (item.material !== undefined) {
      lines.push(xmlTag('g:material', item.material))
    }
    lines.push('    </item>')
  }

  lines.push('  </channel>')
  lines.push('</rss>')
  lines.push('')
  return lines.join('\n')
}

function unavailableFeedResponse(method: 'GET' | 'HEAD'): Response {
  return new Response(
    method === 'HEAD' ? null : 'Catalog feed temporarily unavailable.\n',
    {
      status: 503,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Content-Type-Options': 'nosniff',
      },
    }
  )
}

/**
 * Shared handler for public `GET` and `HEAD` requests to `/feeds/catalog.xml`.
 * Strictly fails closed with an uncached generic `503` on upstream errors,
 * timeout, malformed JSON, invalid XML code points, or unexpected empty feeds.
 */
export async function handleCatalogFeedRequest(
  method: 'GET' | 'HEAD',
  options: StorefrontFetchOptions & { maxResponseBytes?: number } = {}
): Promise<Response> {
  const upstream = await fetchStoreCatalogFeedDetailed(options)
  if (!upstream.ok) {
    return unavailableFeedResponse(method)
  }

  const validated = validateCatalogFeedResponse(upstream.data)
  if (!validated) {
    return unavailableFeedResponse(method)
  }

  let xml: string
  try {
    xml = serializeCatalogFeedXml(validated)
  } catch {
    return unavailableFeedResponse(method)
  }

  return new Response(method === 'HEAD' ? null : xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': CATALOG_FEED_SUCCESS_CACHE_CONTROL,
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Content-Length': String(Buffer.byteLength(xml, 'utf8')),
    },
  })
}
