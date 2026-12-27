import { createHash } from 'node:crypto'
import { catalogVideoDimensions, highCustomPinMediaUrl, highCustomPinProductMedia } from '../shared/contracts'
import type { PinItem, CatalogProductCard, HighCustomPinnedDailyStoryEntry, StoreHighCustomPinsResponse } from '../shared/contracts'

import { maxHighCustomPins, publicText, sensitivePinText } from '../shared/contracts/high-custom-pins'
export { publicText } from '../shared/contracts/high-custom-pins'

type ProductRef = { pin_id:string; position:number; kind:'product'; product_id?:string; product_handle?:string }
type Pin = ProductRef | HighCustomPinnedDailyStoryEntry
export type ProjectedPin = ProductRef | {kind:'daily_story'; item:HighCustomPinnedDailyStoryEntry; key:string}
export type ValidPin = {item:StoreHighCustomPinsResponse['items'][number]; key:string}

// The Web card adapter rejects empty titles. Never exclude an unrenderable
// product from the normal catalog, even if it was pinned.
export function publicCard(product: CatalogProductCard, hosts: ReadonlySet<string>) {
  const title = publicText(product.title)
  if (!title || !/^prod_[A-Za-z0-9_-]{1,120}$/.test(product.id) ||
      !/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,160}$/.test(product.handle)) return null
  // Medusa handles are public routing keys, including historical SKU suffixes.
  const pricing = product.custom_pricing
  const card = {...product,...highCustomPinProductMedia(product,hosts),title,subtitle:publicText(product.subtitle) || null,
    custom_pricing:pricing && {...pricing,estimated_price_note:publicText(pricing.estimated_price_note) || null}}
  for (const field of [card.id,card.sales_channel_id,card.region_id,...card.category_handles]) {
    if (!field) continue
    try {
      if (sensitivePinText.test(decodeURIComponent(field).normalize('NFKC'))) return null
    } catch { return null }
  }
  return card
}

function opaqueId(prefix: string, value: unknown) {
  if (typeof value !== 'string' && !Number.isSafeInteger(value)) return null
  const id = String(value).trim()
  if (!id || id.length > 256) return null
  return prefix + '_' + createHash('sha256').update(prefix + ':' + id).digest('hex').slice(0,32)
}

function project(row: PinItem, category: string | null, hosts: Set<string>): Pin | null {
  if (!row || !Number.isSafeInteger(row.position) || row.position < 0) return null
  const pin_id = opaqueId('pin',row.pin_id)
  if (!pin_id) return null
  const {position} = row
  if (row.kind === 'product') {
    const product_id = typeof row.product_id === 'string' && /^prod_[A-Za-z0-9_-]{1,120}$/.test(row.product_id) ? row.product_id : undefined
    const product_handle = typeof row.product_handle === 'string' && /^[A-Za-z0-9._-]{1,160}$/.test(row.product_handle) ? row.product_handle : undefined
    return product_id || product_handle ? {pin_id,position,kind:'product',product_id,product_handle} : null
  }
  if (row.kind !== 'daily_story') return null
  const id = opaqueId('story',row.pin_id)
  if (!id) return null
  const cover_image_url = highCustomPinMediaUrl(row.cover_image_url,hosts)
  const cover_video_url = highCustomPinMediaUrl(row.cover_video_url,hosts)
  const full_video_url = highCustomPinMediaUrl(row.full_video_url,hosts)
  if (!cover_image_url && !cover_video_url && !full_video_url) return null
  const image = catalogVideoDimensions(cover_image_url && row.cover_image_width,row.cover_image_height)
  const cover = catalogVideoDimensions(cover_video_url && row.cover_video_width,row.cover_video_height)
  const full = catalogVideoDimensions(full_video_url && row.full_video_width,row.full_video_height)
  const duration = row.duration_sec
  return {
    pin_id,position,kind:'daily_story',id,category,
    title:publicText(row.title),cover_image_url,cover_video_url,full_video_url,
    cover_video_width:cover.video_width,cover_video_height:cover.video_height,
    cover_image_width:image.video_width,cover_image_height:image.video_height,
    full_video_width:full.video_width,full_video_height:full.video_height,
    duration_sec:typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration : null,
    quote_cta:true,deposit_hint:publicText(row.deposit_hint) || 'Start with $100 deposit',
  }
}

export function projectPins(rows: PinItem[], category: string | null, hosts: Set<string>) {
  if (!Array.isArray(rows)) throw new Error('INVALID_PINS')
  const result: ProjectedPin[] = []
  const seen = new Set<string>()
  const products = new Set<string>()
  const ordered = rows.filter(row=>Number.isSafeInteger(row?.position)).sort((a,b)=>a.position-b.position)
  for (const row of ordered) {
    const pin = project(row,category,hosts)
    if (!pin || seen.has(pin.pin_id)) continue
    if (pin.kind === 'product') {
      const ref = pin.product_id ? 'id:'+pin.product_id : 'handle:'+pin.product_handle
      if (products.has(ref)) continue
      products.add(ref)
      result.push(pin)
    } else {
      // The private identity travels beside the public entry, never inside it.
      const key = category === null && row.kind === 'daily_story' && row.daily_record_id != null
        ? `daily:${row.daily_record_id}:${row.media_index ?? 0}` : pin.id
      result.push({kind:pin.kind,item:pin,key})
    }
    seen.add(pin.pin_id)
    if (result.length === maxHighCustomPins) break
  }
  return result
}

function* orderedPins([manual,...children]:ValidPin[][]) {
  yield* manual
  const rounds = Math.max(0,...children.map(bucket=>bucket.length))
  for (let i=0;i<rounds;i++) {
    for (const bucket of children) if (bucket[i]) yield bucket[i]
  }
}

export function mergePins(buckets:ValidPin[][], aggregate:boolean) {
  const maxItems = aggregate ? 120 : maxHighCustomPins
  const items:StoreHighCustomPinsResponse['items'] = []
  const seen = new Set<string>()
  const occurrences = new Map<string,number>()
  for (const {item,key} of orderedPins(buckets)) {
    if (seen.has(key)) continue
    seen.add(key)
    if (aggregate) {
      item.position = items.length + 1
      // Pin IDs are unique only within a placement. Web also deduplicates story IDs.
      const count = (occurrences.get(item.pin_id) ?? 0)+1
      occurrences.set(item.pin_id,count)
      if (count > 1) {
        item.pin_id += '_'+count
        if (item.kind === 'daily_story') item.id += '_'+count
      }
    }
    items.push(item)
    if (items.length === maxItems) break
  }
  return items
}
