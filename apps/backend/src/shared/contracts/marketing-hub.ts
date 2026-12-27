// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'
import { highCustomPinMediaUrl, highCustomPinScopes, maxHighCustomPins, publicText } from './high-custom-pins'
import { auditChannels, pinActionKinds } from './staff-audit'

export function pinItemsSchema(hosts?:()=>Set<string>) {
  const identity = {
    pin_id:z.string().regex(/^[\w.:-]{1,128}$/).optional(),
    // Allow round trips from get. Order is always derived from the array.
    position:z.number().int().optional(),
  }
  const label = (max:number) => z.string().trim().max(max).refine(v=>!v || !!publicText(v)).nullish()
  const dimension = z.number().int().min(1).max(8192).nullish()
  const url = z.string().refine(value=>!!highCustomPinMediaUrl(value,hosts?.())).nullish()
  const product = z.strictObject({
    ...identity,kind:z.literal('product'),
    product_id:z.string().regex(/^prod_[A-Za-z0-9_-]{1,120}$/).nullish(),
    product_handle:z.string().regex(/^(?!\.{1,2}$)[A-Za-z0-9._-]{1,160}$/).nullish(),
  }).refine(p=>!!(p.product_id || p.product_handle))
  const daily = z.strictObject({
    ...identity,kind:z.literal('daily_story'),from_daily:z.literal(true).optional(),
    daily_record_id:z.union([z.string().regex(/^[\w.:-]{1,128}$/),z.number().int().nonnegative()]).nullish(),
    media_index:z.number().int().nonnegative().nullish(),
    title:label(180),deposit_hint:label(120),
    cover_image_url:url,cover_video_url:url,full_video_url:url,
    cover_image_width:dimension,cover_image_height:dimension,cover_video_width:dimension,cover_video_height:dimension,
    full_video_width:dimension,full_video_height:dimension,duration_sec:z.number().positive().max(36000).nullish(),
  }).refine(row=>row.daily_record_id != null || (!row.from_daily && !!(row.cover_image_url || row.cover_video_url || row.full_video_url)))
  return z.array(z.discriminatedUnion('kind',[product,daily])).max(maxHighCustomPins)
}

const id = z.string().regex(/^[\w.:-]{1,128}$/)
const actorMode = z.enum(['human','ai_assisted'])
export const marketingHubHeaders = z.strictObject({
  version:z.literal('1'), kid:z.string().regex(/^[\w.-]{1,64}$/),
  issuer:z.string().min(1), audience:z.string().min(1), timestamp:z.string().regex(/^\d+$/),
  nonce:z.string().regex(/^[\w-]{16,128}$/), upstream_app_id:z.string().min(1),
  actor_open_id:z.string().min(1).max(256), actor_mode:actorMode,
  ai_task_id:z.union([id,z.literal('')]).optional(), session_id:id, request_id:id.optional(),
  signature:z.string().regex(/^[a-f0-9]{64}$/),
}).refine(h=>!!h.ai_task_id === (h.actor_mode==='ai_assisted'),{path:['ai_task_id']})
export type MarketingHubHeaders = z.infer<typeof marketingHubHeaders>

const n = z.number().int().nonnegative()
const version = n.positive().max(2147483647)
const scope = z.enum(highCustomPinScopes)
const items = pinItemsSchema()
const locks = { expected_revision:n, expected_live_version:version.nullable() }
export const safePinSummary = z.string().trim().min(1).max(200)
  .regex(/^[\p{L}\p{M}\p{N} _.,!?()，。！？（）'’-]+$/u)
  .refine(v=>!/(?:prompt|提示词|secret|signature|password|token|bearer|api[ _-]?key|密码|密钥|签名|凭证|(?:^| )[\w-]{32,}|[a-z0-9]\.[a-z]{2,}\b)/i.test(v))
const write = {...locks,summary:safePinSummary.optional()}
const queryInt = z.string().regex(/^\d+$/).transform(Number).pipe(n)
const page = (max:number,limit:number)=>({
  limit:queryInt.pipe(n.min(1).max(max)).default(limit), offset:queryInt.default(0),
})
const q = z.string().trim().max(180).optional()
const candidates = {...page(60,24),q}
const time = z.iso.datetime({offset:true})
const empty = z.literal('').transform(()=>undefined)
export const marketingHubRequests = {
  scope, version:queryInt.pipe(version),
  validate:z.strictObject({items}),
  draft:z.strictObject({...write,items}),
  prepend:z.strictObject({...write,items:items.min(1),idempotency_key:id,publish:z.boolean().optional(),dry_run:z.boolean().optional()}),
  revoke:z.strictObject(locks),
  revokeQuery:z.strictObject({expected_revision:queryInt,expected_live_version:z.union([queryInt.pipe(version),z.literal('null').transform(()=>null)])}),
  publish:z.strictObject(write), reset:z.strictObject(write),
  rollback:z.strictObject({...write,target_version:version}),
  history:z.strictObject({...page(100,20),include_items:z.enum(['true','false']).optional().transform(v=>v==='true')}),
  products:z.strictObject({...candidates,scope:scope.default('all')}),
  daily:z.strictObject(candidates),
  logs:z.strictObject({...page(100,20),q,scope:scope.or(empty).optional(),actor_open_id:z.string().max(256).optional(),
    action:z.enum(pinActionKinds).or(empty).optional(),from:time.or(empty).optional(),to:time.or(empty).optional()})
    .refine(v=>!v.from || !v.to || Date.parse(v.from)<=Date.parse(v.to)),
}

const url = z.string().refine(v=>!!highCustomPinMediaUrl(v)).nullable()
const label = z.string().nullable()
const normalized = items.refine(rows=>rows.every((r,i)=>r.pin_id && r.position===i+1 &&
  (r.kind==='daily_story' || (r.product_id && r.product_handle))))
const display = z.array(z.strictObject({pin_id:id,kind:z.enum(['product','daily_story']),position:version,
  title:label,thumbnail:url,cover_video_url:url}))
const state = {scope,live_version:version.nullable(),revision:n,updated_at:time.nullable()}
const product = z.strictObject({product_id:id,product_handle:z.string().regex(/^[\w.-]{1,160}$/),title:z.string(),
  sku_preview:label,category_handles:z.array(z.string()),thumbnail:url,cover_video_url:url,video_url:url,
  deposit_hint:label,updated_at:time})
const daily = z.strictObject({daily_record_id:id,product_code:label,published_at:time.nullable(),suggested_title:label,
  media:z.array(z.strictObject({media_index:n,media_type:z.enum(['image','video']),
    media_url:url.unwrap(),poster_url:url,width:version.nullable(),height:version.nullable()}))})
const asset = z.strictObject({pin_id:id,kind:z.enum(['product','daily_story']),product_id:id.optional(),
  product_handle:z.string().regex(/^[\w.-]{1,160}$/).optional(),daily_record_id:z.union([id,n]).optional(),
  media_index:n.optional(),title:safePinSummary.max(180).optional(),from_position:version.optional(),to_position:version.optional()})
const assets = z.array(asset).max(maxHighCustomPins)
export const pinChangesSchema = z.strictObject({added:assets,removed:assets,moved:assets,updated:assets,truncated:z.boolean().optional()})
const log = z.strictObject({id:z.string(),occurred_at:time,actor_open_id:label,actor_name:label,
  source_channel:z.enum(auditChannels),actor_mode:actorMode.nullable(),ai_task_id:id.nullable(),scope:scope.nullable(),
  action_kind:z.enum(pinActionKinds).nullable(),version:version.nullable(),revision:n.nullable(),
  previous_version:version.nullable(),previous_revision:n.nullable(),count:n.nullable(),summary:label,changes:pinChangesSchema.nullable()})
const release = z.strictObject({version,count:n,summary:z.string(),published_by:z.string(),published_by_name:label,
  published_at:time,items:normalized.optional()})
const pagination = {total:n,limit:version,offset:n}
export const marketingHubResponses = {
  capabilities:z.strictObject({
    actor:z.strictObject({open_id:z.string(),name:label,actor_mode:actorMode,is_super_admin:z.boolean()}),
    for_you:z.strictObject({
      can_read:z.boolean(),can_edit_draft:z.boolean(),can_publish:z.boolean(),can_revoke_draft:z.boolean(),
      can_view_history:z.boolean(),can_rollback:z.boolean(),can_reset:z.boolean(),can_view_logs:z.boolean(),
    }),
  }),
  list:z.strictObject({scopes:z.array(z.strictObject({...state,count:n,draft_count:n.nullable()})).length(10)}),
  detail:z.strictObject({...state,items:normalized,updated_by:label,display_items:display,
    draft:z.strictObject({items:normalized,updated_at:time,updated_by:z.string(),display_items:display}).nullable()}),
  validate:z.strictObject({valid:z.literal(true),items:normalized,count:n}),
  mutation:z.strictObject({scope,version:version.nullable(),revision:n,count:n,summary:z.string(),
    publish:z.boolean(),dry_run:z.boolean(),replayed:z.boolean(),revalidation:z.enum(['succeeded','disabled','degraded']).optional()}),
  conflict:z.strictObject({code:z.enum(['PINS_CONFLICT','IDEMPOTENCY_CONFLICT']),current_revision:n,current_live_version:version.nullable()}),
  diff:pinChangesSchema.extend({scope,live_version:version.nullable(),draft_revision:n,draft_updated_by:label,draft_updated_at:time.nullable()}),
  history:z.strictObject({scope,...pagination,versions:z.array(release)}),
  version:release.extend({scope,items:normalized}),
  products:z.strictObject({...pagination,scope,items:z.array(product)}),
  daily:z.strictObject({...pagination,items:z.array(daily)}),
  logs:z.strictObject({...pagination,items:z.array(log)}),
}
export type MarketingHubRequest<K extends keyof typeof marketingHubRequests> = z.infer<typeof marketingHubRequests[K]>
export type MarketingHubResponse<K extends keyof typeof marketingHubResponses> = z.infer<typeof marketingHubResponses[K]>
