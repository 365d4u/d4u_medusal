import {
  inquiryAdId,
  inquiryPath,
  type SiteBehaviorEvent,
} from '../../../../../packages/contracts/src/inquiry-tracking.ts'
import { isStorefrontPreviewPath } from '../preview-orders-path.ts'
import { getAttributionSnapshot, isAttributionRevokedOrIsolated } from './attribution.ts'

export const SITE_BEHAVIOR_ENDPOINT = '/api/tracking/behavior'
export const SITE_BEHAVIOR_STORAGE_KEY = 'd4u_site_behavior_visit_v2'
export const SITE_BEHAVIOR_PAGE_VERSION = 'v2'
export const SITE_BEHAVIOR_SESSION_IDLE_MS = 30 * 60 * 1000
export const SITE_BEHAVIOR_MODULE_DWELL_MS = 1000
export const SITE_BEHAVIOR_MODULE_VISIBLE_RATIO = 0.5

const SENSITIVE_PATH_PATTERN =
  /\/(?:checkout|pay|payit|account|auth|reset-password|preview|invoices|payment-cards|share-collection|track|sms-consent)(?:\/|$)/i
const FORBIDDEN_TOKEN_PATTERN =
  /(?:^|[-_/])(?:cus|customer|secret|token|password|bearer|sk|pk|rk|ghp|github_pat|api[_-]?key|access[_-]?token)(?:[-_/]|$)|(?:\d[-_]?){9,}|(?:^|\/)[a-z0-9_-]{43}(?:\/|$)|AKIA[A-Z0-9]{16}/i
const UUID_PATTERN = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const UNDERSCORE_UUID_PATTERN = /^[a-f0-9]{8}(?:_[a-f0-9]{4}){3}_[a-f0-9]{12}$/i
const LABEL_PATTERN = /^[a-z0-9][a-z0-9_-]{0,95}$/i
const VERSION_PATTERN = /^[a-z0-9][a-z0-9._-]{0,47}$/i

const AD_SIGNAL_QUERY_KEYS = [
  'ad_account_id',
  'ad_id',
  'adset_id',
  'campaign_id',
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_content',
  'utm_term',
  'fbclid',
  'gclid',
  'gbraid',
  'wbraid',
  'ttclid',
  'msclkid',
  'epik',
] as const

export type BehaviorEnvironment = 'production' | 'test'
export type BehaviorChannel = NonNullable<SiteBehaviorEvent['channel']>
export type BehaviorTargetType = NonNullable<SiteBehaviorEvent['target_type']>
export type BehaviorContactHint = 'live_stream' | 'video'

export interface ContactTargetClassification {
  event_name: 'inquiry_click' | 'contact_other'
  action: 'click' | 'open_panel' | 'copy'
  channel: BehaviorChannel
  target_type: BehaviorTargetType
}

export interface FrozenAdFields {
  ad_account_id?: string
  ad_id?: string
  adset_id?: string
  campaign_id?: string
  utm_source?: string
  utm_medium?: string
  utm_campaign?: string
  utm_content?: string
  utm_term?: string
}

export interface BehaviorVisitState {
  session_id: string
  landing_page: string
  current_page: string
  sequence: number
  last_activity_ms: number
  next_page_emitted: boolean
  visit_kind: 'ad' | 'organic'
  ad_source_fingerprint: string
  frozen_ad: FrozenAdFields
}

export interface BehaviorStorageAdapter {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export interface BehaviorTransportOptions {
  endpoint?: string
  fetchImpl?: typeof fetch
  sendBeaconImpl?: (url: string, data?: BodyInit | null) => boolean
  environment?: BehaviorEnvironment
  analyticsConsent?: boolean
  anonymousId?: string | null
  storage?: BehaviorStorageAdapter | null
  nowMs?: () => number
  onEvent?: (event: SiteBehaviorEvent) => void
}

export interface BehaviorNavigationInput extends BehaviorTransportOptions {
  pathname: string
  search?: string
  referrer?: string
  origin?: string
  pageVersion?: string
  isHistoryTraversal?: boolean
  isDocumentEntry?: boolean
  navigationType?: 'navigate' | 'reload' | 'back_forward' | 'prerender' | 'replace'
}

export interface ContactLinkBehaviorInput extends BehaviorTransportOptions {
  /** Only the authenticated Order Support Chat button opens this drawer. */
  opensLiveChatDrawer?: boolean
  href?: string | null
  targetHint?: BehaviorContactHint | null
  placement?: string | null
  pathname?: string | null
  pageVersion?: string
  domEvent?: Event | { nativeEvent?: Event } | null
  eventKey?: string | null
}

export interface ContactOtherBehaviorInput extends BehaviorTransportOptions {
  placement?: string | null
  pathname?: string | null
  pageVersion?: string
  domEvent?: Event | { nativeEvent?: Event } | null
  eventKey?: string | null
}

export interface ModuleViewBehaviorInput extends BehaviorTransportOptions {
  componentId: string
  pathname?: string | null
  pageVersion?: string
}

export function isBehaviorSensitivePath(rawPath: string | null | undefined): boolean {
  if (typeof rawPath !== 'string') return true
  const trimmed = rawPath.trim()
  if (!trimmed) return true
  let pathname = trimmed
  if (!pathname.startsWith('/')) {
    try {
      pathname = new URL(pathname).pathname
    } catch {
      return true
    }
  } else {
    pathname = pathname.split(/[?#]/, 1)[0] ?? ''
  }
  if (!pathname) return true
  if (isStorefrontPreviewPath(pathname) || SENSITIVE_PATH_PATTERN.test(pathname)) {
    return true
  }
  try {
    const decoded = decodeURIComponent(pathname)
    if (isStorefrontPreviewPath(decoded) || SENSITIVE_PATH_PATTERN.test(decoded)) {
      return true
    }
  } catch {
    return true
  }
  try {
    inquiryPath(pathname)
    return false
  } catch {
    return true
  }
}

export function normalizeBehaviorPath(rawPath: string | null | undefined): string | null {
  if (isBehaviorSensitivePath(rawPath)) return null
  try {
    return inquiryPath(rawPath!)
  } catch {
    return null
  }
}

function safeBehaviorLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed || !LABEL_PATTERN.test(trimmed) || FORBIDDEN_TOKEN_PATTERN.test(trimmed)) {
    return undefined
  }
  return trimmed
}

function safeBehaviorAdId(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  try {
    return inquiryAdId(trimmed)
  } catch {
    return undefined
  }
}

export function safeBehaviorComponentId(raw: unknown, fallback = 'unknown'): string {
  if (typeof raw === 'string') {
    const normalized = raw
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^[^a-z0-9]+/, '')
      .slice(0, 96)
    const valid = safeBehaviorLabel(normalized)
    if (valid) return valid
  }
  return safeBehaviorLabel(fallback) ?? 'unknown'
}

function safeBehaviorVersion(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (
      trimmed &&
      VERSION_PATTERN.test(trimmed) &&
      !FORBIDDEN_TOKEN_PATTERN.test(trimmed) &&
      !/\d+\.\d+\.\d+\.\d+/.test(trimmed)
    ) {
      return trimmed
    }
  }
  return SITE_BEHAVIOR_PAGE_VERSION
}

function safeBehaviorOpaqueId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (UUID_PATTERN.test(trimmed)) return trimmed
  if (UNDERSCORE_UUID_PATTERN.test(trimmed)) {
    return trimmed.replaceAll('_', '-')
  }
  return safeBehaviorLabel(trimmed) ?? null
}

export function generateBehaviorUuid(): string {
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    const id = cryptoObj.randomUUID()
    if (UUID_PATTERN.test(id)) return id
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    cryptoObj.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
  }
  const part = (len: number) =>
    Math.floor(Math.random() * 16 ** len)
      .toString(16)
      .padStart(len, '0')
  return `${part(8)}-${part(4)}-4${part(3)}-a${part(3)}-${part(8)}${part(4)}`
}

export function resolveBehaviorEnvironment(
  override?: BehaviorEnvironment,
  env?: Record<string, string | undefined>
): BehaviorEnvironment {
  if (override === 'production' || override === 'test') return override
  const configured =
    env?.NEXT_PUBLIC_BUSINESS_ENVIRONMENT ??
    (typeof process !== 'undefined'
      ? process.env.NEXT_PUBLIC_BUSINESS_ENVIRONMENT
      : undefined)
  if (configured === 'production' || configured === 'test') {
    return configured
  }
  if (typeof window !== 'undefined') {
    const host = (window.location?.hostname ?? '').toLowerCase()
    if (host === 'www.365d4u.com' || host === '365d4u.com') {
      return 'production'
    }
  }
  return 'test'
}

export function isBehaviorPrivacyOptedOut(analyticsConsent?: boolean): boolean {
  if (analyticsConsent === false) return true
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
    const win = window as Window & {
      doNotTrack?: string | null
      __d4uConsent?: { analytics?: boolean }
    }
    if (win.doNotTrack === '1' || win.__d4uConsent?.analytics === false) {
      return true
    }
  }
  return false
}

function hostMatches(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith('.' + domain)
}

function inferPlatformChannelFromUrl(url: URL | null): BehaviorChannel {
  if (!url) return 'unknown'
  const hostname = url.hostname.toLowerCase()
  if (hostMatches(hostname, 'instagram.com') || hostname === 'ig.me') return 'instagram'
  if (hostMatches(hostname, 'messenger.com') || hostname === 'm.me') return 'messenger'
  if (hostMatches(hostname, 'wa.me') || hostMatches(hostname, 'whatsapp.com')) return 'whatsapp'
  if (
    hostMatches(hostname, 'tiktok.com') ||
    hostMatches(hostname, 'youtube.com') ||
    hostname === 'youtu.be' ||
    hostMatches(hostname, 'facebook.com') ||
    hostname === 'fb.watch' ||
    hostMatches(hostname, 'twitch.tv') ||
    hostMatches(hostname, 'whatnot.com')
  ) {
    return 'social'
  }
  return 'unknown'
}

/**
 * Strictly classifies a contact link click from its verified `href` and explicit
 * non-chat target hint (e.g. `StatementVideo` livestream widget).
 * NEVER infers `direct_chat` from button labels, platform names, or channel props.
 */
export function classifyContactLinkTarget(input: {
  href?: string | null
  targetHint?: BehaviorContactHint | null
  placement?: string | null
}): ContactTargetClassification {
  const rawHref = typeof input.href === 'string' ? input.href.trim() : ''
  let parsed: URL | null = null
  if (rawHref) {
    try {
      parsed = new URL(rawHref)
    } catch {
      parsed = null
    }
  }

  // Explicit livestream widget or explicit livestream/video hint ALWAYS stays out of direct_chat.
  if (input.targetHint === 'live_stream' || input.placement === 'livestream_widget') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: inferPlatformChannelFromUrl(parsed),
      target_type: 'live_stream',
    }
  }
  if (input.targetHint === 'video') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: inferPlatformChannelFromUrl(parsed),
      target_type: 'video',
    }
  }

  if (!parsed) {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'unknown',
      target_type: 'unknown',
    }
  }

  const protocol = parsed.protocol.toLowerCase()
  if (protocol === 'sms:' || protocol === 'imessage:') {
    return {
      event_name: 'inquiry_click',
      action: 'click',
      channel: 'sms',
      target_type: 'direct_chat',
    }
  }
  if (protocol === 'tel:') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'phone',
      target_type: 'phone',
    }
  }
  if (protocol === 'mailto:') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'email',
      target_type: 'email',
    }
  }
  if (protocol !== 'https:' && protocol !== 'http:') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'unknown',
      target_type: 'unknown',
    }
  }

  const hostname = parsed.hostname.toLowerCase()
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/'

  // WhatsApp direct chat: wa.me/<target> or api.whatsapp.com/send (or web.whatsapp.com/send)
  if (hostname === 'wa.me') {
    if (pathname !== '/') {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'whatsapp',
        target_type: 'direct_chat',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'whatsapp',
      target_type: 'unknown',
    }
  }
  if (hostMatches(hostname, 'whatsapp.com')) {
    if (
      (hostname === 'api.whatsapp.com' || hostname === 'web.whatsapp.com') &&
      /^\/send(?:\/|$)/i.test(pathname)
    ) {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'whatsapp',
        target_type: 'direct_chat',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'whatsapp',
      target_type: 'unknown',
    }
  }

  // Instagram: only ig.me/m/... or instagram.com/direct/... is verified direct_chat
  if (hostname === 'ig.me') {
    if (/^\/m\/[^/]+/i.test(pathname)) {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'instagram',
        target_type: 'direct_chat',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'instagram',
      target_type: 'unknown',
    }
  }
  if (hostMatches(hostname, 'instagram.com')) {
    if (/^\/direct(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'instagram',
        target_type: 'direct_chat',
      }
    }
    if (/\/live(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'instagram',
        target_type: 'live_stream',
      }
    }
    if (/^\/(?:reel|reels|tv)(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'instagram',
        target_type: 'video',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'instagram',
      target_type: 'social_profile',
    }
  }

  // Messenger: only m.me/<target>, messenger.com/t/<target>, or facebook.com/messages/t/<target>
  if (hostname === 'm.me') {
    if (pathname !== '/') {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'messenger',
        target_type: 'direct_chat',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'messenger',
      target_type: 'unknown',
    }
  }
  if (hostMatches(hostname, 'messenger.com')) {
    if (/^\/t\/[^/]+/i.test(pathname)) {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'messenger',
        target_type: 'direct_chat',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'messenger',
      target_type: 'unknown',
    }
  }

  // Facebook (Messenger thread vs live vs video vs profile/post)
  if (hostname === 'fb.watch') {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'video',
    }
  }
  if (hostMatches(hostname, 'facebook.com')) {
    if (/^\/messages\/t\/[^/]+/i.test(pathname)) {
      return {
        event_name: 'inquiry_click',
        action: 'click',
        channel: 'messenger',
        target_type: 'direct_chat',
      }
    }
    if (/\/live(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'live_stream',
      }
    }
    if (/^\/(?:videos|watch|reel)(?:\/|$)|\/videos(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'video',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    }
  }

  // TikTok (live vs video vs profile)
  if (hostMatches(hostname, 'tiktok.com')) {
    if (hostname === 'live.tiktok.com' || /\/live(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'live_stream',
      }
    }
    if (/\/video\/[^/]+/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'video',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    }
  }

  // YouTube (live vs video vs channel/profile)
  if (hostname === 'youtu.be' || hostMatches(hostname, 'youtube.com')) {
    if (/^\/live(?:\/|$)|\/live(?:\/|$)/i.test(pathname)) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'live_stream',
      }
    }
    if (
      hostname === 'youtu.be' ||
      /^\/(?:watch|shorts|embed)(?:\/|$)/i.test(pathname)
    ) {
      return {
        event_name: 'contact_other',
        action: 'click',
        channel: 'social',
        target_type: 'video',
      }
    }
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'social_profile',
    }
  }

  // Dedicated livestream platforms
  if (hostMatches(hostname, 'twitch.tv') || hostMatches(hostname, 'whatnot.com')) {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'social',
      target_type: 'live_stream',
    }
  }

  // Direct video assets
  if (/\.(?:mp4|webm|m3u8|mov)$/i.test(pathname)) {
    return {
      event_name: 'contact_other',
      action: 'click',
      channel: 'unknown',
      target_type: 'video',
    }
  }

  return {
    event_name: 'contact_other',
    action: 'click',
    channel: 'unknown',
    target_type: 'unknown',
  }
}

export function classifyPanelOpenBehavior(): ContactTargetClassification {
  return {
    event_name: 'contact_other',
    action: 'open_panel',
    channel: 'unknown',
    target_type: 'panel_open',
  }
}

export function classifyCopyContactBehavior(): ContactTargetClassification {
  return {
    event_name: 'contact_other',
    action: 'copy',
    channel: 'unknown',
    target_type: 'copy',
  }
}

// --- Session / Visit State & Frozen Attribution ---

interface ParsedIncomingAdSignal {
  hasAdSignal: boolean
  fingerprint: string
  fields: FrozenAdFields
}

function parseIncomingAdSignal(search?: string): ParsedIncomingAdSignal {
  if (!search) {
    return { hasAdSignal: false, fingerprint: '', fields: {} }
  }
  const rawSearch = search.startsWith('?') ? search.slice(1) : search
  if (!rawSearch) {
    return { hasAdSignal: false, fingerprint: '', fields: {} }
  }
  const params = new URLSearchParams(rawSearch)
  const lowerMap = new Map<string, string[]>()
  for (const [k, v] of params.entries()) {
    const lower = k.trim().toLowerCase()
    const trimmed = v.trim()
    if (!trimmed) continue
    const list = lowerMap.get(lower) ?? []
    list.push(trimmed)
    lowerMap.set(lower, list)
  }

  const uniqueParam = (key: string): string | undefined => {
    const values = lowerMap.get(key)
    if (!values || values.length === 0) return undefined
    const unique = Array.from(new Set(values))
    return unique.length === 1 ? unique[0] : undefined
  }

  const fingerprintParts: Array<[string, string]> = []
  for (const key of AD_SIGNAL_QUERY_KEYS) {
    const values = lowerMap.get(key)
    if (values && values.length > 0) {
      fingerprintParts.push([key, values.join('|')])
    }
  }

  if (fingerprintParts.length === 0) {
    return { hasAdSignal: false, fingerprint: '', fields: {} }
  }

  const fields: FrozenAdFields = {}
  const adAccountId = safeBehaviorAdId(uniqueParam('ad_account_id'))
  if (adAccountId) fields.ad_account_id = adAccountId
  const adId = safeBehaviorAdId(uniqueParam('ad_id'))
  if (adId) fields.ad_id = adId
  const adsetId = safeBehaviorAdId(uniqueParam('adset_id'))
  if (adsetId) fields.adset_id = adsetId
  const campaignId = safeBehaviorAdId(uniqueParam('campaign_id'))
  if (campaignId) fields.campaign_id = campaignId
  const utmSource = safeBehaviorLabel(uniqueParam('utm_source'))
  if (utmSource) fields.utm_source = utmSource
  const utmMedium = safeBehaviorLabel(uniqueParam('utm_medium'))
  if (utmMedium) fields.utm_medium = utmMedium
  const utmCampaign = safeBehaviorLabel(uniqueParam('utm_campaign'))
  if (utmCampaign) fields.utm_campaign = utmCampaign
  const utmContent = safeBehaviorAdId(uniqueParam('utm_content'))
  if (utmContent) fields.utm_content = utmContent
  const utmTerm = safeBehaviorLabel(uniqueParam('utm_term'))
  if (utmTerm) fields.utm_term = utmTerm

  return {
    hasAdSignal: true,
    fingerprint: JSON.stringify(fingerprintParts),
    fields,
  }
}

function isSameOriginReferrer(referrer?: string, origin?: string): boolean {
  if (!referrer || !origin) return false
  try {
    return new URL(referrer).origin === new URL(origin).origin
  } catch {
    return false
  }
}

interface CollectorRuntimeState {
  visit: BehaviorVisitState | null
  lastNavHref: string | null
  initialEntryProcessed: boolean
  domEventKeys: WeakMap<Event, string>
  recentEventKeys: Set<string>
}

const BEHAVIOR_STATE_SYMBOL = Symbol.for('d4u.web.tracking.siteBehaviorState')

function getCollectorState(): CollectorRuntimeState {
  const g = globalThis as Record<symbol, CollectorRuntimeState | undefined>
  if (!g[BEHAVIOR_STATE_SYMBOL]) {
    g[BEHAVIOR_STATE_SYMBOL] = {
      visit: null,
      lastNavHref: null,
      initialEntryProcessed: false,
      domEventKeys: new WeakMap(),
      recentEventKeys: new Set(),
    }
  }
  return g[BEHAVIOR_STATE_SYMBOL]!
}

export function resetSiteBehaviorCollectorForTests(): void {
  const state = getCollectorState()
  state.visit = null
  state.lastNavHref = null
  state.initialEntryProcessed = false
  state.domEventKeys = new WeakMap()
  state.recentEventKeys.clear()
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(SITE_BEHAVIOR_STORAGE_KEY)
    }
  } catch {
    // Ignore storage errors in tests.
  }
}

export function getActiveBehaviorVisitForTests(): BehaviorVisitState | null {
  return getCollectorState().visit
}

function getStorage(override?: BehaviorStorageAdapter | null): BehaviorStorageAdapter | null {
  if (override !== undefined) return override
  try {
    if (typeof sessionStorage !== 'undefined') return sessionStorage
  } catch {
    return null
  }
  return null
}

function loadVisitState(storage: BehaviorStorageAdapter | null): BehaviorVisitState | null {
  const runtime = getCollectorState()
  if (runtime.visit) return runtime.visit
  if (!storage) return null
  try {
    const raw = storage.getItem(SITE_BEHAVIOR_STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<BehaviorVisitState>
    const sessionId = safeBehaviorOpaqueId(parsed.session_id)
    const landingPage = normalizeBehaviorPath(parsed.landing_page)
    const currentPage = normalizeBehaviorPath(parsed.current_page)
    if (
      !sessionId ||
      !landingPage ||
      !currentPage ||
      typeof parsed.sequence !== 'number' ||
      !Number.isSafeInteger(parsed.sequence) ||
      parsed.sequence < 0 ||
      typeof parsed.last_activity_ms !== 'number' ||
      !Number.isFinite(parsed.last_activity_ms)
    ) {
      return null
    }
    const visitKind = parsed.visit_kind === 'ad' ? 'ad' : 'organic'
    const frozenAd: FrozenAdFields = {}
    if (visitKind === 'ad' && parsed.frozen_ad && typeof parsed.frozen_ad === 'object') {
      const f = parsed.frozen_ad as Record<string, unknown>
      const adAccountId = safeBehaviorAdId(f.ad_account_id)
      if (adAccountId) frozenAd.ad_account_id = adAccountId
      const adId = safeBehaviorAdId(f.ad_id)
      if (adId) frozenAd.ad_id = adId
      const adsetId = safeBehaviorAdId(f.adset_id)
      if (adsetId) frozenAd.adset_id = adsetId
      const campaignId = safeBehaviorAdId(f.campaign_id)
      if (campaignId) frozenAd.campaign_id = campaignId
      const utmSource = safeBehaviorLabel(f.utm_source)
      if (utmSource) frozenAd.utm_source = utmSource
      const utmMedium = safeBehaviorLabel(f.utm_medium)
      if (utmMedium) frozenAd.utm_medium = utmMedium
      const utmCampaign = safeBehaviorLabel(f.utm_campaign)
      if (utmCampaign) frozenAd.utm_campaign = utmCampaign
      const utmContent = safeBehaviorAdId(f.utm_content)
      if (utmContent) frozenAd.utm_content = utmContent
      const utmTerm = safeBehaviorLabel(f.utm_term)
      if (utmTerm) frozenAd.utm_term = utmTerm
    }
    const loaded: BehaviorVisitState = {
      session_id: sessionId,
      landing_page: landingPage,
      current_page: currentPage,
      sequence: parsed.sequence,
      last_activity_ms: parsed.last_activity_ms,
      next_page_emitted: Boolean(parsed.next_page_emitted),
      visit_kind: visitKind,
      ad_source_fingerprint:
        visitKind === 'ad' && typeof parsed.ad_source_fingerprint === 'string'
          ? parsed.ad_source_fingerprint
          : '',
      frozen_ad: visitKind === 'ad' ? frozenAd : {},
    }
    runtime.visit = loaded
    return loaded
  } catch {
    return null
  }
}

function saveVisitState(visit: BehaviorVisitState, storage: BehaviorStorageAdapter | null): void {
  getCollectorState().visit = visit
  if (!storage) return
  try {
    storage.setItem(SITE_BEHAVIOR_STORAGE_KEY, JSON.stringify(visit))
  } catch {
    // Private browsing or quota errors keep in-memory state working cleanly.
  }
}

function resolveAnonymousIdForBehavior(
  override: string | null | undefined,
  visit: BehaviorVisitState,
  componentId?: string
): string | undefined {
  let raw: string | null | undefined = override
  if (raw === undefined) {
    try {
      if (isAttributionRevokedOrIsolated()) return undefined
      raw = getAttributionSnapshot().anonymous_id
    } catch {
      raw = null
    }
  }
  const clean = safeBehaviorOpaqueId(raw)
  if (!clean) return undefined
  const disallowed = new Set<string>(
    [
      visit.frozen_ad.ad_id,
      visit.frozen_ad.ad_account_id,
      componentId,
      ...visit.landing_page.split('/'),
      ...visit.current_page.split('/'),
    ].filter((v): v is string => Boolean(v))
  )
  return disallowed.has(clean) ? undefined : clean
}

function resolveDomEventKey(
  domEvent?: Event | { nativeEvent?: Event } | null,
  explicitKey?: string | null
): string {
  const safeExplicit = safeBehaviorOpaqueId(explicitKey)
  if (safeExplicit) return safeExplicit
  const nativeEvent: Event | undefined =
    domEvent && typeof domEvent === 'object'
      ? 'nativeEvent' in domEvent && domEvent.nativeEvent
        ? domEvent.nativeEvent
        : (domEvent as Event)
      : undefined
  if (nativeEvent) {
    const runtime = getCollectorState()
    const existing = runtime.domEventKeys.get(nativeEvent)
    if (existing) return existing
    const created = generateBehaviorUuid()
    runtime.domEventKeys.set(nativeEvent, created)
    return created
  }
  return generateBehaviorUuid()
}

function buildBehaviorEvent(params: {
  visit: BehaviorVisitState
  event_name: SiteBehaviorEvent['event_name']
  event_key: string
  occurredAtMs: number
  pageVersion?: string
  component_id?: string
  action?: SiteBehaviorEvent['action']
  channel?: BehaviorChannel
  target_type?: BehaviorTargetType
  environment?: BehaviorEnvironment
  anonymousId?: string | null
}): SiteBehaviorEvent {
  const { visit } = params
  visit.sequence += 1
  visit.last_activity_ms = params.occurredAtMs
  const anonymousId = resolveAnonymousIdForBehavior(
    params.anonymousId,
    visit,
    params.component_id
  )
  const isContactEvent =
    params.event_name === 'inquiry_click' || params.event_name === 'contact_other'

  return {
    environment: resolveBehaviorEnvironment(params.environment),
    event_key: params.event_key,
    event_name: params.event_name,
    occurred_at: new Date(params.occurredAtMs).toISOString(),
    ...(anonymousId ? { anonymous_id: anonymousId } : {}),
    session_id: visit.session_id,
    sequence: visit.sequence,
    landing_page: visit.landing_page,
    page_path: visit.current_page,
    page_version: safeBehaviorVersion(params.pageVersion),
    ...(params.component_id ? { component_id: params.component_id } : {}),
    ...(params.action ? { action: params.action } : {}),
    ...(isContactEvent && params.channel ? { channel: params.channel } : {}),
    ...(isContactEvent && params.target_type ? { target_type: params.target_type } : {}),
    visit_kind: visit.visit_kind,
    ...(visit.visit_kind === 'ad' ? visit.frozen_ad : {}),
  }
}

function sendBehaviorEvent(
  event: SiteBehaviorEvent,
  options: BehaviorTransportOptions = {}
): void {
  try {
    options.onEvent?.(event)
  } catch {
    // Never let observer callbacks break transport.
  }

  const endpoint = options.endpoint ?? SITE_BEHAVIOR_ENDPOINT
  const body = JSON.stringify({ events: [event] })
  const sendBeacon =
    options.sendBeaconImpl ??
    (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
      ? navigator.sendBeacon.bind(navigator)
      : null)

  const tryBeacon = () => {
    if (!sendBeacon) return
    try {
      sendBeacon(endpoint, new Blob([body], { type: 'application/json' }))
    } catch {
      // Best-effort fallback during page unload.
    }
  }

  const fetchImpl =
    options.fetchImpl ??
    (typeof window !== 'undefined' && typeof window.fetch === 'function'
      ? window.fetch.bind(window)
      : null)
  if (!fetchImpl) {
    tryBeacon()
    return
  }

  try {
    void Promise.resolve(
      fetchImpl(endpoint, {
        method: 'POST',
        credentials: 'omit',
        keepalive: true,
        referrerPolicy: 'no-referrer',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body,
      })
    )
      .then((res) => {
        if (res && typeof res.text === 'function') {
          return res.text().catch(() => {})
        }
      })
      .catch(() => {
        tryBeacon()
      })
  } catch {
    tryBeacon()
  }
}

function detectDocumentNavigationType():
  | 'navigate'
  | 'reload'
  | 'back_forward'
  | 'prerender' {
  try {
    if (typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function') {
      const entries = performance.getEntriesByType('navigation')
      const first = entries?.[0] as PerformanceNavigationTiming | undefined
      if (
        first?.type === 'navigate' ||
        first?.type === 'reload' ||
        first?.type === 'back_forward' ||
        first?.type === 'prerender'
      ) {
        return first.type
      }
    }
  } catch {
    // Ignore PerformanceNavigationTiming errors.
  }
  return 'navigate'
}

/**
 * Records a `page_view` and (when entering the second distinct valid public page
 * in the same visit, excluding reloads, query/hash-only changes, and redirects)
 * derives a single `next_page` event.
 */
export function recordBehaviorNavigation(
  input: BehaviorNavigationInput
): SiteBehaviorEvent[] {
  try {
    if (isBehaviorPrivacyOptedOut(input.analyticsConsent)) return []
    const canonicalPath = normalizeBehaviorPath(input.pathname)
    if (!canonicalPath) return []

    const runtime = getCollectorState()
    const storage = getStorage(input.storage)
    const nowMs = (input.nowMs ?? Date.now)()
    const rawSearch = input.search ?? ''
    const isFirstCallInDocument = !runtime.initialEntryProcessed
    const isDocumentEntry = input.isDocumentEntry ?? isFirstCallInDocument
    runtime.initialEntryProcessed = true

    const navigationType =
      input.navigationType ??
      (input.isHistoryTraversal
        ? 'back_forward'
        : isDocumentEntry
          ? detectDocumentNavigationType()
          : 'navigate')

    const hrefKey = `${canonicalPath}${rawSearch}`
    if (!isDocumentEntry && runtime.lastNavHref === hrefKey && navigationType !== 'reload') {
      return []
    }
    runtime.lastNavHref = hrefKey

    const incomingAd = parseIncomingAdSignal(rawSearch)
    const existing = loadVisitState(storage)
    const isIdleExpired =
      existing !== null && nowMs - existing.last_activity_ms >= SITE_BEHAVIOR_SESSION_IDLE_MS
    const isNewAdArrival =
      incomingAd.hasAdSignal &&
      !input.isHistoryTraversal &&
      navigationType !== 'reload' &&
      (existing === null ||
        existing.visit_kind === 'organic' ||
        existing.ad_source_fingerprint !== incomingAd.fingerprint)
    const isOrganicDocumentReturn =
      existing !== null &&
      isDocumentEntry &&
      navigationType === 'navigate' &&
      !incomingAd.hasAdSignal &&
      !isSameOriginReferrer(input.referrer, input.origin)

    const shouldStartNewSession =
      existing === null || isIdleExpired || isNewAdArrival || isOrganicDocumentReturn

    if (shouldStartNewSession) {
      const visitKind = incomingAd.hasAdSignal ? 'ad' : 'organic'
      const freshVisit: BehaviorVisitState = {
        session_id: generateBehaviorUuid(),
        landing_page: canonicalPath,
        current_page: canonicalPath,
        sequence: 0,
        last_activity_ms: nowMs,
        next_page_emitted: false,
        visit_kind: visitKind,
        ad_source_fingerprint: visitKind === 'ad' ? incomingAd.fingerprint : '',
        frozen_ad: visitKind === 'ad' ? incomingAd.fields : {},
      }
      const pageView = buildBehaviorEvent({
        visit: freshVisit,
        event_name: 'page_view',
        event_key: generateBehaviorUuid(),
        occurredAtMs: nowMs,
        pageVersion: input.pageVersion,
        action: 'view',
        environment: input.environment,
        anonymousId: input.anonymousId,
      })
      saveVisitState(freshVisit, storage)
      sendBehaviorEvent(pageView, input)
      return [pageView]
    }

    // Continuing existing session
    const visit = existing
    if (canonicalPath === visit.current_page) {
      // Query/hash-only transition within the same page without new ad signal: ignore.
      if (navigationType !== 'reload') {
        visit.last_activity_ms = nowMs
        saveVisitState(visit, storage)
        return []
      }
      // Page reload: record page_view without triggering next_page or increasing depth.
      const reloadPageView = buildBehaviorEvent({
        visit,
        event_name: 'page_view',
        event_key: generateBehaviorUuid(),
        occurredAtMs: nowMs,
        pageVersion: input.pageVersion,
        action: 'view',
        environment: input.environment,
        anonymousId: input.anonymousId,
      })
      saveVisitState(visit, storage)
      sendBehaviorEvent(reloadPageView, input)
      return [reloadPageView]
    }

    // Distinct valid public page within the same session
    visit.current_page = canonicalPath
    const emitted: SiteBehaviorEvent[] = []
    const pageView = buildBehaviorEvent({
      visit,
      event_name: 'page_view',
      event_key: generateBehaviorUuid(),
      occurredAtMs: nowMs,
      pageVersion: input.pageVersion,
      action: 'view',
      environment: input.environment,
      anonymousId: input.anonymousId,
    })
    emitted.push(pageView)

    if (
      !visit.next_page_emitted &&
      canonicalPath !== visit.landing_page &&
      navigationType !== 'reload' &&
      navigationType !== 'replace'
    ) {
      visit.next_page_emitted = true
      const nextPage = buildBehaviorEvent({
        visit,
        event_name: 'next_page',
        event_key: generateBehaviorUuid(),
        occurredAtMs: nowMs,
        pageVersion: input.pageVersion,
        action: 'navigate',
        environment: input.environment,
        anonymousId: input.anonymousId,
      })
      emitted.push(nextPage)
    }

    saveVisitState(visit, storage)
    for (const evt of emitted) {
      sendBehaviorEvent(evt, input)
    }
    return emitted
  } catch {
    return []
  }
}

function ensureActiveVisitForPage(
  rawPathname: string | null | undefined,
  options: BehaviorTransportOptions & { pageVersion?: string }
): BehaviorVisitState | null {
  const effectivePath =
    rawPathname ?? (typeof window !== 'undefined' ? window.location?.pathname : null)
  const canonicalPath = normalizeBehaviorPath(effectivePath)
  if (!canonicalPath) return null

  const storage = getStorage(options.storage)
  const nowMs = (options.nowMs ?? Date.now)()
  let visit = loadVisitState(storage)

  if (
    !visit ||
    nowMs - visit.last_activity_ms >= SITE_BEHAVIOR_SESSION_IDLE_MS
  ) {
    const search =
      typeof window !== 'undefined' ? window.location?.search ?? '' : ''
    recordBehaviorNavigation({
      ...options,
      pathname: canonicalPath,
      search,
      isDocumentEntry: false,
      navigationType: 'navigate',
      pageVersion: options.pageVersion,
    })
    visit = loadVisitState(storage)
  } else if (visit.current_page !== canonicalPath) {
    recordBehaviorNavigation({
      ...options,
      pathname: canonicalPath,
      search: typeof window !== 'undefined' ? window.location?.search ?? '' : '',
      isDocumentEntry: false,
      navigationType: 'navigate',
      pageVersion: options.pageVersion,
    })
    visit = loadVisitState(storage)
  }
  return visit
}

function isDuplicateRecentEventKey(eventKey: string): boolean {
  const runtime = getCollectorState()
  if (runtime.recentEventKeys.has(eventKey)) return true
  runtime.recentEventKeys.add(eventKey)
  if (runtime.recentEventKeys.size > 256) {
    const first = runtime.recentEventKeys.values().next().value
    if (first !== undefined) runtime.recentEventKeys.delete(first)
  }
  return false
}

export function recordContactLinkBehavior(
  input: ContactLinkBehaviorInput
): SiteBehaviorEvent | null {
  try {
    if (isBehaviorPrivacyOptedOut(input.analyticsConsent)) return null
    const visit = ensureActiveVisitForPage(input.pathname, input)
    if (!visit) return null

    const eventKey = resolveDomEventKey(input.domEvent, input.eventKey)
    if (isDuplicateRecentEventKey(eventKey)) return null

    const classified: ContactTargetClassification = input.opensLiveChatDrawer
      ? { event_name: 'inquiry_click', action: 'click', channel: 'live_chat', target_type: 'direct_chat' }
      : classifyContactLinkTarget(input)
    const componentId = safeBehaviorComponentId(input.placement, 'contact_link')
    const nowMs = (input.nowMs ?? Date.now)()
    const storage = getStorage(input.storage)

    const event = buildBehaviorEvent({
      visit,
      event_name: classified.event_name,
      event_key: eventKey,
      occurredAtMs: nowMs,
      pageVersion: input.pageVersion,
      component_id: componentId,
      action: classified.action,
      channel: classified.channel,
      target_type: classified.target_type,
      environment: input.environment,
      anonymousId: input.anonymousId,
    })
    saveVisitState(visit, storage)
    sendBehaviorEvent(event, input)
    return event
  } catch {
    return null
  }
}

export function recordPanelOpenBehavior(
  input: ContactOtherBehaviorInput = {}
): SiteBehaviorEvent | null {
  try {
    if (isBehaviorPrivacyOptedOut(input.analyticsConsent)) return null
    const visit = ensureActiveVisitForPage(input.pathname, input)
    if (!visit) return null

    const eventKey = resolveDomEventKey(input.domEvent, input.eventKey)
    if (isDuplicateRecentEventKey(eventKey)) return null

    const classified = classifyPanelOpenBehavior()
    const componentId = safeBehaviorComponentId(
      input.placement,
      'floating_contact_widget'
    )
    const nowMs = (input.nowMs ?? Date.now)()
    const storage = getStorage(input.storage)

    const event = buildBehaviorEvent({
      visit,
      event_name: classified.event_name,
      event_key: eventKey,
      occurredAtMs: nowMs,
      pageVersion: input.pageVersion,
      component_id: componentId,
      action: classified.action,
      channel: classified.channel,
      target_type: classified.target_type,
      environment: input.environment,
      anonymousId: input.anonymousId,
    })
    saveVisitState(visit, storage)
    sendBehaviorEvent(event, input)
    return event
  } catch {
    return null
  }
}

export function recordCopyContactBehavior(
  input: ContactOtherBehaviorInput = {}
): SiteBehaviorEvent | null {
  try {
    if (isBehaviorPrivacyOptedOut(input.analyticsConsent)) return null
    const visit = ensureActiveVisitForPage(input.pathname, input)
    if (!visit) return null

    const eventKey = resolveDomEventKey(input.domEvent, input.eventKey)
    if (isDuplicateRecentEventKey(eventKey)) return null

    const classified = classifyCopyContactBehavior()
    const componentId = safeBehaviorComponentId(input.placement, 'copy_contact')
    const nowMs = (input.nowMs ?? Date.now)()
    const storage = getStorage(input.storage)

    const event = buildBehaviorEvent({
      visit,
      event_name: classified.event_name,
      event_key: eventKey,
      occurredAtMs: nowMs,
      pageVersion: input.pageVersion,
      component_id: componentId,
      action: classified.action,
      channel: classified.channel,
      target_type: classified.target_type,
      environment: input.environment,
      anonymousId: input.anonymousId,
    })
    saveVisitState(visit, storage)
    sendBehaviorEvent(event, input)
    return event
  } catch {
    return null
  }
}

export function recordModuleViewBehavior(
  input: ModuleViewBehaviorInput
): SiteBehaviorEvent | null {
  try {
    if (isBehaviorPrivacyOptedOut(input.analyticsConsent)) return null
    const visit = ensureActiveVisitForPage(input.pathname, input)
    if (!visit) return null

    const componentId = safeBehaviorComponentId(input.componentId)
    const nowMs = (input.nowMs ?? Date.now)()
    const storage = getStorage(input.storage)

    const event = buildBehaviorEvent({
      visit,
      event_name: 'module_view',
      event_key: generateBehaviorUuid(),
      occurredAtMs: nowMs,
      pageVersion: input.pageVersion,
      component_id: componentId,
      action: 'view',
      environment: input.environment,
      anonymousId: input.anonymousId,
    })
    saveVisitState(visit, storage)
    sendBehaviorEvent(event, input)
    return event
  } catch {
    return null
  }
}

// --- Module Visibility Dwell Tracker (IntersectionObserver + visibilityState interruption) ---

export interface ModuleVisibilityTrackerOptions extends BehaviorTransportOptions {
  pathname: string
  dwellMs?: number
  minVisibleRatio?: number
  getVisibilityState?: () => DocumentVisibilityState
  setTimer?: typeof setTimeout
  clearTimer?: typeof clearTimeout
  onModuleExposed?: (componentId: string) => void
}

export interface ModuleVisibilitySample {
  componentId: string
  isIntersecting: boolean
  intersectionRatio: number
  boundingHeight?: number
  intersectionHeight?: number
  viewportHeight?: number
}

export function isModuleSampleSufficientlyVisible(
  sample: ModuleVisibilitySample,
  minVisibleRatio = SITE_BEHAVIOR_MODULE_VISIBLE_RATIO
): boolean {
  if (!sample.isIntersecting) return false
  if (sample.intersectionRatio >= minVisibleRatio) return true
  // Oversized module (taller than viewport): qualify when it covers >= 50% of the viewport height.
  if (
    typeof sample.boundingHeight === 'number' &&
    typeof sample.viewportHeight === 'number' &&
    typeof sample.intersectionHeight === 'number' &&
    sample.viewportHeight > 0 &&
    sample.boundingHeight > sample.viewportHeight &&
    sample.intersectionHeight / sample.viewportHeight >= minVisibleRatio
  ) {
    return true
  }
  return false
}

export interface ModuleVisibilityTracker {
  updateVisibility(sample: ModuleVisibilitySample): void
  handleVisibilityChange(): void
  resetForPage(pathname: string): void
  dispose(): void
}

export function createModuleVisibilityTracker(
  options: ModuleVisibilityTrackerOptions
): ModuleVisibilityTracker {
  let currentPath = normalizeBehaviorPath(options.pathname)
  const dwellMs = options.dwellMs ?? SITE_BEHAVIOR_MODULE_DWELL_MS
  const minVisibleRatio = options.minVisibleRatio ?? SITE_BEHAVIOR_MODULE_VISIBLE_RATIO
  const getVis =
    options.getVisibilityState ??
    (() => (typeof document !== 'undefined' ? document.visibilityState : 'visible'))
  const setTimer = options.setTimer ?? setTimeout
  const clearTimer = options.clearTimer ?? clearTimeout

  const visibleNow = new Map<string, boolean>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const reported = new Set<string>()
  let disposed = false

  function clearModuleTimer(componentId: string): void {
    const existing = timers.get(componentId)
    if (existing !== undefined) {
      clearTimer(existing)
      timers.delete(componentId)
    }
  }

  function clearAllTimers(): void {
    for (const id of Array.from(timers.keys())) {
      clearModuleTimer(id)
    }
  }

  function syncModule(componentId: string): void {
    if (disposed || !currentPath) {
      clearModuleTimer(componentId)
      return
    }
    if (reported.has(componentId)) {
      clearModuleTimer(componentId)
      return
    }
    if (getVis() !== 'visible') {
      // Strictly interrupt and reset dwell timer to 0 when page goes to background.
      clearModuleTimer(componentId)
      return
    }
    if (!visibleNow.get(componentId)) {
      clearModuleTimer(componentId)
      return
    }
    if (timers.has(componentId)) return

    const timer = setTimer(() => {
      timers.delete(componentId)
      if (disposed || !currentPath || reported.has(componentId)) return
      if (getVis() !== 'visible' || !visibleNow.get(componentId)) return
      reported.add(componentId)
      if (options.onModuleExposed) {
        options.onModuleExposed(componentId)
      } else {
        recordModuleViewBehavior({
          ...options,
          componentId,
          pathname: currentPath,
        })
      }
    }, dwellMs)
    timers.set(componentId, timer)
  }

  return {
    updateVisibility(sample: ModuleVisibilitySample) {
      if (disposed || !currentPath) return
      const componentId = safeBehaviorComponentId(sample.componentId)
      const sufficient = isModuleSampleSufficientlyVisible(sample, minVisibleRatio)
      visibleNow.set(componentId, sufficient)
      syncModule(componentId)
    },
    handleVisibilityChange() {
      if (disposed) return
      if (getVis() !== 'visible') {
        clearAllTimers()
        return
      }
      for (const [componentId, isVis] of visibleNow.entries()) {
        if (isVis && !reported.has(componentId)) {
          syncModule(componentId)
        }
      }
    },
    resetForPage(pathname: string) {
      clearAllTimers()
      visibleNow.clear()
      reported.clear()
      currentPath = normalizeBehaviorPath(pathname)
    },
    dispose() {
      disposed = true
      clearAllTimers()
      visibleNow.clear()
      reported.clear()
    },
  }
}

/**
 * Attaches a DOM `IntersectionObserver` + `visibilitychange` + `MutationObserver`
 * watching `[data-behavior-module]` elements on public non-sensitive pages.
 */
export function startDomModuleViewObserver(
  pathname: string,
  options: Omit<ModuleVisibilityTrackerOptions, 'pathname'> = {}
): () => void {
  try {
    const canonicalPath = normalizeBehaviorPath(pathname)
    if (
      !canonicalPath ||
      typeof window === 'undefined' ||
      typeof document === 'undefined' ||
      typeof IntersectionObserver === 'undefined'
    ) {
      return () => {}
    }

    const tracker = createModuleVisibilityTracker({
      ...options,
      pathname: canonicalPath,
    })

    const observed = new Set<Element>()

    const io = new IntersectionObserver(
      (entries) => {
        const viewportHeight =
          window.innerHeight || document.documentElement?.clientHeight || 0
        for (const entry of entries) {
          const rawId = entry.target.getAttribute('data-behavior-module')
          if (!rawId) continue
          tracker.updateVisibility({
            componentId: rawId,
            isIntersecting: entry.isIntersecting,
            intersectionRatio: entry.intersectionRatio,
            boundingHeight: entry.boundingClientRect?.height,
            intersectionHeight: entry.intersectionRect?.height,
            viewportHeight,
          })
        }
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] }
    )

    const scan = () => {
      const nodes = document.querySelectorAll('[data-behavior-module]')
      for (const node of nodes) {
        if (!observed.has(node)) {
          observed.add(node)
          io.observe(node)
        }
      }
    }

    scan()

    const mo =
      typeof MutationObserver !== 'undefined' && document.body
        ? new MutationObserver(() => {
            scan()
          })
        : null
    mo?.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-behavior-module'],
    })

    const onVisChange = () => tracker.handleVisibilityChange()
    document.addEventListener('visibilitychange', onVisChange)
    window.addEventListener('pagehide', onVisChange)

    return () => {
      document.removeEventListener('visibilitychange', onVisChange)
      window.removeEventListener('pagehide', onVisChange)
      mo?.disconnect()
      io.disconnect()
      observed.clear()
      tracker.dispose()
    }
  } catch {
    return () => {}
  }
}
