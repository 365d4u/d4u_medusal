import { REVIEW_SOURCE_PLATFORMS, reviewSourcePlatform } from '../shared/contracts/content-cli'
import {
  STORE_PAYMENT_METHODS,
  isStorePaymentMethodId,
  storePaymentMethodById,
  type StorePaymentMethodAvailabilityMap,
} from '../shared/contracts/payment-methods'
import { oceanPolicy } from './payment-policy'
import {randomUUID} from 'node:crypto'
import type { PoolClient } from 'pg'
import { availablePlans, installmentProvider, planCredentials, plans } from '../modules/oceanpayment/installments'
import { hasOceanCredentials } from '../modules/oceanpayment/protocol'
import {MedusaError} from '@medusajs/framework/utils'
import {database} from '../modules/payment-shared/security'
import { contentRecord, managementAudit, managementDb, upsertContent } from './content-record-store'
import {publicMediaLocation} from './media-storage'
import {optimizedReviewUrl} from '../shared/contracts/content-cli'
import {paymentConnections,connectionAvailability,type Connections} from './payment-connections'
export { contentRecord, managementAudit, managementDb, upsertContent } from './content-record-store'
export const bad=(message:string)=>new MedusaError(MedusaError.Types.INVALID_DATA,message)
export async function withContentLocks<T>(keys:readonly string[],work:(client:PoolClient)=>Promise<T>){
 const client=await managementDb().connect()
 try{
  await client.query('BEGIN')
  for(const key of keys)await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[key])
  const result=await work(client)
  await client.query('COMMIT')
  return result
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}
export async function editContent(key:string,actor:string,edit:(value:any,client:any)=>any){
 return withContentLocks([key],async client=>{
  const before=await contentRecord(key,client),after=await edit(before,client)
  await client.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at) VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE SET payload=EXCLUDED.payload,updated_at=now()`,['content_'+randomUUID(),key,JSON.stringify(after)])
  await managementAudit(client,actor,key,before,after)
  return after
 })
}
export const PAYMENT_METHODS = STORE_PAYMENT_METHODS.map(({ id, defaultLabel }) => ({
  id,
  label: defaultLabel,
}))
function normalizeStoredPaymentMethods(rawMethods: unknown) {
  const normalized: Array<{ id: string; label: string; enabled: boolean }> = []
  const seen = new Set<string>()
  if (Array.isArray(rawMethods)) {
    for (const item of rawMethods) {
      if (!item || typeof item !== 'object') continue
      const rec = item as { id?: unknown; label?: unknown; enabled?: unknown }
      if (!isStorePaymentMethodId(rec.id) || seen.has(rec.id)) continue
      seen.add(rec.id)
      const def = storePaymentMethodById(rec.id)!
      const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : def.defaultLabel
      normalized.push({ id: rec.id, label, enabled: rec.enabled !== false })
    }
  }
  // Legacy settings:payments rows contain only the original 3 methods.
  // Automatically append missing Klarna/Afterpay with enabled: true so live checkout
  // remains gated by env flags + terminal credentials with zero migration or disruption.
  for (const def of STORE_PAYMENT_METHODS) {
    if (!seen.has(def.id)) {
      normalized.push({ id: def.id, label: def.defaultLabel, enabled: true })
    }
  }
  return normalized
}
export function paymentMethodAvailability(
  connections: Connections,
  env: NodeJS.ProcessEnv = process.env
): StorePaymentMethodAvailabilityMap {
  const paypalReady =
    connections.paypal.enabled &&
    [connections.paypal.client_id, connections.paypal.client_secret, connections.paypal.webhook_id].every(
      (value) => !!value?.trim()
    )
  const oceanCredsReady = hasOceanCredentials(
    connections.ocean.account,
    connections.ocean.terminal,
    connections.ocean.secure_code
  )
  const oceanPublicKeyReady = !!connections.ocean.public_key?.trim()
  const appleCredsReady = hasOceanCredentials(
    connections.ocean.account,
    connections.applepay.terminal,
    connections.applepay.secure_code
  )

  const planAvailability = (method: 'Klarna' | 'Afterpay') => {
    const plan = plans.find((p) => p.method === method)!
    if (!connections.ocean.enabled) {
      return {
        gateway_ready: false,
        status: 'ocean_disabled' as const,
        reason_zh: '需先开启 Oceanpayment 网关',
        reason_en: 'Enable Oceanpayment gateway first',
      }
    }
    const environment = connections.ocean.environment
    if (environment !== 'production' && environment !== 'sandbox') {
      return {
        gateway_ready: false,
        status: 'credentials_incomplete' as const,
        reason_zh: '网关凭据未就绪',
        reason_en: 'Gateway environment invalid',
      }
    }
    if (env['OCEAN_' + plan.method.toUpperCase() + '_ENABLED'] !== 'true') {
      return {
        gateway_ready: false,
        status: 'env_disabled' as const,
        reason_zh: '需开启环境变量与分期终端',
        reason_en: 'Enable env flag & installment terminal',
      }
    }
    try {
      planCredentials(plan, env, environment)
      return {
        gateway_ready: true,
        status: 'ready' as const,
        reason_zh: '通道已就绪',
        reason_en: 'Gateway ready',
      }
    } catch {
      return {
        gateway_ready: false,
        status: 'terminal_missing' as const,
        reason_zh: '需开启环境变量与分期终端',
        reason_en: 'Missing installment terminal credentials',
      }
    }
  }

  return {
    pp_paypal_paypal: paypalReady
      ? { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' }
      : !connections.paypal.enabled
        ? { gateway_ready: false, status: 'gateway_disabled', reason_zh: '网关凭据未就绪', reason_en: 'Gateway disabled in credentials' }
        : { gateway_ready: false, status: 'credentials_incomplete', reason_zh: '网关凭据未就绪', reason_en: 'Gateway credentials incomplete' },
    pp_oceanpayment_oceanpayment: !connections.ocean.enabled
      ? { gateway_ready: false, status: 'gateway_disabled', reason_zh: '网关凭据未就绪', reason_en: 'Gateway disabled in credentials' }
      : !oceanCredsReady
        ? { gateway_ready: false, status: 'credentials_incomplete', reason_zh: '网关凭据未就绪', reason_en: 'Gateway credentials incomplete' }
        : !oceanPublicKeyReady
          ? { gateway_ready: false, status: 'public_key_missing', reason_zh: '网关凭据未就绪（缺少公钥）', reason_en: 'Missing Ocean public key' }
          : { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' },
    'pp_oceanpayment-applepay_oceanpayment': !connections.applepay.enabled
      ? { gateway_ready: false, status: 'gateway_disabled', reason_zh: '网关凭据未就绪', reason_en: 'Gateway disabled in credentials' }
      : !appleCredsReady
        ? { gateway_ready: false, status: 'credentials_incomplete', reason_zh: '网关凭据未就绪', reason_en: 'Gateway credentials incomplete' }
        : { gateway_ready: true, status: 'ready', reason_zh: '通道已就绪', reason_en: 'Gateway ready' },
    'pp_oceanpayment-klarna_oceanpayment': planAvailability('Klarna'),
    'pp_oceanpayment-afterpay_oceanpayment': planAvailability('Afterpay'),
  }
}
export async function paymentSettings(url?:string){
 const saved=await contentRecord('settings:payments',url?database(url):undefined)
 if(saved)return {...saved,methods:normalizeStoredPaymentMethods(saved.methods),ocean:{...oceanPolicy(),...saved.ocean,enabled:false}}
 return {revision:0,methods:PAYMENT_METHODS.map(p=>({...p,enabled:true})),ocean:oceanPolicy()}
}
export async function checkoutPaymentSettings(url?:string, connectionSnapshot=paymentConnections(url)){
 const [settings,connections]=await Promise.all([paymentSettings(url),connectionSnapshot])
 const available=connectionAvailability(connections) as Record<string, boolean>
 const planReadySet=new Set(availablePlans(connections.ocean).map(p=>p.id))
 const methods=settings.methods.map((method:any)=>({
  ...method,
  enabled:method.enabled===true && (installmentProvider(method.id)
   ? planReadySet.has(method.id)
   : available[method.id]===true),
 }))
 return {...settings,methods,ocean_sandbox:connections.ocean.environment!=='production',
   applepay_enabled:connections.applepay.enabled,applepay_hosted:process.env.OCEAN_APPLEPAY_MODE==='hosted'}
}
export function validatePaymentSettings(input:any){
 if(!input||typeof input!=='object')throw bad('Invalid payment settings.')
 if(!Array.isArray(input.methods)||input.methods.length!==PAYMENT_METHODS.length||new Set(input.methods.map((m:any)=>m?.id)).size!==PAYMENT_METHODS.length)throw bad('Include each payment method once.')
 const methods=input.methods.map((m:any)=>{
  const label=String(m?.label||'').trim()
  if(!m||!isStorePaymentMethodId(m.id)||typeof m.enabled!=='boolean'||!label||label.length>80)throw bad('Invalid payment method.')
  return {id:m.id,label,enabled:m.enabled}
 })
 if(!methods.some((m:any)=>m.enabled))throw bad('Keep at least one payment method enabled.')
 let threshold=oceanPolicy().threshold
 if(input.ocean!==undefined){
  threshold=Number(input.ocean?.threshold)
  if(!Number.isFinite(threshold)||threshold<=0||threshold>1000000||typeof input.ocean?.enabled!=='boolean')throw bad('Enter a valid Oceanpayment limit.')
 }
 return {methods,ocean:{enabled:false,threshold,currency:'usd'}}
}
export async function assertMethodEnabled(provider:string,url?:string){
 const settings=installmentProvider(provider)?await checkoutPaymentSettings(url):await paymentSettings(url)
 if(!settings.methods.some((m:any)=>m.id===provider&&m.enabled))throw bad('This payment method is no longer available. Please choose another method.')
 return settings
}
export const WEBSITE_CONTENT=['homepage_settings','waterfall_ads','category_tree_all','all_tags','live_sale_products']
export function validateWebsiteContent(value:any){
 if(!value||typeof value!=='object'||JSON.stringify(value).length>300000)throw bad('Invalid website content.')
 function walk(v:any){if(typeof v==='string'&&(/<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:|data\s*:\s*text\/html/i.test(v)))throw bad('Active scripts are not allowed in website settings.');if(v&&typeof v==='object')for(const x of Object.values(v))walk(x)}walk(value);return value
}

const legacyMediaOrigin = 'https://img.365d4u.com'

export function validAdminMediaUrl(value: unknown, env: NodeJS.ProcessEnv = process.env): value is string {
 if (typeof value !== 'string' || /[\\\x00-\x1f\x7f]/.test(value) || value.trim() !== value) return false
 try {
  const url = new URL(value)
  if (value.startsWith(legacyMediaOrigin + '/') && url.origin === legacyMediaOrigin) {
   return url.pathname.length > 1 && !url.pathname.startsWith('//')
  }
  // Files already uploaded to this environment's R2 remain editable during a COS rollback.
  const {fileUrl, prefix} = publicMediaLocation({...env, MEDUSA_MEDIA_PROVIDER: 'r2'})
  if (env.BUSINESS_ENVIRONMENT === 'production' && optimizedReviewUrl(value)) return true
  const base = fileUrl + '/' + prefix
  if (url.origin !== fileUrl || !value.startsWith(base) || /[?#]/.test(value)) return false
  return value.slice(base.length).split('/').every(segment => {
   const name = decodeURIComponent(segment)
   return name !== '' && name !== '.' && name !== '..' && !/[/\\\x00-\x1f\x7f]|%[a-f\d]{2}/i.test(name)
  })
 } catch {
  return false
 }
}
function publicReview({reviewer_email,email,customer_id,ip_address,source_id,source_platform,...review}: any) {
  // Both Customer Says and the homepage sample use this public projection.
  return REVIEW_SOURCE_PLATFORMS.includes(source_platform) ? { ...review, source_platform } : review
}

export interface ReviewProductSummary {
  product_title: string | null
  product_thumbnail: string | null
  product_handle: string | null
}

function normalizeOptionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

export async function resolveReviewProductContext(
  productIds: readonly unknown[],
  client: { query: (sql: string, params?: any[]) => Promise<{ rows: any[] }> } = managementDb()
): Promise<Map<string, ReviewProductSummary>> {
  const uniqueIds = [
    ...new Set(
      productIds
        .map(id => (id == null ? '' : String(id).trim()))
        .filter(Boolean)
    ),
  ]
  const map = new Map<string, ReviewProductSummary>()
  if (uniqueIds.length === 0) return map

  const { rows } = await client.query(
    `SELECT id, title, handle, thumbnail, metadata
     FROM product
     WHERE deleted_at IS NULL
       AND (
         id = ANY($1::text[])
         OR metadata->>'legacy_id' = ANY($1::text[])
         OR metadata->'legacy'->>'id' = ANY($1::text[])
       )`,
    [uniqueIds]
  )

  for (const row of rows) {
    const legacy = row.metadata && typeof row.metadata === 'object' ? row.metadata.legacy : null
    const summary: ReviewProductSummary = {
      product_title: normalizeOptionalText(row.title),
      product_thumbnail:
        normalizeOptionalText(row.thumbnail) ??
        normalizeOptionalText(legacy?.image) ??
        normalizeOptionalText(legacy?.thumbnail) ??
        null,
      product_handle: normalizeOptionalText(row.handle),
    }
    for (const alias of [row.id, row.metadata?.legacy_id, legacy?.id]) {
      const key = alias == null ? '' : String(alias).trim()
      if (key) map.set(key, summary)
    }
  }

  return map
}

export async function publicReviews(kind:'reviews'|'product-reviews'='reviews') {
  const data = await contentRecord(kind)
  return (data?.reviews || []).filter((r:any)=>r.status==='approved').map(publicReview)
}

export async function publicProductReviews(ids: string[]) {
  // Retain direct matches even for imports without a native product.
  const {rows} = await managementDb().query(`WITH matches AS (
    SELECT id,metadata->'legacy'->>'id' AS legacy_id FROM product
    WHERE deleted_at IS NULL AND (id=ANY($1::text[]) OR metadata->'legacy'->>'id'=ANY($1::text[]))
  ), aliases(id) AS (
    SELECT unnest($1::text[]) UNION SELECT id FROM matches UNION SELECT coalesce(legacy_id,'') FROM matches
  )
  SELECT review FROM d4u_content_record
    CROSS JOIN LATERAL jsonb_array_elements(nullif(payload->'reviews','null')) WITH ORDINALITY AS r(review,position)
  WHERE key='product-reviews' AND deleted_at IS NULL
    AND review->>'product_id' IN (SELECT id FROM aliases)
    AND review->>'status'='approved'
  ORDER BY position`,[ids])
  // Keep the original order for tied dates/ratings and every reply for root paging.
  return rows.map(({review})=>publicReview(review))
}
export async function reviewOptions(product=false) {
 const saved = await contentRecord('settings:'+(product?'product-reviews':'reviews'))
 return {
   revision: saved?.revision ?? 0,
   require_approval: saved?.require_approval !== false,
   blocked_words: Array.isArray(saved?.blocked_words) ? saved.blocked_words : ['fake','scam','scammer','fraud','spam'],
 }
}
export function validateReviewOptions(input:any){
 if(typeof input?.require_approval!=='boolean'||!Array.isArray(input.blocked_words)||input.blocked_words.length>200||input.blocked_words.some((w:any)=>typeof w!=='string'||w.length>100))throw bad('Invalid review moderation settings.')
 return {require_approval:input.require_approval,blocked_words:[...new Set(input.blocked_words.map((w:string)=>w.trim().toLowerCase()).filter(Boolean))]}
}
export function validateCommentThreads(reviews:any[]){
 const records=new Map(reviews.map(r=>[String(r.id),r]))
 for(const review of reviews){
  const visited=new Set([String(review.id)]);let current=review
  while(current.parent_id){
   const parent=records.get(String(current.parent_id))
   if(!parent||String(parent.product_id)!==String(review.product_id))throw bad('Replies must belong to an existing comment on the same product.')
   if(visited.has(String(parent.id)))throw bad('A comment cannot reply to itself or one of its replies.')
   visited.add(String(parent.id));current=parent
  }
 }
}
export function reviewImport(body:any,product:boolean){
 const kind=product?'product-comments':'store-reviews'
 if(body.kind&&body.kind!==kind)throw bad('This file belongs to the other review type. Use its separate management page.')
 if(!Array.isArray(body.reviews)||body.reviews.length>5000)throw bad('Import up to 5,000 entries at a time.')
 if(body.reviews.some((r:any)=>r.review_kind&&r.review_kind!==kind))throw bad('Store reviews and product comments cannot be mixed.')
 return body.reviews
}
export function validateReview(input:any,product=false,priorMedia: readonly {type?:unknown;url?:unknown}[] = []){
 const reviewer_name=String(input.reviewer_name||'').trim(),content=String(input.content||'').trim(),rating=product&&(input.rating==null||input.parent_id)?null:Number(input.rating),status=input.status||'approved'
 if(!reviewer_name||reviewer_name.length>100||content.length<1||content.length>5000||rating!==null&&(!Number.isInteger(rating)||rating<1||rating>5)||!['approved','pending','spam','trash'].includes(status))throw bad('Invalid review name, text, rating or status.')
 const media=input.media||[]
 if(!Array.isArray(media)||media.length>(product?20:10)||media.some((m:any)=>!m||!['image','video'].includes(m.type)||typeof m.url!=='string'||
   !(validAdminMediaUrl(m.url)||(/^https?:\/\//.test(m.url)&&priorMedia.some(prior=>prior?.type===m.type&&prior.url===m.url)))))throw bad('Upload review media to the store media library.')
 let platform
 if (!product) {
  try { platform = reviewSourcePlatform(input.source_platform) }
  catch { throw bad('Invalid review source_platform.') }
 }
 return {...(platform && {source_platform:platform}),reviewer_name,content,rating,status,review_kind:product?'product-comments':'store-reviews',parent_id:product?String(input.parent_id||''):'',title:String(input.title||'').slice(0,200),product_id:product?String(input.product_id||''):'',review_date:input.review_date&&Number.isFinite(Date.parse(input.review_date))?new Date(input.review_date).toISOString():new Date().toISOString(),media:media.map((m:any)=>({type:m.type,url:m.url})),helpful_count:product?0:Math.max(0,Math.trunc(Number(input.helpful_count)||0))}
}
