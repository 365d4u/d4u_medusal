import { Redis } from 'ioredis'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { sha256 } from '../modules/payment-shared/security'
import type { IamConfig } from '../modules/staff-iam/config'
import { closeRedisClient, registerShutdownHook } from './graceful-shutdown'

const consume = `
  local value = redis.call('GET', KEYS[1])
  if value then redis.call('DEL', KEYS[1]) end
  return value`

const rateLimit = `
  local n = redis.call('INCR', KEYS[1])
  if n == 1 then redis.call('EXPIRE', KEYS[1], 60) end
  return n`

let connection: Redis | undefined
async function closeConnection() {
  const current = connection
  connection = undefined
  await closeRedisClient(current)
}
function redis() {
  if (!process.env.REDIS_URL?.trim()) throw new Error('Preview storage unavailable')
  if (!connection) {
    connection = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1, commandTimeout: 2500, connectTimeout: 1500, autoResendUnfulfilledCommands: false,
    })
    connection.on('error', () => { /* Commands fail closed at the HTTP boundary. */ })
    registerShutdownHook('storefront-preview-redis', closeConnection, { phase: 'resources' })
  }
  return connection
}

// Never put a raw token, code, customer identity or open ID in a Redis key.
export function previewKey(config: IamConfig, kind: 'rate' | 'code' | 'session', value: string) {
  const app = sha256(JSON.stringify([businessEnvironment(), config.issuer, config.clientId, config.appId]))
  return `d4u:storefront-preview:${app}:${kind}:${sha256(value)}`
}

export const previewCache = {
  disconnect() {
    connection?.disconnect()
    connection = undefined
  },
  async rateAllowed(key: string) {
    const n = await redis().eval(rateLimit, 1, key)
    return typeof n === 'number' && n >= 1 && n <= 30
  },
  async save(key: string, record: object, seconds: number) {
    if (await redis().set(key, JSON.stringify(record), 'EX', seconds, 'NX') !== 'OK')
      throw new Error('Could not persist preview')
  },
  async consume(key: string) {
    return await redis().eval(consume, 1, key) as string | null
  },
  read(key: string) {
    return redis().get(key)
  },
}
