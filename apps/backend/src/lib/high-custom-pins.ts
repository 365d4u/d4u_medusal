import type { MedusaContainer } from '@medusajs/framework/types'
import type { CatalogProductCard, StoreHighCustomPinsResponse } from '../shared/contracts'
import { highCustomProductCards } from './storefront-catalog'
import { projectPins, publicCard, type Pin } from './high-custom-pins-projection'

const maxBytes = 512 * 1024
const capacity = 64
type Snapshot = { pins:Pin[]; etag:string | null; expires:number }
type Read = { pins:Pin[]; degraded:boolean }

function bounded(value:string | undefined, fallback:number, min:number, max:number) {
  if (!value?.trim() || !Number.isFinite(Number(value))) return fallback
  return Math.min(max,Math.max(min,Math.trunc(Number(value))))
}

async function readPayload(response: Response): Promise<unknown> {
  if (!response.body || Number(response.headers.get('content-length')) > maxBytes) throw new Error('INVALID_SIZE')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const {done,value} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) throw new Error('INVALID_SIZE')
    chunks.push(value)
  }
  return JSON.parse(Buffer.concat(chunks,size).toString('utf8'))
}

// Cache only sanitized adme references. Public Medusa products must always be
// read against this request's current sales channel grants and publication state.
export function createHighCustomPinsReader(env:NodeJS.ProcessEnv, now:()=>number = Date.now) {
  const enabled = env.HIGH_CUSTOM_PINS_ENABLED === 'true'
  const endpoint = env.HIGH_CUSTOM_PINS_ENDPOINT?.trim()
  const token = env.HIGH_CUSTOM_PIN_TOKEN?.trim()
  const ttl = bounded(env.HIGH_CUSTOM_PINS_CACHE_TTL_MS,20000,5000,60000)
  const timeout = bounded(env.HIGH_CUSTOM_PINS_TIMEOUT_MS,300,50,300)
  const hosts = new Set((env.HIGH_CUSTOM_PINS_ALLOWED_MEDIA_HOSTS ?? 'img.3654u.top,img.365d4u.com')
    .split(',').map(host=>host.trim().toLowerCase()).filter(Boolean))
  const cache = new Map<string | null,Snapshot>()
  const pending = new Map<string | null,Promise<Read>>()
  const degraded: Read = {pins:[],degraded:true}
  let failures = 0
  let openUntil = 0

  async function refresh(category:string | null, prev?:Snapshot): Promise<Read> {
    const controller = new AbortController()
    // Leave headroom for abort propagation at the 300 ms ceiling.
    const timer = setTimeout(()=>controller.abort(),Math.min(timeout,290))
    try {
      if (!endpoint || !token) throw new Error('MISSING_CONFIGURATION')
      const url = new URL(endpoint)
      if (!['http:','https:'].includes(url.protocol) || url.username || url.password) throw new Error('INVALID_ENDPOINT')
      if (category) url.searchParams.set('category',category)
      else url.searchParams.delete('category')
      url.searchParams.set('limit','60')
      const response = await fetch(url,{
        signal:controller.signal,redirect:'error',
        headers:{Authorization:'Bearer '+token,...(prev?.etag && {'If-None-Match':prev.etag})},
      })
      let pins:Pin[]
      if (response.status === 304 && prev?.etag) pins = prev.pins
      else {
        if (response.status !== 200) throw new Error('UPSTREAM_ERROR')
        pins = projectPins(await readPayload(response),category,hosts,token)
      }
      // An older parallel request must not close a newly opened circuit.
      if (openUntil > now()) return degraded
      const etag = response.headers.get('etag') ?? (response.status === 304 ? prev!.etag : null)
      if (!cache.has(category) && cache.size >= capacity) cache.delete(cache.keys().next().value!)
      cache.set(category,{pins,etag,expires:now()+ttl})
      failures = 0
      openUntil = 0
      return {pins,degraded:false}
    } catch {
      // Do not log upstream exceptions, headers, or payloads.
      if (++failures >= 3) openUntil = now()+30000
      return degraded
    } finally {
      clearTimeout(timer)
      controller.abort()
    }
  }

  async function read(category:string | null):Promise<Read> {
    const cached = cache.get(category)
    if (cached && cached.expires > now()) return {pins:cached.pins,degraded:false}
    if (openUntil > now()) return degraded
    const existing = pending.get(category)
    if (existing) return existing
    // After cooldown allow only one probe across all categories.
    if (pending.size >= capacity || (openUntil && pending.size)) return degraded
    const request = refresh(category,cached)
    pending.set(category,request)
    try { return await request } finally { pending.delete(category) }
  }

  return async (scope: MedusaContainer, channels:string[], category:string | null):Promise<StoreHighCustomPinsResponse> => {
    const result: StoreHighCustomPinsResponse = {enabled,degraded:false,category,pinned_product_ids:[],pinned_product_handles:[],items:[]}
    if (!enabled) return result
    const snapshot = await read(category)
    if (snapshot.degraded) return {...result,degraded:true}
    const refs = snapshot.pins.filter(p=>p.kind === 'product')
    const cards: CatalogProductCard[] = await highCustomProductCards(scope,channels,{
      category,ids:refs.flatMap(p=>p.product_id ?? []),handles:refs.flatMap(p=>p.product_handle ?? []),
    }).catch(()=>{ result.degraded = true; return [] })
    const byId = new Map(cards.map(p=>[p.id,p]))
    const byHandle = new Map(cards.map(p=>[p.handle,p]))
    for (const pin of snapshot.pins) {
      if (pin.kind === 'daily_story') {
        result.items.push(pin)
        continue
      }
      const product = byId.get(pin.product_id ?? '') ?? byHandle.get(pin.product_handle ?? '')
      if (!product || result.pinned_product_ids.includes(product.id)) continue
      const card = publicCard(product,hosts)
      if (!card) continue
      result.items.push({pin_id:pin.pin_id,position:pin.position,kind:'product',product:card})
      result.pinned_product_ids.push(product.id)
      result.pinned_product_handles.push(product.handle)
    }
    return result
  }
}

export const highCustomPins = createHighCustomPinsReader(process.env)
