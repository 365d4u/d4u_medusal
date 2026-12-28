// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import * as z from 'zod'
import { SERVER_TRACKING_EVENTS, STORE_TRACKING_EVENTS, trackingText, TrackingInputError } from './tracking'

export const TRACKING_TRIGGER_TYPES = ['click','view','dwell','scroll','product_depth','page_depth','video_play'] as const
export const TRACKING_RESTRICTED_PATHS = [
  '/checkout','/pay','/payit','/account','/auth','/reset-password','/preview','/invoices',
  '/payment-cards','/share-collection','/track','/sms-consent',
] as const
export const TRACKING_PARAM_PLACEHOLDERS = ['{{track_id}}','{{page_path}}','{{product_handle}}','{{utm_campaign}}','{{ad_id}}'] as const
export const TRACKING_RULE_TARGETS = ['ga4','meta','pinterest','first_party'] as const

type Surface = 'web' | 'lp'
type Component = {
  id:string; surface:Surface; page_group:string; description:string
  supported_triggers:readonly (typeof TRACKING_TRIGGER_TYPES[number])[]
}
const click = ['click','view'] as const
const video = ['video_play','view'] as const
function component(id:string,page_group:string,description:string,supported_triggers:Component['supported_triggers']=click):Component {
  return {id,surface:id.startsWith('lp_') ? 'lp' : 'web',page_group,description,supported_triggers}
}
export const TRACKING_COMPONENT_REGISTRY = [
  component('hero_cta','home','Homepage hero action'),
  component('case_gallery','custom','Custom work gallery',['view']),
  component('case_item','custom','Gallery case'),
  component('price_section','product','Product pricing',['view']),
  component('get_price_cta','custom','Request a quote'),
  component('custom_process_section','custom','Customization steps',['view']),
  component('product_card','collection','Product listing card'),
  component('product_video','product','Product video',video),
  component('whatsapp_cta','public','WhatsApp link'),
  component('sms_cta','public','SMS link'),
  component('live_chat_cta','public','Live chat button'),
  component('contact_widget_open','public','Open contact widget'),
  component('add_to_cart_cta','product','Add to cart button'),
  component('collection_filter','collection','Collection filter'),
  component('lp_primary_cta','landing','Primary landing action'),
  component('lp_secondary_cta','landing','Secondary landing action'),
  component('lp_faq_section','landing','Landing FAQ',['view']),
  component('lp_video_player','landing','Landing video',video),
]

// Patterns use literal path characters and at most one trailing wildcard.
// Apply the same denylist even to unrestricted rules and nested/localized URLs.
export function isTrackingPublicPath(path:string) {
  if (!/^\/[a-z0-9_./~-]*$/i.test(path) || path.includes('//') || /(?:^|\/)\.{1,2}(?:\/|$)/.test(path)) return false
  return !path.toLowerCase().split('/').some(part=>TRACKING_RESTRICTED_PATHS.some(p=>p==='/'+part))
}
function allowedPattern(pattern:string) {
  const prefix = pattern.endsWith('*')
  const path = prefix ? pattern.slice(0,-1) : pattern
  if (!isTrackingPublicPath(path) || !safeText(path)) return false
  if (!prefix || (path.length>1 && path.endsWith('/'))) return true
  const last = path.slice(path.lastIndexOf('/')).toLowerCase()
  return !TRACKING_RESTRICTED_PATHS.some(p=>p.startsWith(last))
}
const paths = z.array(z.string().max(512).refine(allowedPattern,'Unsafe path or wildcard')).min(1).max(100)
function safeText(value:string) {
  try { trackingText(value,512) } catch { return false }
  return !/[<>\\]|(?:javascript|vbscript|data)\s*:|(?:^|\s)on\w+\s*=|(?:eval|function|alert)\s*\(/i.test(value)
}
const label = z.string().trim().min(1).max(120).refine(safeText)
const adText = z.string().max(256).refine(safeText).regex(/^[\p{L}\p{N} _.:~+/-]+$/u)
  .refine(v=>!/^(?:\+\d|(?:\d[ .-]){3})|(?:password|secret|bearer|token)[: ]/i.test(v))
// Numeric ad identifiers can coincidentally pass a payment-number checksum.
const adIdentifier = z.string().regex(/^[a-zA-Z0-9_.:~-]{1,128}$/)
  .refine(value=>/^[0-9]+$/.test(value) || safeText(value))
const adIds = z.array(adIdentifier).min(1).max(100)
const ads = z.array(adText).min(1).max(100)
export const TRACKING_AD_KEYS = ['utm_source','utm_medium','utm_campaign','campaign_id','adset_id','ad_id','platform'] as const
type AdKey = typeof TRACKING_AD_KEYS[number]
export type TrackingRuleQuery = Partial<Record<AdKey,string>>
const adMatch = z.strictObject({
  utm_sources:ads.optional(),utm_mediums:ads.optional(),utm_campaigns:ads.optional(),
  campaign_ids:adIds.optional(),adset_ids:adIds.optional(),ad_ids:adIds.optional(),platforms:ads.optional(),
}).refine(value=>Object.keys(value).length>0,'Empty ad_match')
const unique = (items:string[])=>new Set(items).size===items.length
const scope = z.strictObject({
  surfaces:z.array(z.enum(['web','lp'])).min(1).refine(unique).default(['web','lp']),
  path_patterns:paths.optional(),exclude_paths:paths.optional(),ad_match:adMatch.optional(),
})
const track_id = z.string().regex(/^[a-z][a-z0-9_-]{2,63}$/).refine(id=>
  TRACKING_COMPONENT_REGISTRY.some(c=>c.id===id) || /^(?:web|lp)_.+/.test(id),'Unknown component prefix')
const once_per_page = z.boolean().optional()
const once_per_session = z.boolean().optional()
const trigger = z.discriminatedUnion('type',[
  z.strictObject({type:z.literal('click'),track_id,once_per_page}),
  z.strictObject({type:z.literal('view'),track_id,threshold:z.number().min(0.1).max(1).optional(),
    min_ms:z.int().min(0).max(60000).optional(),once_per_page}),
  z.strictObject({type:z.literal('dwell'),seconds:z.number().min(5).max(600),once_per_session}),
  z.strictObject({type:z.literal('scroll'),percent:z.number().min(10).max(100),once_per_page}),
  z.strictObject({type:z.literal('product_depth'),min_products:z.int().min(2).max(20),once_per_session}),
  z.strictObject({type:z.literal('page_depth'),min_pages:z.int().min(2).max(20),once_per_session}),
  z.strictObject({type:z.literal('video_play'),track_id,milestone_percent:z.number().min(0).max(100).optional(),once_per_page}),
])
const forbiddenKey = /email|phone|password|token|card|cvv|address|ssn|secret|apikey|firstname|lastname|fullname|ipaddress|customerid|userid|mobile|birth|cookie|constructor|prototype/i
const paramKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/).refine(k=>
  !forbiddenKey.test(k.replace(/[_-]/g,'')) && !['event_name','event_id','rule_id'].includes(k),'Reserved or sensitive key')
const paramString = z.string().max(256).refine(v=>TRACKING_PARAM_PLACEHOLDERS.some(p=>p===v) ||
  (safeText(v) && /^[\p{L}\p{N} _.:~+/-]+$/u.test(v) && !/(?:\d[ .-]?){7,}/.test(v)),'Unsafe value or placeholder')
const params = z.unknown().refine(v=>!v || !Object.prototype.hasOwnProperty.call(v,'__proto__'),'Invalid key')
  .pipe(z.record(paramKey,z.union([paramString,z.number().finite().refine(n=>Math.abs(n)<1e6),z.boolean()])))
  .refine(v=>Object.keys(v).length<=16,'At most 16 parameters')
function nonFinancial(name:string) {
  return safeText(name) && !SERVER_TRACKING_EVENTS.some(e=>e.replaceAll('_','')===name.toLowerCase().replaceAll('_',''))
}
const emit = z.strictObject({
  event_name:z.string().regex(/^[a-z][a-z0-9_]{1,47}$/).refine(nonFinancial,'Reserved server event'),
  params:params.optional(),targets:z.array(z.enum(TRACKING_RULE_TARGETS)).min(1).refine(unique).default(['ga4','meta']),
  meta_event_name:z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,47}$/).refine(nonFinancial,'Reserved server event').optional(),
  meta_custom_event:z.boolean().optional(),value:z.number().nonnegative().optional(),currency:z.literal('USD').optional(),
  dedupe_window_sec:z.number().min(0).max(86400).optional(),
}).refine(e=>!e.targets.includes('first_party') || !STORE_TRACKING_EVENTS.some(name=>name===e.event_name),
  'Use the standard Store event endpoint for built-in events')

export const trackingRuleSchema = z.strictObject({
  id:z.string().regex(/^[a-z0-9][a-z0-9_-]{1,63}$/).refine(safeText),name:label,enabled:z.boolean(),
  description:z.string().max(512).refine(v=>!v || safeText(v)).optional(),
  scope:scope.prefault({}),trigger,emit,
})
export const trackingRulesSchema = z.array(trackingRuleSchema).max(200)
export const publishedTrackingRuleSchema = z.strictObject({
  id:trackingRuleSchema.shape.id,
  enabled:z.literal(true),
  scope:scope.prefault({}),
  trigger,
  emit,
})
export type TrackingRule = z.output<typeof trackingRuleSchema>
export type TrackingRuleInput = z.input<typeof trackingRuleSchema>
export type PublishedTrackingRule = z.output<typeof publishedTrackingRuleSchema>
export function parsePublishedTrackingRules(input:unknown): PublishedTrackingRule[] {
  if (!Array.isArray(input)) return []
  const out:PublishedTrackingRule[] = []
  const seen = new Set<string>()
  for (const item of input) {
    if (out.length>=200) break
    const parsed = publishedTrackingRuleSchema.safeParse(item)
    if (!parsed.success || seen.has(parsed.data.id)) continue
    seen.add(parsed.data.id)
    out.push(parsed.data)
  }
  return out
}
export interface TrackingRulesSnapshot {
  version:number; published_at:string; published_by:string; note?:string; rules:TrackingRule[]
}
export interface TrackingRulesDocument {
  schema_version:1
  draft:{version:number;updated_at:string;updated_by:string;rules:TrackingRule[]}
  published:TrackingRulesSnapshot|null
  history:TrackingRulesSnapshot[]
}

export interface AdminTrackingRulesResponse extends Omit<TrackingRulesDocument,'history'> {
  revision:string
  history:Array<Omit<TrackingRulesSnapshot,'rules'> & {rule_count:number}>
}

export function trackingRuleContext(url:string,query:TrackingRuleQuery={}) {
  if (typeof url!=='string' || url.length>8192 || !/^(?:\/(?!\/)|https?:\/\/)/i.test(url) ||
      /[\\\x00-\x1f]/.test(url)) throw new TrackingInputError('Invalid URL')
  let parsed:URL, path:string
  try {
    parsed = new URL(url,'https://store.invalid')
    path = decodeURIComponent(parsed.pathname)
  } catch { throw new TrackingInputError('Invalid path') }
  if (parsed.username || parsed.password || !isTrackingPublicPath(path) || !safeText(path) ||
      /(?:^|\/)[\w-]{43}(?:\/|$)/.test(path))
    throw new TrackingInputError('Restricted path')
  const ads:TrackingRuleQuery = {}
  for (const key of TRACKING_AD_KEYS) {
    if (query[key]===undefined && parsed.searchParams.getAll(key).length>1) continue
    const value = query[key] ?? parsed.searchParams.get(key)
    const schema = key.endsWith('_id') ? adIdentifier : adText
    if (value!=null && schema.safeParse(value).success) ads[key] = value
  }
  return {path,ads,surface:(/^\/lp(?:\/|$)/.test(path) ? 'lp' : 'web') as Surface}
}

type Context = ReturnType<typeof trackingRuleContext>
export function trackingRuleMismatch(rule:TrackingRule|PublishedTrackingRule,{path,surface,ads}:Context) {
  if (!isTrackingPublicPath(path)) return 'restricted_path'
  if (!rule.enabled) return 'disabled'
  const {surfaces,path_patterns,exclude_paths,ad_match} = rule.scope
  const matches = (p:string)=>p.endsWith('*') ? path.startsWith(p.slice(0,-1)) : path===p
  if (!surfaces.includes(surface)) return 'surface'
  if (path_patterns && !path_patterns.some(matches)) return 'path'
  if (exclude_paths?.some(matches)) return 'exclude_paths'
  for (const key of TRACKING_AD_KEYS) {
    const allowed = ad_match?.[(key+'s') as keyof NonNullable<typeof ad_match>]
    if (allowed && !allowed.includes(ads[key] ?? '')) return key
  }
}

export function trackingRuleParams(rule:TrackingRule|PublishedTrackingRule,{path,ads}:Context) {
  const substitutions:Record<string,string|undefined> = {
    '{{track_id}}':'track_id' in rule.trigger ? rule.trigger.track_id : undefined,
    '{{page_path}}':path,'{{product_handle}}':/^\/products?\/([^/]+)\/?$/.exec(path)?.[1],
    '{{utm_campaign}}':ads.utm_campaign,'{{ad_id}}':ads.ad_id,
  }
  const result:Record<string,string|number|boolean> = {}
  for (const [key,value] of Object.entries(rule.emit.params ?? {})) {
    if (typeof value==='string' && Object.prototype.hasOwnProperty.call(substitutions,value)) {
      const replacement = substitutions[value]
      if (replacement!==undefined) result[key] = replacement
    } else result[key] = value
  }
  return result
}

export type TrackingRuleIssue = {code:string;rule_id?:string;detail?:string}
type Channels = Record<'meta'|'pinterest'|'ga4',{enabled:boolean}>
export function validateTrackingRules(input:unknown,channels?:Channels) {
  const warnings:TrackingRuleIssue[] = [], errors:TrackingRuleIssue[] = []
  const parsed = trackingRulesSchema.safeParse(input)
  if (!parsed.success) {
    for (const issue of parsed.error.issues.slice(0,50)) {
      errors.push({code:'INVALID_RULE',detail:issue.path.join('.')+' '+issue.message})
    }
    return {errors,warnings,rules:[]}
  }
  // Bound the complete document even when many small upserts accumulate.
  if (new TextEncoder().encode(JSON.stringify(parsed.data)).length>256*1024)
    errors.push({code:'RULES_TOO_LARGE'})
  const ids = new Set<string>(), events = new Map<string,string>(), triggers = new Map<string,string>()
  for (const rule of parsed.data) {
    const {id:rule_id,trigger,emit,scope} = rule
    if (ids.has(rule_id)) errors.push({code:'DUPLICATE_ID',rule_id})
    ids.add(rule_id)
    if ('track_id' in trigger) {
      const component = TRACKING_COMPONENT_REGISTRY.find(c=>c.id===trigger.track_id)
      if (!component) warnings.push({code:'UNREGISTERED_TRACK_ID',rule_id,detail:trigger.track_id})
      else {
        if (!component.supported_triggers.includes(trigger.type)) errors.push({code:'UNSUPPORTED_TRIGGER',rule_id})
        if (!scope.surfaces.includes(component.surface)) warnings.push({code:'SURFACE_MISMATCH',rule_id})
      }
    }
    if (!rule.enabled) continue
    for (const target of emit.targets) {
      if (target!=='first_party' && channels && !channels[target].enabled)
        warnings.push({code:'CHANNEL_DISABLED',rule_id,detail:target})
    }
    const previous = events.get(emit.event_name)
    if (previous || STORE_TRACKING_EVENTS.some(name=>name===emit.event_name))
      warnings.push({code:'DUPLICATE_EVENT',rule_id,detail:previous ?? 'standard'})
    events.set(emit.event_name,rule_id)
    const signature = JSON.stringify([trigger,scope],(_key,value)=>Array.isArray(value) &&
      value.every(v=>typeof v==='string') ? [...value].sort() : value)
    const other = triggers.get(signature)
    if (other) warnings.push({code:'TRIGGER_CONFLICT',rule_id,detail:other})
    triggers.set(signature,rule_id)
  }
  return {errors,warnings,rules:parsed.data}
}
