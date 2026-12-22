import {
  CONTACT_SOCIAL_NETWORKS,
  CONTACT_SURFACE_CHANNELS,
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  PRIMARY_SMS_CONTACT,
  contactSocialUrl,
  contactWhatsAppUrl,
  formatContactPhoneDisplay,
  isContactEmail,
  isContactNumberId,
  normalizeContactPhone,
  validateContactChannelsSettings,
  type AdminContactChannelsResponse,
  type AdminContactChannelsSavePayload,
  type ContactChannelId,
  type ContactChannelsPrivateSettings,
  type ContactNumberPool,
  type ContactPoolNumber,
  type ContactSocialNetwork,
  type ContactSupport,
  type ContactSurface,
  type ContactSurfaces,
} from '@d4u/contracts'
import { AdminApiError } from './api-client'
import { stripBasePath, withBasePath } from './base-path'
import type { AdminLocale } from './i18n'

export {
  CONTACT_SOCIAL_NETWORKS,
  CONTACT_SURFACE_CHANNELS,
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  PRIMARY_SMS_CONTACT,
  contactSocialUrl,
  contactWhatsAppUrl,
  formatContactPhoneDisplay,
  isContactEmail,
  isContactNumberId,
  normalizeContactPhone,
  validateContactChannelsSettings,
}
export type {
  AdminContactChannelsResponse,
  AdminContactChannelsSavePayload,
  ContactChannelId,
  ContactChannelsPrivateSettings,
  ContactNumberPool,
  ContactPoolNumber,
  ContactSocialNetwork,
  ContactSupport,
  ContactSurface,
  ContactSurfaces,
}

export const CONTACT_POOL_MIN_COOKIE_DAYS = 1
export const CONTACT_POOL_MAX_COOKIE_DAYS = 365
export const CONTACT_POOL_DEFAULT_COOKIE_DAYS = 30
export const CONTACT_POOL_MAX_NUMBERS = 10
export const CONTACT_PUBLIC_LABEL_MAX = 40
export const CONTACT_DISPLAY_MAX = 40
export const CONTACT_STAFF_LABEL_MAX = 60
export const CONTACT_WHATSAPP_GREETING_MAX = 240
export const CONTACT_SUPPORT_LIMITS = {
  concierge_title: 80,
  hours_label: 80,
  hours_detail: 160,
  response_time: 240,
} as const

export const CONTACT_DIRECT_CHANNEL_IDS = ['sms', 'whatsapp', 'phone', 'email'] as const
export type ContactDirectChannelId = (typeof CONTACT_DIRECT_CHANNEL_IDS)[number]
export type ContactPoolKind = 'sms' | 'whatsapp'

const CONTROLS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const UNSAFE_TEXT_RE = /[<>]|\bon\w+\s*=|(?:java|vb)script\s*:|data\s*:\s*text\/html/i
const SURROGATE_RE = /[\ud800-\udfff]/u

// ============================================================================
// Specialized Error Handling & HTTP Client
// ============================================================================

export class ContactChannelsApiError extends AdminApiError {
  readonly serverRevision: string | null
  readonly isNetworkError: boolean

  constructor(
    status: number,
    message: string,
    options: {
      code?: string
      serverRevision?: string | null
      isNetworkError?: boolean
    } = {}
  ) {
    super(status, message, options.code)
    this.name = 'ContactChannelsApiError'
    this.serverRevision = options.serverRevision ?? null
    this.isNetworkError = options.isNetworkError === true
  }
}

export function isContactChannelsConfigChangedError(
  err: unknown
): err is ContactChannelsApiError {
  return (
    err instanceof ContactChannelsApiError &&
    err.status === 409 &&
    err.code === 'CONFIG_CHANGED'
  )
}

export function isContactChannelsAdoptionBlockedError(
  err: unknown
): err is ContactChannelsApiError {
  return (
    err instanceof ContactChannelsApiError &&
    err.status === 409 &&
    err.code === 'ADOPTION_BLOCKED'
  )
}

export function isContactChannelsInvalidStoredError(
  err: unknown
): err is ContactChannelsApiError {
  return (
    err instanceof ContactChannelsApiError &&
    err.status === 503 &&
    err.code === 'INVALID_CONTACT_CHANNELS'
  )
}

export function isContactChannelsNetworkError(
  err: unknown
): err is ContactChannelsApiError {
  return err instanceof ContactChannelsApiError && err.isNetworkError
}

export function formatContactChannelsError(
  err: unknown,
  locale: AdminLocale = 'zh-CN'
): string {
  const isEn = locale === 'en'
  if (isContactChannelsConfigChangedError(err)) {
    return isEn
      ? 'Contact settings were updated by another session. Your local draft has been preserved — click "Reload Latest" before saving again.'
      : '联系渠道配置已被其他会话更新。您的本地草稿已保留，请先点击「重新加载最新配置」核对后再保存。'
  }
  if (isContactChannelsAdoptionBlockedError(err)) {
    return isEn
      ? `Cannot adopt legacy store settings yet: ${err.message || 'Please repair invalid legacy data first.'}`
      : `暂无法采纳原站点配置：${err.message || '请先修复原站点中的异常联系配置数据。'}`
  }
  if (isContactChannelsInvalidStoredError(err)) {
    return isEn
      ? 'Stored contact channel settings are invalid and require repair (503 INVALID_CONTACT_CHANNELS).'
      : '已保存的联系渠道配置存在损坏，暂无法读取或覆盖（503 INVALID_CONTACT_CHANNELS），请联系技术修复。'
  }
  if (isContactChannelsNetworkError(err)) {
    return isEn
      ? 'Network error while reaching the server. Please reload and verify the latest saved state before retrying.'
      : '网络请求异常，无法确认服务端是否已保存。请先点击「刷新」核对最新服务端状态后再重试。'
  }
  if (err instanceof ContactChannelsApiError || err instanceof AdminApiError) {
    if (err.status === 401) {
      return isEn
        ? 'Session expired (401). Please sign in again.'
        : '登录会话已失效（401），请重新登录。'
    }
    if (err.status === 403) {
      return isEn
        ? 'Insufficient permissions (403). Editing requires Super Admin or the "Edit Contact Channels" grant.'
        : '当前账号无权执行该操作（403），需要超级管理员或「编辑联系渠道」权限。'
    }
    if (err.status === 503) {
      return isEn
        ? 'Service temporarily unavailable (503). Please reload and retry shortly.'
        : '后端服务暂不可用（503），请稍后刷新并重试。'
    }
    if (err.status === 400 && err.message) {
      return isEn
        ? `Validation failed: ${err.message}`
        : `参数校验未通过：${err.message}`
    }
    if (err.message) return err.message
    return isEn ? `Request failed (${err.status})` : `请求失败（${err.status}）`
  }
  if (err instanceof Error && err.message) {
    return err.message
  }
  return isEn
    ? 'Network request failed. Reload and verify the latest server state before retrying.'
    : '网络请求失败，请刷新核对服务端最新状态后再重试。'
}

type UnauthorizedHandler = () => void
let contactChannelsUnauthorizedHandler: UnauthorizedHandler | null = null

export function registerContactChannelsUnauthorizedHandler(
  handler: UnauthorizedHandler | null
) {
  contactChannelsUnauthorizedHandler = handler
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function parseAdminContactChannelsResponse(
  raw: unknown
): AdminContactChannelsResponse {
  if (!isPlainObject(raw)) {
    throw new ContactChannelsApiError(
      502,
      'Invalid contact channels response payload.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  if (typeof raw.version !== 'string' || !raw.version.trim()) {
    throw new ContactChannelsApiError(
      502,
      'Contact channels response missing version.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  if (raw.source !== 'contact_channels' && raw.source !== 'inherited_homepage') {
    throw new ContactChannelsApiError(
      502,
      'Contact channels response has invalid source.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  if (raw.updated_at !== null && typeof raw.updated_at !== 'string') {
    throw new ContactChannelsApiError(
      502,
      'Contact channels response has invalid updated_at.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  if (raw.adoption_warning !== null && typeof raw.adoption_warning !== 'string') {
    throw new ContactChannelsApiError(
      502,
      'Contact channels response has invalid adoption_warning.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  if (!isPlainObject(raw.value)) {
    throw new ContactChannelsApiError(
      502,
      'Contact channels response missing settings value.',
      { code: 'INVALID_RESPONSE' }
    )
  }
  return {
    value: raw.value as unknown as ContactChannelsPrivateSettings,
    version: raw.version,
    source: raw.source,
    updated_at: raw.updated_at,
    adoption_warning: raw.adoption_warning,
  }
}

async function contactChannelsRequest(
  options: {
    method?: 'GET' | 'POST'
    body?: AdminContactChannelsSavePayload
    signal?: AbortSignal
  } = {}
): Promise<AdminContactChannelsResponse> {
  const { method = 'GET', body, signal } = options
  const rawPath = '/api/admin/store-management/contact-channels'
  const requestUrl = withBasePath(rawPath)

  let res: Response
  try {
    res = await fetch(requestUrl, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body:
        body !== undefined
          ? JSON.stringify({ revision: body.revision, value: body.value })
          : undefined,
    })
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw err
    }
    throw new ContactChannelsApiError(0, 'Network request failed.', {
      code: 'NETWORK_ERROR',
      isNetworkError: true,
    })
  }

  const text = await res.text()
  let parsed: Record<string, unknown> = {}
  if (text) {
    try {
      const json = JSON.parse(text)
      if (isPlainObject(json)) {
        parsed = json
      } else {
        parsed = { message: text }
      }
    } catch {
      parsed = { message: text }
    }
  }

  if (!res.ok) {
    const code = typeof parsed.code === 'string' ? parsed.code : undefined
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message.trim()
        : `Request failed (${res.status})`
    const serverRevision =
      typeof parsed.revision === 'string' ? parsed.revision : null
    if (res.status === 401 && stripBasePath(rawPath).startsWith('/api/admin/')) {
      contactChannelsUnauthorizedHandler?.()
    }
    throw new ContactChannelsApiError(res.status, message, {
      code,
      serverRevision,
    })
  }

  return parseAdminContactChannelsResponse(parsed)
}

export const contactChannelsApi = {
  get(signal?: AbortSignal): Promise<AdminContactChannelsResponse> {
    return contactChannelsRequest({ method: 'GET', signal })
  },
  save(
    payload: AdminContactChannelsSavePayload
  ): Promise<AdminContactChannelsResponse> {
    return contactChannelsRequest({
      method: 'POST',
      body: { revision: payload.revision, value: payload.value },
    })
  },
}

// ============================================================================
// Draft Model & Opaque Non-Reusable ID Helpers
// ============================================================================

export interface ContactPoolRowDraft {
  /** Stable React key so editing phone / rotating opaque id never steals focus */
  rowKey: string
  /** Opaque number ID matching ^[a-z0-9_-]{1,32}$ */
  id: string
  /** Original persisted ID from server baseline (null for brand-new rows) */
  originId: string | null
  /** Original persisted E.164 phone from server baseline (null for brand-new rows) */
  originPhone: string | null
  phone: string
  /** Preserves adopted custom display formatting without overwriting on load */
  display: string
  /** Staff-only internal remark (never projected to storefront) */
  label: string
  enabled: boolean
}

export interface ContactMessagingDraft {
  visible: boolean
  public_label: string
  poolEnabled: boolean
  cookie_days: string
  numbers: ContactPoolRowDraft[]
}

export interface ContactChannelsDraft {
  crispEnabled: boolean
  sms: ContactMessagingDraft
  whatsapp: ContactMessagingDraft & { greeting: string }
  phone: {
    visible: boolean
    public_label: string
    phone: string
    display: string
  }
  email: {
    visible: boolean
    public_label: string
    address: string
  }
  social: Record<ContactSocialNetwork, { visible: boolean; handle: string }>
  surfaces: ContactSurfaces
  support: ContactSupport
}

function randomHex16(): string {
  const cryptoObj = globalThis.crypto
  if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
    return cryptoObj.randomUUID().replace(/-/g, '').slice(0, 16).toLowerCase()
  }
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(8)
    cryptoObj.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  }
  return `${Date.now().toString(16)}${Math.floor(Math.random() * 1e8).toString(16)}`
    .replace(/[^a-f0-9]/g, '')
    .slice(0, 16)
    .padEnd(16, '0')
}

/**
 * Generates a fresh opaque, non-reusable contact pool row ID (e.g. `sms_a1b2c3d4e5f67890`
 * or `wa_a1b2c3d4e5f67890`) matching `^[a-z0-9_-]{1,32}$`.
 */
export function generateOpaqueContactNumberId(
  poolKind: ContactPoolKind,
  existingIds: Iterable<string> = []
): string {
  const prefix = poolKind === 'whatsapp' ? 'wa' : 'sms'
  const used = new Set(existingIds)
  for (let attempt = 0; attempt < 32; attempt++) {
    const candidate = `${prefix}_${randomHex16()}`
    if (isContactNumberId(candidate) && !used.has(candidate)) {
      return candidate
    }
  }
  return `${prefix}_${Date.now().toString(36)}`
}

function toPoolRowDraft(
  entry: ContactPoolNumber,
  idx: number,
  poolKind: ContactPoolKind
): ContactPoolRowDraft {
  const normalizedPhone = normalizeContactPhone(entry.phone)
  const id = isContactNumberId(entry.id)
    ? entry.id
    : generateOpaqueContactNumberId(poolKind)
  const preservedDisplay = typeof entry.display === 'string' ? entry.display : ''
  return {
    rowKey: `${poolKind}_${id}_${idx}`,
    id,
    originId: isContactNumberId(entry.id) ? entry.id : null,
    originPhone: normalizedPhone,
    phone: typeof entry.phone === 'string' ? entry.phone : '',
    display: preservedDisplay,
    label: typeof entry.label === 'string' ? entry.label : '',
    enabled: entry.enabled === true,
  }
}

export function createDraftFromSettings(
  settings: ContactChannelsPrivateSettings
): ContactChannelsDraft {
  const base = settings ?? DEFAULT_CONTACT_CHANNELS_SETTINGS
  return {
    crispEnabled: base.crisp?.enabled === true,
    sms: {
      visible: base.sms?.visible === true,
      public_label: typeof base.sms?.public_label === 'string' ? base.sms.public_label : '',
      poolEnabled: base.sms?.pool?.enabled === true,
      cookie_days:
        typeof base.sms?.pool?.cookie_days === 'number' && Number.isFinite(base.sms.pool.cookie_days)
          ? String(Math.trunc(base.sms.pool.cookie_days))
          : String(CONTACT_POOL_DEFAULT_COOKIE_DAYS),
      numbers: Array.isArray(base.sms?.pool?.numbers)
        ? base.sms.pool.numbers.map((row, idx) => toPoolRowDraft(row, idx, 'sms'))
        : [],
    },
    whatsapp: {
      visible: base.whatsapp?.visible === true,
      public_label:
        typeof base.whatsapp?.public_label === 'string' ? base.whatsapp.public_label : '',
      greeting: typeof base.whatsapp?.greeting === 'string' ? base.whatsapp.greeting : '',
      poolEnabled: base.whatsapp?.pool?.enabled === true,
      cookie_days:
        typeof base.whatsapp?.pool?.cookie_days === 'number' &&
        Number.isFinite(base.whatsapp.pool.cookie_days)
          ? String(Math.trunc(base.whatsapp.pool.cookie_days))
          : String(CONTACT_POOL_DEFAULT_COOKIE_DAYS),
      numbers: Array.isArray(base.whatsapp?.pool?.numbers)
        ? base.whatsapp.pool.numbers.map((row, idx) => toPoolRowDraft(row, idx, 'whatsapp'))
        : [],
    },
    phone: {
      visible: base.phone?.visible === true,
      public_label: typeof base.phone?.public_label === 'string' ? base.phone.public_label : '',
      phone: typeof base.phone?.phone === 'string' ? base.phone.phone : '',
      display: typeof base.phone?.display === 'string' ? base.phone.display : '',
    },
    email: {
      visible: base.email?.visible === true,
      public_label: typeof base.email?.public_label === 'string' ? base.email.public_label : '',
      address: typeof base.email?.address === 'string' ? base.email.address : '',
    },
    social: {
      instagram: {
        visible: base.social?.instagram?.visible === true,
        handle: typeof base.social?.instagram?.handle === 'string' ? base.social.instagram.handle : '',
      },
      tiktok: {
        visible: base.social?.tiktok?.visible === true,
        handle: typeof base.social?.tiktok?.handle === 'string' ? base.social.tiktok.handle : '',
      },
      facebook: {
        visible: base.social?.facebook?.visible === true,
        handle: typeof base.social?.facebook?.handle === 'string' ? base.social.facebook.handle : '',
      },
      youtube: {
        visible: base.social?.youtube?.visible === true,
        handle: typeof base.social?.youtube?.handle === 'string' ? base.social.youtube.handle : '',
      },
    },
    surfaces: {
      floating_enabled: base.surfaces?.floating_enabled === true,
      quick: Array.isArray(base.surfaces?.quick)
        ? [...base.surfaces.quick]
        : [...DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.quick],
      header: Array.isArray(base.surfaces?.header)
        ? [...base.surfaces.header]
        : [...DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.header],
      footer_social: Array.isArray(base.surfaces?.footer_social)
        ? [...base.surfaces.footer_social]
        : [...DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.footer_social],
      contact: Array.isArray(base.surfaces?.contact)
        ? [...base.surfaces.contact]
        : [...DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.contact],
      custom365d: Array.isArray(base.surfaces?.custom365d)
        ? [...base.surfaces.custom365d]
        : [...DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.custom365d],
    },
    support: {
      concierge_title:
        typeof base.support?.concierge_title === 'string' ? base.support.concierge_title : '',
      hours_label: typeof base.support?.hours_label === 'string' ? base.support.hours_label : '',
      hours_detail: typeof base.support?.hours_detail === 'string' ? base.support.hours_detail : '',
      response_time:
        typeof base.support?.response_time === 'string' ? base.support.response_time : '',
    },
  }
}

export function addPoolRow(
  rows: readonly ContactPoolRowDraft[],
  poolKind: ContactPoolKind
): ContactPoolRowDraft[] {
  if (rows.length >= CONTACT_POOL_MAX_NUMBERS) return [...rows]
  const usedIds = new Set<string>()
  for (const r of rows) {
    usedIds.add(r.id)
    if (r.originId) usedIds.add(r.originId)
  }
  const freshId = generateOpaqueContactNumberId(poolKind, usedIds)
  return [
    ...rows,
    {
      rowKey: `${poolKind}_${freshId}`,
      id: freshId,
      originId: null,
      originPhone: null,
      phone: '',
      display: '',
      label: '',
      enabled: true,
    },
  ]
}

/**
 * Updates a pool row's phone number while enforcing the non-reusable opaque ID rule:
 * - Preserves `originId` if normalized phone matches `originPhone` (undoing accidental edits).
 * - Rotates to a fresh opaque ID immediately if an existing persisted row's normalized phone changes.
 * - Preserves custom display overrides; auto-updates display only when it matched the prior auto format.
 */
export function updatePoolRowPhone(
  rows: readonly ContactPoolRowDraft[],
  index: number,
  nextPhone: string,
  poolKind: ContactPoolKind
): ContactPoolRowDraft[] {
  if (index < 0 || index >= rows.length) return [...rows]
  const usedIds = new Set<string>()
  for (const r of rows) {
    usedIds.add(r.id)
    if (r.originId) usedIds.add(r.originId)
  }
  return rows.map((row, i) => {
    if (i !== index) return row
    const prevNormalized = normalizeContactPhone(row.phone)
    const nextNormalized = normalizeContactPhone(nextPhone)

    let nextId = row.id
    if (row.originId !== null && row.originPhone !== null) {
      if (nextNormalized === row.originPhone) {
        nextId = row.originId
      } else if (row.id === row.originId) {
        nextId = generateOpaqueContactNumberId(poolKind, usedIds)
      }
    }

    let nextDisplay = row.display
    const prevAutoDisplay = prevNormalized ? formatContactPhoneDisplay(prevNormalized) : ''
    if (row.display === '' || (prevAutoDisplay && row.display === prevAutoDisplay)) {
      nextDisplay = nextNormalized ? formatContactPhoneDisplay(nextNormalized) : ''
    }

    return {
      ...row,
      id: nextId,
      phone: nextPhone,
      display: nextDisplay,
    }
  })
}

export function movePoolRow(
  rows: readonly ContactPoolRowDraft[],
  fromIndex: number,
  toIndex: number
): ContactPoolRowDraft[] {
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= rows.length ||
    toIndex >= rows.length ||
    fromIndex === toIndex
  ) {
    return [...rows]
  }
  const next = [...rows]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return next
}

export function removePoolRow(
  rows: readonly ContactPoolRowDraft[],
  index: number
): ContactPoolRowDraft[] {
  if (index < 0 || index >= rows.length) return [...rows]
  return rows.filter((_, i) => i !== index)
}

export function arePoolRowsEqual(
  a: readonly ContactPoolRowDraft[],
  b: readonly ContactPoolRowDraft[]
): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    const x = a[i]
    const y = b[i]
    if (
      x.id !== y.id ||
      x.phone !== y.phone ||
      x.display !== y.display ||
      x.label !== y.label ||
      x.enabled !== y.enabled
    ) {
      return false
    }
  }
  return true
}

function areArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function areContactChannelsDraftsEqual(
  a: ContactChannelsDraft,
  b: ContactChannelsDraft
): boolean {
  if (a.crispEnabled !== b.crispEnabled) return false
  if (
    a.sms.visible !== b.sms.visible ||
    a.sms.public_label !== b.sms.public_label ||
    a.sms.poolEnabled !== b.sms.poolEnabled ||
    a.sms.cookie_days.trim() !== b.sms.cookie_days.trim() ||
    !arePoolRowsEqual(a.sms.numbers, b.sms.numbers)
  ) {
    return false
  }
  if (
    a.whatsapp.visible !== b.whatsapp.visible ||
    a.whatsapp.public_label !== b.whatsapp.public_label ||
    a.whatsapp.greeting !== b.whatsapp.greeting ||
    a.whatsapp.poolEnabled !== b.whatsapp.poolEnabled ||
    a.whatsapp.cookie_days.trim() !== b.whatsapp.cookie_days.trim() ||
    !arePoolRowsEqual(a.whatsapp.numbers, b.whatsapp.numbers)
  ) {
    return false
  }
  if (
    a.phone.visible !== b.phone.visible ||
    a.phone.public_label !== b.phone.public_label ||
    a.phone.phone !== b.phone.phone ||
    a.phone.display !== b.phone.display
  ) {
    return false
  }
  if (
    a.email.visible !== b.email.visible ||
    a.email.public_label !== b.email.public_label ||
    a.email.address !== b.email.address
  ) {
    return false
  }
  for (const net of CONTACT_SOCIAL_NETWORKS) {
    if (
      a.social[net].visible !== b.social[net].visible ||
      a.social[net].handle !== b.social[net].handle
    ) {
      return false
    }
  }
  if (a.surfaces.floating_enabled !== b.surfaces.floating_enabled) return false
  for (const surface of Object.keys(CONTACT_SURFACE_CHANNELS) as ContactSurface[]) {
    if (!areArraysEqual(a.surfaces[surface], b.surfaces[surface])) return false
  }
  if (
    a.support.concierge_title !== b.support.concierge_title ||
    a.support.hours_label !== b.support.hours_label ||
    a.support.hours_detail !== b.support.hours_detail ||
    a.support.response_time !== b.support.response_time
  ) {
    return false
  }
  return true
}

// ============================================================================
// Surface Editing & Reachability Helpers
// ============================================================================

export function toggleSurfaceChannel<K extends ContactSurface>(
  surfaces: ContactSurfaces,
  surface: K,
  channelId: (typeof CONTACT_SURFACE_CHANNELS)[K][number],
  included: boolean
): ContactSurfaces {
  const current = surfaces[surface] as readonly string[]
  if (included) {
    if (current.includes(channelId)) return surfaces
    return {
      ...surfaces,
      [surface]: [...current, channelId],
    }
  }
  return {
    ...surfaces,
    [surface]: current.filter(id => id !== channelId),
  }
}

export function moveSurfaceChannel<K extends ContactSurface>(
  surfaces: ContactSurfaces,
  surface: K,
  fromIndex: number,
  toIndex: number
): ContactSurfaces {
  const current = surfaces[surface] as readonly string[]
  if (
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= current.length ||
    toIndex >= current.length ||
    fromIndex === toIndex
  ) {
    return surfaces
  }
  const next = [...current]
  const [moved] = next.splice(fromIndex, 1)
  next.splice(toIndex, 0, moved)
  return {
    ...surfaces,
    [surface]: next,
  }
}

export function isChannelGloballyActive(
  draft: ContactChannelsDraft,
  id: ContactChannelId
): boolean {
  switch (id) {
    case 'live_chat':
      return draft.crispEnabled
    case 'sms':
      return draft.sms.visible && (!draft.sms.poolEnabled || draft.sms.numbers.some(n => n.enabled))
    case 'whatsapp':
      return (
        draft.whatsapp.visible &&
        draft.whatsapp.poolEnabled &&
        draft.whatsapp.numbers.some(n => n.enabled)
      )
    case 'phone':
      return draft.phone.visible
    case 'email':
      return draft.email.visible
    case 'instagram':
    case 'tiktok':
    case 'facebook':
    case 'youtube':
      return draft.social[id].visible
  }
}

export function countActiveDirectChannels(draft: ContactChannelsDraft): number {
  let count = 0
  for (const id of CONTACT_DIRECT_CHANNEL_IDS) {
    if (isChannelGloballyActive(draft, id)) count += 1
  }
  return count
}

export function hasReachableDirectContactOnPage(draft: ContactChannelsDraft): boolean {
  return draft.surfaces.contact.some(id => {
    if (id === 'live_chat' || id === 'instagram') return false
    if (id === 'sms') return draft.sms.visible
    if (id === 'whatsapp') return draft.whatsapp.visible && draft.whatsapp.poolEnabled
    if (id === 'phone') return draft.phone.visible
    if (id === 'email') return draft.email.visible
    return false
  })
}

export function computePoolPinReassignmentImpact(
  draftRows: readonly ContactPoolRowDraft[],
  baselineRows: readonly ContactPoolRowDraft[]
): { disabledActiveCount: number; replacedOrRemovedActiveCount: number; hasImpact: boolean } {
  let disabledActiveCount = 0
  let replacedOrRemovedActiveCount = 0
  for (const saved of baselineRows) {
    if (!saved.enabled || !saved.originId) continue
    const matchingSameId = draftRows.find(r => r.id === saved.originId)
    if (!matchingSameId) {
      replacedOrRemovedActiveCount += 1
    } else if (!matchingSameId.enabled) {
      disabledActiveCount += 1
    }
  }
  return {
    disabledActiveCount,
    replacedOrRemovedActiveCount,
    hasImpact: disabledActiveCount > 0 || replacedOrRemovedActiveCount > 0,
  }
}

// ============================================================================
// Client-Side Bilingual Validation (1:1 mirror of packages/contracts/src/contact-channels.ts)
// ============================================================================

export interface PoolRowValidationError {
  phone?: string
  display?: string
  label?: string
}

export interface PoolValidationErrors {
  public_label?: string
  greeting?: string
  cookie_days?: string
  poolMaster?: string
  rows: Record<string, PoolRowValidationError>
}

export interface ContactChannelsValidationErrors {
  sms: PoolValidationErrors
  whatsapp: PoolValidationErrors
  phone: { public_label?: string; phone?: string; display?: string }
  email: { public_label?: string; address?: string }
  social: Partial<Record<ContactSocialNetwork, string>>
  surfaces: {
    contact?: string
  }
  support: Partial<Record<keyof ContactSupport, string>>
  general?: string
}

export type ContactChannelsValidationResult =
  | {
      ok: true
      normalized: ContactChannelsPrivateSettings
      errorCount: 0
      errors: ContactChannelsValidationErrors
    }
  | {
      ok: false
      firstError: string
      errorCount: number
      errors: ContactChannelsValidationErrors
    }

function isPlainTextInvalid(raw: string, max: number, optional = false): boolean {
  if (CONTROLS_RE.test(raw) || UNSAFE_TEXT_RE.test(raw) || SURROGATE_RE.test(raw)) return true
  if (raw.length > max) return true
  if (!optional && !raw.trim()) return true
  return false
}

function validatePlainTextMessage(
  raw: string,
  max: number,
  optional: boolean,
  zhField: string,
  enField: string,
  isEn: boolean
): string | undefined {
  if (!optional && !raw.trim()) {
    return isEn ? `${enField} is required.` : `${zhField}不能为空。`
  }
  if (raw.length > max) {
    return isEn
      ? `${enField} must be at most ${max} characters.`
      : `${zhField}不能超过 ${max} 个字符。`
  }
  if (CONTROLS_RE.test(raw) || UNSAFE_TEXT_RE.test(raw) || SURROGATE_RE.test(raw)) {
    return isEn
      ? `${enField} contains disallowed characters or markup.`
      : `${zhField}包含不允许的控制字符或标签脚本。`
  }
  return undefined
}

function validatePoolDraft(
  poolDraft: ContactMessagingDraft,
  poolKind: ContactPoolKind,
  greeting: string | undefined,
  isEn: boolean
): {
  errors: PoolValidationErrors
  normalized?: {
    visible: boolean
    public_label: string
    greeting?: string
    pool: ContactNumberPool
  }
  errorMessages: string[]
} {
  const errors: PoolValidationErrors = { rows: {} }
  const errorMessages: string[] = []
  const record = (msg: string) => {
    errorMessages.push(msg)
  }

  const labelErr = validatePlainTextMessage(
    poolDraft.public_label,
    CONTACT_PUBLIC_LABEL_MAX,
    false,
    '公开展示名称',
    'Public label',
    isEn
  )
  if (labelErr) {
    errors.public_label = labelErr
    record(labelErr)
  }

  if (poolKind === 'whatsapp') {
    const greetingErr = validatePlainTextMessage(
      greeting ?? '',
      CONTACT_WHATSAPP_GREETING_MAX,
      true,
      '默认问候语',
      'Default greeting',
      isEn
    )
    if (greetingErr) {
      errors.greeting = greetingErr
      record(greetingErr)
    }
  }

  const trimmedDays = poolDraft.cookie_days.trim()
  const parsedDays = /^\d+$/.test(trimmedDays) ? Number.parseInt(trimmedDays, 10) : Number.NaN
  if (
    !Number.isInteger(parsedDays) ||
    parsedDays < CONTACT_POOL_MIN_COOKIE_DAYS ||
    parsedDays > CONTACT_POOL_MAX_COOKIE_DAYS
  ) {
    errors.cookie_days = isEn
      ? `Enter a whole number between ${CONTACT_POOL_MIN_COOKIE_DAYS} and ${CONTACT_POOL_MAX_COOKIE_DAYS} days.`
      : `请输入 ${CONTACT_POOL_MIN_COOKIE_DAYS} 至 ${CONTACT_POOL_MAX_COOKIE_DAYS} 之间的整数天数。`
    record(errors.cookie_days)
  }

  if (poolDraft.numbers.length > CONTACT_POOL_MAX_NUMBERS) {
    errors.poolMaster = isEn
      ? `At most ${CONTACT_POOL_MAX_NUMBERS} numbers are allowed per pool.`
      : `每个号码池最多支持配置 ${CONTACT_POOL_MAX_NUMBERS} 个号码。`
    record(errors.poolMaster)
  }

  const seenIds = new Set<string>()
  const phoneFirstRowKey = new Map<string, string>()
  const normalizedNumbers: ContactPoolNumber[] = []

  for (let idx = 0; idx < poolDraft.numbers.length; idx++) {
    const row = poolDraft.numbers[idx]
    const rowErr: PoolRowValidationError = {}

    if (!isContactNumberId(row.id) || seenIds.has(row.id)) {
      const idErr = isEn
        ? `Row #${idx + 1} has an invalid or duplicate number ID.`
        : `第 ${idx + 1} 条号码的标识无效或重复。`
      errors.poolMaster ||= idErr
      record(idErr)
    } else {
      seenIds.add(row.id)
    }

    const rawPhone = row.phone.trim()
    const normalizedPhone = normalizeContactPhone(rawPhone)
    if (!rawPhone) {
      rowErr.phone = isEn
        ? 'Enter a phone number with country code, e.g. +1 (929) 872-7151.'
        : '请输入含国际区号的号码，例如 +1 (929) 872-7151。'
      record(rowErr.phone)
    } else if (!normalizedPhone) {
      rowErr.phone = isEn
        ? 'Invalid E.164 phone format (start with + followed by 7–15 digits).'
        : '号码格式无效，需以 + 开头并包含 7–15 位数字（E.164 格式）。'
      record(rowErr.phone)
    } else {
      const earlierKey = phoneFirstRowKey.get(normalizedPhone)
      if (earlierKey) {
        const dupMsg = isEn
          ? 'Duplicate phone number in this pool. Remove or edit the duplicate.'
          : '当前号码池存在重复号码（格式化后一致），请修改或删除。'
        rowErr.phone = dupMsg
        errors.rows[earlierKey] = { ...errors.rows[earlierKey], phone: dupMsg }
        record(dupMsg)
      } else {
        phoneFirstRowKey.set(normalizedPhone, row.rowKey)
      }
    }

    const displayErr = validatePlainTextMessage(
      row.display,
      CONTACT_DISPLAY_MAX,
      true,
      '展示格式',
      'Display format',
      isEn
    )
    if (displayErr) {
      rowErr.display = displayErr
      record(displayErr)
    }

    const staffLabelErr = validatePlainTextMessage(
      row.label,
      CONTACT_STAFF_LABEL_MAX,
      true,
      '内部备注',
      'Internal note',
      isEn
    )
    if (staffLabelErr) {
      rowErr.label = staffLabelErr
      record(staffLabelErr)
    }

    if (rowErr.phone || rowErr.display || rowErr.label) {
      errors.rows[row.rowKey] = { ...errors.rows[row.rowKey], ...rowErr }
    } else if (normalizedPhone) {
      const trimmedDisplay = row.display.trim()
      const trimmedLabel = row.label.trim()
      normalizedNumbers.push({
        id: row.id,
        phone: normalizedPhone,
        display: trimmedDisplay || formatContactPhoneDisplay(normalizedPhone),
        ...(trimmedLabel ? { label: trimmedLabel } : {}),
        enabled: row.enabled === true,
      })
    }
  }

  const enabledCount = poolDraft.numbers.filter(n => n.enabled).length
  if (poolDraft.visible && poolDraft.poolEnabled && enabledCount === 0) {
    const emptyPoolErr = isEn
      ? poolKind === 'sms'
        ? 'Enable at least one SMS number when SMS channel and pool rotation are both ON.'
        : 'Enable at least one WhatsApp number while WhatsApp is visible.'
      : poolKind === 'sms'
        ? '开启 SMS 渠道与号码分流池时，请至少启用 1 个有效号码。'
        : '开启 WhatsApp 渠道时，请至少启用 1 个有效号码。'
    errors.poolMaster ||= emptyPoolErr
    record(emptyPoolErr)
  }

  if (errorMessages.length > 0) {
    return { errors, errorMessages }
  }

  return {
    errors,
    errorMessages: [],
    normalized: {
      visible: poolDraft.visible === true,
      public_label: poolDraft.public_label.trim(),
      ...(poolKind === 'whatsapp' ? { greeting: (greeting ?? '').trim() } : {}),
      pool: {
        enabled: poolDraft.poolEnabled === true,
        cookie_days: parsedDays,
        numbers: normalizedNumbers,
      },
    },
  }
}

export function validateContactChannelsDraft(
  draft: ContactChannelsDraft,
  locale: AdminLocale = 'zh-CN'
): ContactChannelsValidationResult {
  const isEn = locale === 'en'
  const allErrors: string[] = []
  const errors: ContactChannelsValidationErrors = {
    sms: { rows: {} },
    whatsapp: { rows: {} },
    phone: {},
    email: {},
    social: {},
    surfaces: {},
    support: {},
  }

  const smsRes = validatePoolDraft(draft.sms, 'sms', undefined, isEn)
  errors.sms = smsRes.errors
  allErrors.push(...smsRes.errorMessages)

  const waRes = validatePoolDraft(draft.whatsapp, 'whatsapp', draft.whatsapp.greeting, isEn)
  errors.whatsapp = waRes.errors
  allErrors.push(...waRes.errorMessages)

  // Phone
  const phoneLabelErr = validatePlainTextMessage(
    draft.phone.public_label,
    CONTACT_PUBLIC_LABEL_MAX,
    false,
    '电话公开名称',
    'Phone public label',
    isEn
  )
  if (phoneLabelErr) {
    errors.phone.public_label = phoneLabelErr
    allErrors.push(phoneLabelErr)
  }
  const normalizedPhone = normalizeContactPhone(draft.phone.phone.trim())
  if (!normalizedPhone) {
    const err = isEn
      ? 'Enter a valid E.164 phone number (e.g. +1 (617) 309-7891).'
      : '请输入有效的国际区号电话（如 +1 (617) 309-7891）。'
    errors.phone.phone = err
    allErrors.push(err)
  }
  const phoneDisplayErr = validatePlainTextMessage(
    draft.phone.display,
    CONTACT_DISPLAY_MAX,
    true,
    '电话展示格式',
    'Phone display format',
    isEn
  )
  if (phoneDisplayErr) {
    errors.phone.display = phoneDisplayErr
    allErrors.push(phoneDisplayErr)
  }

  // Email
  const emailLabelErr = validatePlainTextMessage(
    draft.email.public_label,
    CONTACT_PUBLIC_LABEL_MAX,
    false,
    '邮箱公开名称',
    'Email public label',
    isEn
  )
  if (emailLabelErr) {
    errors.email.public_label = emailLabelErr
    allErrors.push(emailLabelErr)
  }
  const trimmedEmail = draft.email.address.trim()
  if (!isContactEmail(trimmedEmail)) {
    const err = isEn
      ? 'Enter a single valid email address (e.g. support@365d4u.com).'
      : '请输入单个有效的客服邮箱地址（如 support@365d4u.com）。'
    errors.email.address = err
    allErrors.push(err)
  }

  // Social
  for (const network of CONTACT_SOCIAL_NETWORKS) {
    const handle = draft.social[network].handle.trim()
    if (!contactSocialUrl(network, handle)) {
      const err =
        network === 'facebook'
          ? isEn
            ? 'Enter a valid Facebook page name or path (e.g. p/Custom365d-100085503407078).'
            : '请输入有效的 Facebook 主页名或路径（如 p/Custom365d-100085503407078）。'
          : isEn
            ? `Enter a valid ${network} handle starting with @ (e.g. ${getSocialPlaceholder(network)}).`
            : `请输入以 @ 开头的有效 ${getSocialNetworkLabel(network, 'zh-CN')} 账号（如 ${getSocialPlaceholder(network)}）。`
      errors.social[network] = err
      allErrors.push(err)
    }
  }

  // Support copy
  const supportFieldMeta: Array<{
    key: keyof ContactSupport
    max: number
    zh: string
    en: string
  }> = [
    { key: 'concierge_title', max: CONTACT_SUPPORT_LIMITS.concierge_title, zh: '客服标题', en: 'Concierge title' },
    { key: 'hours_label', max: CONTACT_SUPPORT_LIMITS.hours_label, zh: '服务时间标题', en: 'Support hours label' },
    { key: 'hours_detail', max: CONTACT_SUPPORT_LIMITS.hours_detail, zh: '服务时间详情', en: 'Support hours detail' },
    { key: 'response_time', max: CONTACT_SUPPORT_LIMITS.response_time, zh: '响应时效说明', en: 'Response time copy' },
  ]
  for (const field of supportFieldMeta) {
    const err = validatePlainTextMessage(
      draft.support[field.key],
      field.max,
      false,
      field.zh,
      field.en,
      isEn
    )
    if (err) {
      errors.support[field.key] = err
      allErrors.push(err)
    }
  }

  // Direct contact reachability guardrail on /contact
  if (!hasReachableDirectContactOnPage(draft)) {
    const err = isEn
      ? 'Keep at least one visible direct non-chat channel (SMS, WhatsApp, Phone, or Email) enabled in the /contact surface.'
      : '「联系我们页面（/contact）」中必须至少保留 1 个已开启的直连非聊天渠道（SMS、WhatsApp、电话或邮箱）。'
    errors.surfaces.contact = err
    allErrors.push(err)
  }

  if (allErrors.length > 0 || !smsRes.normalized || !waRes.normalized || !normalizedPhone) {
    return {
      ok: false,
      firstError: allErrors[0] || (isEn ? 'Please fix validation errors.' : '请先修正表单中的校验错误。'),
      errorCount: allErrors.length || 1,
      errors,
    }
  }

  const candidate: ContactChannelsPrivateSettings = {
    schema_version: 1,
    crisp: { enabled: draft.crispEnabled === true },
    sms: {
      visible: smsRes.normalized.visible,
      public_label: smsRes.normalized.public_label,
      pool: smsRes.normalized.pool,
    },
    whatsapp: {
      visible: waRes.normalized.visible,
      public_label: waRes.normalized.public_label,
      greeting: waRes.normalized.greeting ?? '',
      pool: waRes.normalized.pool,
    },
    phone: {
      visible: draft.phone.visible === true,
      public_label: draft.phone.public_label.trim(),
      phone: normalizedPhone,
      display: draft.phone.display.trim() || formatContactPhoneDisplay(normalizedPhone),
    },
    email: {
      visible: draft.email.visible === true,
      public_label: draft.email.public_label.trim(),
      address: trimmedEmail,
    },
    social: {
      instagram: {
        visible: draft.social.instagram.visible === true,
        handle: draft.social.instagram.handle.trim(),
      },
      tiktok: {
        visible: draft.social.tiktok.visible === true,
        handle: draft.social.tiktok.handle.trim(),
      },
      facebook: {
        visible: draft.social.facebook.visible === true,
        handle: draft.social.facebook.handle.trim(),
      },
      youtube: {
        visible: draft.social.youtube.visible === true,
        handle: draft.social.youtube.handle.trim(),
      },
    },
    surfaces: {
      floating_enabled: draft.surfaces.floating_enabled === true,
      quick: [...draft.surfaces.quick],
      header: [...draft.surfaces.header],
      footer_social: [...draft.surfaces.footer_social],
      contact: [...draft.surfaces.contact],
      custom365d: [...draft.surfaces.custom365d],
    },
    support: {
      concierge_title: draft.support.concierge_title.trim(),
      hours_label: draft.support.hours_label.trim(),
      hours_detail: draft.support.hours_detail.trim(),
      response_time: draft.support.response_time.trim(),
    },
  }

  try {
    const normalized = validateContactChannelsSettings(candidate)
    return {
      ok: true,
      normalized,
      errorCount: 0,
      errors,
    }
  } catch (err) {
    const msg =
      err instanceof Error && err.message
        ? err.message
        : isEn
          ? 'Settings failed schema validation.'
          : '配置未能通过结构校验，请检查输入项。'
    errors.general = msg
    return {
      ok: false,
      firstError: msg,
      errorCount: 1,
      errors,
    }
  }
}

export function isPlainContactTextSafe(raw: string, max: number, optional = false): boolean {
  return !isPlainTextInvalid(raw, max, optional)
}

// ============================================================================
// Bilingual Labels & Metadata
// ============================================================================

const CHANNEL_LABELS: Record<ContactChannelId, { zh: string; en: string }> = {
  live_chat: { zh: 'Crisp 在线聊天', en: 'Crisp Live Chat' },
  sms: { zh: 'iMessage / SMS', en: 'iMessage / SMS' },
  whatsapp: { zh: 'WhatsApp', en: 'WhatsApp' },
  phone: { zh: '电话咨询', en: 'Phone Call' },
  email: { zh: '客服邮箱', en: 'Support Email' },
  instagram: { zh: 'Instagram', en: 'Instagram' },
  tiktok: { zh: 'TikTok', en: 'TikTok' },
  facebook: { zh: 'Facebook', en: 'Facebook' },
  youtube: { zh: 'YouTube', en: 'YouTube' },
}

const SURFACE_META: Record<
  ContactSurface,
  { zh: string; en: string; zhDesc: string; enDesc: string }
> = {
  quick: {
    zh: '快捷联系面板（浮动按钮 & 商品页询价）',
    en: 'Quick Contact Panel (Floating Widget & PDP Quote)',
    zhDesc: '控制右下角联系弹窗及高定商品页询价入口的渠道展示与排列顺序。',
    enDesc: 'Controls channel visibility & order in the floating widget and PDP custom quote menus.',
  },
  header: {
    zh: '顶部导航联系栏',
    en: 'Site Header Contact Menu',
    zhDesc: '控制桌面端顶栏联系气泡与移动端抽屉底部的联系入口。',
    enDesc: 'Controls desktop header popover and mobile drawer contact links.',
  },
  footer_social: {
    zh: '页脚社媒图标栏',
    en: 'Site Footer Social Links',
    zhDesc: '控制官网底部社交平台图标的展示与排序。',
    enDesc: 'Controls social network icons and ordering in the site footer.',
  },
  contact: {
    zh: '联系我们页面（/contact）',
    en: 'Contact Page (/contact)',
    zhDesc: '控制 /contact 主联系网格的渠道顺序（必须保留至少 1 个已开启的直连渠道）。',
    enDesc: 'Controls the /contact channel grid (must retain at least 1 visible direct channel).',
  },
  custom365d: {
    zh: '品牌公告页（/custom365d）',
    en: 'Brand Notice Page (/custom365d)',
    zhDesc: '控制品牌迁移说明页中当前有效客服渠道的展示顺序（历史 @custom365d 声明锁定不变）。',
    enDesc: 'Controls active order-support links on /custom365d (historical @custom365d notices stay locked).',
  },
}

const SOCIAL_PLACEHOLDERS: Record<ContactSocialNetwork, string> = {
  instagram: '@365d4u',
  tiktok: '@custom365d',
  facebook: 'p/Custom365d-100085503407078',
  youtube: '@custom365d',
}

export function getContactChannelLabel(
  id: ContactChannelId,
  locale: AdminLocale = 'zh-CN'
): string {
  const entry = CHANNEL_LABELS[id]
  return entry ? (locale === 'en' ? entry.en : entry.zh) : id
}

export function getContactSurfaceMeta(
  surface: ContactSurface,
  locale: AdminLocale = 'zh-CN'
): { title: string; description: string } {
  const entry = SURFACE_META[surface]
  return {
    title: locale === 'en' ? entry.en : entry.zh,
    description: locale === 'en' ? entry.enDesc : entry.zhDesc,
  }
}

export function getSocialNetworkLabel(
  network: ContactSocialNetwork,
  locale: AdminLocale = 'zh-CN'
): string {
  return getContactChannelLabel(network, locale)
}

export function getSocialPlaceholder(network: ContactSocialNetwork): string {
  return SOCIAL_PLACEHOLDERS[network]
}

export function buildSafeWhatsAppPreviewUrl(
  rawPhone: string,
  greeting: string
): string | null {
  try {
    return contactWhatsAppUrl(rawPhone, greeting)
  } catch {
    return null
  }
}

export function formatContactTimestamp(
  iso: string | null | undefined,
  locale: AdminLocale = 'zh-CN'
): string {
  if (!iso) {
    return locale === 'en' ? 'Not published yet' : '尚未独立发布'
  }
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  try {
    return new Intl.DateTimeFormat(locale === 'en' ? 'en-US' : 'zh-CN', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date(ts))
  } catch {
    return iso
  }
}
