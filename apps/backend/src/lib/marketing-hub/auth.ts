import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Redis } from 'ioredis'
import { z } from 'zod'
import { marketingHubHeaders, type MarketingHubHeaders, type MarketingHubResponse } from '../../shared/contracts/marketing-hub'
import { PinsError } from '../../modules/high-custom-pins/validation'
import type { Change } from '../../modules/high-custom-pins/service'
import { readDirectory, effective } from '../../modules/staff-iam/access'
import { iamConfig } from '../../modules/staff-iam/config'
import { pool } from '../../modules/staff-iam/store'
import { auditName } from '../../modules/staff-iam/audit-actor'
import { closeRedisClient, registerShutdownHook } from '../graceful-shutdown'

export const hubPath = /^\/admin\/marketing-hub(?:\/.*)?$/i
export type HubActor = Pick<MarketingHubHeaders,'actor_mode'|'ai_task_id'|'request_id'> & {
  actor_id:string; open_id:string; name:string|null; is_super_admin:boolean; select:boolean; manage:boolean
}
const principals = new WeakMap<object,HubActor>()
export const hubActor = (req:object)=>principals.get(req)

let redis:Redis|undefined
async function closeMarketingHubRedis() {
  const current = redis
  redis = undefined
  await closeRedisClient(current)
}
async function reserve(key:string,ttl:number) {
  if (!process.env.REDIS_URL?.trim()) throw Error()
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL,{
      maxRetriesPerRequest:1,commandTimeout:2500,connectTimeout:1500,autoResendUnfulfilledCommands:false,
    })
    redis.on('error',()=>{ /* fail closed in the request */ })
    registerShutdownHook('marketing-hub-redis', closeMarketingHubRedis, { phase: 'resources' })
  }
  const result = await redis.call('SET',key,'1','NX','EX',ttl)
  if (result!==null && result!=='OK') throw Error()
  return result==='OK'
}

const keyring = z.record(z.string().regex(/^[\w.-]{1,64}$/),z.string().refine(v=>!!v.trim()))
function config(env:NodeJS.ProcessEnv) {
  const skew = Number(env.MARKETING_HUB_S2S_MAX_SKEW_SECONDS || 60)
  const keys = keyring.parse(env.MARKETING_HUB_S2S_KEYS_JSON
    ? JSON.parse(env.MARKETING_HUB_S2S_KEYS_JSON)
    : {[env.MARKETING_HUB_S2S_SIGNING_KID || 'v1']:env.MARKETING_HUB_S2S_SIGNING_SECRET})
  const forbidden = new Set(Object.entries(env).filter(([k])=>
    /^(CRM_INTEGRATION_SECRET|STAFF_IAM_.*|IAM_CLIENT_SECRET|COOKIE_SECRET)$/.test(k)).map(([,v])=>v?.trim()))
  if (!Number.isInteger(skew) || skew<15 || skew>120 || !Object.keys(keys).length ||
      Object.values(keys).some(v=>forbidden.has(v.trim()))) throw Error()
  return {skew,keys,issuer:env.MARKETING_HUB_S2S_ISSUER || 'adme-marketing-hub',
    audience:env.MARKETING_HUB_S2S_AUDIENCE || 'medusa-marketing-hub'}
}

async function authenticate(req:MedusaRequest,env:NodeJS.ProcessEnv,claim:typeof reserve) {
  if (env.MARKETING_HUB_S2S_ENABLED!=='true') throw new PinsError(503,'MARKETING_HUB_DISABLED')
  let options:ReturnType<typeof config>
  try { options = config(env) } catch { throw new PinsError(503,'MARKETING_HUB_CONFIG_INVALID') }
  const get = (name:string)=>req.get('x-d4u-mh-'+name)
  const header = marketingHubHeaders.safeParse({
    version:get('version'),kid:get('kid'),issuer:get('issuer'),audience:get('audience'),
    timestamp:get('timestamp'),nonce:get('nonce'),upstream_app_id:get('upstream-app-id'),
    actor_open_id:get('actor-open-id'),actor_mode:get('actor-mode'),ai_task_id:get('ai-task-id'),
    session_id:get('session-id'),request_id:get('request-id'),signature:get('signature'),
  })
  const invalid = new PinsError(401,'INVALID_SIGNATURE')
  if (!header.success) {
    if (header.error.issues.some(i=>i.path[0]==='ai_task_id')) throw new PinsError(400,'INVALID_AI_TASK_ID')
    throw invalid
  }
  const h = header.data
  if (h.issuer!==options.issuer || h.audience!==options.audience || !Object.hasOwn(options.keys,h.kid) ||
      Math.abs(Math.floor(Date.now()/1000)-Number(h.timestamp))>options.skew) throw invalid
  const raw = req.rawBody
  if ((req.get('content-encoding') ?? 'identity').toLowerCase()!=='identity' ||
      (raw?.length && !/^application\/json(?:;|$)/i.test(req.get('content-type') ?? '')) ||
      (!Buffer.isBuffer(raw) && (raw!=null || req.get('transfer-encoding') || Number(req.get('content-length'))>0 ||
        Object.keys(req.body ?? {}).length))) throw invalid
  const digest = createHash('sha256').update(raw ?? '').digest('hex')
  const canonical = [h.version,h.kid,h.issuer,h.audience,h.timestamp,h.nonce,req.method.toUpperCase(),
    req.originalUrl,digest,h.upstream_app_id,h.actor_open_id,h.actor_mode,h.ai_task_id ?? '',h.session_id,h.request_id ?? ''].join('\n')
  const mac = createHmac('sha256',options.keys[h.kid]).update(canonical,'utf8').digest()
  if (!timingSafeEqual(mac,Buffer.from(h.signature,'hex'))) throw invalid
  let fresh:boolean
  try { fresh = await claim('mh:nonce:'+h.issuer+':'+h.kid+':'+h.nonce,options.skew*2+10) }
  catch { throw new PinsError(503,'REPLAY_STORE_UNAVAILABLE') }
  if (!fresh) throw new PinsError(401,'REPLAY_DETECTED')
  return h
}

async function localActor(h:MarketingHubHeaders,env:NodeJS.ProcessEnv):Promise<HubActor> {
  const iam = iamConfig(env)
  if (iam.appId!==h.upstream_app_id) throw new PinsError(401,'UPSTREAM_APP_MISMATCH')
  const db = pool()
  const directory = await readDirectory(db,iam,h.actor_open_id)
  if (!directory.sync.departmentAccessEnabled) throw new PinsError(503,'STAFF_DIRECTORY_STALE')
  const person = directory.people.get(h.actor_open_id)
  if (person?.status!=='active') throw new PinsError(403,'STAFF_INACTIVE')
  // Never use readDirectory's login display name fallback for audit attribution.
  const {rows:[employee]} = await db.query(`SELECT e.name,b.id IS NOT NULL AS bound,u.id AS user_id
    FROM d4u_staff_directory_employee e
    LEFT JOIN d4u_staff_iam_binding b ON b.issuer=$3 AND b.upstream_provider=e.upstream_provider
      AND b.upstream_app_id=e.upstream_app_id AND b.upstream_subject=e.open_id
    LEFT JOIN "user" u ON u.id=b.user_id AND u.deleted_at IS NULL
    WHERE e.upstream_provider='feishu' AND e.upstream_app_id=$1 AND e.open_id=$2
      AND e.listed IS TRUE AND e.departed IS FALSE`,[iam.appId,h.actor_open_id,iam.issuer])
  if (!employee) throw new PinsError(403,'STAFF_INACTIVE')
  // A missing or deleted user must not turn an existing binding into a directory-only identity.
  const linked = employee.bound===true && person.userId && employee.user_id===person.userId
  const directoryOnly = employee.bound===false && person.userId===null
  if (!linked && !directoryOnly) throw new PinsError(403,'STAFF_UNBOUND')
  const access = effective(directory,person)
  return {actor_id:person.userId ?? 'iam:'+person.openId,open_id:person.openId,name:auditName(employee.name)?.trim() || null,
    is_super_admin:access.isSuperAdmin,select:access.permissions.includes('for-you-select'),
    manage:access.permissions.includes('for-you-manage'),
    actor_mode:h.actor_mode,ai_task_id:h.ai_task_id || undefined,request_id:h.request_id}
}

export type HubAction = Change|'list'|'detail'|'validate'|'history'|'version'|'diff'|'logs'|'products'|'daily'

function denial(actor:HubActor,action:HubAction,body?:unknown) {
  const publish = ['publish','reset','rollback'].includes(action) ||
    (action==='prepend' && (body as {publish?:unknown})?.publish===true)
  if (publish && actor.actor_mode!=='human') return 'AI_PUBLISH_FORBIDDEN'
  const manage = ['history','version','logs','rollback','reset','revoke'].includes(action)
  if (manage && !actor.manage) return 'for-you-manage'
  if (!manage && !actor.select) return 'for-you-select'
  if (action==='revoke' && actor.actor_mode!=='human') return 'AI_PUBLISH_FORBIDDEN'
  if ((publish || ['draft','prepend','revoke'].includes(action)) && !actor.name) return 'STAFF_NAME_INVALID'
}

export function authorize(actor:HubActor,action:HubAction,body:unknown) {
  const reason = denial(actor,action,body)
  if (reason==='for-you-select' || reason==='for-you-manage') throw PinsError.permission(reason)
  if (reason) throw new PinsError(403,reason)
}

export function capabilities(actor:HubActor):MarketingHubResponse<'capabilities'> {
  const {open_id,name,actor_mode,is_super_admin} = actor
  return {actor:{open_id,name,actor_mode,is_super_admin},for_you:{
    can_read:!denial(actor,'list'),can_edit_draft:!denial(actor,'draft'),
    can_publish:!denial(actor,'publish'),can_revoke_draft:!denial(actor,'revoke'),
    can_view_history:!denial(actor,'history'),can_rollback:!denial(actor,'rollback'),
    can_reset:!denial(actor,'reset'),can_view_logs:!denial(actor,'logs'),
  }}
}

export const nonceStore = {reserve}
export async function requireMarketingHubAuth(req:MedusaRequest,res:MedusaResponse,next:()=>void) {
  res.setHeader('Cache-Control','private, no-store')
  try {
    const actor = await localActor(await authenticate(req,process.env,nonceStore.reserve),process.env)
    principals.set(req,actor)
  } catch (error) {
    const e = error instanceof PinsError ? error : new PinsError(503,'STAFF_DIRECTORY_UNAVAILABLE')
    return res.status(e.status).json({code:e.code})
  }
  next()
}
