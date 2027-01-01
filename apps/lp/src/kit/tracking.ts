/**
 * 365D4U LP Shared First-Party Attribution & Runtime Tracking Runtime
 *
 * Locked contract alignment (Wave 1A):
 * - Same-domain first-party cookies: `_d4u_aid` (400d) & `_d4u_attr` (90d)
 * - Preview zero-tracking hard gate: 0 third-party scripts & 0 external requests
 *   on `*.workers.dev`, `*.pages.dev`, `localhost`, `127.0.0.1`, `?preview=1`,
 *   `?__no_track=1`, or any host outside the production allowlist.
 * - Runtime dynamic pixel loader consuming `StoreTrackingPublicConfig` from
 *   `/api/store/tracking/config` (overridable via `PUBLIC_TRACKING_CONFIG_URL`).
 * - Standardized deterministic `trackLpEvent` API for `[data-d4u-cta]` and forms.
 */

import type { ContactWidgetAction } from '../../../../packages/contracts/src/tracking'
import type { SiteBehaviorEvent } from '../../../../packages/contracts/src/inquiry-tracking'
import type { PublishedTrackingRule, TrackingRuleQuery } from '../../../../packages/contracts/src/tracking-rules'
import { mountLpTrackingRulesEngine, type LpRulesEngineHandle } from './rules-engine'

export const AID_COOKIE_NAME = '_d4u_aid'
export const ATTR_COOKIE_NAME = '_d4u_attr'
export const AID_MAX_AGE_SECONDS = 400 * 24 * 60 * 60
export const ATTR_MAX_AGE_SECONDS = 90 * 24 * 60 * 60
export const MAX_ATTR_COOKIE_BYTES = 3200

const DEFAULT_ALLOWED_PROD_HOSTS = new Set([
  'www.365d4u.com',
  '365d4u.com',
  'testmedusa.365d4u.com',
])

export interface StoreTrackingPublicConfig {
  rules_version?: number
  rules?: PublishedTrackingRule[]
  channels: {
    ga4?: { enabled: boolean; measurement_id?: string | null }
    google_ads?: {
      enabled: boolean
      conversion_id?: string | null
      conversion_label?: string | null
    }
    meta?: { enabled: boolean; pixel_id?: string | null }
    pinterest?: { enabled: boolean; tag_id?: string | null }
    tiktok?: { enabled: boolean; pixel_id?: string | null }
    clarity?: { enabled: boolean; project_id?: string | null }
    gtm_restricted?: { enabled: boolean; container_id?: string | null }
  }
  site_verifications?:
    | Array<{ name: string; content: string }>
    | {
        google?: string | null
        pinterest?: string | null
        meta?: string | null
        bing?: string | null
        [key: string]: string | null | undefined
      }
}

export interface LpAttributionTouch {
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
  utm_term?: string
  utm_adset?: string
  fbclid?: string
  gclid?: string
  gbraid?: string
  wbraid?: string
  ttclid?: string
  epik?: string
  platform?: string
  ad_account_id?: string
  ad_id?: string
  adset_id?: string
  campaign_id?: string
  fbp?: string
  fbc?: string
  ga_client_id?: string
  landing_page?: string
  referrer?: string
  captured_at?: string
}

export interface LpAttributionPayload {
  first_touch?: LpAttributionTouch
  last_touch?: LpAttributionTouch
}

export type LpStandardEventName =
  | 'page_view'
  | 'view_item'
  | 'contact'
  | 'lead'
  | 'add_to_wishlist'
  | 'open_contact_widget'

export interface TrackLpEventInput {
  event_name: LpStandardEventName
  slug?: string
  cta_id?: string
  placement?: string
  action?: ContactWidgetAction
  channel?: string
  product_handle?: string
  lead_type?: string
  destination?: string
  event_id?: string
}

export interface LpTrackingRuntimeStatus {
  mode: 'preview_blocked' | 'production'
  reason: string
  hostname: string
  previewBlocked: boolean
  anonymousId: string | null
  attribution: LpAttributionPayload
  loadedChannels: string[]
  configEndpoint: string
  eventsEndpoint: string
  behaviorEndpoint: string
  recordedEvents: Array<{
    event_id: string
    event_name: LpStandardEventName
    sent: boolean
    timestamp: string
    metadata: Record<string, string>
  }>
}

declare global {
  interface Window {
    __d4uLpTrackingStatus?: LpTrackingRuntimeStatus
    __d4uTrackLpEvent?: (input: TrackLpEventInput) => string
    dataLayer?: unknown[]
    gtag?: (...args: unknown[]) => void
    fbq?: ((...args: unknown[]) => void) & {
      callMethod?: (...args: unknown[]) => void
      queue?: unknown[][]
      loaded?: boolean
      version?: string
      push?: (...args: unknown[]) => void
    }
    _fbq?: Window['fbq']
    pintrk?: ((...args: unknown[]) => void) & {
      queue?: unknown[][]
      version?: string
    }
    ttq?: Record<string, unknown> & {
      track?: (event: string, payload?: Record<string, unknown>) => void
      page?: () => void
    }
    clarity?: (...args: unknown[]) => void
  }
}

const TOUCH_KEY_LIMITS: Record<keyof LpAttributionTouch, number> = {
  utm_source: 128,
  utm_medium: 128,
  utm_campaign: 256,
  utm_content: 256,
  utm_term: 256,
  utm_adset: 256,
  fbclid: 512,
  gclid: 512,
  gbraid: 512,
  wbraid: 512,
  ttclid: 512,
  epik: 512,
  platform: 64,
  ad_account_id: 128,
  ad_id: 128,
  adset_id: 128,
  campaign_id: 128,
  fbp: 256,
  fbc: 532,
  ga_client_id: 41,
  landing_page: 1024,
  referrer: 1024,
  captured_at: 40,
}

const AD_ID_FIELDS = new Set<keyof LpAttributionTouch>([
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'epik',
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'fbp',
  'fbc',
])

const QUERY_TOUCH_KEYS: ReadonlyArray<keyof LpAttributionTouch> = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'utm_adset',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'epik',
  'platform',
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
]

const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/g
const SECRET_PATTERN = /(?:sk|rk)_(?:live|test)_|(?:api[_-]?key|password|secret|token)\s*[:=]|\bbearer\s+[A-Za-z0-9._-]{16,}/i
const SAFE_AD_ID_PATTERN = /^[\w.:~+/=-]+$/
const GA_COOKIE_PATTERN = /^GA\d+\.\d+\.(\d{1,20}\.\d{1,20})$/
const FBC_PATTERN = /^fb\.[012]\.(\d{13})\.([a-zA-Z0-9_.-]{8,512})$/

let runtimeStatus: LpTrackingRuntimeStatus | null = null
let activeConfig: StoreTrackingPublicConfig | null = null
let activeRulesHandle: LpRulesEngineHandle | null = null
let initialized = false
let lpBehaviorSessionId: string | null = null
let lpBehaviorSequence = 0
const reportedPageViewEventIds = new Map<string, string>()

const BEHAVIOR_UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const BEHAVIOR_UNDERSCORE_UUID_RE = /^[a-f0-9]{8}(?:_[a-f0-9]{4}){3}_[a-f0-9]{12}$/i
const BEHAVIOR_LABEL_RE = /^[a-z0-9][a-z0-9_-]{0,95}$/i
const BEHAVIOR_FORBIDDEN_RE =
  /(?:^|[-_/])(?:cus|customer|secret|token|password|bearer|sk|pk|rk|ghp|github_pat|api[_-]?key|access[_-]?token)(?:[-_/]|$)|(?:\d[-_]?){9,}|(?:^|\/)[a-z0-9_-]{43}(?:\/|$)|AKIA[A-Z0-9]{16}/i
const BEHAVIOR_SENSITIVE_PATH_RE =
  /\/(?:checkout|pay|payit|account|auth|reset-password|preview|invoices|payment-cards|share-collection|track|sms-consent)(?:\/|$)/i

function generateLpBehaviorUuid(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    const id = cryptoObj.randomUUID()
    if (BEHAVIOR_UUID_RE.test(id)) return id
  }
  const part = (len: number) =>
    Math.floor(Math.random() * 16 ** len)
      .toString(16)
      .padStart(len, '0')
  return `${part(8)}-${part(4)}-4${part(3)}-a${part(3)}-${part(8)}${part(4)}`
}

function isLpBehaviorPrivacyOptedOut(): boolean {
  if (typeof navigator !== 'undefined') {
    const nav = navigator as Navigator & {
      msDoNotTrack?: string | null
      globalPrivacyControl?: boolean
    }
    if (nav.doNotTrack === '1' || nav.msDoNotTrack === '1' || nav.globalPrivacyControl === true) {
      return true
    }
  }
  if (typeof window !== 'undefined') {
    const win = window as Window & { doNotTrack?: string | null; __d4uConsent?: { analytics?: boolean } }
    if (win.doNotTrack === '1' || win.__d4uConsent?.analytics === false) {
      return true
    }
  }
  return false
}

function safeLpBehaviorPath(raw: string | undefined): string | null {
  if (!raw) return null
  const clean = raw.split(/[?#]/, 1)[0]?.replace(/\/$/, '') || '/'
  if (
    clean.length > 384 ||
    !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]*$/i.test(clean) ||
    BEHAVIOR_SENSITIVE_PATH_RE.test(clean) ||
    BEHAVIOR_FORBIDDEN_RE.test(clean)
  ) {
    return null
  }
  return clean
}

function safeLpBehaviorLabel(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || !BEHAVIOR_LABEL_RE.test(trimmed) || BEHAVIOR_FORBIDDEN_RE.test(trimmed)) return undefined
  return trimmed
}

function safeLpBehaviorAdId(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (/^\d{16,32}$/.test(trimmed)) return trimmed
  return safeLpBehaviorLabel(trimmed)
}

function classifyLpContactBehavior(input: TrackLpEventInput): {
  event_name: 'inquiry_click' | 'contact_other'
  action: 'click' | 'open_panel'
  channel: NonNullable<SiteBehaviorEvent['channel']>
  target_type: NonNullable<SiteBehaviorEvent['target_type']>
} | null {
  if (input.event_name === 'open_contact_widget') {
    return {
      event_name: 'contact_other',
      action: 'open_panel',
      channel: 'unknown',
      target_type: 'panel_open',
    }
  }
  if (input.event_name !== 'contact') return null

  const dest = (input.destination || '').trim()
  if (input.channel === 'live_chat' || dest === '/account/messages') {
    return {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'live_chat',
      target_type: 'direct_chat',
    }
  }
  if (dest) {
    try {
      const parsed = new URL(dest, window.location.origin)
      const proto = parsed.protocol.toLowerCase()
      if (proto === 'sms:' || proto === 'imessage:') {
        return { event_name: 'inquiry_click', action: 'click', channel: 'sms', target_type: 'direct_chat' }
      }
      if (proto === 'mailto:') {
        return { event_name: 'contact_other', action: 'click', channel: 'email', target_type: 'email' }
      }
      if (proto === 'tel:') {
        return { event_name: 'contact_other', action: 'click', channel: 'phone', target_type: 'phone' }
      }
      if (proto === 'https:' || proto === 'http:') {
        const host = parsed.hostname.toLowerCase()
        const path = parsed.pathname.replace(/\/+$/, '') || '/'
        if (host === 'wa.me' && path !== '/') {
          return { event_name: 'inquiry_click', action: 'click', channel: 'whatsapp', target_type: 'direct_chat' }
        }
        if ((host === 'api.whatsapp.com' || host === 'web.whatsapp.com') && /^\/send(?:\/|$)/i.test(path)) {
          return { event_name: 'inquiry_click', action: 'click', channel: 'whatsapp', target_type: 'direct_chat' }
        }
        if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
          return {
            event_name: /^\/direct(?:\/|$)/i.test(path) ? 'inquiry_click' : 'contact_other',
            action: 'click',
            channel: 'instagram',
            target_type: /^\/direct(?:\/|$)/i.test(path) ? 'direct_chat' : 'social_profile',
          }
        }
        if (
          host === 'tiktok.com' ||
          host.endsWith('.tiktok.com') ||
          host === 'facebook.com' ||
          host.endsWith('.facebook.com') ||
          host === 'youtube.com' ||
          host.endsWith('.youtube.com')
        ) {
          return { event_name: 'contact_other', action: 'click', channel: 'social', target_type: 'social_profile' }
        }
      }
    } catch {
      // Fall through to unknown target
    }
  }
  return {
    event_name: 'contact_other',
    action: 'click',
    channel: 'unknown',
    target_type: 'unknown',
  }
}

function sendLpBehaviorEvent(input: TrackLpEventInput, status: LpTrackingRuntimeStatus): void {
  if (isLpBehaviorPrivacyOptedOut()) return
  const classified = classifyLpContactBehavior(input)
  if (!classified) return
  const pagePath = safeLpBehaviorPath(window.location.pathname)
  if (!pagePath) return

  const host = (window.location.hostname || '').toLowerCase()
  const environment: 'production' | 'test' =
    host === 'www.365d4u.com' || host === '365d4u.com' ? 'production' : 'test'

  if (!lpBehaviorSessionId) {
    lpBehaviorSessionId = generateLpBehaviorUuid()
  }
  lpBehaviorSequence += 1

  const touch = status.attribution.last_touch ?? status.attribution.first_touch
  const landingPage = safeLpBehaviorPath(touch?.landing_page) ?? pagePath
  const componentId = safeLpBehaviorLabel(input.placement) ?? 'floating_contact_widget'

  const adFields: Partial<SiteBehaviorEvent> = {}
  if (touch) {
    const adAccountId = safeLpBehaviorAdId(touch.ad_account_id)
    if (adAccountId) adFields.ad_account_id = adAccountId
    const adId = safeLpBehaviorAdId(touch.ad_id)
    if (adId) adFields.ad_id = adId
    const adsetId = safeLpBehaviorAdId(touch.adset_id)
    if (adsetId) adFields.adset_id = adsetId
    const campaignId = safeLpBehaviorAdId(touch.campaign_id)
    if (campaignId) adFields.campaign_id = campaignId
    const utmSource = safeLpBehaviorLabel(touch.utm_source)
    if (utmSource) adFields.utm_source = utmSource
    const utmMedium = safeLpBehaviorLabel(touch.utm_medium)
    if (utmMedium) adFields.utm_medium = utmMedium
    const utmCampaign = safeLpBehaviorLabel(touch.utm_campaign)
    if (utmCampaign) adFields.utm_campaign = utmCampaign
    const utmContent = safeLpBehaviorAdId(touch.utm_content)
    if (utmContent) adFields.utm_content = utmContent
    const utmTerm = safeLpBehaviorLabel(touch.utm_term)
    if (utmTerm) adFields.utm_term = utmTerm
  }
  const hasAd = Object.keys(adFields).length > 0

  let anonymousId: string | undefined
  if (status.anonymousId) {
    const candidate = BEHAVIOR_UNDERSCORE_UUID_RE.test(status.anonymousId)
      ? status.anonymousId.replaceAll('_', '-')
      : status.anonymousId
    const valid = BEHAVIOR_UUID_RE.test(candidate) ? candidate : safeLpBehaviorLabel(candidate)
    const disallowed = new Set(
      [adFields.ad_id, adFields.ad_account_id, componentId, ...landingPage.split('/'), ...pagePath.split('/')].filter(Boolean)
    )
    if (valid && !disallowed.has(valid)) {
      anonymousId = valid
    }
  }

  const behaviorEvent: SiteBehaviorEvent = {
    environment,
    event_key: generateLpBehaviorUuid(),
    event_name: classified.event_name,
    occurred_at: new Date().toISOString(),
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    session_id: lpBehaviorSessionId,
    sequence: lpBehaviorSequence,
    landing_page: landingPage,
    page_path: pagePath,
    page_version: 'v2',
    component_id: componentId,
    action: classified.action,
    channel: classified.channel,
    target_type: classified.target_type,
    visit_kind: hasAd ? 'ad' : 'organic',
    ...(hasAd ? adFields : {}),
  }

  const body = JSON.stringify({ events: [behaviorEvent] })
  const tryBeacon = () => {
    try {
      navigator.sendBeacon?.(status.behaviorEndpoint, new Blob([body], { type: 'application/json' }))
    } catch {
      // Best-effort unload fallback
    }
  }
  try {
    void fetch(status.behaviorEndpoint, {
      method: 'POST',
      credentials: 'omit',
      keepalive: true,
      referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body,
    }).catch(() => {
      tryBeacon()
    })
  } catch {
    tryBeacon()
  }
}

function sanitizeValue(key: keyof LpAttributionTouch, raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.replace(CONTROL_CHARS, '').trim()
  if (!trimmed) return undefined
  const limit = TOUCH_KEY_LIMITS[key]
  if (trimmed.length > limit) return trimmed.slice(0, limit)
  if (trimmed.includes('@') || SECRET_PATTERN.test(trimmed)) return undefined

  if (key === 'ga_client_id') {
    return /^\d{1,20}\.\d{1,20}$/.test(trimmed) ? trimmed : undefined
  }
  if (key === 'fbc') {
    return FBC_PATTERN.test(trimmed) ? trimmed : undefined
  }
  if (AD_ID_FIELDS.has(key)) {
    return SAFE_AD_ID_PATTERN.test(trimmed) ? trimmed : undefined
  }
  if (key === 'landing_page') {
    const cleanPath = trimmed.split(/[?#]/, 1)[0] ?? ''
    return /^\/(?!\/)/.test(cleanPath) ? cleanPath.slice(0, limit) : undefined
  }
  if (key === 'referrer') {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
      return `${parsed.origin}${parsed.pathname}`.slice(0, limit)
    } catch {
      return undefined
    }
  }
  return trimmed
}

function parseAdIdFromUtmContent(utmContent: string | undefined): string | undefined {
  if (!utmContent) return undefined
  // Support explicit patterns like `ad_id=987654`, `adid:987654`, `ad_987654`, or pure numeric ad IDs (6-20 digits)
  const explicitMatch = utmContent.match(/(?:^|[|;,_/-])(?:ad_?id|ad)[:=_-]?(\d{6,20})(?:$|[|;,_/-])/i)
  if (explicitMatch?.[1]) {
    return sanitizeValue('ad_id', explicitMatch[1])
  }
  if (/^\d{6,20}$/.test(utmContent)) {
    return sanitizeValue('ad_id', utmContent)
  }
  return undefined
}

function parseCookies(cookieHeader: string): Record<string, string> {
  const map: Record<string, string> = {}
  if (!cookieHeader) return map
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const key = part.slice(0, eq).trim()
    const val = part.slice(eq + 1).trim()
    if (!key) continue
    try {
      map[key] = decodeURIComponent(val)
    } catch {
      map[key] = val
    }
  }
  return map
}

function writeFirstPartyCookie(name: string, value: string, maxAgeSeconds: number): void {
  if (typeof document === 'undefined') return
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'SameSite=Lax',
  ]
  if (typeof window !== 'undefined' && window.location.protocol === 'https:') {
    parts.push('Secure')
  }
  try {
    document.cookie = parts.join('; ')
  } catch {
    // Ignore restricted cookie contexts
  }
}

function generateAnonymousId(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID().replaceAll('-', '_')
  }
  const rand = () => Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
  return `${rand()}_${rand().slice(0, 4)}_4${rand().slice(1, 4)}_a${rand().slice(1, 4)}_${rand()}${rand().slice(0, 4)}`
}

function ensureAnonymousId(cookiesMap: Record<string, string>): string {
  const existing = cookiesMap[AID_COOKIE_NAME]
  if (existing && /^[\w.:-]{8,128}$/.test(existing)) {
    return existing
  }
  const fresh = generateAnonymousId()
  writeFirstPartyCookie(AID_COOKIE_NAME, fresh, AID_MAX_AGE_SECONDS)
  return fresh
}

function parseExistingAttrCookie(raw: string | undefined): LpAttributionPayload {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const rawFirst = parsed.f !== undefined ? parsed.f : parsed.first_touch
    const rawLast = parsed.s === 1 ? rawFirst : parsed.l !== undefined ? parsed.l : parsed.last_touch
    const sanitizeTouch = (obj: unknown): LpAttributionTouch | undefined => {
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined
      const rec = obj as Record<string, unknown>
      const out: LpAttributionTouch = {}
      for (const key of Object.keys(TOUCH_KEY_LIMITS) as (keyof LpAttributionTouch)[]) {
        const clean = sanitizeValue(key, rec[key])
        if (clean) out[key] = clean
      }
      return Object.keys(out).length > 0 ? out : undefined
    }
    const first_touch = sanitizeTouch(rawFirst)
    const last_touch = sanitizeTouch(rawLast)
    return {
      ...(first_touch ? { first_touch } : {}),
      ...(last_touch ? { last_touch } : {}),
    }
  } catch {
    return {}
  }
}

function touchesEqual(a?: LpAttributionTouch, b?: LpAttributionTouch): boolean {
  if (!a || !b) return a === b
  const aKeys = Object.keys(a) as (keyof LpAttributionTouch)[]
  const bKeys = Object.keys(b) as (keyof LpAttributionTouch)[]
  if (aKeys.length !== bKeys.length) return false
  return aKeys.every((k) => a[k] === b[k])
}

function serializeAttrCookie(payload: LpAttributionPayload): string {
  const f = payload.first_touch && Object.keys(payload.first_touch).length > 0 ? payload.first_touch : undefined
  const l = payload.last_touch && Object.keys(payload.last_touch).length > 0 ? payload.last_touch : undefined
  if (f && (!l || touchesEqual(f, l))) {
    return JSON.stringify({ f, s: 1 })
  }
  return JSON.stringify({
    ...(f ? { f } : {}),
    ...(l ? { l } : {}),
  })
}

function encodedCookieByteSize(name: string, value: string): number {
  return new TextEncoder().encode(`${name}=${encodeURIComponent(value)}`).byteLength
}

function fitAttrPayload(payload: LpAttributionPayload): string {
  let serialized = serializeAttrCookie(payload)
  if (encodedCookieByteSize(ATTR_COOKIE_NAME, serialized) <= MAX_ATTR_COOKIE_BYTES) {
    return serialized
  }
  const trimFields: (keyof LpAttributionTouch)[] = [
    'utm_content',
    'utm_adset',
    'utm_term',
    'referrer',
    'landing_page',
    'utm_campaign',
    'utm_medium',
    'wbraid',
    'gbraid',
    'fbp',
  ]
  const workingLast: LpAttributionTouch = { ...(payload.last_touch ?? {}) }
  for (const field of trimFields) {
    if (workingLast[field] !== undefined) {
      delete workingLast[field]
      serialized = serializeAttrCookie({ first_touch: payload.first_touch, last_touch: workingLast })
      if (encodedCookieByteSize(ATTR_COOKIE_NAME, serialized) <= MAX_ATTR_COOKIE_BYTES) {
        return serialized
      }
    }
  }
  return serialized
}

function extractIncomingTouch(cookiesMap: Record<string, string>): {
  touch: LpAttributionTouch
  hasCampaignSignal: boolean
} {
  const params = new URLSearchParams(window.location.search)
  const touch: LpAttributionTouch = {}
  let hasCampaignSignal = false

  for (const key of QUERY_TOUCH_KEYS) {
    let rawVal: string | null = params.get(key)
    if (!rawVal && key === 'epik') {
      rawVal = params.get('_epik') ?? cookiesMap['_epik'] ?? null
    }
    if (!rawVal && key === 'campaign_id') {
      rawVal = params.get('utm_id')
    }
    if (!rawVal) continue
    const clean = sanitizeValue(key, rawVal)
    if (clean) {
      touch[key] = clean
      hasCampaignSignal = true
    }
  }

  // Fallback parse `ad_id` from `utm_content` when `ad_id` is not explicitly supplied
  if (!touch.ad_id && touch.utm_content) {
    const parsedAdId = parseAdIdFromUtmContent(touch.utm_content)
    if (parsedAdId) {
      touch.ad_id = parsedAdId
    }
  }

  // Browser click & analytics cookies
  const fbp = sanitizeValue('fbp', cookiesMap['_fbp'])
  if (fbp) touch.fbp = fbp

  const cookieFbc = sanitizeValue('fbc', cookiesMap['_fbc'])
  if (cookieFbc) {
    touch.fbc = cookieFbc
  } else if (touch.fbclid && touch.fbclid.length >= 8) {
    const synthesized = `fb.1.${Date.now()}.${touch.fbclid}`
    const cleanFbc = sanitizeValue('fbc', synthesized)
    if (cleanFbc) touch.fbc = cleanFbc
  }

  const rawGa = cookiesMap['_ga']
  if (rawGa) {
    const gaMatch = rawGa.match(GA_COOKIE_PATTERN)
    if (gaMatch?.[1]) {
      const cleanGa = sanitizeValue('ga_client_id', gaMatch[1])
      if (cleanGa) touch.ga_client_id = cleanGa
    }
  }

  const landingPage = sanitizeValue('landing_page', window.location.pathname)
  if (landingPage) touch.landing_page = landingPage

  if (document.referrer) {
    try {
      const refUrl = new URL(document.referrer)
      if (refUrl.origin !== window.location.origin) {
        const cleanRef = sanitizeValue('referrer', `${refUrl.origin}${refUrl.pathname}`)
        if (cleanRef) {
          touch.referrer = cleanRef
          hasCampaignSignal = true
        }
      }
    } catch {
      // Ignore malformed referrer
    }
  }

  if (Object.keys(touch).length > 0) {
    touch.captured_at = new Date().toISOString()
  }

  return { touch, hasCampaignSignal }
}

function captureFirstPartyAttribution(): { anonymousId: string; attribution: LpAttributionPayload } {
  const cookiesMap = parseCookies(document.cookie || '')
  const anonymousId = ensureAnonymousId(cookiesMap)
  const existing = parseExistingAttrCookie(cookiesMap[ATTR_COOKIE_NAME])
  const { touch, hasCampaignSignal } = extractIncomingTouch(cookiesMap)

  let nextPayload: LpAttributionPayload = existing
  let shouldPersist = false

  if (!existing.first_touch && Object.keys(touch).length > 0) {
    nextPayload = { first_touch: touch, last_touch: touch }
    shouldPersist = true
  } else if (hasCampaignSignal) {
    nextPayload = {
      first_touch: existing.first_touch ?? touch,
      last_touch: { ...(existing.last_touch ?? {}), ...touch },
    }
    shouldPersist = true
  }

  if (shouldPersist) {
    const serialized = fitAttrPayload(nextPayload)
    if (encodedCookieByteSize(ATTR_COOKIE_NAME, serialized) <= MAX_ATTR_COOKIE_BYTES) {
      writeFirstPartyCookie(ATTR_COOKIE_NAME, serialized, ATTR_MAX_AGE_SECONDS)
    }
  }

  return { anonymousId, attribution: nextPayload }
}

export function evaluateTrackingGate(
  hostname: string,
  search: string,
  extraAllowedHosts?: string
): { previewBlocked: boolean; reason: string } {
  const host = (hostname || '').trim().toLowerCase()
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)

  if (params.get('preview') === '1') {
    return { previewBlocked: true, reason: 'query_preview_flag' }
  }
  if (params.get('__no_track') === '1') {
    return { previewBlocked: true, reason: 'query_no_track_flag' }
  }
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local')
  ) {
    return { previewBlocked: true, reason: 'local_dev_host' }
  }
  if (host.endsWith('.pages.dev')) {
    return { previewBlocked: true, reason: 'cloudflare_pages_preview_host' }
  }
  if (host.endsWith('.workers.dev')) {
    return { previewBlocked: true, reason: 'cloudflare_workers_preview_host' }
  }

  const allowedHosts = new Set(DEFAULT_ALLOWED_PROD_HOSTS)
  if (extraAllowedHosts) {
    for (const item of extraAllowedHosts.split(',')) {
      const normalized = item.trim().toLowerCase()
      if (
        normalized &&
        !normalized.endsWith('.pages.dev') &&
        !normalized.endsWith('.workers.dev') &&
        normalized !== 'localhost' &&
        normalized !== '127.0.0.1'
      ) {
        allowedHosts.add(normalized)
      }
    }
  }

  if (!allowedHosts.has(host)) {
    return { previewBlocked: true, reason: 'non_production_host' }
  }

  return { previewBlocked: false, reason: 'production_allowed' }
}

function deterministicHash(seed: string): string {
  let hash = 2166136261
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function buildDeterministicEventId(input: TrackLpEventInput, anonymousId: string | null): string {
  if (input.event_id && /^[\w.:-]{6,128}$/.test(input.event_id)) {
    return input.event_id
  }
  const slug = (input.slug || window.location.pathname.replace(/^\/lp\/?/, '') || 'index')
    .replace(/[^a-z0-9_-]/gi, '_')
    .slice(0, 32)
  const minuteBucket = Math.floor(Date.now() / 60000)
  const fingerprint = deterministicHash(
    [anonymousId ?? 'anon', input.event_name, slug, input.cta_id ?? '', input.placement ?? '', String(minuteBucket)].join('|')
  )
  return `lp_${input.event_name}_${slug}_${fingerprint}`
}

function injectExternalScript(src: string, id: string): void {
  if (document.getElementById(id)) return
  const script = document.createElement('script')
  script.id = id
  script.async = true
  script.src = src
  document.head.appendChild(script)
}

function injectSiteVerifications(verifications: StoreTrackingPublicConfig['site_verifications']): void {
  if (!verifications) return
  const mapping: Array<[string, string | null | undefined]> = Array.isArray(verifications)
    ? verifications.map((item) => [item.name, item.content])
    : [
        ['google-site-verification', verifications.google],
        ['p:domain_verify', verifications.pinterest],
        ['facebook-domain-verification', verifications.meta],
        ['msvalidate.01', verifications.bing],
      ]
  for (const [metaName, content] of mapping) {
    if (!content || !/^[A-Za-z0-9_+./=-]{4,512}$/.test(content)) continue
    if (document.querySelector(`meta[name="${metaName}"]`)) continue
    const meta = document.createElement('meta')
    meta.name = metaName
    meta.content = content
    document.head.appendChild(meta)
  }
}

function loadEnabledPixels(config: StoreTrackingPublicConfig, loadedChannels: string[]): void {
  const { channels } = config

  // GA4 & Google Ads
  const ga4Id = channels.ga4?.enabled && channels.ga4.measurement_id && /^G-[A-Z0-9]{4,20}$/i.test(channels.ga4.measurement_id)
    ? channels.ga4.measurement_id
    : null
  const gadsId = channels.google_ads?.enabled && channels.google_ads.conversion_id && /^AW-\d{6,16}$/i.test(channels.google_ads.conversion_id)
    ? channels.google_ads.conversion_id
    : null

  if (ga4Id || gadsId) {
    window.dataLayer = window.dataLayer || []
    window.gtag = window.gtag || function gtag(...args: unknown[]) {
      window.dataLayer?.push(args)
    }
    window.gtag('js', new Date())
    injectExternalScript(
      `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ga4Id || gadsId!)}`,
      'd4u-pixel-gtag'
    )
    if (ga4Id) {
      // Disable automatic gtag page_view so the single deterministic trackLpEvent('page_view')
      // below reports once across GA4, Meta, Pinterest, TikTok, and first-party CAPI.
      window.gtag('config', ga4Id, { send_page_view: false })
      loadedChannels.push('ga4')
    }
    if (gadsId) {
      window.gtag('config', gadsId)
      loadedChannels.push('google_ads')
    }
  }

  // Meta Pixel
  if (channels.meta?.enabled && channels.meta.pixel_id && /^\d{8,20}$/.test(channels.meta.pixel_id)) {
    if (!window.fbq) {
      const fbqStub: NonNullable<Window['fbq']> = function (...args: unknown[]) {
        if (fbqStub.callMethod) {
          fbqStub.callMethod(...args)
        } else {
          fbqStub.queue?.push(args)
        }
      }
      fbqStub.queue = []
      fbqStub.loaded = true
      fbqStub.version = '2.0'
      fbqStub.push = fbqStub
      window.fbq = fbqStub
      window._fbq = fbqStub
    }
    injectExternalScript('https://connect.facebook.net/en_US/fbevents.js', 'd4u-pixel-meta')
    window.fbq('init', channels.meta.pixel_id)
    loadedChannels.push('meta')
  }

  // Pinterest Tag
  if (channels.pinterest?.enabled && channels.pinterest.tag_id && /^\d{6,20}$/.test(channels.pinterest.tag_id)) {
    if (!window.pintrk) {
      const pintrkStub: NonNullable<Window['pintrk']> = function (...args: unknown[]) {
        pintrkStub.queue?.push(args)
      }
      pintrkStub.queue = []
      pintrkStub.version = '3.0'
      window.pintrk = pintrkStub
    }
    injectExternalScript('https://s.pinimg.com/ct/core.js', 'd4u-pixel-pinterest')
    window.pintrk('load', channels.pinterest.tag_id)
    loadedChannels.push('pinterest')
  }

  // TikTok Pixel
  if (channels.tiktok?.enabled && channels.tiktok.pixel_id && /^[A-Z0-9]{8,32}$/i.test(channels.tiktok.pixel_id)) {
    injectExternalScript(
      `https://analytics.tiktok.com/i18n/pixel/events.js?sdkid=${encodeURIComponent(channels.tiktok.pixel_id)}&lib=ttq`,
      'd4u-pixel-tiktok'
    )
    loadedChannels.push('tiktok')
  }

  // Microsoft Clarity
  if (channels.clarity?.enabled && channels.clarity.project_id && /^[a-z0-9]{6,20}$/i.test(channels.clarity.project_id)) {
    window.clarity = window.clarity || function (...args: unknown[]) {
      const fn = window.clarity as ((...a: unknown[]) => void) & { q?: unknown[][] }
      fn.q = fn.q || []
      fn.q.push(args)
    }
    injectExternalScript(
      `https://www.clarity.ms/tag/${encodeURIComponent(channels.clarity.project_id)}`,
      'd4u-pixel-clarity'
    )
    loadedChannels.push('clarity')
  }

  // Restricted GTM container
  if (channels.gtm_restricted?.enabled && channels.gtm_restricted.container_id && /^GTM-[A-Z0-9]{4,16}$/i.test(channels.gtm_restricted.container_id)) {
    window.dataLayer = window.dataLayer || []
    window.dataLayer.push({ 'gtm.start': Date.now(), event: 'gtm.js' })
    injectExternalScript(
      `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(channels.gtm_restricted.container_id)}`,
      'd4u-pixel-gtm'
    )
    loadedChannels.push('gtm_restricted')
  }
}

export function trackLpEvent(input: TrackLpEventInput): string {
  const status = runtimeStatus
  const pageKey = typeof window !== 'undefined' ? window.location.pathname : input.slug || 'index'
  if (input.event_name === 'page_view') {
    const existingEventId = reportedPageViewEventIds.get(pageKey)
    if (existingEventId) {
      return existingEventId
    }
  }

  const eventId = buildDeterministicEventId(input, status?.anonymousId ?? null)
  if (input.event_name === 'page_view') {
    reportedPageViewEventIds.set(pageKey, eventId)
  }
  const metadata: Record<string, string> = {}
  if (input.placement && /^[a-z][a-z0-9_-]{0,63}$/.test(input.placement)) {
    metadata.placement = input.placement
  }
  if (input.channel && /^[a-z][a-z0-9_-]{0,32}$/.test(input.channel)) {
    metadata.channel = input.channel
  }
  if (input.product_handle && /^[a-z0-9][\w.-]*$/i.test(input.product_handle)) {
    metadata.product_handle = input.product_handle
  }
  if (input.lead_type && /^[a-z][a-z0-9_-]{0,63}$/.test(input.lead_type)) {
    metadata.lead_type = input.lead_type
  }
  if (input.event_name === 'open_contact_widget') {
    metadata.action = input.action ?? 'widget_open'
  }
  metadata.page_type = 'landing_page'

  if (!status || status.previewBlocked) {
    status?.recordedEvents.push({
      event_id: eventId,
      event_name: input.event_name,
      sent: false,
      timestamp: new Date().toISOString(),
      metadata,
    })
    console.debug('[365D4U LP Tracking][preview-blocked]', input.event_name, { event_id: eventId, metadata })
    return eventId
  }

  // Browser pixel dispatch (production only)
  try {
    if (window.gtag) {
      window.gtag('event', input.event_name, {
        event_id: eventId,
        ...metadata,
      })
    }
    if (window.fbq && input.event_name === 'open_contact_widget') {
      window.fbq('trackCustom', 'OpenContactWidget', metadata, { eventID: eventId })
    } else if (window.fbq) {
      const metaEvent =
        input.event_name === 'lead'
          ? 'Lead'
          : input.event_name === 'contact'
            ? 'Contact'
            : input.event_name === 'view_item'
              ? 'ViewContent'
              : 'PageView'
      window.fbq('track', metaEvent, metadata, { eventID: eventId })
    }
    if (window.pintrk) {
      const pinEvent =
        input.event_name === 'lead' || input.event_name === 'contact' ? 'lead' : 'pagevisit'
      window.pintrk('track', pinEvent, { event_id: eventId, ...metadata })
    }
    if (window.ttq) {
      if (input.event_name === 'page_view') {
        window.ttq.page?.()
      } else if (window.ttq.track) {
        const ttEvent =
          input.event_name === 'lead' ? 'SubmitForm' : input.event_name === 'contact' ? 'Contact' : 'ViewContent'
        window.ttq.track(ttEvent, { event_id: eventId, ...metadata })
      }
    }
  } catch {
    // Isolate third-party pixel errors
  }

  // First-party event reporting to Store Tracking API (production only)
  const payload = {
    event_id: eventId,
    event_name: input.event_name,
    source: 'web' as const,
    event_time: new Date().toISOString(),
    page_url: `${window.location.origin}${window.location.pathname}`,
    attribution: {
      anonymous_id: status.anonymousId,
      ...status.attribution,
    },
    metadata,
  }

  status.recordedEvents.push({
    event_id: eventId,
    event_name: input.event_name,
    sent: true,
    timestamp: payload.event_time,
    metadata,
  })

  const serializedPayload = JSON.stringify(payload)
  const tryEventBeacon = () => {
    if (input.event_name !== 'contact' && input.event_name !== 'open_contact_widget') return
    try {
      navigator.sendBeacon?.(status.eventsEndpoint, new Blob([serializedPayload], { type: 'application/json' }))
    } catch {
      // Best-effort unload fallback
    }
  }
  try {
    void fetch(status.eventsEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: serializedPayload,
      keepalive: true,
      credentials: 'same-origin',
    }).catch(() => {
      tryEventBeacon()
    })
  } catch {
    tryEventBeacon()
  }

  sendLpBehaviorEvent(input, status)

  return eventId
}

function bindDeclarativeLpEvents(slug: string): void {
  document.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null
    const cta = target?.closest<HTMLElement>('[data-d4u-cta]')
    if (!cta) return
    const ctaId = cta.getAttribute('data-d4u-cta') || 'lp_cta'
    const rawEvent = cta.getAttribute('data-d4u-event') as LpStandardEventName | null
    const eventName: LpStandardEventName =
      rawEvent && ['page_view', 'view_item', 'contact', 'lead', 'add_to_wishlist', 'open_contact_widget'].includes(rawEvent)
        ? rawEvent
        : 'lead'
    trackLpEvent({
      event_name: eventName,
      slug,
      cta_id: ctaId,
      action: cta.getAttribute('data-d4u-action') === 'more_options' ? 'more_options' : undefined,
      placement: cta.getAttribute('data-d4u-placement') || 'custom_process',
      channel: cta.getAttribute('data-d4u-channel') || undefined,
      product_handle: cta.getAttribute('data-d4u-product-handle') || undefined,
      lead_type: eventName === 'lead' ? 'custom_inquiry' : undefined,
      destination: cta.getAttribute('href') || undefined,
    })
  })

  document.addEventListener('submit', (event) => {
    const form = (event.target as HTMLElement | null)?.closest<HTMLFormElement>('[data-d4u-inquiry-form]')
    if (!form) return
    trackLpEvent({
      event_name: 'lead',
      slug,
      cta_id: form.getAttribute('data-d4u-inquiry-form') || 'lp_form',
      placement: form.getAttribute('data-d4u-placement') || 'custom_process',
      lead_type: 'custom_inquiry',
    })
  })
}

export function initLpTracking(options?: {
  slug?: string
  configUrl?: string
  eventsUrl?: string
  behaviorUrl?: string
  allowedHosts?: string
  disabled?: boolean
}): LpTrackingRuntimeStatus | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null
  if (initialized && runtimeStatus) return runtimeStatus
  initialized = true

  const slug = options?.slug || window.location.pathname.replace(/^\/lp\/?/, '').replace(/\/+$/, '') || 'index'
  const configEndpoint = options?.configUrl || '/api/store/tracking/config'
  const eventsEndpoint = options?.eventsUrl || '/api/tracking/events'
  const behaviorEndpoint = options?.behaviorUrl || '/api/tracking/behavior'

  // Always capture first-party same-domain attribution cookies (_d4u_aid & _d4u_attr) unless explicitly disabled
  const { anonymousId, attribution } = options?.disabled
    ? { anonymousId: null, attribution: {} }
    : captureFirstPartyAttribution()
  const gate = options?.disabled
    ? { previewBlocked: true, reason: 'page_tracking_disabled' }
    : evaluateTrackingGate(window.location.hostname, window.location.search, options?.allowedHosts)

  runtimeStatus = {
    mode: gate.previewBlocked ? 'preview_blocked' : 'production',
    reason: gate.reason,
    hostname: window.location.hostname,
    previewBlocked: gate.previewBlocked,
    anonymousId,
    attribution,
    loadedChannels: [],
    configEndpoint,
    eventsEndpoint,
    behaviorEndpoint,
    recordedEvents: [],
  }

  window.__d4uLpTrackingStatus = runtimeStatus
  window.__d4uTrackLpEvent = trackLpEvent

  bindDeclarativeLpEvents(slug)

  if (gate.previewBlocked) {
    console.debug('[365D4U LP Tracking] Preview zero-tracking gate active:', {
      reason: gate.reason,
      hostname: window.location.hostname,
      anonymousId,
      attribution,
    })
    return runtimeStatus
  }

  // Production / allowlisted domain: dynamically fetch public tracking config & load enabled pixels
  void fetch(configEndpoint, {
    method: 'GET',
    credentials: 'same-origin',
    cache: 'no-store',
  })
    .then(async (res) => {
      if (!res.ok) return null
      return (await res.json()) as StoreTrackingPublicConfig
    })
    .then((config) => {
      if (!config || !config.channels || !runtimeStatus) return
      activeConfig = config
      injectSiteVerifications(config.site_verifications)
      loadEnabledPixels(config, runtimeStatus.loadedChannels)
      trackLpEvent({ event_name: 'page_view', slug, placement: 'custom_process' })

      const lastTouch = runtimeStatus.attribution.last_touch ?? runtimeStatus.attribution.first_touch
      const fallbackQuery: TrackingRuleQuery = {}
      if (lastTouch) {
        for (const key of [
          'utm_source',
          'utm_medium',
          'utm_campaign',
          'campaign_id',
          'adset_id',
          'ad_id',
          'platform',
        ] as const) {
          const val = lastTouch[key]
          if (typeof val === 'string' && val.trim()) fallbackQuery[key] = val.trim()
        }
      }
      activeRulesHandle?.destroy()
      activeRulesHandle = mountLpTrackingRulesEngine({
        rules: Array.isArray(config.rules) ? config.rules : [],
        url: window.location.href,
        origin: window.location.origin,
        fallbackQuery,
        eventsEndpoint,
      })
    })
    .catch(() => {
      // Never break page UX if tracking config endpoint is temporarily unreachable
    })

  return runtimeStatus
}

export function getLoadedTrackingConfig(): StoreTrackingPublicConfig | null {
  return activeConfig
}
