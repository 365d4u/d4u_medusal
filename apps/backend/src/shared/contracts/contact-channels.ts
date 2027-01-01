// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const CONTACT_SOCIAL_NETWORKS = ['instagram', 'tiktok', 'facebook', 'youtube'] as const
export type ContactSocialNetwork = typeof CONTACT_SOCIAL_NETWORKS[number]

// Supported options in picker order. Published selections and defaults may be subsets.
export const CONTACT_SURFACE_CHANNELS = {
  quick: ['live_chat', 'sms', 'whatsapp', 'phone', 'email'],
  header: ['email', 'sms', 'phone', 'whatsapp'],
  footer_social: CONTACT_SOCIAL_NETWORKS,
  contact: ['live_chat', 'sms', 'whatsapp', 'phone', 'email', 'instagram'],
  custom365d: ['email', 'sms', 'whatsapp', 'phone'],
} as const
export type ContactSurface = keyof typeof CONTACT_SURFACE_CHANNELS
export type ContactChannelId = typeof CONTACT_SURFACE_CHANNELS[ContactSurface][number]
export type ContactSurfaces = { floating_enabled: boolean } & {
  [K in ContactSurface]: typeof CONTACT_SURFACE_CHANNELS[K][number][]
}
export interface ContactSupport {
  concierge_title: string
  hours_label: string
  hours_detail: string
  response_time: string
}
export interface ContactPublicNumber {
  id: string
  phone: string
  display: string
}
export interface ContactPoolNumber extends ContactPublicNumber {
  enabled: boolean
  /** Staff remark. Never project to the storefront. */
  label?: string
}
export interface ContactNumberPool {
  enabled: boolean
  cookie_days: number
  numbers: ContactPoolNumber[]
}
export interface ContactMessagingChannel {
  visible: boolean
  public_label: string
  pool: ContactNumberPool
}
export interface ContactChannelsPrivateSettings {
  schema_version: 1
  crisp: { enabled: boolean }
  sms: ContactMessagingChannel
  whatsapp: ContactMessagingChannel & { greeting: string }
  phone: { visible: boolean, public_label: string, phone: string, display: string }
  email: { visible: boolean, public_label: string, address: string }
  social: Record<ContactSocialNetwork, { visible: boolean, handle: string }>
  surfaces: ContactSurfaces
  support: ContactSupport
}
export interface ContactPublicMessagingChannel {
  public_label: string
  cookie_days: number
  numbers: ContactPublicNumber[]
}
export interface ContactChannelsPublicSettings {
  schema_version: 1
  crisp_enabled: boolean
  channels: {
    sms?: ContactPublicMessagingChannel
    whatsapp?: ContactPublicMessagingChannel & { greeting: string }
    phone?: { public_label: string, phone: string, display: string }
    email?: { public_label: string, address: string }
  } & Partial<Record<ContactSocialNetwork, { handle: string, url: string }>>
  surfaces: ContactSurfaces
  support: ContactSupport
}
export interface AdminContactChannelsResponse {
  value: ContactChannelsPrivateSettings
  version: string
  source: 'contact_channels' | 'inherited_homepage'
  updated_at: string | null
  adoption_warning: string | null
}
export interface AdminContactChannelsSavePayload {
  revision: string
  value: ContactChannelsPrivateSettings
}

export const PRIMARY_SMS_CONTACT: Readonly<ContactPublicNumber> = Object.freeze({
  id: 'primary', phone: '+19298727151', display: '+1 (929) 872-7151',
})
export const DEFAULT_CONTACT_CHANNELS_SETTINGS: ContactChannelsPrivateSettings = {
  schema_version: 1,
  crisp: { enabled: false },
  sms: {
    visible: true, public_label: 'iMessage',
    pool: { enabled: false, cookie_days: 30, numbers: [{ ...PRIMARY_SMS_CONTACT, enabled: true }] },
  },
  whatsapp: {
    visible: true, public_label: 'WhatsApp', greeting: '',
    pool: { enabled: true, cookie_days: 30, numbers: [
      { id: 'wa_1', phone: '+16173097363', display: '+1 (617) 309-7363', enabled: true },
    ] },
  },
  phone: { visible: true, public_label: 'Call Us', phone: '+16173097891', display: '+1 (617) 309-7891' },
  email: { visible: true, public_label: 'Email Support', address: 'support@365d4u.com' },
  social: {
    instagram: { visible: true, handle: '@365d4u' },
    tiktok: { visible: true, handle: '@custom365d' },
    facebook: { visible: true, handle: 'p/Custom365d-100085503407078' },
    youtube: { visible: true, handle: '@custom365d' },
  },
  surfaces: {
    floating_enabled: true,
    quick: ['live_chat', 'sms', 'whatsapp', 'phone', 'email'],
    header: ['email', 'sms', 'phone'],
    footer_social: [...CONTACT_SURFACE_CHANNELS.footer_social],
    contact: [...CONTACT_SURFACE_CHANNELS.contact],
    custom365d: [...CONTACT_SURFACE_CHANNELS.custom365d],
  },
  support: {
    concierge_title: '24/7 Client Concierge',
    hours_label: 'Customer Support Hours',
    hours_detail: 'Monday–Sunday, 24 hours a day.',
    response_time: 'Average response time: within 24 hours. Live agent support is available every day.',
  },
}

const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const unsafe = /[<>]|\bon\w+\s*=|(?:java|vb)script\s*:|data\s*:\s*text\/html/i

export function normalizeContactPhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || controls.test(raw) || !/^\+[\d\s().-]+$/.test(raw.trim())) return null
  const phone = raw.replace(/[\s().-]/g, '')
  return /^\+[1-9]\d{6,14}$/.test(phone) ? phone : null
}

export function formatContactPhoneDisplay(e164: string): string {
  return e164.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 ($1) $2-$3')
}

export function isContactNumberId(raw: unknown): raw is string {
  return typeof raw === 'string' && /^[a-z0-9_-]{1,32}$/.test(raw)
}

export function isContactEmail(raw: unknown): raw is string {
  if (typeof raw !== 'string' || raw.length > 254) return false
  const [local, domain, extra] = raw.split('@')
  return extra === undefined && !!domain && local.length <= 64 &&
    /^[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*$/i.test(local) &&
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(domain)
}

// Only profile handles are inputs. Hostnames, URL parameters and redirects are never configurable.
export function contactSocialUrl(network: ContactSocialNetwork, handle: unknown): string | null {
  if (typeof handle !== 'string' || handle.includes('..')) return null
  switch (network) {
    case 'instagram':
      return /^@(?!\.)(?!.*\.$)[a-z0-9_.]{1,30}$/i.test(handle) &&
        !/^@(accounts|direct|explore|reels?|p|stories|redirect|linkshim)$/i.test(handle)
        ? 'https://www.instagram.com/' + handle.slice(1) + '/' : null
    case 'tiktok':
      return /^@(?!\.)(?!.*\.$)[a-z0-9_.]{2,24}$/i.test(handle)
        ? 'https://www.tiktok.com/' + handle : null
    case 'facebook':
      return /^(?:p\/[a-z0-9][a-z0-9-]{0,99}-\d{5,24}|[a-z0-9][a-z0-9.]{3,48}[a-z0-9])$/i.test(handle) &&
        !/(\.php$|^(?:redirect|login|share|sharer|dialog|watch|pages|groups|events|marketplace|recover)$)/i.test(handle)
        ? 'https://www.facebook.com/' + handle + '/' : null
    case 'youtube':
      return /^@[a-z0-9][a-z0-9._-]{1,28}[a-z0-9]$/i.test(handle)
        ? 'https://www.youtube.com/' + handle : null
    default: return null
  }
}

function invalid(path: string, reason: string): never {
  throw new Error(path + ' ' + reason + '.')
}

function fields(value: unknown, path: string, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid(path, 'must be an object')
  if (Object.keys(value).some(key => !keys.includes(key))) invalid(path, 'contains unsupported fields')
  return value as Record<string, unknown>
}

function flag(value: unknown, path: string): boolean {
  if (typeof value !== 'boolean') invalid(path, 'must be a boolean')
  return value
}

function plain(raw: unknown, path: string, max: number, optional = false): string {
  if (typeof raw !== 'string' || controls.test(raw) || unsafe.test(raw) || raw.length > max ||
      (!optional && !raw.trim()) || /[\ud800-\udfff]/u.test(raw))
    invalid(path, 'must be plain text of at most ' + max + ' characters')
  return raw.trim()
}

export function contactWhatsAppUrl(rawPhone: unknown, greeting = ''): string {
  const phone = normalizeContactPhone(rawPhone) ?? invalid('phone', 'must be E.164')
  const text = plain(greeting, 'whatsapp.greeting', 240, true)
  return 'https://wa.me/' + phone.slice(1) + (text ? '?text=' + encodeURIComponent(text) : '')
}

function destination(input: Record<string, unknown>, path: string) {
  const phone = normalizeContactPhone(input.phone) ?? invalid(path + '.phone', 'must be E.164')
  const display = plain(input.display === undefined ? '' : input.display, path + '.display', 40, true)
  return { phone, display: display || formatContactPhoneDisplay(phone) }
}

export function validateContactPool(raw: unknown, path: string, visible: boolean): ContactNumberPool {
  const pool = fields(raw, path, ['enabled', 'cookie_days', 'numbers'])
  const enabled = flag(pool.enabled, path + '.enabled')
  const days = pool.cookie_days
  if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > 365)
    invalid(path + '.cookie_days', 'must be an integer from 1 to 365')
  if (!Array.isArray(pool.numbers) || pool.numbers.length > 10)
    invalid(path + '.numbers', 'must be an array of at most 10 rows')
  const ids = new Set<string>()
  const phones = new Set<string>()
  const numbers = pool.numbers.map((item, index) => {
    const row = path + '.numbers[' + index + ']'
    const entry = fields(item, row, ['id', 'phone', 'display', 'label', 'enabled'])
    const id = entry.id
    if (!isContactNumberId(id) || ids.has(id)) invalid(row + '.id', 'is invalid or duplicated')
    const number = destination(entry, row)
    if (phones.has(number.phone)) invalid(row + '.phone', 'is duplicated')
    ids.add(id)
    phones.add(number.phone)
    const label = entry.label === undefined ? undefined : plain(entry.label, row + '.label', 60, true)
    return { id, ...number, ...(label !== undefined ? { label } : {}), enabled: flag(entry.enabled, row + '.enabled') }
  })
  if (visible && enabled && !numbers.some(n => n.enabled))
    invalid(path, 'needs at least one enabled number')
  return { enabled, cookie_days: days, numbers }
}

function channel(input: Record<string, unknown>, path: string) {
  return { visible: flag(input.visible, path + '.visible'), public_label: plain(input.public_label, path + '.public_label', 40) }
}

function messaging(raw: unknown, path: 'sms' | 'whatsapp') {
  const input = fields(raw, path, ['visible', 'public_label', 'pool', ...(path === 'whatsapp' ? ['greeting'] : [])])
  const base = channel(input, path)
  return { ...base, pool: validateContactPool(input.pool, path + '.pool', base.visible) }
}

function surfacesFrom(raw: unknown): ContactSurfaces {
  const input = fields(raw, 'surfaces', ['floating_enabled', ...Object.keys(CONTACT_SURFACE_CHANNELS)])
  function order<K extends ContactSurface>(key: K): ContactSurfaces[K] {
    const values = input[key]
    const allowed: readonly string[] = CONTACT_SURFACE_CHANNELS[key]
    if (!Array.isArray(values) || values.length > allowed.length || new Set(values).size !== values.length ||
        values.some(id => !allowed.includes(id)))
      invalid('surfaces.' + key, 'must contain unique supported channels')
    return [...values] as ContactSurfaces[K]
  }
  return {
    floating_enabled: flag(input.floating_enabled, 'surfaces.floating_enabled'),
    quick: order('quick'), header: order('header'), footer_social: order('footer_social'),
    contact: order('contact'), custom365d: order('custom365d'),
  }
}

/** Validate the whole proposed publication. No coercion of visibility or persisted switches. */
export function validateContactChannelsSettings(raw: unknown): ContactChannelsPrivateSettings {
  const input = fields(raw, 'settings', Object.keys(DEFAULT_CONTACT_CHANNELS_SETTINGS))
  if (input.schema_version !== 1) invalid('schema_version', 'must be 1')
  const crisp = fields(input.crisp, 'crisp', ['enabled'])
  const sms = messaging(input.sms, 'sms')
  const whatsapp = messaging(input.whatsapp, 'whatsapp')
  const greeting = (input.whatsapp as Record<string, unknown>).greeting
  const phone = fields(input.phone, 'phone', ['visible', 'public_label', 'phone', 'display'])
  const email = fields(input.email, 'email', ['visible', 'public_label', 'address'])
  if (!isContactEmail(email.address)) invalid('email.address', 'must be a single mailbox')
  const social = fields(input.social, 'social', [...CONTACT_SOCIAL_NETWORKS])
  function profile(network: ContactSocialNetwork) {
    const path = 'social.' + network
    const entry = fields(social[network], path, ['visible', 'handle'])
    if (typeof entry.handle !== 'string' || !contactSocialUrl(network, entry.handle))
      invalid(path + '.handle', 'must be a profile handle')
    return { visible: flag(entry.visible, path + '.visible'), handle: entry.handle }
  }
  const support = fields(input.support, 'support', Object.keys(DEFAULT_CONTACT_CHANNELS_SETTINGS.support))
  const result: ContactChannelsPrivateSettings = {
    schema_version: 1, crisp: { enabled: flag(crisp.enabled, 'crisp.enabled') },
    sms, whatsapp: { ...whatsapp, greeting: plain(greeting === undefined ? '' : greeting, 'whatsapp.greeting', 240, true) },
    phone: { ...channel(phone, 'phone'), ...destination(phone, 'phone') },
    email: { ...channel(email, 'email'), address: email.address },
    social: {
      instagram: profile('instagram'), tiktok: profile('tiktok'),
      facebook: profile('facebook'), youtube: profile('youtube'),
    },
    surfaces: surfacesFrom(input.surfaces),
    support: {
      concierge_title: plain(support.concierge_title, 'support.concierge_title', 80),
      hours_label: plain(support.hours_label, 'support.hours_label', 80),
      hours_detail: plain(support.hours_detail, 'support.hours_detail', 160),
      response_time: plain(support.response_time, 'support.response_time', 240),
    },
  }
  if (!result.surfaces.contact.some(id => id !== 'live_chat' && id !== 'instagram' &&
      result[id].visible && (id !== 'whatsapp' || result.whatsapp.pool.enabled)))
    invalid('surfaces.contact', 'needs a visible direct channel (SMS, WhatsApp, phone or email)')
  return result
}
