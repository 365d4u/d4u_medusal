import { useEffect, useState } from 'react'
import {
  CONTACT_SOCIAL_NETWORKS,
  DEFAULT_CONTACT_CHANNELS_SETTINGS,
  contactSocialUrl,
  contactWhatsAppUrl,
  formatContactPhoneDisplay,
  normalizeContactPhone,
  type ContactChannelsPublicSettings,
  type ContactSocialNetwork,
} from '../../../../packages/contracts/src/contact-channels'

export const CONTACT_CHANNELS_ENDPOINT = '/shop/api/contact-channels'
export const SMS_PIN_COOKIE = '_d4u_sms_pin'
export const WA_PIN_COOKIE = '_d4u_wa_pin'

const SOCIAL_DISPLAY_NAMES: Readonly<Record<ContactSocialNetwork, string>> = {
  instagram: 'Instagram',
  tiktok: 'TikTok',
  facebook: 'Facebook',
  youtube: 'YouTube',
}

export interface LpHeaderContactChannel {
  id: 'email' | 'sms' | 'phone' | 'whatsapp'
  label: string
  href: string
  external: boolean
}

export interface LpFooterSocialChannel {
  network: ContactSocialNetwork
  name: string
  handle: string
  url: string
}

export function readBrowserCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim())
      } catch {
        return part.slice(eq + 1).trim()
      }
    }
  }
  return null
}

export function canQuerySameOriginStorefrontApi(): boolean {
  if (typeof window === 'undefined') return false
  const host = window.location.hostname.toLowerCase()
  const params = new URLSearchParams(window.location.search)
  if (params.get('preview') === '1' || params.get('__no_track') === '1') return false
  if (
    !host ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.workers.dev') ||
    host.endsWith('.pages.dev')
  ) {
    return false
  }
  return true
}

export function buildDefaultContactChannelsSettings(): ContactChannelsPublicSettings {
  const def = DEFAULT_CONTACT_CHANNELS_SETTINGS
  const channels: ContactChannelsPublicSettings['channels'] = {
    sms: {
      public_label: def.sms.public_label,
      cookie_days: def.sms.pool.cookie_days,
      numbers: def.sms.pool.numbers
        .filter((n) => n.enabled)
        .map(({ id, phone, display }) => ({ id, phone, display })),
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
    channels,
    surfaces: {
      floating_enabled: def.surfaces.floating_enabled,
      quick: [...def.surfaces.quick],
      header: [...def.surfaces.header],
      footer_social: [...def.surfaces.footer_social],
      contact: [...def.surfaces.contact],
      custom365d: [...def.surfaces.custom365d],
    },
    support: { ...def.support },
  }
}

export function pickPoolNumber<T extends { id: string; phone: string; display: string }>(
  numbers: readonly T[] | undefined,
  pinCookieName: string,
): T | null {
  if (!Array.isArray(numbers) || numbers.length === 0) return null
  const pin = readBrowserCookie(pinCookieName)
  if (pin) {
    const matched = numbers.find((entry) => entry.id === pin)
    if (matched) return matched
  }
  return numbers[0] ?? null
}

export function resolveHeaderContactChannels(
  settings: ContactChannelsPublicSettings,
): LpHeaderContactChannel[] {
  const order = settings.surfaces.header ?? DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.header
  const result: LpHeaderContactChannel[] = []

  for (const id of order) {
    if (id === 'email' && settings.channels.email?.address) {
      result.push({
        id: 'email',
        label: settings.channels.email.public_label || 'Email Support',
        href: `mailto:${settings.channels.email.address}`,
        external: false,
      })
    } else if (id === 'sms' && settings.channels.sms) {
      const picked = pickPoolNumber(settings.channels.sms.numbers, SMS_PIN_COOKIE)
      const phone = picked ? normalizeContactPhone(picked.phone) : null
      if (phone) {
        const rawSmsLabel = settings.channels.sms.public_label || 'iMessage'
        result.push({
          id: 'sms',
          label: /^imessage\s*\/\s*sms$/i.test(rawSmsLabel.trim()) ? 'iMessage' : rawSmsLabel,
          href: `imessage:${phone}`,
          external: false,
        })
      }
    } else if (id === 'whatsapp' && settings.channels.whatsapp) {
      const picked = pickPoolNumber(settings.channels.whatsapp.numbers, WA_PIN_COOKIE)
      const phone = picked ? normalizeContactPhone(picked.phone) : null
      if (phone) {
        let href = `https://wa.me/${phone.slice(1)}`
        try {
          href = contactWhatsAppUrl(phone, settings.channels.whatsapp.greeting || '')
        } catch {
          // Keep clean wa.me fallback
        }
        result.push({
          id: 'whatsapp',
          label: settings.channels.whatsapp.public_label || 'WhatsApp',
          href,
          external: true,
        })
      }
    } else if (id === 'phone' && settings.channels.phone) {
      const phone = normalizeContactPhone(settings.channels.phone.phone)
      if (phone) {
        result.push({
          id: 'phone',
          label: settings.channels.phone.public_label || 'Call Us',
          href: `tel:${phone}`,
          external: false,
        })
      }
    }
  }

  return result
}

export function resolveFooterSocialChannels(
  settings: ContactChannelsPublicSettings,
): LpFooterSocialChannel[] {
  const order = settings.surfaces.footer_social ?? DEFAULT_CONTACT_CHANNELS_SETTINGS.surfaces.footer_social
  const result: LpFooterSocialChannel[] = []
  for (const network of order) {
    const entry = settings.channels[network]
    if (!entry?.url) continue
    result.push({
      network,
      name: SOCIAL_DISPLAY_NAMES[network],
      handle: entry.handle,
      url: entry.url,
    })
  }
  return result
}

export function resolveChannelDisplayPhone(phone: string, display?: string): string {
  return display || formatContactPhoneDisplay(phone)
}

let cachedSettings: ContactChannelsPublicSettings | null = null
let inflightPromise: Promise<ContactChannelsPublicSettings | null> | null = null

function fetchSharedContactChannels(): Promise<ContactChannelsPublicSettings | null> {
  if (cachedSettings) return Promise.resolve(cachedSettings)
  if (inflightPromise) return inflightPromise

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null
  const timeoutId = typeof window !== 'undefined' ? window.setTimeout(() => controller?.abort(), 4000) : null

  inflightPromise = fetch(CONTACT_CHANNELS_ENDPOINT, {
    method: 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    signal: controller?.signal,
  })
    .then(async (res) => {
      if (!res.ok || res.status === 204) return null
      return (await res.json().catch(() => null)) as Partial<ContactChannelsPublicSettings> | null
    })
    .then((json) => {
      if (!json || json.schema_version !== 1 || !json.channels || !json.surfaces) {
        return null
      }
      const base = buildDefaultContactChannelsSettings()
      const merged: ContactChannelsPublicSettings = {
        schema_version: 1,
        crisp_enabled: false,
        channels: { ...base.channels, ...json.channels },
        surfaces: { ...base.surfaces, ...json.surfaces },
        support: json.support ? { ...base.support, ...json.support } : base.support,
      }
      cachedSettings = merged
      return merged
    })
    .catch(() => null)
    .finally(() => {
      if (timeoutId !== null && typeof window !== 'undefined') {
        window.clearTimeout(timeoutId)
      }
      inflightPromise = null
    })

  return inflightPromise
}

export function useLpContactChannels(): ContactChannelsPublicSettings {
  const [settings, setSettings] = useState<ContactChannelsPublicSettings>(() =>
    cachedSettings ?? buildDefaultContactChannelsSettings(),
  )

  useEffect(() => {
    if (!canQuerySameOriginStorefrontApi()) return
    let cancelled = false
    void fetchSharedContactChannels().then((resolved) => {
      if (!cancelled && resolved) {
        setSettings(resolved)
      }
    })
    return () => {
      cancelled = true
    }
  }, [])

  return settings
}
