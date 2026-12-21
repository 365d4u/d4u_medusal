import { bad, validateWebsiteContent } from './store-management'

type Document = Record<string, unknown>

export type SmsRotationEntry = {
  id: string
  phone: string
  display?: string
  label?: string
  enabled: boolean
}

export type SmsRotationConfig = {
  enabled: boolean
  cookie_days: number
  numbers: SmsRotationEntry[]
}

export type PublicSmsRotationEntry = {
  id: string
  phone: string
  display: string
}

export type PublicSmsRotationConfig = {
  enabled: boolean
  cookie_days: number
  numbers: PublicSmsRotationEntry[]
}

type HomepageSettings = Document & {
  crisp_enabled?: boolean
  sms_rotation?: SmsRotationConfig
}
type HomepageUpdate = { envelope: Document | null, fields: HomepageSettings }

export const SMS_ROTATION_DEFAULT_COOKIE_DAYS = 30
export const SMS_ROTATION_MIN_COOKIE_DAYS = 1
export const SMS_ROTATION_MAX_COOKIE_DAYS = 365
export const SMS_ROTATION_MAX_NUMBERS = 10
export const SMS_ROTATION_MAX_LABEL_LENGTH = 60
const SMS_DISPLAY_MAX_LENGTH = 40
const SMS_ID_RE = /^[a-z0-9_-]{1,32}$/
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/
const CONTROL_OR_ANGLE_RE = /[<>\x00-\x1f\x7f]/
const ACTIVE_SCRIPT_RE = /<\s*(script|iframe|object|embed)\b|\bon\w+\s*=|javascript\s*:|data\s*:\s*text\/html/i

function isDocument(value: unknown): value is Document {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function normalizeSmsPhone(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('+')) return null
  const rest = trimmed.slice(1)
  if (!/^[\d\s().-]+$/.test(rest)) return null
  const digits = rest.replace(/[\s().-]+/g, '')
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null
  return `+${digits}`
}

export function formatSmsPhoneDisplay(e164: string): string {
  const usMatch = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164)
  if (usMatch) {
    return `+1 (${usMatch[1]}) ${usMatch[2]}-${usMatch[3]}`
  }
  return e164
}

export function validateSmsRotationConfig(raw: unknown): SmsRotationConfig {
  if (!isDocument(raw)) {
    throw bad('sms_rotation must be an object.')
  }
  if (typeof raw.enabled !== 'boolean') {
    throw bad('sms_rotation.enabled must be a boolean.')
  }
  let cookieDays = SMS_ROTATION_DEFAULT_COOKIE_DAYS
  if (raw.cookie_days !== undefined) {
    if (
      typeof raw.cookie_days !== 'number' ||
      !Number.isInteger(raw.cookie_days) ||
      raw.cookie_days < SMS_ROTATION_MIN_COOKIE_DAYS ||
      raw.cookie_days > SMS_ROTATION_MAX_COOKIE_DAYS
    ) {
      throw bad(
        `sms_rotation.cookie_days must be an integer between ${SMS_ROTATION_MIN_COOKIE_DAYS} and ${SMS_ROTATION_MAX_COOKIE_DAYS}.`
      )
    }
    cookieDays = raw.cookie_days
  }
  if (!Array.isArray(raw.numbers)) {
    throw bad('sms_rotation.numbers must be an array.')
  }
  if (raw.numbers.length > SMS_ROTATION_MAX_NUMBERS) {
    throw bad(`sms_rotation.numbers may contain at most ${SMS_ROTATION_MAX_NUMBERS} entries.`)
  }

  const seenIds = new Set<string>()
  const seenPhones = new Set<string>()
  const numbers: SmsRotationEntry[] = []

  for (const item of raw.numbers) {
    if (!isDocument(item)) {
      throw bad('Each sms_rotation number entry must be an object.')
    }
    if (typeof item.id !== 'string' || !SMS_ID_RE.test(item.id)) {
      throw bad('sms_rotation entry id must match ^[a-z0-9_-]{1,32}$.')
    }
    if (seenIds.has(item.id)) {
      throw bad(`Duplicate sms_rotation entry id: ${item.id}.`)
    }
    seenIds.add(item.id)

    const phone = normalizeSmsPhone(item.phone)
    if (!phone) {
      throw bad('sms_rotation entry phone must be a valid E.164 phone number (+ followed by 7-15 digits).')
    }
    if (seenPhones.has(phone)) {
      throw bad(`Duplicate sms_rotation phone number: ${phone}.`)
    }
    seenPhones.add(phone)

    let display: string
    if (item.display === undefined || item.display === null) {
      display = formatSmsPhoneDisplay(phone)
    } else if (typeof item.display === 'string') {
      const cleaned = item.display.trim()
      if (!cleaned) {
        display = formatSmsPhoneDisplay(phone)
      } else {
        if (cleaned.length > SMS_DISPLAY_MAX_LENGTH || CONTROL_OR_ANGLE_RE.test(cleaned) || ACTIVE_SCRIPT_RE.test(cleaned)) {
          throw bad(`sms_rotation entry display must be 1-${SMS_DISPLAY_MAX_LENGTH} plain characters.`)
        }
        display = cleaned
      }
    } else {
      throw bad('sms_rotation entry display must be a string.')
    }

    let label: string | undefined
    if (item.label !== undefined && item.label !== null) {
      if (typeof item.label !== 'string') {
        throw bad('sms_rotation entry label must be a string.')
      }
      const cleaned = item.label.trim()
      if (cleaned.length > SMS_ROTATION_MAX_LABEL_LENGTH || CONTROL_CHAR_RE.test(cleaned) || ACTIVE_SCRIPT_RE.test(cleaned)) {
        throw bad(`sms_rotation entry label must be at most ${SMS_ROTATION_MAX_LABEL_LENGTH} plain characters.`)
      }
      if (cleaned) label = cleaned
    }

    if (typeof item.enabled !== 'boolean') {
      throw bad('sms_rotation entry enabled must be a boolean.')
    }

    numbers.push({
      id: item.id,
      phone,
      display,
      ...(label !== undefined ? { label } : {}),
      enabled: item.enabled,
    })
  }

  if (raw.enabled && !numbers.some(entry => entry.enabled)) {
    throw bad('Enable at least one SMS number before turning on sms_rotation.')
  }

  return {
    enabled: raw.enabled,
    cookie_days: cookieDays,
    numbers,
  }
}

function normalizeStoredSmsRotation(raw: unknown): SmsRotationConfig {
  if (!isDocument(raw)) {
    return { enabled: false, cookie_days: SMS_ROTATION_DEFAULT_COOKIE_DAYS, numbers: [] }
  }
  const rawDays =
    typeof raw.cookie_days === 'number' && Number.isFinite(raw.cookie_days)
      ? Math.trunc(raw.cookie_days)
      : SMS_ROTATION_DEFAULT_COOKIE_DAYS
  const cookie_days = Math.min(
    SMS_ROTATION_MAX_COOKIE_DAYS,
    Math.max(SMS_ROTATION_MIN_COOKIE_DAYS, rawDays)
  )
  const seenIds = new Set<string>()
  const seenPhones = new Set<string>()
  const numbers: SmsRotationEntry[] = []
  if (Array.isArray(raw.numbers)) {
    for (const item of raw.numbers) {
      if (numbers.length >= SMS_ROTATION_MAX_NUMBERS || !isDocument(item)) continue
      const id = typeof item.id === 'string' ? item.id : ''
      const phone = normalizeSmsPhone(item.phone)
      if (!SMS_ID_RE.test(id) || !phone || seenIds.has(id) || seenPhones.has(phone)) continue
      seenIds.add(id)
      seenPhones.add(phone)
      const displayRaw = typeof item.display === 'string' ? item.display.trim() : ''
      const display =
        displayRaw &&
        displayRaw.length <= SMS_DISPLAY_MAX_LENGTH &&
        !CONTROL_OR_ANGLE_RE.test(displayRaw) &&
        !ACTIVE_SCRIPT_RE.test(displayRaw)
          ? displayRaw
          : formatSmsPhoneDisplay(phone)
      const labelRaw = typeof item.label === 'string' ? item.label.trim() : ''
      const label =
        labelRaw &&
        labelRaw.length <= SMS_ROTATION_MAX_LABEL_LENGTH &&
        !CONTROL_CHAR_RE.test(labelRaw) &&
        !ACTIVE_SCRIPT_RE.test(labelRaw)
          ? labelRaw
          : undefined
      numbers.push({
        id,
        phone,
        display,
        ...(label !== undefined ? { label } : {}),
        enabled: item.enabled === true,
      })
    }
  }
  const enabled = raw.enabled === true && numbers.some(entry => entry.enabled)
  return { enabled, cookie_days, numbers }
}

export function projectPublicSmsRotation(config: SmsRotationConfig): PublicSmsRotationConfig {
  const activeNumbers: PublicSmsRotationEntry[] = config.numbers
    .filter(entry => entry.enabled === true)
    .map(entry => ({
      id: entry.id,
      phone: entry.phone,
      display: entry.display || formatSmsPhoneDisplay(entry.phone),
    }))
  return {
    enabled: config.enabled === true && activeNumbers.length > 0,
    cookie_days: config.cookie_days,
    numbers: activeNumbers,
  }
}

// Imported settings use { status, msg, data }. Older flat records must stay
// readable without a new data object hiding their announcements and videos.
function parts(value: Document) {
  if (!isDocument(value.data)) return { envelope: null, fields: value }
  const { data, crisp_enabled, sms_rotation, ...envelope } = value
  return { envelope, fields: data }
}

export function readHomepageSettings(value: unknown) {
  const current = isDocument(value) && Object.keys(value).length ? value : { data: {} }
  const { envelope, fields } = parts(current)
  const settings: HomepageSettings = { ...fields, crisp_enabled: fields.crisp_enabled === true }
  if (Object.hasOwn(fields, 'sms_rotation') && fields.sms_rotation !== undefined) {
    settings.sms_rotation = normalizeStoredSmsRotation(fields.sms_rotation)
  }
  return envelope ? { ...envelope, data: settings } : settings
}

export function readPublicHomepageSettings(value: unknown) {
  const current = isDocument(value) && Object.keys(value).length ? value : { data: {} }
  const { envelope, fields } = parts(current)
  const settings: Document = { ...fields, crisp_enabled: fields.crisp_enabled === true }
  if (Object.hasOwn(fields, 'sms_rotation') && fields.sms_rotation !== undefined) {
    settings.sms_rotation = projectPublicSmsRotation(normalizeStoredSmsRotation(fields.sms_rotation))
  }
  return envelope ? { ...envelope, data: settings } : settings
}

export function validateHomepageUpdate(value: unknown): HomepageUpdate {
  if (!isDocument(value) || (Object.hasOwn(value, 'data') && !isDocument(value.data))) {
    throw bad('Invalid homepage settings.')
  }
  const { envelope, fields } = parts(value)
  const rootFlag = envelope && Object.hasOwn(value, 'crisp_enabled')
  if (rootFlag && Object.hasOwn(fields, 'crisp_enabled')) throw bad('Specify crisp_enabled only once.')
  const source = rootFlag ? value : fields
  let nextFields: HomepageSettings = { ...fields }
  if (Object.hasOwn(source, 'crisp_enabled')) {
    if (typeof source.crisp_enabled !== 'boolean') throw bad('crisp_enabled must be a boolean.')
    nextFields = { ...nextFields, crisp_enabled: source.crisp_enabled }
  }
  const rootSms = envelope && Object.hasOwn(value, 'sms_rotation')
  if (rootSms && Object.hasOwn(fields, 'sms_rotation')) throw bad('Specify sms_rotation only once.')
  const smsSource = rootSms ? value : fields
  if (Object.hasOwn(smsSource, 'sms_rotation')) {
    nextFields = { ...nextFields, sms_rotation: validateSmsRotationConfig(smsSource.sms_rotation) }
  }
  return { envelope, fields: nextFields }
}

export function mergeHomepageSettings(stored: unknown, update: HomepageUpdate) {
  const current = parts(readHomepageSettings(stored))
  const value = current.envelope
    ? { ...current.envelope, ...update.envelope, data: { ...current.fields, ...update.fields } }
    : { ...current.fields, ...update.envelope, ...update.fields }
  return validateWebsiteContent(value)
}
