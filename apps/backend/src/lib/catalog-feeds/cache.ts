import type { MedusaContainer } from '@medusajs/framework/types'
import { Redis } from 'ioredis'
import { promisify } from 'node:util'
import { gzip, gunzip } from 'node:zlib'
import { CATALOG_FEED_PLATFORMS, type CatalogFeedPlatform } from '../../shared/contracts'
import { generate, type Snapshot } from './generate'
import { feedOrigin } from './project'
import { closeRedisClient, registerShutdownHook } from '../graceful-shutdown'

const compress = promisify(gzip), decompress = promisify(gunzip)
const redisTtl = 900, memoryTtl = 60
export const customAllowed = (platform:CatalogFeedPlatform, requested:boolean) => platform!=='google' && requested
const keyFor = (platform:CatalogFeedPlatform, custom:boolean) =>
  'd4u:catalog-feeds:v1:'+process.env.BUSINESS_ENVIRONMENT+':'+feedOrigin()+':'+platform+':'+Number(custom)
const targets = CATALOG_FEED_PLATFORMS.flatMap(platform=>
  (platform==='google' ? [false] : [false,true]).map(custom=>({platform,custom})))

let client:Redis|undefined
export async function closeCatalogFeedsRedis(): Promise<void> {
  const current = client
  client = undefined
  await closeRedisClient(current)
}
function redis() {
  const url = process.env.REDIS_URL?.trim()
  if (!url) return
  if (!client) {
    client = new Redis(url,{maxRetriesPerRequest:1,connectTimeout:1000,commandTimeout:2500,autoResendUnfulfilledCommands:false})
    client.on('error',()=>{ /* Fall back to a bounded process-local cache. */ })
    registerShutdownHook('catalog-feeds-redis', () => closeCatalogFeedsRedis(), { phase: 'resources' })
  }
  return client
}

type Batch = Awaited<ReturnType<typeof generate>> & {ttl:number}
type Entry = { snapshot:Snapshot; cached:boolean; ttl:number }
export class FeedCache {
  private memory = new Map<string,{snapshot:Snapshot;expires:number;ttl:number}>()
  private pending = new Map<string,Promise<Entry>>()
  private building?:Promise<Batch>
  private refreshing?:Promise<Batch>
  constructor(private build=generate, private connection:()=>Redis|undefined=redis) {}

  async get(scope:MedusaContainer, platform:CatalogFeedPlatform, requested=false):Promise<Entry> {
    const custom = customAllowed(platform,requested)
    const key = keyFor(platform,custom)
    const previous = this.pending.get(key)
    if (previous) return previous
    const task = this.read(scope,key,custom)
    this.pending.set(key,task)
    try { return await task }
    finally { if (this.pending.get(key)===task) this.pending.delete(key) }
  }

  private async read(scope:MedusaContainer,key:string,custom:boolean):Promise<Entry> {
    const underway = this.refreshing ?? this.building
    if (!underway) {
      const local = this.memory.get(key)
      // A read-only or unreachable Redis must not turn every miss into a scan.
      if (local && local.expires>Date.now() && local.ttl===memoryTtl)
        return {snapshot:local.snapshot,cached:true,ttl:memoryTtl}
      try {
        const hit = await this.connection()?.getBuffer(key)
        if (hit && !this.refreshing) {
          const snapshot:Snapshot = JSON.parse((await decompress(hit)).toString())
          if (snapshot.xml && snapshot.stats?.etag && !this.refreshing)
            return {snapshot,cached:true,ttl:redisTtl}
        }
      } catch {
        if (!this.refreshing && local && local.expires>Date.now())
          return {snapshot:local.snapshot,cached:true,ttl:memoryTtl}
      }
    }
    const batch = await (underway ?? this.refreshing ?? this.rebuild(scope))
    return {snapshot:custom ? batch.extended : batch.standard,cached:false,ttl:batch.ttl}
  }

  // Each cold scan yields all five keys. Share it across simultaneous crawler,
  // status and audit requests, and release the lock after a rejected scan too.
  private rebuild(scope:MedusaContainer) {
    return this.building ??= this.populate(scope).finally(()=>{ this.building=undefined })
  }

  private async populate(scope:MedusaContainer) {
    const {standard,extended} = await this.build(scope)
    let ttl = memoryTtl
    try {
      const db = this.connection()
      if (db) {
        const base = await compress(JSON.stringify(standard),{level:1})
        const quotes = await compress(JSON.stringify(extended),{level:1})
        const transaction = db.multi()
        for (const {platform,custom} of targets)
          transaction.set(keyFor(platform,custom),custom ? quotes : base,'EX',redisTtl)
        const results = await transaction.exec()
        if (results?.every(([err])=>!err)) ttl = redisTtl
      }
    } catch { /* Memory cache remains usable while Redis is down. */ }
    const expires = Date.now()+memoryTtl*1000
    for (const {platform,custom} of targets)
      this.memory.set(keyFor(platform,custom),{snapshot:custom ? extended : standard,expires,ttl})
    return {standard,extended,ttl}
  }

  refresh(scope:MedusaContainer) {
    return this.refreshing ??= this.reset(scope).finally(()=>{ this.refreshing=undefined })
  }

  private async reset(scope:MedusaContainer) {
    this.pending.clear()
    // A previous writer must finish before invalidation, even on failure.
    await this.building?.catch(()=>{})
    this.memory.clear()
    try { await this.connection()?.del(...targets.map(t=>keyFor(t.platform,t.custom))) }
    catch { /* The new snapshot still replaces the in-memory copy. */ }
    return this.rebuild(scope)
  }
}
export const feeds = new FeedCache()
