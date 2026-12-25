import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { catalogVideoDimensions, storefrontHttpsUrl } from '../shared/contracts'
import type { AdmeHighCustomPin, CatalogProductCard, HighCustomPinnedDailyStoryEntry } from '../shared/contracts'

type ProductRef = { pin_id:string; position:number; kind:'product'; product_id?:string; product_handle?:string }
export type Pin = ProductRef | HighCustomPinnedDailyStoryEntry

const sensitive = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Cc}\p{Cf}]|c[dt]\d{2}[a-z]{3}\d+|(?:^|[^a-z0-9])(?:ai(?:generated|prompt|tags?|labels?|score|title|caption)?|daily[_ -]?record[_ -]?id|internal|prompt|adme)(?![a-z0-9])/iu

export function publicSlug(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 80 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !sensitive.test(value)
}

function publicText(value: unknown) {
  if (typeof value !== 'string' || value.length > 240 || sensitive.test(value.normalize('NFKC')) ||
      /[<>]|%[\da-f]{2}|&#/i.test(value)) return ''
  return value.trim()
}

// The Web card adapter rejects empty titles. Never exclude an unrenderable
// product from the normal catalog, even if adme has pinned it.
export function publicCard(product: CatalogProductCard) {
  const title = publicText(product.title)
  if (!title || !/^prod_[A-Za-z0-9_-]{1,120}$/.test(product.id) ||
      !/^[A-Za-z0-9._-]{1,160}$/.test(product.handle)) return null
  const pricing = product.custom_pricing
  const card = {...product,title,subtitle:publicText(product.subtitle) || null,
    custom_pricing:pricing && {...pricing,estimated_price_note:publicText(pricing.estimated_price_note) || null}}
  for (const field of [card.id,card.handle,card.sales_channel_id,card.region_id,...card.category_handles,
    card.cover_video_url,card.video_url,card.thumbnail,card.hover_image]) {
    if (!field) continue
    try {
      if (sensitive.test(decodeURIComponent(field).normalize('NFKC'))) return null
    } catch { return null }
  }
  return card
}

function media(value: unknown, hosts: Set<string>) {
  if (typeof value !== 'string' || value.length > 2048 || /[?#]/.test(value)) return null
  const url = storefrontHttpsUrl(value)
  if (!url || !hosts.has(url.hostname) || url.hostname === 'adme.365d4u.com' || url.port ||
      isIP(url.hostname) || url.hostname.includes(':') || !value.startsWith(url.origin + '/')) return null
  // Inspect the original segments before WHATWG URL dot-segment normalization.
  try {
    for (const raw of value.slice(url.origin.length + 1).split('/')) {
      const part = decodeURIComponent(raw).normalize('NFKC')
      if (!part || part === '.' || part === '..' || /^pending-/i.test(part) ||
          /[\\/%?#]/.test(part) || sensitive.test(part)) return null
    }
  } catch { return null }
  return url.href
}

function opaqueId(prefix: string, value: unknown, key: string) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null
  const id = String(value).trim()
  if (!id || id.length > 256) return null
  return prefix + '_' + createHmac('sha256',key).update(prefix + ':' + id).digest('hex').slice(0,32)
}

function project(row: AdmeHighCustomPin, category: string | null, hosts: Set<string>, key: string): Pin | null {
  if (!row || !Number.isSafeInteger(row.position) || row.position < 0) return null
  const pin_id = opaqueId('pin',row.pin_id,key)
  if (!pin_id) return null
  const {position} = row
  if (row.kind === 'product') {
    const product_id = typeof row.product_id === 'string' && /^prod_[A-Za-z0-9_-]{1,120}$/.test(row.product_id) ? row.product_id : undefined
    const product_handle = typeof row.product_handle === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(row.product_handle) ? row.product_handle : undefined
    return product_id || product_handle ? {pin_id,position,kind:'product',product_id,product_handle} : null
  }
  if (row.kind !== 'daily_story') return null
  const id = opaqueId('story',row.daily_record_id,key)
  if (!id) return null
  const categories = [row.category,...(Array.isArray(row.categories) ? row.categories : [])].filter(publicSlug)
  if (category && categories.length && !categories.includes(category)) return null
  const cover_image_url = media(row.cover_image_url,hosts)
  const cover_video_url = media(row.cover_video_url,hosts)
  const full_video_url = media(row.full_video_url,hosts)
  if (!cover_image_url && !cover_video_url && !full_video_url) return null
  const image = catalogVideoDimensions(cover_image_url && row.cover_image_width,row.cover_image_height)
  const cover = catalogVideoDimensions(cover_video_url && row.cover_video_width,row.cover_video_height)
  const full = catalogVideoDimensions(full_video_url && row.full_video_width,row.full_video_height)
  const duration = row.duration_sec
  return {
    pin_id,position,kind:'daily_story',id,category:category ?? categories[0] ?? null,
    title:publicText(row.title),cover_image_url,cover_video_url,full_video_url,
    cover_video_width:cover.video_width,cover_video_height:cover.video_height,
    cover_image_width:image.video_width,cover_image_height:image.video_height,
    full_video_width:full.video_width,full_video_height:full.video_height,
    duration_sec:typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
    quote_cta:true,deposit_hint:publicText(row.deposit_hint) || 'Start with $100 deposit',
  }
}

export function projectPins(payload: unknown, category: string | null, hosts: Set<string>, key: string) {
  const rows = Array.isArray(payload) ? payload : (payload as {items?:unknown} | null)?.items
  if (!Array.isArray(rows)) throw new Error('INVALID_PINS')
  const result: Pin[] = []
  const seen = new Set<string>()
  const products = new Set<string>()
  const ordered = rows.filter(row=>Number.isSafeInteger(row?.position)).sort((a,b)=>a.position-b.position)
  for (const row of ordered) {
    const pin = project(row,category,hosts,key)
    if (!pin || seen.has(pin.pin_id)) continue
    if (pin.kind === 'product') {
      const ref = pin.product_id ? 'id:'+pin.product_id : 'handle:'+pin.product_handle
      if (products.has(ref)) continue
      products.add(ref)
    }
    seen.add(pin.pin_id)
    result.push(pin)
    if (result.length === 60) break
  }
  return result
}
