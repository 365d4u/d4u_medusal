import { trackingObject, trackingOption } from './tracking'

function isValidIsoDateTime(value: unknown, allowDateOnly = false): value is string {
  if (typeof value !== 'string') return false
  const match = /^(\d{4}-\d{2}-\d{2})(T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/.exec(value)
  if (!match || (!allowDateOnly && !match[2]) || !Number.isFinite(Date.parse(value))) return false
  return new Date(match[1]).toISOString().slice(0, 10) === match[1]
}

// Keep the CLI standalone. Input objects reject extra keys, output objects
// project only named fields, including inside groups and diagnostic counts.
type Reader<T> = (value:unknown)=>T
type Fields = Record<string,Reader<unknown>>
type RequiredKeys<F extends Fields> = {[K in keyof F]:undefined extends ReturnType<F[K]> ? never : K}[keyof F]
type Parsed<F extends Fields> = {[K in RequiredKeys<F>]:ReturnType<F[K]>} &
  {[K in Exclude<keyof F,RequiredKeys<F>>]?:ReturnType<F[K]>}
function object<F extends Fields>(fields:F,strict=false):Reader<Parsed<F>> {
  const keys = Object.keys(fields)
  return raw=>{
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) throw Error('INVALID_OBJECT')
    const values = strict ? trackingObject(raw,keys) : raw as Record<string,unknown>
    const result:Record<string,unknown> = {}
    for (const key of keys) {
      const value = fields[key](values[key])
      if (value!==undefined) result[key]=value
    }
    return result as Parsed<F>
  }
}
function optional<T>(read:Reader<T>) { return (v:unknown)=>v===undefined ? undefined : read(v) }
function nullable<T>(read:Reader<T>) { return (v:unknown)=>v===null ? null : read(v) }
function nullish<T>(read:Reader<T>) { return optional(nullable(read)) }
function choice<T extends string>(...options:T[]) { return (v:unknown)=>trackingOption(v,options) }
function list<T>(read:Reader<T>,min=0,max=1000) {
  return (v:unknown)=>{
    if (!Array.isArray(v) || v.length<min || v.length>max) throw Error('INVALID_LIST')
    return v.map(read)
  }
}
function count(v:unknown) {
  if (typeof v!=='number' || !Number.isSafeInteger(v) || v<0) throw Error('INVALID_COUNT')
  return v
}
const environment = choice('production','test')
const channel = choice('sms','whatsapp','instagram','messenger','live_chat','phone','email','social','unknown')
const behavior = choice('page_view','inquiry_click','module_view','next_page','contact_other')
const target = choice('direct_chat','social_profile','live_stream','video','panel_open','copy','phone','email','unknown')
const forbidden = /(?:^|[-_/])(?:cus|customer|secret|token|password|bearer|sk|pk|rk|ghp|github_pat|api[_-]?key|access[_-]?token)(?:[-_/]|$)|(?:\d[-_]?){9,}|(?:^|\/)[a-z0-9_-]{43}(?:\/|$)|AKIA[A-Z0-9]{16}/i
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
function label(v:unknown) {
  if (typeof v!=='string' || !/^[a-z0-9][a-z0-9_-]{0,95}$/i.test(v) || forbidden.test(v)) throw Error('INVALID_LABEL')
  return v
}
function opaque(v:unknown) { return typeof v==='string' && uuid.test(v) ? v : label(v) }
function version(v:unknown) {
  if (typeof v!=='string' || !/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(v) || forbidden.test(v) ||
      /\d+\.\d+\.\d+\.\d+/.test(v)) throw Error('INVALID_VERSION')
  return v
}
// Keep long platform IDs as strings, never coerce them through JS numbers.
export function inquiryAdId(v:unknown) { return typeof v==='string' && /^\d{16,32}$/.test(v) ? v : label(v) }
const sensitive = /\/(?:checkout|pay|payit|account|auth|reset-password|preview|invoices|payment-cards|share-collection|track|sms-consent)(?:\/|$)/i
export function inquiryPath(value:unknown) {
  if (typeof value!=='string' || value.length>4096) throw Error('INVALID_PATH')
  const path = value.split(/[?#]/,1)[0]
  if (path.length>384 || !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/i.test(path) ||
      sensitive.test(path) || forbidden.test(path)) throw Error('INVALID_PATH')
  return path.replace(/\/$/, '') || '/'
}
export function inquiryInstant(value:unknown) {
  if (typeof value!=='string') throw Error('INVALID_DATE')
  let s=value
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s+='T00:00:00'
  if (/T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?$/.test(s)) s+='+08:00'
  if (!isValidIsoDateTime(s)) throw Error('INVALID_DATE')
  return new Date(s).toISOString()
}

const input = object({
  environment, event_key:opaque, event_name:behavior, occurred_at:inquiryInstant,
  anonymous_id:nullish(opaque), session_id:nullish(opaque), sequence:nullish(count),
  landing_page:nullish(inquiryPath), page_path:inquiryPath, page_version:nullish(version),
  component_id:nullish(label), rule_version:nullish(version),
  action:nullish(choice('click','open_panel','copy','view','navigate')), channel:nullish(channel),
  target_type:nullish(target), visit_kind:nullish(choice('ad','organic')),
  ad_account_id:nullish(inquiryAdId), ad_id:nullish(inquiryAdId),
  adset_id:nullish(inquiryAdId), campaign_id:nullish(inquiryAdId),
  utm_source:nullish(label), utm_medium:nullish(label), utm_campaign:nullish(label),
  utm_content:nullish(inquiryAdId), utm_term:nullish(label),
},true)
export type SiteBehaviorEvent = ReturnType<typeof input>
export type SiteBehaviorIngestRequest = SiteBehaviorEvent | SiteBehaviorEvent[] | {events:SiteBehaviorEvent[]}
export function parseSiteBehaviorIngestRequest(raw:unknown):SiteBehaviorEvent[] {
  try {
    const values = Array.isArray(raw) ? raw : raw && typeof raw==='object' && 'events' in raw
      ? trackingObject(raw,['events']).events : [raw]
    const events = list(input,1,25)(values)
    for (const e of events) {
      if ((e.sequence??0)>2147483647) throw Error()
      if (!['inquiry_click','contact_other'].includes(e.event_name) &&
          (e.target_type || e.channel || (e.action && !['view','navigate'].includes(e.action)))) throw Error()
      for (const key of [e.anonymous_id,e.session_id]) if (key &&
        [e.ad_id,e.ad_account_id,e.component_id,...(e.landing_page??e.page_path).split('/')].includes(key)) throw Error()
    }
    return events
  } catch { throw Error('INVALID_BEHAVIOR') }
}

const grouping = choice('ad','account','landing_page','channel','component')
const query = object({
  environment,from:inquiryInstant,until:inquiryInstant,account:optional(inquiryAdId),
  ads:optional(v=>list(inquiryAdId,1,500)(typeof v==='string' ? v.split(',') : v)),
  landing_page:optional(inquiryPath),channel:optional(channel),component:optional(label),
  group_by:v=>grouping(v===undefined ? 'ad':v),
  check:optional(v=>typeof v==='boolean' ? v : choice('true','false')(v)==='true'),
},true)
export type InquirySummaryQuery = ReturnType<typeof query>
export function parseInquirySummaryQuery(raw:unknown):InquirySummaryQuery {
  try {
    const q = query(raw)
    if (q.from>=q.until || (q.ads && !q.account)) throw Error()
    return q
  } catch { throw Error('UNSUPPORTED_FILTER') }
}

const counts = object({visitors:count,continued_visitors:count,clicks:count,click_visitors:count})
const metrics = {visitors:nullable(count),continued_visitors:nullable(count),clicks:nullable(count),click_visitors:nullable(count)}
const status = choice('complete','partial','unavailable','provisional')
const gap = object({from:inquiryInstant,until:inquiryInstant,
  reason:choice('not_enabled','before_coverage','outage','pending','ad_conflict','missing_identity','missing_arrival')})
const revisit = object({visitors:count,click_visitors:count})
const group = object({
  ...metrics,account:nullish(inquiryAdId),ad:nullish(inquiryAdId),landing_page:optional(inquiryPath),
  channel:optional(channel),component:optional(label),known:optional(counts),
  status:object({visitors:status,continued_visitors:status,clicks:status,click_visitors:status}),
})
export const parseInquirySummaryResponse = object({
  schema:choice('d4u-inquiry-summary/v1'),environment,timezone:choice('Asia/Shanghai'),
  from:inquiryInstant,until:inquiryInstant,as_of:inquiryInstant,rule_version:version,available_since:nullable(inquiryInstant),
  coverage:object({status,available_since:nullable(inquiryInstant),data_source:choice('d4u_site_behavior_event'),gaps:list(gap)}),
  history:object({window_days:count,anonymous_ttl_days:nullable(count),session_idle_minutes:count,late_wait_minutes:count}),
  total:object(metrics),known:optional(counts),
  paths:object({first_screen:count,same_page:count,cross_page:count,unknown:count}),
  revisit_groups:object({prior_inquiry_click:revisit,prior_browse_only:revisit,first_identifiable:revisit,history_unknown:revisit}),
  other_actions:object({panel_open:count,copy:count,social_profile:count,live_stream:count,video:count,phone:count,email:count,unknown_target:count}),
  unidentified_actions:object({count,reason:choice('missing_anonymous_id')}),
  groups:list(group),
  check:optional(object({
    unmatched_source:count,ad_conflicts:count,unknown_targets:count,missing_anonymous_id:count,duplicate_events:count,missing_paths:count,
    status_breakdown:object({no_sample:count,not_enabled:count,outage:count,provisional:count,complete:count,partial:count}),
  })),
})
export type InquirySummaryResponse = ReturnType<typeof parseInquirySummaryResponse>
export type InquiryStatus = ReturnType<typeof status>
export type InquiryGap = ReturnType<typeof gap>
export type InquiryCounts = ReturnType<typeof counts>
export type InquiryGroup = ReturnType<typeof group>
export type InquiryPath = keyof InquirySummaryResponse['paths']
export type InquiryHistory = keyof InquirySummaryResponse['revisit_groups']
export type InquiryOther = keyof InquirySummaryResponse['other_actions']

function reviewText(v:unknown) {
  if (typeof v!=='string' || !v.trim() || v.length>512) throw Error('INVALID_PREVIEW')
  return v
}
const plan = object({
  schema:choice('d4u-tracking-request/v1'),mode:choice('review_only'),
  items:list(object({
    page_path:inquiryPath,event_name:choice('page_view','inquiry_click','module_view','next_page'),
    conditions:reviewText,purpose:reviewText,ad_count:count,
  },true),1,500),
},true)
export type OfflinePreviewRequest = ReturnType<typeof plan>
const review = {
  page_view:{status:'可复用', existing_event:'page_view', component:'page', rule:'首次到站冻结来源，跨页沿用同次访问'},
  inquiry_click:{status:'可复用', existing_event:'contact', component:'TrackedContactLink / ContactChannelMenuPanel / StatementVideo', rule:'仅 click + direct_chat + sms/whatsapp/instagram/messenger/live_chat。主页、直播、视频及未知去向单列'},
  module_view:{status:'需新增', existing_event:null, component:'first_screen / module', rule:'前台连续可见 1 秒且面积 ≥ 50%，后台中断'},
  next_page:{status:'需新增', existing_event:null, component:'page_view sequence', rule:'第二个不同有效页面，排除刷新、自动跳转和重定向'},
} as const
export function previewInquiryTracking(raw:unknown) {
  let result:OfflinePreviewRequest
  try { result=plan(raw) } catch { throw Error('INVALID_PREVIEW') }
  const seen = new Set<string>()
  const items = result.items.map(({page_path,event_name,ad_count})=>{
    const key = page_path+'#'+event_name
    if (seen.has(key)) throw Error('INVALID_PREVIEW')
    seen.add(key)
    return {page_path,event_name,ad_count,...review[event_name],available_since:null,planned_version:'v2.0'}
  })
  return {
    schema:result.schema,mode:result.mode,offline:true,delivery:false,pii:false,
    pages:new Set(items.map(i=>i.page_path)).size,items,
    order:'page_view → module_view / next_page → 首次有效 inquiry_click，按同次访问 sequence 判定',
    deduplication:'同一操作复用 environment + event_key，再次主动点击换键。跨广告按匿名访客取并集，不重复发送 contact。',
    coverage:'采集启用后按站内覆盖起点查询，离线无法确认起点。GA4 历史单列，不合并人数。',
  }
}
export type OfflinePreviewResponse = ReturnType<typeof previewInquiryTracking>
