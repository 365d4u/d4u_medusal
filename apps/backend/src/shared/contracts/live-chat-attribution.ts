// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { z } from 'zod'

const id = z.string().max(128).nullish()
const utm = z.string().max(255).nullish()
const click = z.string().max(512).nullish()
const page = z.string().max(2048).nullish()
export const liveChatAttribution = z.strictObject({
  anonymous_id:id, ad_id:id, adset_id:id, campaign_id:id, ad_account_id:id,
  utm_source:utm, utm_medium:utm, utm_campaign:utm, utm_content:utm, utm_term:utm,
  platform:z.string().regex(/^[a-z0-9._-]{1,64}$/i).nullish(),
  fbclid:click, gclid:click, gbraid:click, wbraid:click, ttclid:click, epik:click,
  fbp:click, fbc:click, ttp:click,
  landing_page:page, referrer:page, captured_at:z.iso.datetime({offset:true}).nullish(),
})
export type LiveChatAttribution = z.infer<typeof liveChatAttribution>

// Check the original hints before discarding invalid or oversized URLs. Tracking
// cookies can contain a relative landing path, while CRM only gets absolute URLs.
export function blockedChatAttributionPath(value:unknown):boolean {
  if (typeof value!=='string' || !value) return false
  const raw = value.split(/[?#]/,1)[0].trim()
  let path = raw
  if (!raw.startsWith('/')) {
    try { path = new URL(raw).pathname } catch { /* inspect relative and malformed paths too */ }
  }
  for (let i=0;i<2 && path.includes('%');i++) {
    try { path = decodeURIComponent(path) } catch { break }
  }
  return /(?:^|[/\\])(?:sms-consent|checkout|pay|payit)(?:[/\\?#]|$)/i.test(path)
}

function publicUrl(value:unknown):string|undefined {
  if (typeof value!=='string' || !/^https?:\/\/[^/\\\s]/i.test(value) || /[\\\p{Cc}]/u.test(value)) return
  try {
    const url = new URL(value)
    const path = decodeURIComponent(url.pathname)
    if (url.username || url.password || /[@%?#\\\p{Cc}]/u.test(path) ||
        /\/(?:account|auth|reset-password|invoices|payment-cards|share-collection)(?:\/|$)/i.test(path)) return
    return url.origin + url.pathname
  } catch { return }
}

type ChatTrackingContext = {page_url?:string; attribution?:LiveChatAttribution}

// This is optional metadata. Never pass arbitrary keys or malformed Unicode to
// JSONB, and never let a broken hint invalidate the surrounding chat message.
export function sanitizeChatTracking(raw:unknown,pageUrl?:unknown):ChatTrackingContext {
  try {
    if (!raw || typeof raw!=='object' || Array.isArray(raw)) return {}
    const source = raw as Record<string,unknown>
    if ([pageUrl,source.landing_page,source.referrer].some(blockedChatAttributionPath)) return {}
    const attribution:LiveChatAttribution = {}
    const fields = liveChatAttribution.shape
    for (const key of Object.keys(fields) as (keyof LiveChatAttribution)[]) {
      if (!Object.prototype.hasOwnProperty.call(source,key)) continue
      const value = key==='landing_page' || key==='referrer' ? publicUrl(source[key]) : source[key]
      if (typeof value!=='string' || !value.trim() || /[\p{Cc}\p{Cs}]/u.test(value) ||
          !fields[key].safeParse(value).success) continue
      if (key==='captured_at') {
        const date = new Date(value)
        if (!Number.isFinite(date.getTime())) continue
        const iso = date.toISOString()
        if (fields.captured_at.safeParse(iso).success) attribution.captured_at = iso
      } else attribution[key] = value
    }
    if (!Object.keys(attribution).length) return {}
    const page = publicUrl(pageUrl)
    return {attribution,...(page && page.length<=4096 ? {page_url:page} : {})}
  } catch { return {} }
}
