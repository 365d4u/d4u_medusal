import { createHash } from 'node:crypto'
import { accountIp } from './client-ip'
export { accountIp } from './client-ip'
import { Redis } from 'ioredis'
import type { MedusaRequest } from '@medusajs/framework/http'
import { AccountError } from '../modules/customer-account/errors'
import { closeRedisClient, registerShutdownHook } from './graceful-shutdown'

type Bucket = [key: string, max: number, windowMs?: number]
export function accountLimiter(maxKeys = 32_768, clock = Date.now) {
  // One bounded map per configured window length, never per request.
  const windows = new Map<number, {reset: number, attempts: Map<string,number>}>()
  return (keys: Bucket[], replay?: string) => {
    const now = clock()
    const minute = windows.get(60_000)
    if (replay && minute && now < minute.reset && minute.attempts.has(replay)) return
    const added = new Map<number,number>()
    let wait = 0
    for (const [key,max,ms = 60_000] of keys) {
      let window = windows.get(ms)
      if (!window || now >= window.reset) {
        window = {reset:now+ms,attempts:new Map()}
        windows.set(ms,window)
      }
      const {attempts,reset} = window
      if (!attempts.has(key)) added.set(ms,(added.get(ms) ?? 0)+1)
      if ((!replay && attempts.size + (added.get(ms) ?? 0) > maxKeys) || (attempts.get(key) ?? 0) >= max)
        wait = Math.max(wait,reset-now)
    }
    if (wait) throw new AccountError(429,'RATE_LIMITED',Math.ceil(wait/1000))
    for (const [key,,ms = 60_000] of replay ? [...keys,[replay,1] as Bucket] : keys) {
      const {attempts} = windows.get(ms)!
      if (!attempts.has(key) && attempts.size >= maxKeys) attempts.delete(attempts.keys().next().value!)
      attempts.set(key,(attempts.get(key) ?? 0)+1)
    }
  }
}

// Check every dimension before charging any. Fixed windows start on first use.
// A common hash tag keeps a multi-key script in one Redis slot.
const script = `
local wait = 0
for i, key in ipairs(KEYS) do
  local used = tonumber(redis.call('GET',key) or '0')
  if used >= tonumber(ARGV[i]) then
    wait = math.max(wait,redis.call('PTTL',key),1)
  end
end
if wait > 0 then return wait end
for i, key in ipairs(KEYS) do
  if redis.call('INCR',key) == 1 then redis.call('PEXPIRE',key,ARGV[#KEYS+i]) end
end
return 0`

type Counter = (script: string, n: number, ...args: string[]) => Promise<unknown>
function redisCounter(url: string): Counter {
  let connection: Promise<Redis> | undefined
  let retryAt = 0
  async function close() {
    const current = connection
    connection = undefined
    if (!current) return
    const client = await current.catch(() => undefined)
    await closeRedisClient(client)
  }
  async function connect() {
    const client = new Redis(url,{ lazyConnect:true,enableOfflineQueue:false,maxRetriesPerRequest:0,
      retryStrategy:() => null,connectTimeout:500,commandTimeout:500 })
    client.on('error',() => { /* No connection details in logs. */ })
    registerShutdownHook('account-rate-limit-redis', close, { phase: 'resources' })
    try {
      await client.connect()
      return client
    }
    catch (error) { client.disconnect(); throw error }
  }
  return async (lua,n,...args) => {
    if (Date.now() < retryAt) throw new Error('Account limiter offline')
    const current = connection ??= connect()
    try { return await (await current).eval(lua,n,...args) }
    catch (error) {
      if (current === connection) {
        connection = undefined
        retryAt = Date.now()+5000
        void current.then(client => client.disconnect(),() => {})
        console.warn('Account rate limiter using local counters')
      }
      throw error
    }
  }
}

export function sharedAccountLimiter(counter?: Counter, local = accountLimiter()) {
  return async (keys: Bucket[], replay?: string) => {
    if (!keys.length) return
    if (!counter) return local(keys, replay)
    // One atomic check-and-charge, including across BFF replicas. Replays share the minute window.
    const names = keys.map(([key]) => 'd4u:{account}:' + createHash('sha256').update(key).digest('hex'))
    const lua = replay
      ? "if redis.call('EXISTS',KEYS[#KEYS]) == 1 then return 0 end\n" + script
      : script
    const charges = replay ? [...keys, [replay,1] as Bucket] : keys
    if (replay) {
      names.push('d4u:{account}:' + createHash('sha256').update(replay).digest('hex'))
    }
    let wait: unknown
    try { wait = await counter(lua,names.length,...names,...charges.map(([,max]) => String(max)),...charges.map(([,,ms]) => String(ms ?? 60_000))) }
    catch { return local(keys, replay) }
    if (typeof wait !== 'number' || !Number.isSafeInteger(wait) || wait < 0) return local(keys, replay)
    if (wait > 0) throw new AccountError(429,'RATE_LIMITED',Math.ceil(wait/1000))
  }
}

const url = process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT ? undefined : process.env.REDIS_URL
const counter = url ? redisCounter(url) : undefined
// Share the Redis connection, but isolate bounded fallback maps by traffic class.
export function requestLimiter() { return sharedAccountLimiter(counter) }
const limit = requestLimiter()

type Operation = 'request' | 'verify' | 'reset' | 'google' | 'google-challenge'
export async function limitAccountIp(req: MedusaRequest, operation: Operation) {
  const ip = accountIp(req)
  await limit([[operation+':'+ip,30]])
  return ip
}
export function limitPassword(req: MedusaRequest,email?: string, includeIp = true) {
  const keys: Bucket[] = includeIp ? [['password:'+accountIp(req),30]] : []
  if (email && email.length <= 254) keys.push(['email:'+email.trim().toLowerCase(),8])
  return limit(keys)
}
