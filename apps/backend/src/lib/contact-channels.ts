import { isSlidesOnlyPatch, normalizeHomepage, publicBanners, setSlides } from './homepage-banners'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'
import {
  CONTACT_SOCIAL_NETWORKS, PRIMARY_SMS_CONTACT, contactSocialUrl, validateContactChannelsSettings,
  type AdminContactChannelsResponse, type ContactChannelId, type ContactChannelsPrivateSettings,
  type ContactChannelsPublicSettings, type ContactMessagingChannel,
} from '../shared/contracts/contact-channels'
import {
  inheritedContactChannels, mergeAdoptedHomepage, mergeHomepageSettings, readPublicHomepageSettings,
  validateHomepageUpdate,
} from './homepage-settings'
import { bad, managementAudit, managementDb, upsertContent, validateWebsiteContent, withContentLocks } from './store-management'

const homepageKey = 'homepage_settings'
export const CONTACT_CHANNELS_KEY = 'contact_channels_settings'
// Every writer, including an old website client, takes these locks in the same order.
const locks = [homepageKey, CONTACT_CHANNELS_KEY]
type Stored = { key: string, payload: unknown, updated_at: Date | null }
type Snapshot = { home?: Stored, hub?: Stored }

export class ContactChannelsError extends Error {
  constructor(readonly status: 409 | 503, readonly code: string, message: string, readonly revision?: string) {
    super(message)
  }
}

async function snapshot(db: Pick<PoolClient, 'query'> = managementDb()): Promise<Snapshot> {
  const { rows } = await db.query<Stored>(
    'SELECT key,payload,updated_at FROM d4u_content_record WHERE key = ANY($1::text[]) AND deleted_at IS NULL',
    [locks]
  )
  return { home: rows.find(r => r.key === homepageKey), hub: rows.find(r => r.key === CONTACT_CHANNELS_KEY) }
}

function resolveSettings({ home, hub }: Snapshot) {
  if (!hub) return inheritedContactChannels(home?.payload)
  try {
    return { value: validateContactChannelsSettings(hub.payload), adoption_warning: null }
  } catch {
    throw new ContactChannelsError(503, 'INVALID_CONTACT_CHANNELS', 'Stored contact settings need repair.')
  }
}

function adminResponse({ home, hub }: Snapshot): AdminContactChannelsResponse {
  const source = hub ? 'contact_channels' : 'inherited_homepage'
  const record = hub ?? home
  // Include record presence, raw JSON and write time. In particular an absent hub
  // and a first publication of the same effective defaults must never compare equal.
  const version = createHash('sha256').update(JSON.stringify(
    hub ? [source, hub] : [source, home ?? null, null]
  )).digest('hex')
  return { version, source, updated_at: record?.updated_at?.toISOString() ?? null, ...resolveSettings({ home, hub }) }
}

export async function readAdminContactChannels() {
  return adminResponse(await snapshot())
}

function publicPool({ public_label, pool }: ContactMessagingChannel) {
  return {
    public_label, cookie_days: pool.cookie_days,
    numbers: pool.numbers.filter(row => row.enabled).map(({ id, phone, display }) => ({ id, phone, display })),
  }
}

function publicSettings(value: ContactChannelsPrivateSettings): ContactChannelsPublicSettings {
  const { crisp, sms, whatsapp, phone, email, social, surfaces, support } = value
  const channels: ContactChannelsPublicSettings['channels'] = {}
  if (sms.visible) {
    channels.sms = sms.pool.enabled ? publicPool(sms) : {
      public_label: sms.public_label, cookie_days: sms.pool.cookie_days, numbers: [{ ...PRIMARY_SMS_CONTACT }],
    }
  }
  if (whatsapp.visible && whatsapp.pool.enabled)
    channels.whatsapp = { ...publicPool(whatsapp), greeting: whatsapp.greeting }
  if (phone.visible) channels.phone = { public_label: phone.public_label, phone: phone.phone, display: phone.display }
  if (email.visible) channels.email = { public_label: email.public_label, address: email.address }
  for (const network of CONTACT_SOCIAL_NETWORKS) {
    const { visible, handle } = social[network]
    const url = contactSocialUrl(network, handle)
    if (visible && url) channels[network] = { handle, url }
  }
  const available = (id: ContactChannelId) => id === 'live_chat' ? crisp.enabled : !!channels[id]
  return {
    schema_version: 1, crisp_enabled: crisp.enabled, channels,
    surfaces: {
      floating_enabled: surfaces.floating_enabled,
      quick: surfaces.quick.filter(available), header: surfaces.header.filter(available),
      contact: surfaces.contact.filter(available), footer_social: surfaces.footer_social.filter(available),
      custom365d: surfaces.custom365d.filter(available),
    },
    support,
  }
}

export async function readPublicContactChannels() {
  const { value, adoption_warning } = resolveSettings(await snapshot())
  if (adoption_warning) {
    // Ambiguous legacy data is for staff review only. Keep the other safe defaults.
    value.crisp.enabled = false
    value.sms.visible = false
  }
  return publicSettings(value)
}

export async function readLegacyHomepage() {
  const { home, hub } = await snapshot()
  const { slides, server_now, next_change_at } = publicBanners(home?.payload, Date.now())
  const page = readPublicHomepageSettings(home?.payload, hub?.payload)
  return { ...setSlides(page, slides), server_now, next_change_at }
}

// A cookie pins an ID to one destination. Changing a phone requires a fresh ID.
// Keep retired IDs in the private audit, outside the editable settings document.
async function checkNumberIds(client: PoolClient, before: ContactChannelsPrivateSettings, after: ContactChannelsPrivateSettings) {
  const retired: Record<'sms' | 'whatsapp', string[]> = { sms: [], whatsapp: [] }
  const added: Record<'sms' | 'whatsapp', string[]> = { sms: [], whatsapp: [] }
  for (const key of ['sms', 'whatsapp'] as const) {
    const old = before[key].pool.numbers
    const next = after[key].pool.numbers
    for (const row of next) {
      const previous = old.find(n => n.id === row.id)
      if (!previous) added[key].push(row.id)
      else if (previous.phone !== row.phone) throw bad('Use a new ' + key + ' ID when changing a phone number.')
    }
    retired[key] = old.filter(row => !next.some(n => n.id === row.id)).map(row => row.id)
  }
  if (added.sms.length || added.whatsapp.length) {
    const { rows } = await client.query(`SELECT 1 FROM d4u_content_record
      WHERE key LIKE 'admin-event:%' AND payload->>'subject'=$1 AND
        (payload #> '{after,retired_ids,sms}' ?| $2::text[] OR
         payload #> '{after,retired_ids,whatsapp}' ?| $3::text[]) LIMIT 1`,
      [CONTACT_CHANNELS_KEY, added.sms, added.whatsapp])
    if (rows.length) throw bad('Retired contact number IDs cannot be reused.')
  }
  return retired
}

export async function saveContactChannels(raw: unknown, actor: string) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('revision' in raw) ||
      typeof raw.revision !== 'string' || !('value' in raw) || Object.keys(raw).length !== 2)
    throw bad('Provide revision and value for contact settings.')
  return withContentLocks(locks, async client => {
    const before = adminResponse(await snapshot(client))
    if (raw.revision !== before.version)
      throw new ContactChannelsError(409, 'CONFIG_CHANGED', 'Contact settings changed. Reload before saving.', before.version)
    if (before.adoption_warning)
      throw new ContactChannelsError(409, 'ADOPTION_BLOCKED', before.adoption_warning, before.version)
    let value: ContactChannelsPrivateSettings
    try {
      value = validateContactChannelsSettings(raw.value)
    } catch (error) {
      throw bad(error instanceof Error ? error.message : 'Invalid contact settings.')
    }
    const sections = Object.keys(value) as (keyof ContactChannelsPrivateSettings)[]
    const changed_sections = sections.filter(key => !isDeepStrictEqual(before.value[key], value[key]))
    if (before.source === 'contact_channels' && !changed_sections.length) return before
    const retired_ids = await checkNumberIds(client, before.value, value)
    const hub = await upsertContent(client, CONTACT_CHANNELS_KEY, value)
    const after = adminResponse({ hub })
    await managementAudit(client, actor, CONTACT_CHANNELS_KEY,
      { version: before.version, source: before.source }, { version: after.version, changed_sections, retired_ids })
    return after
  })
}

export const websiteVersion = (stored: unknown) =>
  createHash('sha256').update(JSON.stringify(stored || {})).digest('hex')

export async function saveHomepageSettings(raw: unknown, revision: string, actor: string) {
  return withContentLocks(locks, async client => {
    const { home, hub } = await snapshot(client)
    const before = home?.payload
    if (revision !== websiteVersion(before))
      throw new ContactChannelsError(409, 'CONFIG_CHANGED', 'This section changed. Reload it first.', websiteVersion(before))
    // A slides-only patch must not normalize even a single unrelated legacy field.
    const merged = isSlidesOnlyPatch(raw) ? before ?? { data: {} } : hub ? mergeAdoptedHomepage(before, raw)
      : mergeHomepageSettings(before, validateHomepageUpdate(validateWebsiteContent(raw)))
    if (!merged) throw new ContactChannelsError(409, 'CONTACT_CHANNELS_MOVED',
      'Edit live chat and SMS in Contact Channels. Reload website settings before saving.')
    const normalized = validateWebsiteContent(normalizeHomepage(merged, raw))
    const { payload: after } = await upsertContent(client, homepageKey, normalized)
    // Website audits also used to include the complete private SMS pool.
    const redact = (value: unknown) => value && JSON.parse(JSON.stringify(value,
      (key, entry) => key === 'sms_rotation' ? '[redacted]' : entry))
    await managementAudit(client, actor, homepageKey, redact(before), redact(after))
    return after
  })
}
