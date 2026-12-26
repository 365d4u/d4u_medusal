import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { Redis } from 'ioredis'
import { z } from 'zod'
import { marketingHubHeaders, type MarketingHubHeaders } from '../../shared/contracts/marketing-hub'
import { PinsError } from '../../modules/high-custom-pins/validation'
import type { Change } from '../../modules/high-custom-pins/service'
import { readDirectory, effective } from '../../modules/staff-iam/access'
import { iamConfig } from '../../modules/staff-iam/config'
import { pool } from '../../modules/staff-iam/store'
import { auditName } from '../../modules/staff-iam/audit-actor'

export const hubPath = /^\/admin\/marketing-hub(?:\/.*)?$/i
export type HubActor = Pick<MarketingHubHeaders,'actor_mode'|'ai_task_id'|'request_id'> & {
  user_id:string; open_id:string; name:string|null; edit:boolean; publish:boolean
}
const principals = new WeakMap<object,HubActor>()
export const hubActor = (req:object)=>principals.get(req)

let redis:Redis|undefined
async function reserve(key:string,ttl:number) {
  if (!process.env.REDIS_URL?.trim()) throw Error()
  if (!redis) {
    redis = new Redis(process.env.REDIS_URL,{
      maxRetriesPerRequest:1,commandTimeout:2500,connectTimeout:1500,autoResendUnfulfilledCommands:false,
    })
    redis.on('error',()=>{ /* fail closed in the request */ })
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
  const {rows:[employee]} = await db.query(
    'SELECT e.name,u.id FROM d4u_staff_directory_employee e LEFT JOIN "user" u ON u.id=$3 AND u.deleted_at IS NULL '+
    "WHERE e.upstream_provider='feishu' AND e.upstream_app_id=$1 AND e.open_id=$2 AND e.listed IS TRUE AND e.departed IS FALSE",
    [iam.appId,h.actor_open_id,person.userId])
  if (!employee) throw new PinsError(403,'STAFF_INACTIVE')
  if (!person.userId || !employee.id) throw new PinsError(403,'STAFF_UNBOUND')
  const access = effective(directory,person)
  return {user_id:person.userId,open_id:person.openId,name:auditName(employee.name)?.trim() || null,
    edit:access.isSuperAdmin || access.permissions.includes('category-edit'),
    publish:access.isSuperAdmin || access.permissions.includes('category-publish'),
    actor_mode:h.actor_mode,ai_task_id:h.ai_task_id || undefined,request_id:h.request_id}
}

export function authorize(actor:HubActor,action:Change|'read',body:unknown) {
  const publish = ['publish','reset','rollback'].includes(action) ||
    (action==='prepend' && (body as {publish?:unknown})?.publish===true)
  if (publish && actor.actor_mode!=='human') throw new PinsError(403,'AI_PUBLISH_FORBIDDEN')
  if (!(action==='read' ? actor.edit || actor.publish : publish ? actor.publish : actor.edit))
    throw new PinsError(403,'PERMISSION_DENIED')
  if (action!=='read' && !actor.name) throw new PinsError(403,'STAFF_NAME_INVALID')
}

export const nonceStore = {reserve}
export async function requireMarketingHubAuth(req:MedusaRequest,res:MedusaResponse,next:()=>void) {
  res.setHeader('Cache-Control','private, no-store')
  try {
    const actor = await localActor(await authenticate(req,process.env,nonceStore.reserve),process.env)
    principals.set(req,actor)
    authorize(actor,'read',req.body)
  } catch (error) {
    const e = error instanceof PinsError ? error : new PinsError(503,'STAFF_DIRECTORY_UNAVAILABLE')
    return res.status(e.status).json({code:e.code})
  }
  next()
}
