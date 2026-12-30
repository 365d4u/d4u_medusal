import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import { MAX_STAGE_MEDIA_PER_VERSION, ORDER_STAGE_MEDIA_BUCKETS, orderStageMediaKey, orderStageMediaMaxBytes, orderStageMediaOrigin,
  orderStageMediaCommitRequest, stageMediaLimit, type OrderStageMediaBucket as Stage } from '../../shared/contracts'
import { pdsMime, type PdsObject } from '../../lib/pds-order-media-storage'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { mirroredMediaSource, stageMediaOwners } from './order-stage-media'

const identifier = z.string().regex(/^[\w-]{1,128}$/)
const candidate = z.strictObject({
  order_no:z.string().trim().regex(/^[a-zA-Z0-9#_-]{1,64}$/).toUpperCase(),
  stage:z.enum(ORDER_STAGE_MEDIA_BUCKETS), media_type:z.enum(['image','video']),
  content_sha256:z.string().regex(/^[0-9a-f]{64}$/), byte_size:z.int().positive(),
  width:z.int().positive().nullish(),height:z.int().positive().nullish(),duration_sec:z.number().nonnegative().nullish(),
  version_hint:z.union([z.int().positive(),z.string().max(64)]).nullish(),
  source_file_id:identifier,source_revision_id:identifier.nullable(),
  source_created_at:z.iso.datetime({offset:true}).nullish(),
  source_sha1:z.string().regex(/^[0-9a-f]{40}$/i).nullish(),source_updated_at:z.iso.datetime({offset:true}).nullish(),
}).refine(v=>v.byte_size<=orderStageMediaMaxBytes[v.media_type] && !!(v.source_revision_id || v.source_sha1))
export const planRequest = z.strictObject({
  batch_id:identifier.optional(),items:z.array(candidate).min(1).max(2500),check_r2:z.boolean().default(true),
})
const token = z.string().min(1).max(1500000)
export const presignRequest = z.union([
  z.strictObject({plan_tokens:z.array(token).min(1).max(250)}),
  z.strictObject({plan_token:token,r2_keys:z.array(z.string().max(160)).min(1).max(2500)}),
])
export const commitRequest = z.strictObject({plan_token:token,batch_id:identifier})

type Candidate = z.infer<typeof candidate>
type Order = {id:string,order_no:string,fulfillment_mode:'standard'|'bespoke'}
type Media = {id:string,order_id:string|null,order_no:string,source_system:string,source_report_id:string,
  media_url:string,media_type:string,version_no:number,stage_version_id:string|null,is_visible:boolean,
  sort_order:number,captured_at:Date|null,created_at:Date,updated_at:string,gallery_kind:Stage}
type Version = {id:string,order_id:string,stage_bucket:Stage,version_no:number,updated_at:string}
export type StageState = {order:Order,stage:Stage,media:Media[],versions:Version[]}
type Planned = PdsObject & {source_report_id:string,source_updated_at:string|null,source_created_at?:string,
  source_revision_hash:string}
export type Plan = {
  version:1,exp:number,actor_id:string,order_id:string,order_no:string,stage:Stage,
  mode:'replace_croper'|'insert_empty'|'append_pds',replace_ids:string[],retained_hash:string,
  target_version_no:number,precondition_snapshot_hash:string,items:Planned[],
}

const hash = (value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const testKey = randomBytes(32)
function signature(data:string) {
  const secret = process.env.JWT_SECRET?.trim()
  const key = secret && secret.length>=32 ? secret :
    process.env.NODE_ENV==='test' && process.env.BUSINESS_ENVIRONMENT==='test' ? testKey : undefined
  if (!key) throw new AccountError(503,'PDS_SIGNING_UNAVAILABLE')
  return createHmac('sha256',key).update(JSON.stringify(['pds_order_media',process.env.BUSINESS_ENVIRONMENT,data])).digest('base64url')
}
export function signPlan(plan:Plan) {
  const data = Buffer.from(JSON.stringify(plan)).toString('base64url')
  return data+'.'+signature(data)
}
export function readPlan(value:string,actor:string):Plan {
  const [data,mac,extra] = value.split('.')
  const invalid = new AccountError(403,'INVALID_PDS_PLAN')
  if (!data || !mac || extra!==undefined || !/^[\w-]{43}$/.test(mac) ||
    !timingSafeEqual(Buffer.from(mac),Buffer.from(signature(data)))) throw invalid
  const plan:Plan = JSON.parse(Buffer.from(data,'base64url').toString())
  if (plan.version!==1 || plan.actor_id!==actor || plan.exp<=Date.now()/1000) throw invalid
  return plan
}

// One normalized-number resolution per batch, identical to /track for non-staging files.
export async function loadStages(db:Connection,numbers:string[]) {
  const {rows:orders} = await db.query<Order>(`WITH batch AS (
      SELECT order_no,NULL::text legacy_staging_id FROM unnest($1::text[]) AS n(order_no)
    ), ${stageMediaOwners}
    SELECT o.id,r.order_no,o.fulfillment_mode FROM resolved r JOIN public.d4u_order o ON o.id=r.owner_id
    WHERE o.deleted_at IS NULL AND NOT o.is_test AND lower(btrim(o.status)) NOT IN ('cancelled','canceled')`,[numbers])
  const ids = orders.map(o=>o.id)
  const {rows:files} = await db.query<Media>(`SELECT id,order_id,upper(btrim(order_no)) order_no,source_system,
    source_report_id,media_url,media_type,version_no,stage_version_id,is_visible,sort_order,captured_at,created_at,
    extract(epoch FROM updated_at)::text updated_at,gallery_kind FROM public.d4u_order_stage_media
    WHERE order_id=ANY($1::text[]) OR upper(btrim(order_no))=ANY($2::text[]) ORDER BY id`,[ids,numbers])
  const {rows:versions} = await db.query<Version>(`SELECT id,order_id,stage_bucket,version_no,
    extract(epoch FROM updated_at)::text updated_at FROM public.d4u_order_stage_version
    WHERE order_id=ANY($1::text[]) ORDER BY version_no,id`,[ids])
  return (number:string,stage:Stage):StageState|undefined=>{
    const order = orders.find(o=>o.order_no===number)
    if (!order) return
    return {order,stage,media:files.filter(m=>m.gallery_kind===stage && (m.order_id===order.id || m.order_no===number)),
      versions:versions.filter(v=>v.order_id===order.id && v.stage_bucket===stage)}
  }
}

export const snapshot = ({media,versions}:StageState)=>hash([media,versions])
export const retainedHash = (media:Media[])=>hash(media)
export const replaceIds = (state:StageState)=>state.media.filter(m=>m.source_system===mirroredMediaSource).map(m=>m.id)
const otherSource = (m:Media)=>m.source_system!=='pds_order_media' && m.source_system!==mirroredMediaSource
export const mediaUrl = (item:PdsObject)=>orderStageMediaOrigin+'/'+item.r2_key
export function protection({media}:StageState) {
  if (media.some(m=>m.source_system==='website_admin')) return 'skipped_protected_admin_stage'
  if (media.some(m=>!m.is_visible)) return 'needs_review_hidden_stage'
  if (media.some(otherSource)) return 'skipped_existing_other_source'
}

// The worker checks the admin cutoff per source and freezes protected versions.
// Keep the signed manifest API's whole-stage guard unchanged.
export function workerProtection(state:StageState) {
  const admin = state.media.some(m=>m.source_system==='website_admin')
  if (state.media.some(m=>m.source_system!=='website_admin' && otherSource(m))) return 'skipped_existing_other_source'
  if (!admin && state.media.some(m=>!m.is_visible && m.source_system===mirroredMediaSource)) return 'needs_review_hidden_stage'
}

function ordinal(label:string) {
  if (/^\d+$/.test(label)) return Number(label)
  const digits = '零一二三四五六七八九'
  if (label.length===1 && digits.includes(label)) return digits.indexOf(label)
  const tens = /^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/.exec(label)
  return tens ? 10*digits.indexOf(tens[1] || '一')+digits.indexOf(tens[2]) : NaN
}

// Ranks describe relative order in this manifest, never absolute database versions.
export function revisionRank(hint:Candidate['version_hint']) {
  const label = String(hint??'').normalize('NFKC').trim()
  if (!label || /^(首稿|初稿)$/.test(label)) return 0
  if (/^(generic_revision|修改稿|改稿|[-_]?改)$/.test(label)) return 1
  if (label==='终稿') return Infinity
  const revision = /^-?改(.+)$/.exec(label)
  const draft = /^第?(.+)稿$/.exec(label)
  const n = ordinal(revision?.[1] ?? draft?.[1] ?? label.replace(/^v/i,''))
  return Number.isSafeInteger(n) && n>0 ? (revision ? n : n-1) : -1
}

function rankedGroups(group:Candidate[]) {
  const groups = new Map<number,Candidate[]>()
  for (const row of group) {
    const rank = revisionRank(row.version_hint)
    if (!groups.has(rank)) groups.set(rank,[])
    groups.get(rank)!.push(row)
  }
  return [...groups].sort(([a],[b])=>a-b).map(([rank,rows])=>{
    const times = rows.map(r=>r.source_created_at??r.source_updated_at).filter(t=>t!=null).map(Date.parse)
    return {rank,rows,first:Math.min(...times),last:Math.max(...times),complete:times.length===rows.length}
  })
}

function conflictingRanks(groups:ReturnType<typeof rankedGroups>) {
  let latest = -Infinity
  for (const [i,group] of groups.entries()) {
    if (group.rank<0) return true
    if (i && groups[i-1].last-group.first>10*60_000) return true
    // A final label needs positive evidence that it follows every other draft.
    if (i && group.rank===Infinity && (groups.some(g=>!g.complete) || group.first<=latest)) return true
    latest = Math.max(latest,group.last)
  }
  return false
}

type Decision = {order_no:string,stage:Stage,duplicate_count:number,other_sources:string[],status:string,
  advances_version?:boolean,plan?:Plan}
export function decide(state:StageState|undefined,group:Candidate[],actor_id:string,workerVersions?:ReadonlyMap<string,number>):Decision {
  const {order_no,stage} = group[0]
  const result = {order_no,stage,duplicate_count:0,other_sources:[] as string[]}
  if (!state) return {...result,status:'skipped_ineligible_order'}
  const protectedStatus = workerVersions ? workerProtection(state) : protection(state)
  if (protectedStatus==='skipped_existing_other_source') {
    result.other_sources = [...new Set(state.media.filter(otherSource)
      .map(m=>/^[a-z][a-z0-9_-]{0,47}$/.test(m.source_system)?m.source_system:'other'))].sort()
  }
  if (protectedStatus) return {...result,status:protectedStatus}
  const {versions,order:{id:order_id}} = state
  if (state.media.some(m=>m.order_id!==order_id || m.order_no!==order_no))
    return {...result,status:'needs_review_ownership'}
  const replace_ids = workerVersions && protection(state) ? [] : replaceIds(state)
  // Only retained files occupy slots. A matching old URL still needs a verified PDS registration.
  const media = state.media.filter(m=>m.source_system==='pds_order_media')
  const existing = new Set<string>()
  const counts = new Map<number,number>()
  for (const m of media) {
    const r2_key = m.media_url.slice(orderStageMediaOrigin.length+1)
    if (!orderStageMediaCommitRequest.safeParse({stage_bucket:stage,version_no:m.version_no,
      media_type:m.media_type,media_url:m.media_url,r2_key,is_visible:true}).success)
      return {...result,status:'needs_review_existing_legacy_media'}
    // Canonical keys end in /<sha256>.<ext>. Deduplicate across all versions and extensions.
    existing.add(r2_key.slice(r2_key.lastIndexOf('/')+1,r2_key.lastIndexOf('.')))
    counts.set(m.version_no,(counts.get(m.version_no)??0)+1)
  }
  if (workerVersions && !replace_ids.length) {
    for (const m of state.media.filter(m=>m.source_system!=='pds_order_media'))
      counts.set(m.version_no,(counts.get(m.version_no)??0)+1)
  }
  const previousVersion = Math.max(0,...counts.keys())
  let latest = previousVersion
  const reports = new Set(media.map(m=>m.source_report_id))
  const sizes = new Map<string,number>()
  const items:Planned[] = []
  const groups = rankedGroups(workerVersions
    ? group.map(row=>({...row,source_created_at:row.source_updated_at ?? row.source_created_at}))
    : group)
  // Check timestamps on the full batch, including an initial draft already online.
  let ambiguous = conflictingRanks(groups) ||
    versions.some(v=>!state.media.some(m=>m.version_no===v.version_no) && v.version_no!==1) ||
    state.media.some(m=>m.stage_version_id && !versions.some(v=>v.id===m.stage_version_id && v.version_no===m.version_no))
  for (const {rank,rows} of groups) {
    // Only a net addition consumes a version. Unmarked backfills stay on the latest version.
    const defaultVersion = rank===0 ? Math.max(1,latest) : latest+1
    for (const row of rows) {
      const {content_sha256,media_type,byte_size} = row
      const r2_key = orderStageMediaKey({stage_bucket:stage,content_sha256,content_type:pdsMime(media_type)})
      const previous = sizes.get(content_sha256)
      if (previous && previous!==byte_size) throw new AccountError(400,'PDS_SIZE_CONFLICT')
      sizes.set(content_sha256,byte_size)
      if (previous || existing.has(content_sha256)) {
        result.duplicate_count++
        continue
      }
      const version_no = workerVersions?.get(content_sha256) ?? defaultVersion
      if (workerVersions && (!workerVersions.has(content_sha256) ||
        state.media.some(m=>m.version_no===version_no && (m.source_system==='website_admin' || !m.is_visible)))) ambiguous = true
      const source_report_id = hash([order_id,stage,version_no,r2_key])
      if (reports.has(source_report_id) || version_no>2147483647) ambiguous = true
      items.push({r2_key,stage,content_sha256,byte_size,media_type,version_no,source_report_id,
        source_updated_at:row.source_updated_at??null,source_created_at:row.source_created_at??undefined,
        source_revision_hash:hash([row.source_file_id,row.source_revision_id,row.source_sha1])})
      counts.set(version_no,(counts.get(version_no)??0)+1)
      latest = version_no
    }
  }
  if (!items.length) return {...result,status:'already_committed'}
  if (ambiguous) return {...result,status:'needs_review_version'}
  const limit = workerVersions ? MAX_STAGE_MEDIA_PER_VERSION : stageMediaLimit(stage)
  const affected = workerVersions ? items.map(item=>item.version_no) : [...counts.keys()]
  if (affected.some(v=>(counts.get(v) ?? 0)>limit)) return {...result,status:'needs_review_capacity'}
  const plan:Plan = {version:1,exp:Math.floor(Date.now()/1000)+1800,actor_id,order_id,order_no,stage,
    target_version_no:items[0].version_no,precondition_snapshot_hash:snapshot(state),
    mode:replace_ids.length?'replace_croper':media.length?'append_pds':'insert_empty',
    replace_ids,retained_hash:retainedHash(media),items}
  return {...result,status:'ready',advances_version:latest>Math.max(1,previousVersion),plan}
}
