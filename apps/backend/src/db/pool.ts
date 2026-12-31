import { Pool } from 'pg'
import { registerShutdownHook } from '../lib/graceful-shutdown'

export const DEFAULT_RAW_POOL_MAX = 15
export const MAX_RAW_POOL_MAX = 50

export function rawPoolMax(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.PG_RAW_POOL_MAX?.trim()
  if (!raw || !/^\d+$/.test(raw)) return DEFAULT_RAW_POOL_MAX
  const parsed = Number(raw)
  if (!Number.isSafeInteger(parsed)) {
    console.warn(`PG_RAW_POOL_MAX exceeds the safe integer range; using ${DEFAULT_RAW_POOL_MAX}`)
    return DEFAULT_RAW_POOL_MAX
  }
  if (parsed <= 0) return DEFAULT_RAW_POOL_MAX
  if (parsed > MAX_RAW_POOL_MAX) {
    console.warn(`PG_RAW_POOL_MAX exceeds ${MAX_RAW_POOL_MAX}; limiting raw PostgreSQL pool size`)
    return MAX_RAW_POOL_MAX
  }
  return parsed
}

const pools = new Map<string, Pool>()

export function activeSharedPoolCount(): number {
  return pools.size
}

export async function closeSharedPools(): Promise<void> {
  const entries = [...pools.values()]
  pools.clear()
  await Promise.allSettled(entries.map(pool => pool.end().catch(() => {})))
}

export const closePaymentPools = closeSharedPools

export function database(url: string): Pool {
  if (!pools.has(url)) {
    pools.set(url, new Pool({ connectionString: url, max: rawPoolMax() }))
    registerShutdownHook('payment-shared-pg-pools', () => closeSharedPools(), { phase: 'resources' })
  }
  return pools.get(url)!
}

export function sharedPool(url = process.env.DATABASE_URL!): Pool {
  return database(url)
}
