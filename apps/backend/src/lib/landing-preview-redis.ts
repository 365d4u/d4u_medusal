import { Redis } from 'ioredis'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { sha256 } from '../modules/payment-shared/security'
import { iamConfig } from '../modules/staff-iam/config'
import { closeRedisClient, registerShutdownHook } from './graceful-shutdown'

let connection: Redis | undefined
async function closeConnection() {
  const current = connection
  connection = undefined
  await closeRedisClient(current)
}
function redis() {
  if (!process.env.REDIS_URL?.trim()) throw new Error('Missing preview storage')
  if (!connection) {
    connection = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest:1, commandTimeout:2500, connectTimeout:1500, autoResendUnfulfilledCommands:false,
    })
    connection.on('error', () => { /* Commands fail closed at the HTTP boundary. */ })
    registerShutdownHook('landing-preview-redis', closeConnection, { phase: 'resources' })
  }
  return connection
}

export type PreviewScope = 'landing'|'category'
export function landingKey(kind: string, id: string, scope: PreviewScope = 'landing') {
  const { issuer, clientId, appId } = iamConfig()
  const namespace = sha256(JSON.stringify([businessEnvironment(),issuer,clientId,appId]))
  return 'd4u:'+scope+'-preview:' + namespace + ':' + kind + ':' + sha256(id)
}

// A revocation tombstone fences concurrent exchanges and renewals. Expire idle device
// references as well as bearer keys so an active device cannot retain old sessions.
const writeSession = `
  if redis.call('EXISTS',KEYS[3]) == 1 then return 0 end
  if not redis.call('SET',KEYS[1],ARGV[1],ARGV[2],'PX',ARGV[3]) then return 0 end
  redis.call('ZREMRANGEBYSCORE',KEYS[2],'-inf',ARGV[4])
  redis.call('ZADD',KEYS[2],ARGV[5],KEYS[1])
  redis.call('EXPIRE',KEYS[2],301)
  return 1`
const revoke = `
  redis.call('SET',KEYS[2],'1','EX',360)
  for _,key in ipairs(redis.call('ZRANGE',KEYS[1],0,-1)) do redis.call('DEL',key) end
  redis.call('DEL',KEYS[1])
  return 1`

function previewCache(scope: PreviewScope) {
  const key = (kind: string,id: string) => landingKey(kind,id,scope)
  return {
    disconnect() { connection?.disconnect(); connection = undefined },
    async issue(code: string, data: object, ttl: number) {
      if (await redis().set(key('code',code),JSON.stringify(data),'PX',ttl,'NX') !== 'OK')
        throw new Error('Could not issue preview code')
    },
    async consume(code: string) {
      return await redis().eval("local v=redis.call('GET',KEYS[1]); redis.call('DEL',KEYS[1]); return v",
        1,key('code',code)) as string | null
    },
    async save(token: string, session: { draft_id: string; expires: number }, renew: boolean) {
      const now = Date.now()
      if (session.expires <= now) return false
      return await redis().eval(writeSession,3,key('session',token),key('devices',session.draft_id),
        key('revoked',session.draft_id),JSON.stringify(session),renew ? 'XX' : 'NX',session.expires-now,now,session.expires) === 1
    },
    read(token: string) { return redis().get(key('session',token)) },
    async revoke(id: string) {
      await redis().eval(revoke,2,key('devices',id),key('revoked',id))
    },
  }
}
export const landingCache = previewCache('landing')
export const categoryCache = previewCache('category')
