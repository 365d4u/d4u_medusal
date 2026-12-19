import type { Pool } from 'pg'
import type { CatalogRegion } from '../shared/contracts'
import { sha256 } from '../modules/payment-shared/security'
import { allowedSalesChannels, catalogRegion } from './storefront-catalog-reads'

// Bound both completed entries and outstanding loads. Start the TTL when a
// successful read completes. An evicted load must never overwrite its successor.
class ContextCache<T> {
  private entries = new Map<string,{expires:number,value:T} | Promise<T | undefined>>()

  constructor(private capacity:number, private ttl:number) {}

  async read(key:string, load:()=>Promise<T | undefined>) {
    const hit = this.entries.get(key)
    if (hit instanceof Promise) return hit
    if (hit && hit.expires > Date.now()) return hit.value
    this.entries.delete(key)
    if (this.entries.size >= this.capacity) this.entries.delete(this.entries.keys().next().value!)

    const pending = load()
    this.entries.set(key,pending)
    try {
      const value = await pending
      if (value != null && this.entries.get(key) === pending) {
        this.entries.set(key,{value,expires:Date.now()+this.ttl})
      }
      return value
    } finally {
      if (this.entries.get(key) === pending) this.entries.delete(key)
    }
  }
}

function newContextCache() {
  return {region:new ContextCache<CatalogRegion>(1,120_000), channels:new ContextCache<string[]>(128,20_000)}
}

// A raw pool belongs to one database. Replacing the map also invalidates any
// pending reads without making another request wait for them.
let caches = new WeakMap<Pool,ReturnType<typeof newContextCache>>()

export function clearStorefrontContextCache() {
  caches = new WeakMap()
}

export async function cachedDetailContext(db: Pool, channels: string[], publishableKey?: string) {
  let cache = caches.get(db)
  if (!cache) {
    cache = newContextCache()
    caches.set(db,cache)
  }
  // Use only the middleware's current grant. SQL still checks channel status
  // and determines the preferred order, independent of the order of this set.
  const ids = [...new Set(channels)].sort()
  const key = sha256(JSON.stringify([publishableKey,ids]))
  const [region,allowed] = await Promise.all([
    cache.region.read('usd',()=>catalogRegion(db)),
    cache.channels.read(key,async ()=>{
      const active = await allowedSalesChannels(db,ids)
      return active.length ? active : undefined
    }),
  ])
  return [structuredClone(region),allowed?.slice() ?? []] as const
}
