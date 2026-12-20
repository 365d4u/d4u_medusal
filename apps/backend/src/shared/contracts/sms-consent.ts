// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
export const SMS_CONSENT_COPY_VERSION = '2026-12-20'
export const SMS_CONSENT_ORDER_SUPPORT_COPY = 'I agree to receive SMS messages from 365D4U regarding my custom jewelry orders, design updates, shipping notifications, and customer support.'
export const SMS_CONSENT_CARRIER_DISCLOSURE = 'Message frequency varies. Msg & data rates may apply. Reply STOP to opt out. Reply HELP for help.'
export const SMS_CONSENT_OPTIONAL_DISCLAIMER = 'SMS consent is optional and is not a condition of purchase or service. You may submit this form without providing a phone number or agreeing to receive text messages.'
export const SMS_CONSENT_TERMS_COPY = 'By submitting this form, you agree to our Terms of Service and acknowledge our Privacy Policy.'
export const SMS_CONSENT_SUCCESS_WITH_SMS = 'Thank you. Your contact details and SMS consent have been saved.'
export const SMS_CONSENT_SUCCESS_WITHOUT_SMS = 'Thank you. Your contact details have been saved without SMS consent.'
export const SMS_CONSENT_PHONE_REQUIRED_MESSAGE = 'Please enter a valid phone number to receive SMS updates.'

export interface SmsConsentSubmissionRequest {
  first_name: string
  last_name: string
  email: string
  phone?: string | null
  sms_consent?: boolean
  terms_accepted?: boolean
  sms_form_version?: typeof SMS_CONSENT_COPY_VERSION
  source_url?: string
  company?: string
}

export const SMS_CONSENT_FIELDS = [
  'first_name', 'last_name', 'phone', 'email', 'sms_consent', 'terms_accepted',
  'sms_form_version', 'source_url', 'company',
] as const satisfies readonly (keyof SmsConsentSubmissionRequest)[]

export interface SmsConsentSubmissionResponse {
  ok: true
  id: string | null
  sms_consent: boolean
  consent_copy_version: typeof SMS_CONSENT_COPY_VERSION
  message: typeof SMS_CONSENT_SUCCESS_WITH_SMS | typeof SMS_CONSENT_SUCCESS_WITHOUT_SMS
}

export const SMS_CONSENT_ERRORS = {
  INVALID_BODY: 'Invalid form submission.',
  MISSING_REQUIRED_FIELDS: 'Please complete all required contact fields.',
  INVALID_PHONE: 'Please enter a valid phone number.',
  INVALID_EMAIL: 'Please enter a valid email address.',
  TERMS_REQUIRED: 'Please accept the Terms of Service and Privacy Policy.',
  RATE_LIMITED: 'Too many submissions. Please wait a few minutes and try again.',
} as const

export interface ValidatedSmsConsentSubmission {
  first_name: string
  last_name: string
  phone: string | null
  phone_normalized: string | null
  email: string
  sms_consent: boolean
  terms_accepted: true
  source_url: string
}

type InvalidCode = Exclude<keyof typeof SMS_CONSENT_ERRORS, 'RATE_LIMITED'>
type ValidationResult =
  | { ok: false; code: InvalidCode; message: string }
  | { ok: true; honeypot: true; sms_consent: boolean }
  | { ok: true; honeypot: false; value: ValidatedSmsConsentSubmission }

function invalid(code: InvalidCode, message: string = SMS_CONSENT_ERRORS[code]): ValidationResult {
  return { ok: false, code, message }
}

const controls = /[\p{Cc}\p{Cs}]/u
const lengthOf = (text: string) => Array.from(text).length

export function normalizeSmsConsentPhone(raw: unknown): string | null {
  if (typeof raw !== 'string' || lengthOf(raw) > 32 || /[\0\p{Cs}]/u.test(raw)) return null
  const trimmed = raw.trim()
  if (!/^\+?[0-9\s().-]+$/.test(trimmed)) return null
  const normalized = trimmed.replace(/[\s().-]+/g, '')
  return /^\+?[0-9]{7,15}$/.test(normalized) ? normalized : null
}

function validName(raw: unknown): raw is string {
  return typeof raw === 'string' && !controls.test(raw) && !/[<>]/.test(raw) && lengthOf(raw.trim()) <= 100
}

function validEmail(email: string) {
  if (email.length > 190) return false
  const parts = email.split('@')
  if (parts.length !== 2) return false
  const [local, domain] = parts
  if (local.length > 64 || !local.split('.').every(part => /^[a-z0-9!#$%&'*+/=?^_{}|~\x60-]+$/.test(part))) return false
  const labels = domain.split('.')
  return labels.length >= 2 && labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
}

// Evidence needs the page only. Never retain query parameters, credentials or fragments.
function sourcePage(raw: unknown): string | null {
  if (raw === undefined) return '/sms-consent'
  if (typeof raw !== 'string' || lengthOf(raw) > 500 || controls.test(raw) || /[\\\s]/.test(raw)) return null
  const relative = /^\/(?!\/)/.test(raw)
  if (!relative && !/^https:\/\/[^/]/i.test(raw)) return null
  try {
    const url = relative ? new URL(raw, 'https://store.invalid') : new URL(raw)
    if (url.username || url.password || (relative && /^\/(?:\/|%2f|%5c)/i.test(url.pathname))) return null
    const page = (relative ? '' : url.origin) + url.pathname
    return page.length <= 500 ? page : null
  } catch { return null }
}

export function validateSmsConsentSubmission(input: unknown): ValidationResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid('INVALID_BODY')
  if (Object.keys(input).some(key => !SMS_CONSENT_FIELDS.includes(key as keyof SmsConsentSubmissionRequest)))
    return invalid('INVALID_BODY')
  const { first_name, last_name, phone, email, terms_accepted = true, sms_consent = false,
    sms_form_version, source_url, company = '' } = input as Record<string, unknown>
  if (typeof company !== 'string' || lengthOf(company) > 200) return invalid('INVALID_BODY')
  if (company.trim()) return { ok: true, honeypot: true, sms_consent: Boolean(sms_consent) }
  if (typeof sms_consent !== 'boolean' ||
      (sms_form_version !== undefined && sms_form_version !== SMS_CONSENT_COPY_VERSION)) return invalid('INVALID_BODY')
  if ([first_name, last_name, email].some(field => field == null || (typeof field === 'string' && !field.trim())))
    return invalid('MISSING_REQUIRED_FIELDS')
  if (!validName(first_name) || !validName(last_name)) return invalid('INVALID_BODY')
  if (typeof email !== 'string') return invalid('INVALID_EMAIL')
  const address = email.trim().toLowerCase()
  if (!validEmail(address)) return invalid('INVALID_EMAIL')

  const hasPhone = phone != null && !(typeof phone === 'string' && !phone.trim())
  let phoneValue: string | null = null
  let phoneNormalized: string | null = null
  if (sms_consent) {
    if (!hasPhone || typeof phone !== 'string') return invalid('INVALID_PHONE', SMS_CONSENT_PHONE_REQUIRED_MESSAGE)
    phoneNormalized = normalizeSmsConsentPhone(phone)
    if (!phoneNormalized) return invalid('INVALID_PHONE', SMS_CONSENT_PHONE_REQUIRED_MESSAGE)
    phoneValue = phone.trim()
  } else if (hasPhone) {
    if (typeof phone !== 'string') return invalid('INVALID_PHONE')
    phoneNormalized = normalizeSmsConsentPhone(phone)
    if (!phoneNormalized) return invalid('INVALID_PHONE')
    phoneValue = phone.trim()
  }

  if (terms_accepted !== true) return invalid('TERMS_REQUIRED')
  const page = sourcePage(source_url)
  if (!page) return invalid('INVALID_BODY')
  return { ok: true, honeypot: false, value: {
    first_name: first_name.trim(), last_name: last_name.trim(), phone: phoneValue,
    phone_normalized: phoneNormalized, email: address, sms_consent, terms_accepted, source_url: page,
  } }
}
