import { Redis } from 'ioredis'
import { closeRedisClient, registerShutdownHook } from '../../lib/graceful-shutdown'

// A browser may claim a pending login once. Keep the original deadline on claim,
// replace it only on completion, and atomically consume an exact terminal record.
export type CliTransaction = { proof: string } & (
  | { status: 'pending'; state?: string }
  | { status: 'approved'; handoff: string }
  | { status: 'failed' }
)
const memory = new Map<string, { value: string; expires: number }>()
let connection: Redis | undefined
async function closeCliRedis() {
  const current = connection
  connection = undefined
  await closeRedisClient(current)
}
function redis() {
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) return
  if (!process.env.REDIS_URL) throw new Error('IAM CLI login requires Redis')
  if (!connection) {
    connection = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 1, commandTimeout: 3000 })
    connection.on('error', () => { /* Commands fail closed via the IAM endpoint wrapper. */ })
    registerShutdownHook('staff-iam-cli-redis', closeCliRedis, { phase: 'resources' })
  }
  return connection
}

function local(key: string) {
  const entry = memory.get(key)
  if (entry && entry.expires > Date.now()) return entry
  memory.delete(key)
}

export async function readCliTransaction(key: string): Promise<CliTransaction | undefined> {
  const client = redis()
  const raw = client ? await client.get(key) : local(key)?.value
  return raw ? JSON.parse(raw) : undefined
}

const compareAndSet = `
  if (redis.call('GET', KEYS[1]) or '') ~= ARGV[1] then return 0 end
  if ARGV[2] == '' then return redis.call('DEL', KEYS[1]) end
  if ARGV[3] == '0' then
    redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
  else
    redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
  end
  return 1`

export async function changeCliTransaction(key: string, before: CliTransaction | undefined,
  after: CliTransaction | undefined, ttlSeconds = 0) {
  const previous = JSON.stringify(before), value = JSON.stringify(after)
  const client = redis()
  if (client) return await client.eval(compareAndSet, 1, key, previous ?? '', value ?? '', ttlSeconds) === 1
  const current = local(key)
  if (current?.value !== previous) return false
  if (value) memory.set(key, { value, expires: ttlSeconds ? Date.now() + ttlSeconds * 1000 : current!.expires })
  else memory.delete(key)
  return true
}
