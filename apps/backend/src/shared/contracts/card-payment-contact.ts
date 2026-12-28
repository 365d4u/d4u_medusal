// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import {
  getCountryCallingCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from 'libphonenumber-js/min'
import { ContractValidationError } from './errors'

export interface CardPaymentAddress {
  first_name: string
  last_name: string
  address_1: string
  address_2?: string
  city: string
  province?: string
  postal_code?: string
  country_code: string
  phone: string
}

/** Only the card intent route accepts this extension. Legacy billing can include email. */
export type CardPaymentContactInput = {
  contact_version?: undefined
  email?: never
  shipping_address?: never
  same_address?: never
  billing_address?: Partial<CardPaymentAddress> & { email?: string }
  order_notification_consent?: boolean
} | ({
  contact_version: 1
  email: string
  shipping_address: CardPaymentAddress
  order_notification_consent?: boolean
} & ({ same_address?: true; billing_address?: CardPaymentAddress } |
     { same_address: false; billing_address: CardPaymentAddress }))

export const ORDER_NOTIFICATION_CONSENT_COPY_VERSION = '2026-12-28' as const
export const ORDER_NOTIFICATION_CONSENT_COPY =
  'Send me order, design & shipping updates by email and SMS.'
export const ORDER_NOTIFICATION_CONSENT_DISCLOSURE =
  'Msg & data rates may apply. Reply STOP to opt out, HELP for help.'

export interface OrderNotificationConsentRecord {
  granted: boolean
  channels: readonly ['email', 'sms']
  consented_at: string | null
  copy_version: typeof ORDER_NOTIFICATION_CONSENT_COPY_VERSION
  source_path?: string
}

export function buildOrderNotificationConsentRecord(
  granted: boolean,
  options: { consentedAt?: string | Date; sourcePath?: string } = {}
): OrderNotificationConsentRecord {
  const iso = granted
    ? options.consentedAt instanceof Date
      ? options.consentedAt.toISOString()
      : typeof options.consentedAt === 'string' && options.consentedAt.trim()
        ? options.consentedAt.trim()
        : new Date().toISOString()
    : null
  const sourcePath =
    typeof options.sourcePath === 'string' &&
    /^\/(?!\/)[^\s\u0000-\u001f\u007f]{0,499}$/.test(options.sourcePath.trim())
      ? options.sourcePath.trim()
      : undefined
  return {
    granted,
    channels: ['email', 'sms'] as const,
    consented_at: iso,
    copy_version: ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
    ...(sourcePath ? { source_path: sourcePath } : {}),
  }
}

export function parseOptionalOrderNotificationConsent(value: unknown): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value === 'boolean') return value
  throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Invalid order_notification_consent', {
    field: 'order_notification_consent',
  })
}

export interface CardPaymentContactV1 {
  contact_version: 1
  email: string
  shipping_address: CardPaymentAddress
  same_address: boolean
  billing_address: CardPaymentAddress
}

export type CardPaymentChannel = 'paypal_ppcp' | 'paypal_pay_in_4' | 'ocean_card' | 'ocean_applepay' | 'klarna' | 'afterpay'

/** Staff-only projection. Never return a partial or unverified snapshot. */
export type CardPaymentSubmittedContact = Readonly<{
  source: 'payment_card_frozen'
  email: string
  shipping_address: Readonly<CardPaymentAddress>
  billing_address: Readonly<CardPaymentAddress>
  same_address: boolean
  provider_id: CardPaymentChannel
  captured_at: string
  payment_intent_id: string
  shipping_address_differs?: boolean
} | { source: 'unavailable' | 'conflict' }>

export const PAYMENT_CONTACT_LIMITS = {
  email: 100,
  first_name: 50,
  last_name: 50,
  address_1: 250,
  address_2: 200,
  address_combined: 500,
  city: 100,
  province: 100,
  postal_code: 50,
  country_code: 2,
  phone: 50,
} as const

export type PaymentAddressFieldKey = keyof CardPaymentAddress
export type PaymentAddressErrors = Partial<Record<PaymentAddressFieldKey, string>>
export type PaymentPostalRequiredMode = 'us_ca' | 'always' | 'optional'

export interface ValidatePaymentAddressOptions {
  postalRequiredMode?: PaymentPostalRequiredMode
  allowedCountries?: readonly { iso_2: string }[]
  kind?: 'shipping' | 'billing'
}

const ADDRESS_KEYS: readonly PaymentAddressFieldKey[] = [
  'country_code',
  'first_name',
  'last_name',
  'address_1',
  'address_2',
  'city',
  'province',
  'postal_code',
  'phone',
] as const

const ALLOWED_ADDRESS_KEY_SET: ReadonlySet<string> = new Set(ADDRESS_KEYS)

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SURROGATE_RE = /[\uD800-\uDFFF]/
const EXTENDED_EMOJI_RE = /\p{Extended_Pictographic}|[\u2600-\u27BF\uFE0F\u200D]/u
const HTML_QUOTE_RE = /["<>]/
const URL_RE = /(?:https?:\/\/|www\.)/i
const NAME_FORBIDDEN_RE = /["<>\\;{}[\]|@#$%^*+=~`]/
const NAME_ALLOWED_RE = /^[\p{L}\p{M} '.-]+$/u
const CITY_ALLOWED_RE = /^[\p{L}\p{M}\p{N} '.,/()-]+$/u
const HAS_LETTER_RE = /\p{L}/u
const HAS_ALNUM_RE = /[\p{L}\p{N}]/u
const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const EMAIL_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const SMS_PHONE_ALLOWED_RE = /^\+?[\d ().\-]+$/
const E164_RE = /^\+[1-9]\d{6,14}$/
const ALL_SAME_DIGIT_RE = /^(\d)\1+$/
const NANP_VALID_NATIONAL_RE = /^[2-9]\d{2}[2-9]\d{6}$/
const NANP_FICTIONAL_555_RE = /^\d{3}55501\d{2}$/
const NANP_ZERO_SUBSCRIBER_RE = /^\d{3}0000000$/
const US_ZIP_RE = /^\d{5}(?:-\d{4})?$/
const CA_POSTAL_RE = /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/
const INTL_POSTAL_RE = /^[A-Za-z0-9 -]+$/

export function codePointLength(value: string): number {
  return Array.from(value).length
}

export function hasDisallowedEmoji(value: string): boolean {
  return SURROGATE_RE.test(value) || EXTENDED_EMOJI_RE.test(value)
}

/** Check for meaningful content without rewriting punctuation or restricting names to Latin script. */
export function hasOceanAddressText(value: unknown): boolean {
  return typeof value === 'string' && HAS_ALNUM_RE.test(value)
}

export function validatePaymentEmail(
  value: unknown,
  options: { context?: 'default' | 'payer' } = {}
): string | null {
  const { context = 'default' } = options
  if (typeof value !== 'string') {
    return 'Enter a valid email address (e.g. name@example.com).'
  }
  if (CONTROL_CHAR_RE.test(value) || hasDisallowedEmoji(value) || HTML_QUOTE_RE.test(value)) {
    return 'Enter a valid email address (e.g. name@example.com).'
  }
  const clean = value.trim().toLowerCase()
  if (!clean) {
    return context === 'payer'
      ? "Enter the payer's email address."
      : 'Enter your email address.'
  }
  if (/\s/.test(clean)) {
    return 'Enter a valid email address (e.g. name@example.com).'
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.email) {
    return `Email address must be ${PAYMENT_CONTACT_LIMITS.email} characters or fewer.`
  }
  const [local, domain, extra] = clean.split('@')
  if (
    !local ||
    !domain ||
    extra !== undefined ||
    !EMAIL_LOCAL_RE.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..') ||
    !domain.includes('.') ||
    domain.split('.').some((part) => !EMAIL_DOMAIN_LABEL_RE.test(part))
  ) {
    return 'Enter a valid email address (e.g. name@example.com).'
  }
  return null
}

export function validatePaymentName(
  value: unknown,
  field: 'first_name' | 'last_name',
  options: { kind?: 'shipping' | 'billing' } = {}
): string | null {
  const label = field === 'first_name' ? 'first name' : 'last name'
  const cap = field === 'first_name' ? 'First name' : 'Last name'
  if (typeof value !== 'string') {
    return `Enter a valid ${label} using letters only.`
  }
  if (CONTROL_CHAR_RE.test(value)) {
    return `Remove invalid characters from your ${label}.`
  }
  const clean = value.trim()
  if (!clean) {
    return options.kind === 'billing' ? `Enter ${label}.` : `Enter your ${label}.`
  }
  const max = PAYMENT_CONTACT_LIMITS[field]
  if (codePointLength(clean) > max) {
    return `${cap} must be ${max} characters or fewer.`
  }
  if (
    hasDisallowedEmoji(clean) ||
    NAME_FORBIDDEN_RE.test(clean) ||
    URL_RE.test(clean) ||
    !NAME_ALLOWED_RE.test(clean) ||
    !HAS_LETTER_RE.test(clean)
  ) {
    return `Enter a valid ${label} using letters only.`
  }
  return null
}

export interface NormalizedPaymentPhone {
  e164: string
  country?: string
  countryCallingCode: string
  nationalNumber: string
}

function resolveSupportedPhoneCountry(countryCode?: string): CountryCode | undefined {
  if (typeof countryCode !== 'string') return undefined
  const upper = countryCode.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(upper)) return undefined
  return isSupportedCountry(upper as CountryCode) ? (upper as CountryCode) : undefined
}

export function getPhoneCountryCallingCode(countryCode?: string): string | null {
  const supported = resolveSupportedPhoneCountry(countryCode)
  if (!supported) return null
  return getCountryCallingCode(supported)
}

function invalidPhoneMessage(countryCode?: string): string {
  const upper = typeof countryCode === 'string' ? countryCode.trim().toUpperCase() : ''
  if (upper === 'US' || upper === 'CA') {
    return 'Enter a valid phone number with area code (e.g. +1 310-555-2345).'
  }
  if (upper === 'GB') {
    return 'Enter a valid phone number with country or area code (e.g. +44 7911 123456).'
  }
  if (upper === 'AU') {
    return 'Enter a valid phone number with country or area code (e.g. +61 412 345 678).'
  }
  return 'Enter a valid phone number with country/area code (e.g. +1 310-555-2345).'
}

export function parseAndNormalizePaymentPhone(
  value: unknown,
  countryCode?: string
): { ok: true; value: NormalizedPaymentPhone } | { ok: false; error: string } {
  const fallbackError = invalidPhoneMessage(countryCode)
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return { ok: false, error: fallbackError }
  }
  const clean = value.trim()
  if (!clean) {
    return { ok: false, error: 'Enter your phone number.' }
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.phone) {
    return { ok: false, error: `Phone number must be ${PAYMENT_CONTACT_LIMITS.phone} characters or fewer.` }
  }
  if (hasDisallowedEmoji(clean) || HTML_QUOTE_RE.test(clean) || !SMS_PHONE_ALLOWED_RE.test(clean)) {
    return { ok: false, error: fallbackError }
  }

  let parsed
  if (clean.startsWith('+')) {
    parsed = parsePhoneNumberFromString(clean)
  } else {
    const defaultCountry =
      countryCode === undefined ? ('US' as CountryCode) : resolveSupportedPhoneCountry(countryCode)
    if (!defaultCountry) {
      return { ok: false, error: fallbackError }
    }
    parsed = parsePhoneNumberFromString(clean, defaultCountry)
  }

  if (!parsed || !parsed.isValid() || parsed.ext) {
    return { ok: false, error: fallbackError }
  }

  const e164 = String(parsed.number)
  if (!E164_RE.test(e164)) {
    return { ok: false, error: fallbackError }
  }

  const nationalNumber = String(parsed.nationalNumber || '')
  const countryCallingCode = String(parsed.countryCallingCode || '')
  if (
    !nationalNumber ||
    ALL_SAME_DIGIT_RE.test(nationalNumber) ||
    ALL_SAME_DIGIT_RE.test(e164.slice(1))
  ) {
    return { ok: false, error: fallbackError }
  }

  if (countryCallingCode === '1') {
    if (
      !NANP_VALID_NATIONAL_RE.test(nationalNumber) ||
      NANP_FICTIONAL_555_RE.test(nationalNumber) ||
      NANP_ZERO_SUBSCRIBER_RE.test(nationalNumber)
    ) {
      return { ok: false, error: fallbackError }
    }
  }

  return {
    ok: true,
    value: {
      e164,
      country: parsed.country,
      countryCallingCode,
      nationalNumber,
    },
  }
}

export function normalizePaymentPhoneToE164(
  value: unknown,
  countryCode?: string
): string | null {
  const parsed = parseAndNormalizePaymentPhone(value, countryCode)
  return parsed.ok ? parsed.value.e164 : null
}

export function validatePaymentPhone(value: unknown, countryCode?: string): string | null {
  const parsed = parseAndNormalizePaymentPhone(value, countryCode)
  return parsed.ok ? null : parsed.error
}

export function validatePaymentAddressLine1(value: unknown, address2?: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Remove invalid characters from your street address.'
  }
  const clean = value.trim()
  if (!clean) {
    return 'Enter your street address.'
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.address_1) {
    return `Street address must be ${PAYMENT_CONTACT_LIMITS.address_1} characters or fewer.`
  }
  if (hasDisallowedEmoji(clean) || HTML_QUOTE_RE.test(clean) || !HAS_ALNUM_RE.test(clean)) {
    return 'Enter a valid street address.'
  }
  if (typeof address2 === 'string' && address2.trim()) {
    const joined = [clean, address2.trim()].join(' ')
    if (codePointLength(joined) > PAYMENT_CONTACT_LIMITS.address_combined) {
      return `Street address must be ${PAYMENT_CONTACT_LIMITS.address_combined} characters or fewer.`
    }
  }
  return null
}

export function validatePaymentAddressLine2(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Remove invalid characters.'
  }
  const clean = value.trim()
  if (!clean) return null
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.address_2) {
    return `Apartment or suite must be ${PAYMENT_CONTACT_LIMITS.address_2} characters or fewer.`
  }
  if (hasDisallowedEmoji(clean) || HTML_QUOTE_RE.test(clean)) {
    return 'Enter a valid apartment or suite.'
  }
  return null
}

export function validatePaymentCity(value: unknown): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Remove invalid characters from your city.'
  }
  const clean = value.trim()
  if (!clean) {
    return 'Enter your city.'
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.city) {
    return `City must be ${PAYMENT_CONTACT_LIMITS.city} characters or fewer.`
  }
  if (
    hasDisallowedEmoji(clean) ||
    HTML_QUOTE_RE.test(clean) ||
    URL_RE.test(clean) ||
    !CITY_ALLOWED_RE.test(clean) ||
    !HAS_LETTER_RE.test(clean)
  ) {
    return 'Enter a valid city name.'
  }
  return null
}

export function validatePaymentProvince(value: unknown, countryCode: string): string | null {
  const cc = countryCode.trim().toUpperCase()
  const us = cc === 'US'
  const ca = cc === 'CA'
  if (value === undefined || value === null) {
    return us ? 'Select a state.' : ca ? 'Select a province.' : null
  }
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Remove invalid characters.'
  }
  const clean = value.trim()
  if (!clean) {
    return us ? 'Select a state.' : ca ? 'Select a province.' : null
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.province) {
    return `State or province must be ${PAYMENT_CONTACT_LIMITS.province} characters or fewer.`
  }
  if (hasDisallowedEmoji(clean) || HTML_QUOTE_RE.test(clean) || !HAS_ALNUM_RE.test(clean)) {
    return 'Enter a valid state or province.'
  }
  return null
}

export function validatePaymentPostalCode(
  value: unknown,
  countryCode: string,
  options: { required?: boolean } = {}
): string | null {
  const cc = countryCode.trim().toUpperCase()
  const us = cc === 'US'
  const ca = cc === 'CA'
  const required = options.required ?? (us || ca)
  if (value === undefined || value === null) {
    if (!required) return null
    return us ? 'Enter your ZIP code.' : 'Enter your postal code.'
  }
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Enter a valid postal code using letters and numbers.'
  }
  const clean = value.trim()
  if (!clean) {
    if (!required) return null
    return us ? 'Enter your ZIP code.' : 'Enter your postal code.'
  }
  if (codePointLength(clean) > PAYMENT_CONTACT_LIMITS.postal_code) {
    return us
      ? `ZIP code must be ${PAYMENT_CONTACT_LIMITS.postal_code} characters or fewer.`
      : `Postal code must be ${PAYMENT_CONTACT_LIMITS.postal_code} characters or fewer.`
  }
  if (hasDisallowedEmoji(clean) || !INTL_POSTAL_RE.test(clean) || !/[A-Za-z0-9]/.test(clean)) {
    return 'Enter a valid postal code using letters and numbers.'
  }
  if (us && !US_ZIP_RE.test(clean)) {
    return 'Enter a valid 5-digit ZIP code (e.g. 10022).'
  }
  if (ca && !CA_POSTAL_RE.test(clean)) {
    return 'Enter a valid postal code (e.g. M5V 3L9).'
  }
  return null
}

export function validatePaymentCountryCode(
  value: unknown,
  options: { allowedCountries?: readonly { iso_2: string }[] } = {}
): string | null {
  if (typeof value !== 'string' || CONTROL_CHAR_RE.test(value)) {
    return 'Select a country or region.'
  }
  const cc = value.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(cc)) {
    return 'Select a country or region.'
  }
  if (
    options.allowedCountries &&
    options.allowedCountries.length > 0 &&
    !options.allowedCountries.some((c) => c.iso_2.toUpperCase() === cc)
  ) {
    return "We don't currently ship to this region. Please select another."
  }
  return null
}

export function validatePaymentAddress(
  input: Partial<Record<PaymentAddressFieldKey, unknown>>,
  options: ValidatePaymentAddressOptions = {}
): PaymentAddressErrors {
  const { postalRequiredMode = 'us_ca', allowedCountries, kind = 'shipping' } = options
  const errors: PaymentAddressErrors = {}

  const countryErr = validatePaymentCountryCode(input.country_code, { allowedCountries })
  if (countryErr) errors.country_code = countryErr
  const countryCode = typeof input.country_code === 'string' ? input.country_code.trim().toUpperCase() : ''

  const firstErr = validatePaymentName(input.first_name, 'first_name', { kind })
  if (firstErr) errors.first_name = firstErr

  const lastErr = validatePaymentName(input.last_name, 'last_name', { kind })
  if (lastErr) errors.last_name = lastErr

  const addr2Err = validatePaymentAddressLine2(input.address_2)
  if (addr2Err) errors.address_2 = addr2Err

  const addr1Err = validatePaymentAddressLine1(input.address_1, input.address_2)
  if (addr1Err) errors.address_1 = addr1Err

  const cityErr = validatePaymentCity(input.city)
  if (cityErr) errors.city = cityErr

  const provinceErr = validatePaymentProvince(input.province, countryCode)
  if (provinceErr) errors.province = provinceErr

  const us = countryCode === 'US'
  const ca = countryCode === 'CA'
  const postalRequired =
    postalRequiredMode === 'always'
      ? true
      : postalRequiredMode === 'optional'
        ? false
        : us || ca
  const postalErr = validatePaymentPostalCode(input.postal_code, countryCode, { required: postalRequired })
  if (postalErr) errors.postal_code = postalErr

  const phoneErr = validatePaymentPhone(input.phone, countryCode)
  if (phoneErr) errors.phone = phoneErr

  return errors
}

function invalid(field: string, message = 'Invalid ' + field): never {
  throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', message, { field })
}

/** Reject-only unified address contract across all payment channels and entrypoints. */
export function assertCardPaymentAddress(
  value: unknown,
  _ocean = true,
  prefix = 'shipping_address'
): CardPaymentAddress {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => k !== 'company' && !ALLOWED_ADDRESS_KEY_SET.has(k))
  ) {
    invalid(prefix)
  }
  const input = value as Record<string, unknown>
  if (input.company !== undefined) {
    if (
      typeof input.company !== 'string' ||
      CONTROL_CHAR_RE.test(input.company) ||
      codePointLength(input.company.trim()) > 200
    ) {
      invalid(prefix + '.company')
    }
  }
  const errors = validatePaymentAddress(input, { postalRequiredMode: 'us_ca' })
  for (const key of ADDRESS_KEYS) {
    if (errors[key]) {
      invalid(prefix + '.' + key, errors[key])
    }
  }
  const countryCode = String(input.country_code).trim().toLowerCase()
  const normalizedPhone = normalizePaymentPhoneToE164(input.phone, countryCode)
  if (!normalizedPhone) {
    invalid(prefix + '.phone', validatePaymentPhone(input.phone, countryCode) ?? 'Invalid phone number.')
  }
  return {
    first_name: String(input.first_name).trim(),
    last_name: String(input.last_name).trim(),
    address_1: String(input.address_1).trim(),
    address_2: typeof input.address_2 === 'string' ? input.address_2.trim() : '',
    city: String(input.city).trim(),
    province: typeof input.province === 'string' ? input.province.trim() : '',
    postal_code: typeof input.postal_code === 'string' ? input.postal_code.trim() : '',
    country_code: countryCode,
    phone: normalizedPhone,
  }
}

/** Structural normalizer for read-only historical frozen rows already bound by SHA-256 fingerprint. */
function assertStoredCardPaymentAddress(value: unknown, prefix = 'shipping_address'): CardPaymentAddress {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((k) => k !== 'company' && !ALLOWED_ADDRESS_KEY_SET.has(k))
  ) {
    invalid(prefix)
  }
  const input = value as Record<string, unknown>
  const reqStr = (key: PaymentAddressFieldKey, optional = false) => {
    const raw = input[key]
    if (raw === undefined && optional) return ''
    if (typeof raw !== 'string' || CONTROL_CHAR_RE.test(raw)) invalid(prefix + '.' + key)
    const trimmed = raw.trim()
    if (!optional && !trimmed) invalid(prefix + '.' + key)
    return trimmed
  }
  const country_code = reqStr('country_code').toLowerCase()
  if (!/^[a-z]{2}$/.test(country_code)) invalid(prefix + '.country_code')
  return {
    first_name: reqStr('first_name'),
    last_name: reqStr('last_name'),
    address_1: reqStr('address_1'),
    address_2: reqStr('address_2', true),
    city: reqStr('city'),
    province: reqStr('province', true),
    postal_code: reqStr('postal_code', true),
    country_code,
    phone: reqStr('phone'),
  }
}

/** Unified contact contract across all channels (max 100 email, reject invalid chars, trim-only).
 * Undefined is reserved for legacy clients. Their existing billing parser remains authoritative.
 */
export function assertCardPaymentContact(
  input: Record<string, unknown>,
  provider: CardPaymentChannel
): CardPaymentContactV1 | undefined {
  parseOptionalOrderNotificationConsent(input.order_notification_consent)
  if (input.contact_version === undefined) {
    if (['email', 'shipping_address', 'same_address'].some((k) => input[k] !== undefined)) {
      invalid('contact_version')
    }
    return undefined
  }
  if (input.contact_version !== 1) invalid('contact_version')
  if (input.same_address !== undefined && typeof input.same_address !== 'boolean') {
    invalid('same_address')
  }
  const same_address = input.same_address !== false
  const emailErr = validatePaymentEmail(input.email)
  if (emailErr) invalid('email', emailErr)
  const email = String(input.email).trim().toLowerCase()
  const shipping_address = assertCardPaymentAddress(input.shipping_address, true, 'shipping_address')
  const separate =
    !same_address || input.billing_address !== undefined
      ? assertCardPaymentAddress(input.billing_address, true, 'billing_address')
      : undefined
  if (same_address && separate && JSON.stringify(separate) !== JSON.stringify(shipping_address)) {
    invalid('billing_address')
  }
  const billing_address = same_address ? shipping_address : separate!
  if ((provider === 'klarna' || provider === 'afterpay') && billing_address.country_code !== 'us') {
    invalid('billing_address.country_code')
  }
  return { contact_version: 1, email, shipping_address, same_address, billing_address }
}

/** Read-only parser for historical frozen contact rows verified against their stored SHA-256 fingerprint. */
export function assertStoredCardPaymentContact(
  input: Record<string, unknown>,
  provider: CardPaymentChannel
): CardPaymentContactV1 | undefined {
  if (input.contact_version !== 1) invalid('contact_version')
  if (input.same_address !== undefined && typeof input.same_address !== 'boolean') {
    invalid('same_address')
  }
  const same_address = input.same_address !== false
  if (typeof input.email !== 'string' || CONTROL_CHAR_RE.test(input.email) || !input.email.trim()) {
    invalid('email')
  }
  const email = input.email.trim().toLowerCase()
  const shipping_address = assertStoredCardPaymentAddress(input.shipping_address, 'shipping_address')
  const separate =
    !same_address || input.billing_address !== undefined
      ? assertStoredCardPaymentAddress(input.billing_address, 'billing_address')
      : undefined
  if (same_address && separate && JSON.stringify(separate) !== JSON.stringify(shipping_address)) {
    invalid('billing_address')
  }
  const billing_address = same_address ? shipping_address : separate!
  if ((provider === 'klarna' || provider === 'afterpay') && billing_address.country_code !== 'us') {
    invalid('billing_address.country_code')
  }
  return { contact_version: 1, email, shipping_address, same_address, billing_address }
}
