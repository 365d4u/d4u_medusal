import { createHash } from 'node:crypto'
import { Redis } from 'ioredis'
import { businessEnvironment } from '../payment-shared/environment'
import type { AccountDatabase } from './database'
import { refreshEnabled, refreshInterval } from './flow-products-config'
import { refreshFlowProducts } from './flow-products-write'
import { closeRedisClient, registerShutdownHook } from '../../lib/graceful-shutdown'

let redis: Redis | undefined
async function closeFlowRefreshRedis() {
  const current = redis
  redis = undefined
  await closeRedisClient(current)
}
async function reserve(key: string, ttl: number) {
  if (!process.env.REDIS_URL?.trim()) return true
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1, connectTimeout: 1000, commandTimeout: 1500, autoResendUnfulfilledCommands: false,
    })
    redis.on('error', () => { /* Failed SETs fall back to the local cooldown. */ })
    registerShutdownHook('flow-products-refresh-redis', closeFlowRefreshRedis, { phase: 'resources' })
  }
  return (await redis.set(key, '1', 'PX', ttl, 'NX')) === 'OK'
}

// Two workers and a bounded waiting list. Coalesce requests before any Redis
// round trip, including while an earlier fetch is still in flight.
export function refreshQueue(acquire = reserve) {
  const cooldown = new Map<string, number>()
  const pending = new Set<string>()
  const queue: (() => Promise<void>)[] = []
  let running = 0
  function drain() {
    while (running < 2 && queue.length) {
      const job = queue.shift()!
      running++
      void job().finally(() => { running--; drain() })
    }
  }
  return (email: string, run: () => Promise<void>) => {
    if (!refreshEnabled()) return
    const hash = createHash('sha256').update(email).digest('hex')
    const key = `d4u:products:${businessEnvironment()}:${hash}`
    if (pending.size >= 128 || pending.has(key) || (cooldown.get(key) ?? 0) > Date.now()) return
    pending.add(key)
    queue.push(async () => {
      try {
        if (!refreshEnabled()) return
        const ttl = refreshInterval()
        const allowed = await acquire(key, ttl).catch(() => true)
        if (!allowed || !refreshEnabled()) return
        cooldown.delete(key)
        if (cooldown.size >= 4096) cooldown.delete(cooldown.keys().next().value!)
        cooldown.set(key, Date.now() + ttl)
        await run()
      } catch { console.warn('Flow Products refresh unavailable') }
      finally { pending.delete(key) }
    })
    setImmediate(drain)
  }
}

const enqueue = refreshQueue()
export function scheduleFlowRefresh(db: AccountDatabase, id: string, email: string) {
  enqueue(email, () => refreshFlowProducts(db, id, email))
}
