import { randomUUID } from 'node:crypto'
import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import type { MedusaContainer } from '@medusajs/framework/types'
import {
  CATALOG_FEED_ID_STRATEGY, CATALOG_FEED_PLATFORMS, trackingInteger, trackingObject, trackingOption, TrackingInputError,
  type CatalogFeedAuditReport, type CatalogFeedPlatform, type CatalogFeedPlatformStatus, type CatalogFeedSampleResponse,
} from '../../shared/contracts'
import { cliActor } from '../catalog-cli/auth'
import { revalidateCatalogFeeds } from '../catalog-cli/revalidate'
import { markAuditCommitted, staffAuditIdentity } from '../staff-audit'
import { admin } from '../tracking/admin-http'
import { customAllowed, feeds } from './cache'
import { sampleLimit } from './generate'
import { feedOrigin } from './project'

function includeCustom(platform:CatalogFeedPlatform, input:unknown) {
  return customAllowed(platform,trackingOption(input ?? '0',['0','1'])==='1')
}

export async function publicFeed(req:MedusaRequest,res:MedusaResponse) {
  res.setHeader('X-Robots-Tag','noindex')
  const name = req.params.platform.replace(/\.xml$/,'')
  const platform = CATALOG_FEED_PLATFORMS.find(p=>p===name)
  if (!platform) return res.status(404).json({code:'UNKNOWN_FEED'})
  try {
    const q = trackingObject(req.query,['include_custom'])
    const {snapshot:{stats,xml}} = await feeds.get(req.scope,platform,includeCustom(platform,q.include_custom))
    res.setHeader('Content-Type','application/xml; charset=utf-8')
    res.setHeader('Cache-Control','public, max-age=300, stale-while-revalidate=900')
    res.setHeader('ETag',stats.etag)
    if (req.get('if-none-match')?.split(',').some(s=>s.trim()==='*' || s.trim().replace(/^W\//,'')===stats.etag))
      return res.status(304).end()
    return res.send(xml)
  } catch (e) {
    res.setHeader('Cache-Control','no-store')
    if (e instanceof TrackingInputError) return res.status(400).json({code:'INVALID_FEED_INPUT'})
    return res.status(503).json({code:'CATALOG_FEED_UNAVAILABLE'})
  }
}

async function read(scope:MedusaContainer,platform:CatalogFeedPlatform,include_custom=false) {
  const {snapshot,cached,ttl} = await feeds.get(scope,platform,include_custom)
  const feed_path = '/feeds/'+platform+'.xml'+(include_custom ? '?include_custom=1' : '')
  const status:CatalogFeedPlatformStatus = {
    platform,feed_path,feed_url:feedOrigin()+feed_path,...snapshot.stats,content_id_strategy:CATALOG_FEED_ID_STRATEGY,
    include_custom_default:false,cached,cache_ttl_seconds:ttl,
  }
  return {status,snapshot}
}

function platforms(scope:MedusaContainer) {
  return Promise.all(CATALOG_FEED_PLATFORMS.map(async p=>(await read(scope,p)).status))
}

export const status = admin(async (req,res)=>{
  trackingObject(req.query,[])
  return res.json({platforms:await platforms(req.scope)})
})

function options(req:MedusaRequest,preview=false) {
  const q = trackingObject(req.query,['platform','include_custom','limit'])
  const platform = trackingOption(q.platform ?? 'google',CATALOG_FEED_PLATFORMS)
  const limit = trackingInteger(q.limit ?? (preview ? 5 : 50),1,preview ? sampleLimit : 1000)
  return {platform,limit,include_custom:includeCustom(platform,q.include_custom)}
}

export const audit = admin(async (req,res)=>{
  const {platform,include_custom,limit} = options(req)
  const {snapshot,status} = await read(req.scope,platform,include_custom)
  return res.json({...status,include_custom,limit,health:snapshot.health,
    excluded:snapshot.excluded.slice(0,limit)} satisfies CatalogFeedAuditReport)
})

export const sample = admin(async (req,res)=>{
  const {platform,include_custom,limit} = options(req,true)
  const {snapshot} = await read(req.scope,platform,include_custom)
  return res.json({platform,include_custom,item_count:snapshot.stats.item_count,
    items:snapshot.sample.slice(0,limit)} satisfies CatalogFeedSampleResponse)
})

export const refresh = admin(async (req,res,db)=>{
  trackingObject(req.query,[])
  trackingObject(req.body ?? {},[])
  const start = Date.now()
  await feeds.refresh(req.scope)
  const result = {platforms:await platforms(req.scope),revalidation:await revalidateCatalogFeeds()}
  const cli = cliActor(req)
  const route = '/admin/'+(cli ? 'catalog-cli/' : '')+'tracking/feeds/refresh'
  const record = {
    id:randomUUID(),request_id:randomUUID(),occurred_at:new Date().toISOString(),...staffAuditIdentity(req),
    ...(cli && {source_channel:'cli',actor_type:'cli_staff',cli_version:req.get('x-d4u-cli-version'),cli_command:'feeds refresh'}),
    http_method:'POST',route_template:route,action:'POST '+route,resource_type:'catalog_feeds',resource_id:'all',
    status_code:200,outcome:'success',duration_ms:Date.now()-start,
    safe_summary_json:{body_keys:[],query_keys:[],revalidation:result.revalidation.status},
  }
  await db.query('INSERT INTO public.d4u_staff_audit_log SELECT * FROM jsonb_populate_record(NULL::public.d4u_staff_audit_log,$1::jsonb)',
    [JSON.stringify(record)])
  markAuditCommitted(req)
  return res.json(result)
})
