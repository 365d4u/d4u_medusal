import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { inquiryAdId, inquiryInstant, type SiteBehaviorEvent } from '../../shared/contracts/inquiry-tracking'
import type { TrackingDatabase } from '../../modules/tracking/service'

export const RULE = 'inquiry-v2'
export const history = {window_days:90,session_idle_minutes:30,late_wait_minutes:60}
const binding = z.strictObject({
  utm_source:z.string(), utm_medium:z.string(), utm_campaign:z.string(),
  ad_account_id:z.string().transform(inquiryAdId), ad_id:z.string().transform(inquiryAdId),
})
export const inquirySettings = z.strictObject({
  available_since:z.string().transform(inquiryInstant).nullable().default(null),
  anonymous_ttl_days:z.int().positive().nullable().default(null),
  gaps:z.array(z.strictObject({from:z.string().transform(inquiryInstant),until:z.string().transform(inquiryInstant)}).refine(g=>g.from<g.until)).default([]),
  bindings:z.array(binding).default([]),
})
export type InquirySettings = z.infer<typeof inquirySettings>
export function settings() {
  return inquirySettings.parse(JSON.parse(process.env.D4U_INQUIRY_SETTINGS || '{}'))
}

function source(e:SiteBehaviorEvent,bindings:InquirySettings['bindings']) {
  const {ad_id,ad_account_id,utm_source,utm_medium,utm_campaign} = e
  const conflict = (reason:string)=>({attribution_match_type:'conflict',attribution_conflict_reason:reason})
  const tagged = !!(ad_id || ad_account_id || e.adset_id || e.campaign_id || utm_source || utm_medium ||
    utm_campaign || e.utm_content || e.utm_term)
  if (e.visit_kind==='organic') return tagged ? conflict('organic_with_tags') : {attribution_match_type:'organic'}
  const matches = utm_source && utm_medium && utm_campaign ? bindings.filter(b=>
    b.utm_source===utm_source && b.utm_medium===utm_medium && b.utm_campaign===utm_campaign) : []
  if (matches.length>1) return conflict('ambiguous_utm')
  const match = matches[0]
  if (match && ((ad_id && ad_id!==match.ad_id) || (ad_account_id && ad_account_id!==match.ad_account_id)))
    return conflict('different_ad')
  if (ad_id && ad_account_id) return {attribution_match_type:'exact_ad',visit_kind:'ad'}
  if (match) return {ad_id:match.ad_id,ad_account_id:match.ad_account_id,attribution_match_type:'utm_unique',visit_kind:'ad'}
  return {attribution_match_type:'missing'}
}

export function freezeEvent(e:SiteBehaviorEvent,bindings:InquirySettings['bindings']) {
  const valid = e.action==='click' && e.target_type==='direct_chat' &&
    ['sms','whatsapp','instagram','messenger','live_chat'].includes(e.channel ?? '')
  return {...e,...source(e,bindings),id:randomUUID(),rule_version:RULE,is_valid_inquiry_click:valid}
}

// Collapse repeated keys inside the same statement as well as concurrent retries.
// Only the counter changes on conflict, including when a retry supplies new attribution.
export async function insertBehavior(db:TrackingDatabase,events:SiteBehaviorEvent[],config:InquirySettings) {
  const rows = new Map<string,ReturnType<typeof freezeEvent> & {duplicate_count:number}>()
  for (const e of events) {
    const key = e.environment+'|'+e.event_key
    const existing = rows.get(key)
    if (existing) existing.duplicate_count++
    else rows.set(key,{...freezeEvent(e,config.bindings),duplicate_count:0})
  }
  const columns = `id,environment,event_key,event_name,occurred_at,anonymous_id,session_id,sequence,
    landing_page,page_path,page_version,component_id,rule_version,action,channel,target_type,
    is_valid_inquiry_click,ad_account_id,ad_id,adset_id,campaign_id,utm_source,utm_medium,utm_campaign,
    utm_content,utm_term,attribution_match_type,attribution_conflict_reason,visit_kind,duplicate_count`
  await db.query(`
    INSERT INTO public.d4u_site_behavior_event AS stored (${columns})
    SELECT ${columns} FROM jsonb_populate_recordset(NULL::public.d4u_site_behavior_event,$1::jsonb)
    ORDER BY environment,event_key
    ON CONFLICT (environment,event_key) DO UPDATE
      SET duplicate_count=stored.duplicate_count+1+excluded.duplicate_count`,[JSON.stringify([...rows.values()])])
}
