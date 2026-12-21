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
  type ContactChannelId,
  type ContactChannelsPublicSettings,
  type ContactPublicMessagingChannel,
  type ContactPublicNumber,
  type ContactSocialNetwork,
  type ContactSupport,
  type ContactSurface,
  type ContactSurfaces,
} from '../../../../packages/contracts/src/contact-channels.ts'
import {
  CONTACT_CHANNEL_DEFAULT_HELPERS,
  type ContactChannelDefinition,
} from '../content/pages/contact-config.ts'
import {
  isCrispExcludedRoute,
  parseCrispWebsiteId,
} from './crisp.ts'
import {
  SMS_DEFAULT_COOKIE_DAYS,
  SMS_MAX_COOKIE_DAYS,
  SMS_MAX_NUMBERS,
  SMS_MIN_COOKIE_DAYS,
  SMS_PIN_COOKIE_NAME,
  SMS_SEED_COOKIE_NAME,
  buildSmsPinSetCookieHeader,
  clampSmsCookieDays,
  generateUniformSmsSeed,
  parseSmsSeed,
  readDocumentCookieValue,
  type PublicSmsRotationConfig,
} from './sms-rotation.ts'

export {
  CONTACT_SOCIAL_NETWORKS,
  CONTACT_SURFACE_CHANNELS,
  PRIMARY_SMS_CONTACT,
  contactSocialUrl,
  contactWhatsAppUrl,
  formatContactPhoneDisplay,
  isContactEmail,
  isContactNumberId,
  normalizeContactPhone,
  type ContactChannelId,
  type ContactChannelsPublicSettings,
  type ContactPublicMessagingChannel,
  type ContactPublicNumber,
  type ContactSocialNetwork,
  type ContactSupport,
  type ContactSurface,
  type ContactSurfaces,
}

export const CONTACT_CHANNELS_API_PATH = '/shop/api/contact-channels'
export const WA_PIN_COOKIE_NAME = '_d4u_wa_pin'
export const CONTACT_CHANNELS_POLL_INTERVAL_MS = 30_000
export const CONTACT_CHANNELS_FETCH_TIMEOUT_MS = 5_000
export const CONTACT_CHANNELS_CRISP_MAX_AGE_MS = 45_000

const CONTROL_CHARS_RE = /[\x00-\x1f\x7f-\x9f\u2028\u2029\u202a-\u202e\u2066-\u2069]/
const UNSAFE_TEXT_RE = /[<>]|\bon\w+\s*=|(?:java|vb)script\s*:|data\s*:\s*text\/html/i
const SURROGATE_RE = /[\ud800-\udfff]/u

export interface StorefrontContactChannelsResponse
  extends ContactChannelsPublicSettings {
  crisp_website_id: string | null
  degraded?: boolean
}

export interface ResolvedSmsChannel {
  id: string
  publicLabel: string
  phone: string
  display: string
  href: string
  cookieDays: number
  isRotated: boolean
  shouldUpdatePin: boolean
}

export interface ResolvedWhatsAppChannel {
  id: string
  publicLabel: string
  phone: string
  display: string
  greeting: string
  href: string
  cookieDays: number
  isRotated: boolean
  shouldUpdatePin: boolean
}

export interface ResolvedPhoneChannel {
  publicLabel: string
  phone: string
  display: string
  href: string
}

export interface ResolvedEmailChannel {
  publicLabel: string
  address: string
  href: string
}

export interface ResolvedSocialChannel {
  network: ContactSocialNetwork
  name: string
  handle: string
  url: string
}

export interface ResolvedContactChannelsView {
  loaded: boolean
  degraded: boolean
  crispEnabled: boolean
  crispWebsiteId: string | null
  sms: ResolvedSmsChannel | null
  whatsapp: ResolvedWhatsAppChannel | null
  phone: ResolvedPhoneChannel | null
  email: ResolvedEmailChannel | null
  social: Partial<Record<ContactSocialNetwork, ResolvedSocialChannel>>
  surfaces: ContactSurfaces
  support: ContactSupport
}

const SOCIAL_DISPLAY_NAMES: Readonly<Record<ContactSocialNetwork, string>> =
  Object.freeze({
    instagram: 'Instagram',
    tiktok: 'TikTok',
    facebook: 'Facebook',
    youtube: 'YouTube',
  })

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function hasOnlyAllowedKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[]
): boolean {
  const allowedSet = new Set(allowed)
  return Object.keys(obj).every((key) => allowedSet.has(key))
}

function parseSafePlainText(
  raw: unknown,
  maxLength: number,
  optional = false
): string | null {
  if (typeof raw !== 'string') return null
  if (
    raw.length > maxLength ||
    CONTROL_CHARS_RE.test(raw) ||
    UNSAFE_TEXT_RE.test(raw) ||
    SURROGATE_RE.test(raw)
  ) {
    return null
  }
  const trimmed = raw.trim()
  if (!optional && !trimmed) return null
  return trimmed
}

function parsePublicMessagingChannel(
  raw: unknown,
  options: { withGreeting: true }
): (ContactPublicMessagingChannel & { greeting: string }) | null
function parsePublicMessagingChannel(
  raw: unknown,
  options: { withGreeting: false }
): ContactPublicMessagingChannel | null
function parsePublicMessagingChannel(
  raw: unknown,
  options: { withGreeting: boolean }
):
  | ContactPublicMessagingChannel
  | (ContactPublicMessagingChannel & { greeting: string })
  | null {
  if (!isPlainObject(raw)) return null
  const allowedKeys = options.withGreeting
    ? ['public_label', 'cookie_days', 'numbers', 'greeting']
    : ['public_label', 'cookie_days', 'numbers']
  if (!hasOnlyAllowedKeys(raw, allowedKeys)) return null

  const publicLabel = parseSafePlainText(raw.public_label, 40)
  if (!publicLabel) return null

  const days = raw.cookie_days
  if (
    typeof days !== 'number' ||
    !Number.isInteger(days) ||
    days < SMS_MIN_COOKIE_DAYS ||
    days > SMS_MAX_COOKIE_DAYS
  ) {
    return null
  }

  if (
    !Array.isArray(raw.numbers) ||
    raw.numbers.length === 0 ||
    raw.numbers.length > SMS_MAX_NUMBERS
  ) {
    return null
  }

  const seenIds = new Set<string>()
  const seenPhones = new Set<string>()
  const numbers: ContactPublicNumber[] = []

  for (const row of raw.numbers) {
    if (!isPlainObject(row)) return null
    if (!hasOnlyAllowedKeys(row, ['id', 'phone', 'display'])) return null
    if (!isContactNumberId(row.id) || seenIds.has(row.id)) return null
    const phone = normalizeContactPhone(row.phone)
    if (!phone || seenPhones.has(phone)) return null
    const display = parseSafePlainText(row.display, 40)
    if (!display) return null
    seenIds.add(row.id)
    seenPhones.add(phone)
    numbers.push({ id: row.id, phone, display })
  }

  if (options.withGreeting) {
    const greeting = parseSafePlainText(
      raw.greeting === undefined ? '' : raw.greeting,
      240,
      true
    )
    if (greeting === null) return null
    return {
      public_label: publicLabel,
      cookie_days: days,
      greeting,
      numbers,
    }
  }

  return {
    public_label: publicLabel,
    cookie_days: days,
    numbers,
  }
}

function parsePublicSurfaces(raw: unknown): ContactSurfaces | null {
  if (!isPlainObject(raw)) return null
  const surfaceKeys = Object.keys(CONTACT_SURFACE_CHANNELS) as ContactSurface[]
  if (!hasOnlyAllowedKeys(raw, ['floating_enabled', ...surfaceKeys])) {
    return null
  }
  if (typeof raw.floating_enabled !== 'boolean') return null

  const parseList = <K extends ContactSurface>(
    key: K
  ): ContactSurfaces[K] | null => {
    const value = raw[key]
    const allowed: readonly string[] = CONTACT_SURFACE_CHANNELS[key]
    if (!Array.isArray(value) || value.length > allowed.length) return null
    const seen = new Set<string>()
    for (const item of value) {
      if (typeof item !== 'string' || !allowed.includes(item) || seen.has(item)) {
        return null
      }
      seen.add(item)
    }
    return [...value] as ContactSurfaces[K]
  }

  const quick = parseList('quick')
  const header = parseList('header')
  const footer_social = parseList('footer_social')
  const contact = parseList('contact')
  const custom365d = parseList('custom365d')
  if (!quick || !header || !footer_social || !contact || !custom365d) {
    return null
  }

  return {
    floating_enabled: raw.floating_enabled,
    quick,
    header,
    footer_social,
    contact,
    custom365d,
  }
}

function parsePublicSupport(raw: unknown): ContactSupport | null {
  if (!isPlainObject(raw)) return null
  if (
    !hasOnlyAllowedKeys(raw, [
      'concierge_title',
      'hours_label',
      'hours_detail',
      'response_time',
    ])
  ) {
    return null
  }
  const concierge_title = parseSafePlainText(raw.concierge_title, 80)
  const hours_label = parseSafePlainText(raw.hours_label, 80)
  const hours_detail = parseSafePlainText(raw.hours_detail, 160)
  const response_time = parseSafePlainText(raw.response_time, 240)
  if (!concierge_title || !hours_label || !hours_detail || !response_time) {
    return null
  }
  return {
    concierge_title,
    hours_label,
    hours_detail,
    response_time,
  }
}

export function filterSurfacesByAvailability(
  surfaces: ContactSurfaces,
  channels: ContactChannelsPublicSettings['channels'],
  effectiveCrispEnabled: boolean
): ContactSurfaces {
  const isAvailable = (id: ContactChannelId): boolean =>
    id === 'live_chat' ? effectiveCrispEnabled : Boolean(channels[id])

  return {
    floating_enabled: surfaces.floating_enabled,
    quick: surfaces.quick.filter(isAvailable),
    header: surfaces.header.filter(isAvailable),
    footer_social: surfaces.footer_social.filter(isAvailable),
    contact: surfaces.contact.filter(isAvailable),
    custom365d: surfaces.custom365d.filter(isAvailable),
  }
}

/**
 * Strictly validates the narrow public JSON returned by backend `GET /store/contact-channels`.
 * Rejects unknown keys, internal remarks, disabled rows, invalid phones/emails/handles,
 * mismatched social URLs, or malformed surfaces/support. Returns `null` on any violation.
 */
export function validatePublicContactChannelsSettings(
  raw: unknown
): ContactChannelsPublicSettings | null {
  if (!isPlainObject(raw)) return null
  if (
    !hasOnlyAllowedKeys(raw, [
      'schema_version',
      'crisp_enabled',
      'channels',
      'surfaces',
      'support',
    ])
  ) {
    return null
  }
  if (raw.schema_version !== 1) return null
  if (typeof raw.crisp_enabled !== 'boolean') return null
  if (!isPlainObject(raw.channels)) return null

  const allowedChannelKeys = [
    'sms',
    'whatsapp',
    'phone',
    'email',
    ...CONTACT_SOCIAL_NETWORKS,
  ]
  if (!hasOnlyAllowedKeys(raw.channels, allowedChannelKeys)) return null

  const channels: ContactChannelsPublicSettings['channels'] = {}

  if (raw.channels.sms !== undefined) {
    const sms = parsePublicMessagingChannel(raw.channels.sms, {
      withGreeting: false,
    })
    if (!sms) return null
    channels.sms = sms
  }

  if (raw.channels.whatsapp !== undefined) {
    const whatsapp = parsePublicMessagingChannel(raw.channels.whatsapp, {
      withGreeting: true,
    })
    if (!whatsapp) return null
    channels.whatsapp = whatsapp
  }

  if (raw.channels.phone !== undefined) {
    if (
      !isPlainObject(raw.channels.phone) ||
      !hasOnlyAllowedKeys(raw.channels.phone, [
        'public_label',
        'phone',
        'display',
      ])
    ) {
      return null
    }
    const public_label = parseSafePlainText(raw.channels.phone.public_label, 40)
    const phone = normalizeContactPhone(raw.channels.phone.phone)
    const display = parseSafePlainText(raw.channels.phone.display, 40)
    if (!public_label || !phone || !display) return null
    channels.phone = { public_label, phone, display }
  }

  if (raw.channels.email !== undefined) {
    if (
      !isPlainObject(raw.channels.email) ||
      !hasOnlyAllowedKeys(raw.channels.email, ['public_label', 'address'])
    ) {
      return null
    }
    const public_label = parseSafePlainText(raw.channels.email.public_label, 40)
    const address = raw.channels.email.address
    if (!public_label || !isContactEmail(address)) return null
    channels.email = { public_label, address }
  }

  for (const network of CONTACT_SOCIAL_NETWORKS) {
    const rawSocial = raw.channels[network]
    if (rawSocial === undefined) continue
    if (
      !isPlainObject(rawSocial) ||
      !hasOnlyAllowedKeys(rawSocial, ['handle', 'url'])
    ) {
      return null
    }
    if (typeof rawSocial.handle !== 'string' || typeof rawSocial.url !== 'string') {
      return null
    }
    const expectedUrl = contactSocialUrl(network, rawSocial.handle)
    if (!expectedUrl || rawSocial.url !== expectedUrl) return null
    channels[network] = { handle: rawSocial.handle, url: expectedUrl }
  }

  const parsedSurfaces = parsePublicSurfaces(raw.surfaces)
  if (!parsedSurfaces) return null

  const support = parsePublicSupport(raw.support)
  if (!support) return null

  const surfaces = filterSurfacesByAvailability(
    parsedSurfaces,
    channels,
    raw.crisp_enabled
  )

  return {
    schema_version: 1,
    crisp_enabled: raw.crisp_enabled,
    channels,
    surfaces,
    support,
  }
}

/**
 * Strictly validates the JSON returned by web BFF `GET /shop/api/contact-channels`.
 * Enforces fail-closed Crisp semantics: `crisp_enabled` is `true` ONLY when
 * `crisp_enabled === true` AND `crisp_website_id` is a valid lowercase UUID.
 */
export function parseStorefrontContactChannelsResponse(
  raw: unknown
): StorefrontContactChannelsResponse | null {
  if (!isPlainObject(raw)) return null
  if (
    !hasOnlyAllowedKeys(raw, [
      'schema_version',
      'crisp_enabled',
      'crisp_website_id',
      'channels',
      'surfaces',
      'support',
      'degraded',
    ])
  ) {
    return null
  }
  if (raw.degraded !== undefined && typeof raw.degraded !== 'boolean') {
    return null
  }

  const publicPart = validatePublicContactChannelsSettings({
    schema_version: raw.schema_version,
    crisp_enabled: raw.crisp_enabled,
    channels: raw.channels,
    surfaces: raw.surfaces,
    support: raw.support,
  })
  if (!publicPart) return null

  const validWebsiteId =
    publicPart.crisp_enabled === true
      ? parseCrispWebsiteId(raw.crisp_website_id)
      : null
  const effectiveCrispEnabled =
    publicPart.crisp_enabled === true && validWebsiteId !== null

  return {
    ...publicPart,
    crisp_enabled: effectiveCrispEnabled,
    crisp_website_id: effectiveCrispEnabled ? validWebsiteId : null,
    surfaces: filterSurfacesByAvailability(
      publicPart.surfaces,
      publicPart.channels,
      effectiveCrispEnabled
    ),
    ...(raw.degraded === true ? { degraded: true } : {}),
  }
}

/**
 * Deterministic safe fallback operational payload used for:
 * 1. SSR & initial client hydration (Crisp strictly OFF, default operational channels);
 * 2. BFF degraded fallback (`degraded: true`) when backend is unavailable or invalid.
 */
export function buildFallbackContactChannelsResponse(
  options: { degraded?: boolean } = {}
): StorefrontContactChannelsResponse {
  const def = DEFAULT_CONTACT_CHANNELS_SETTINGS
  const channels: ContactChannelsPublicSettings['channels'] = {
    sms: {
      public_label: def.sms.public_label,
      cookie_days: def.sms.pool.cookie_days,
      numbers: [{ ...PRIMARY_SMS_CONTACT }],
    },
    whatsapp: {
      public_label: def.whatsapp.public_label,
      cookie_days: def.whatsapp.pool.cookie_days,
      greeting: def.whatsapp.greeting,
      numbers: def.whatsapp.pool.numbers
        .filter((n) => n.enabled)
        .map(({ id, phone, display }) => ({ id, phone, display })),
    },
    phone: {
      public_label: def.phone.public_label,
      phone: def.phone.phone,
      display: def.phone.display,
    },
    email: {
      public_label: def.email.public_label,
      address: def.email.address,
    },
  }

  for (const network of CONTACT_SOCIAL_NETWORKS) {
    const entry = def.social[network]
    const url = contactSocialUrl(network, entry.handle)
    if (entry.visible && url) {
      channels[network] = { handle: entry.handle, url }
    }
  }

  return {
    schema_version: 1,
    crisp_enabled: false,
    crisp_website_id: null,
    channels,
    surfaces: filterSurfacesByAvailability(def.surfaces, channels, false),
    support: { ...def.support },
    ...(options.degraded ? { degraded: true } : {}),
  }
}

export function generateUniformRandomIndex(length: number): number {
  if (length <= 1) return 0
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    const buf = new Uint32Array(1)
    globalThis.crypto.getRandomValues(buf)
    return buf[0]! % length
  }
  return Math.floor(Math.random() * length)
}

export function buildPinSetCookieHeader(
  cookieName: string,
  entryId: string,
  cookieDays: number,
  isHttps: boolean
): string {
  const safeDays = clampSmsCookieDays(cookieDays)
  const maxAge = safeDays * 86_400
  return `${cookieName}=${encodeURIComponent(entryId)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${isHttps ? '; Secure' : ''}`
}

export function buildWhatsAppPinSetCookieHeader(
  entryId: string,
  cookieDays: number,
  isHttps: boolean
): string {
  return buildPinSetCookieHeader(WA_PIN_COOKIE_NAME, entryId, cookieDays, isHttps)
}

export function readContactPinCookie(
  cookieString: string | null | undefined,
  cookieName: string
): string | null {
  return readDocumentCookieValue(cookieString, cookieName)
}

/**
 * Pure sticky SMS pool resolver for unified `channels.sms`.
 * - Returns `null` when SMS channel is hidden/absent (NEVER falls back to primary).
 * - Preserves `_d4u_sms_seed` and `_d4u_sms_pin` exact mechanics.
 * - Supports in-memory fallback pin when cookies are blocked.
 * - Pins on a 1-row managed pool (`id !== 'primary'`) so adding a 2nd row keeps affinity.
 */
export function resolveStickySmsChannel(input: {
  channel: ContactPublicMessagingChannel | undefined
  pinCookie?: string | null
  seedCookie?: string | null
  memoryPin?: string | null
  randomIndex?: (length: number) => number
}): ResolvedSmsChannel | null {
  const { channel, pinCookie, seedCookie, memoryPin, randomIndex } = input
  if (!channel || !Array.isArray(channel.numbers) || channel.numbers.length === 0) {
    return null
  }

  const cookieDays = clampSmsCookieDays(channel.cookie_days)
  const isPrimaryOnlyLegacyMode =
    channel.numbers.length === 1 &&
    channel.numbers[0]!.id === PRIMARY_SMS_CONTACT.id &&
    channel.numbers[0]!.phone === PRIMARY_SMS_CONTACT.phone

  if (isPrimaryOnlyLegacyMode) {
    const row = channel.numbers[0]!
    return {
      id: row.id,
      publicLabel: channel.public_label,
      phone: row.phone,
      display: row.display || formatContactPhoneDisplay(row.phone),
      href: `sms:${row.phone}`,
      cookieDays,
      isRotated: false,
      shouldUpdatePin: false,
    }
  }

  const trimmedPin = typeof pinCookie === 'string' ? pinCookie.trim() : ''
  if (trimmedPin) {
    const matched = channel.numbers.find((entry) => entry.id === trimmedPin)
    if (matched) {
      return {
        id: matched.id,
        publicLabel: channel.public_label,
        phone: matched.phone,
        display: matched.display || formatContactPhoneDisplay(matched.phone),
        href: `sms:${matched.phone}`,
        cookieDays,
        isRotated: true,
        shouldUpdatePin: false,
      }
    }
  }

  const trimmedMemoryPin = typeof memoryPin === 'string' ? memoryPin.trim() : ''
  if (trimmedMemoryPin) {
    const matched = channel.numbers.find((entry) => entry.id === trimmedMemoryPin)
    if (matched) {
      return {
        id: matched.id,
        publicLabel: channel.public_label,
        phone: matched.phone,
        display: matched.display || formatContactPhoneDisplay(matched.phone),
        href: `sms:${matched.phone}`,
        cookieDays,
        isRotated: true,
        shouldUpdatePin: true,
      }
    }
  }

  const count = channel.numbers.length
  const seed = parseSmsSeed(seedCookie)
  const index =
    count === 1
      ? 0
      : seed !== null
        ? seed % count
        : typeof randomIndex === 'function'
          ? Math.abs(Math.trunc(randomIndex(count))) % count
          : generateUniformSmsSeed() % count

  const chosen = channel.numbers[index]!
  return {
    id: chosen.id,
    publicLabel: channel.public_label,
    phone: chosen.phone,
    display: chosen.display || formatContactPhoneDisplay(chosen.phone),
    href: `sms:${chosen.phone}`,
    cookieDays,
    isRotated: true,
    shouldUpdatePin: true,
  }
}

/**
 * Pure independent sticky WhatsApp pool resolver for unified `channels.whatsapp`.
 * - Returns `null` when WhatsApp channel is hidden/disabled/absent.
 * - Uses its own independent `_d4u_wa_pin` cookie (NEVER reads `_d4u_sms_seed` so
 *   WhatsApp and SMS assignments never correlate).
 * - Still pins on 1 active row so adding a 2nd WhatsApp number later preserves affinity.
 * - Auto re-pins if a pinned row is disabled/removed; falls back to in-memory assignment
 *   when cookies are blocked.
 * - Builds `https://wa.me/<digits>` plus optional `?text=<encodeURIComponent(greeting)>`
 *   ONLY when `greeting` is nonempty plain text.
 */
export function resolveStickyWhatsAppChannel(input: {
  channel: (ContactPublicMessagingChannel & { greeting: string }) | undefined
  pinCookie?: string | null
  memoryPin?: string | null
  randomIndex?: (length: number) => number
}): ResolvedWhatsAppChannel | null {
  const { channel, pinCookie, memoryPin, randomIndex } = input
  if (!channel || !Array.isArray(channel.numbers) || channel.numbers.length === 0) {
    return null
  }

  const cookieDays = clampSmsCookieDays(channel.cookie_days)
  const greeting = (channel.greeting ?? '').trim()

  const buildResult = (
    chosen: ContactPublicNumber,
    shouldUpdatePin: boolean
  ): ResolvedWhatsAppChannel => ({
    id: chosen.id,
    publicLabel: channel.public_label,
    phone: chosen.phone,
    display: chosen.display || formatContactPhoneDisplay(chosen.phone),
    greeting,
    href: contactWhatsAppUrl(chosen.phone, greeting),
    cookieDays,
    isRotated: channel.numbers.length >= 2,
    shouldUpdatePin,
  })

  const trimmedPin = typeof pinCookie === 'string' ? pinCookie.trim() : ''
  if (trimmedPin) {
    const matched = channel.numbers.find((entry) => entry.id === trimmedPin)
    if (matched) {
      return buildResult(matched, false)
    }
  }

  const trimmedMemoryPin = typeof memoryPin === 'string' ? memoryPin.trim() : ''
  if (trimmedMemoryPin) {
    const matched = channel.numbers.find((entry) => entry.id === trimmedMemoryPin)
    if (matched) {
      return buildResult(matched, true)
    }
  }

  const count = channel.numbers.length
  const index =
    count === 1
      ? 0
      : typeof randomIndex === 'function'
        ? Math.abs(Math.trunc(randomIndex(count))) % count
        : generateUniformRandomIndex(count)

  return buildResult(channel.numbers[index]!, true)
}

/**
 * Resolves a complete storefront view from a validated `StorefrontContactChannelsResponse`
 * plus optional client cookie/memory pins. Pure function — safe for SSR (passing empty pins)
 * and post-hydration client commits.
 */
export function resolveContactChannelsView(input: {
  payload: StorefrontContactChannelsResponse
  loaded: boolean
  pathname?: string | null
  smsPinCookie?: string | null
  smsSeedCookie?: string | null
  smsMemoryPin?: string | null
  waPinCookie?: string | null
  waMemoryPin?: string | null
  smsRandomIndex?: (length: number) => number
  waRandomIndex?: (length: number) => number
}): ResolvedContactChannelsView {
  const { payload, loaded, pathname } = input
  const pathExcluded = pathname ? isCrispExcludedRoute(pathname) : false
  const effectiveCrisp =
    !pathExcluded &&
    payload.crisp_enabled === true &&
    parseCrispWebsiteId(payload.crisp_website_id) !== null

  const sms = resolveStickySmsChannel({
    channel: payload.channels.sms,
    pinCookie: input.smsPinCookie,
    seedCookie: input.smsSeedCookie,
    memoryPin: input.smsMemoryPin,
    randomIndex: input.smsRandomIndex,
  })

  const whatsapp = resolveStickyWhatsAppChannel({
    channel: payload.channels.whatsapp,
    pinCookie: input.waPinCookie,
    memoryPin: input.waMemoryPin,
    randomIndex: input.waRandomIndex,
  })

  const phone: ResolvedPhoneChannel | null = payload.channels.phone
    ? {
        publicLabel: payload.channels.phone.public_label,
        phone: payload.channels.phone.phone,
        display:
          payload.channels.phone.display ||
          formatContactPhoneDisplay(payload.channels.phone.phone),
        href: `tel:${payload.channels.phone.phone}`,
      }
    : null

  const email: ResolvedEmailChannel | null = payload.channels.email
    ? {
        publicLabel: payload.channels.email.public_label,
        address: payload.channels.email.address,
        href: `mailto:${payload.channels.email.address}`,
      }
    : null

  const social: Partial<Record<ContactSocialNetwork, ResolvedSocialChannel>> = {}
  for (const network of CONTACT_SOCIAL_NETWORKS) {
    const entry = payload.channels[network]
    if (entry) {
      social[network] = {
        network,
        name: SOCIAL_DISPLAY_NAMES[network],
        handle: entry.handle,
        url: entry.url,
      }
    }
  }

  const isAvailable = (id: ContactChannelId): boolean => {
    switch (id) {
      case 'live_chat':
        return effectiveCrisp
      case 'sms':
        return sms !== null
      case 'whatsapp':
        return whatsapp !== null
      case 'phone':
        return phone !== null
      case 'email':
        return email !== null
      case 'instagram':
      case 'tiktok':
      case 'facebook':
      case 'youtube':
        return Boolean(social[id])
      default:
        return false
    }
  }

  return {
    loaded,
    degraded: payload.degraded === true,
    crispEnabled: effectiveCrisp,
    crispWebsiteId: effectiveCrisp ? payload.crisp_website_id : null,
    sms,
    whatsapp,
    phone,
    email,
    social,
    surfaces: {
      floating_enabled: payload.surfaces.floating_enabled,
      quick: payload.surfaces.quick.filter(isAvailable),
      header: payload.surfaces.header.filter(isAvailable),
      footer_social: payload.surfaces.footer_social.filter(isAvailable),
      contact: payload.surfaces.contact.filter(isAvailable),
      custom365d: payload.surfaces.custom365d.filter(isAvailable),
    },
    support: { ...payload.support },
  }
}

/**
 * Deterministic SSR & initial client hydration snapshot (Crisp strictly OFF,
 * default operational channels, zero cookie/random/DOM reads).
 */
export const DEFAULT_CONTACT_CHANNELS_VIEW: Readonly<ResolvedContactChannelsView> =
  Object.freeze(
    resolveContactChannelsView({
      payload: buildFallbackContactChannelsResponse({ degraded: false }),
      loaded: false,
    })
  )

/**
 * Derives a `ContactChannelDefinition` from a live `ResolvedContactChannelsView`
 * for direct channel IDs (`sms`, `whatsapp`, `phone`, `email`, `instagram`).
 */
export function getResolvedChannelDefinition(
  view: ResolvedContactChannelsView,
  id: ContactChannelDefinition['id']
): ContactChannelDefinition | null {
  switch (id) {
    case 'sms':
      if (!view.sms) return null
      return {
        id: 'sms',
        label: view.sms.publicLabel,
        shortLabel: view.sms.publicLabel,
        displayValue: view.sms.display,
        e164: view.sms.phone,
        href: view.sms.href,
        external: false,
        helper: CONTACT_CHANNEL_DEFAULT_HELPERS.sms,
      }
    case 'whatsapp':
      if (!view.whatsapp) return null
      return {
        id: 'whatsapp',
        label: view.whatsapp.publicLabel,
        shortLabel: view.whatsapp.publicLabel,
        displayValue: view.whatsapp.display,
        e164: view.whatsapp.phone,
        href: view.whatsapp.href,
        external: true,
        helper: CONTACT_CHANNEL_DEFAULT_HELPERS.whatsapp,
      }
    case 'phone':
      if (!view.phone) return null
      return {
        id: 'phone',
        label: view.phone.publicLabel,
        shortLabel: view.phone.publicLabel,
        displayValue: view.phone.display,
        e164: view.phone.phone,
        href: view.phone.href,
        external: false,
        helper: CONTACT_CHANNEL_DEFAULT_HELPERS.phone,
      }
    case 'email':
      if (!view.email) return null
      return {
        id: 'email',
        label: view.email.publicLabel,
        shortLabel: view.email.publicLabel,
        displayValue: view.email.address,
        href: view.email.href,
        external: false,
        helper: CONTACT_CHANNEL_DEFAULT_HELPERS.email,
      }
    case 'instagram':
      if (!view.social.instagram) return null
      return {
        id: 'instagram',
        label: 'Instagram Direct',
        shortLabel: 'Instagram',
        displayValue: view.social.instagram.handle,
        href: view.social.instagram.url,
        external: true,
        helper: CONTACT_CHANNEL_DEFAULT_HELPERS.instagram,
      }
    default:
      return null
  }
}

/**
 * Projects unified public contact channels into the legacy `/shop/api/sms-rotation`
 * backward-compatible shape.
 */
export function projectLegacySmsRotationFromContactChannels(
  payload: StorefrontContactChannelsResponse
): PublicSmsRotationConfig {
  const sms = payload.channels.sms
  if (!sms || sms.numbers.length === 0) {
    return {
      enabled: false,
      cookie_days: SMS_DEFAULT_COOKIE_DAYS,
      numbers: [],
    }
  }
  const isPrimaryOnlyFallback =
    sms.numbers.length === 1 &&
    sms.numbers[0]!.id === PRIMARY_SMS_CONTACT.id &&
    sms.numbers[0]!.phone === PRIMARY_SMS_CONTACT.phone

  if (isPrimaryOnlyFallback) {
    return {
      enabled: false,
      cookie_days: clampSmsCookieDays(sms.cookie_days),
      numbers: sms.numbers.map(({ id, phone, display }) => ({
        id,
        phone,
        display,
      })),
    }
  }

  return {
    enabled: true,
    cookie_days: clampSmsCookieDays(sms.cookie_days),
    numbers: sms.numbers.map(({ id, phone, display }) => ({
      id,
      phone,
      display,
    })),
  }
}

export function persistClientContactPin(
  cookieName: string,
  entryId: string,
  cookieDays: number
): void {
  if (typeof document === 'undefined') return
  const isHttps =
    typeof window !== 'undefined' && window.location?.protocol === 'https:'
  try {
    document.cookie =
      cookieName === SMS_PIN_COOKIE_NAME
        ? buildSmsPinSetCookieHeader(entryId, cookieDays, isHttps)
        : buildPinSetCookieHeader(cookieName, entryId, cookieDays, isHttps)
  } catch {
    // Blocked cookies fall back to the provider's in-memory pin.
  }
}

export { SMS_PIN_COOKIE_NAME, SMS_SEED_COOKIE_NAME }
