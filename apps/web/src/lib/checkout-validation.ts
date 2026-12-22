export const CA_PROVINCES: Record<string, string> = {
  AB: 'Alberta',
  BC: 'British Columbia',
  MB: 'Manitoba',
  NB: 'New Brunswick',
  NL: 'Newfoundland and Labrador',
  NS: 'Nova Scotia',
  NT: 'Northwest Territories',
  NU: 'Nunavut',
  ON: 'Ontario',
  PE: 'Prince Edward Island',
  QC: 'Quebec',
  SK: 'Saskatchewan',
  YT: 'Yukon',
}

export interface CheckoutAddressShape {
  first_name: string
  last_name: string
  address_1: string
  address_2: string
  city: string
  province: string
  postal_code: string
  country_code: string
  phone: string
}

export type CheckoutAddressFieldKey = keyof CheckoutAddressShape

export type CheckoutAddressErrors = Partial<
  Record<CheckoutAddressFieldKey, string>
>

export type PostalRequiredMode = 'us_ca' | 'always' | 'optional'

export const ADDRESS_FIELD_ORDER: readonly CheckoutAddressFieldKey[] = [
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

export interface ValidationIssue {
  id: string
  message: string
}

export interface ValidateEmailOptions {
  ocean?: boolean
  context?: 'default' | 'payer'
}

export interface ValidatePhoneOptions {
  ocean?: boolean
  maxLen?: number
}

export interface ValidatePostalOptions {
  required?: boolean
  maxLen?: number
}

export interface ValidateCheckoutAddressOptions {
  ocean?: boolean
  postalRequiredMode?: PostalRequiredMode
  allowedCountries?: readonly { iso_2: string }[]
  kind?: 'shipping' | 'billing'
  limits?: Partial<Record<CheckoutAddressFieldKey, number>>
}

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const EMAIL_LOCAL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/
const EMAIL_DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const PHONE_CHARS_RE = /^[+\d\s().-]+$/
const US_ZIP_RE = /^\d{5}(?:-?\d{4})?$/
const CA_POSTAL_RE = /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/
const GENERAL_POSTAL_RE = /^[\p{L}\p{N}][\p{L}\p{N} -]*$/u

const OCEAN_ADDRESS_LIMITS: Record<CheckoutAddressFieldKey, number> = {
  first_name: 50,
  last_name: 50,
  address_1: 500,
  address_2: 250,
  city: 500,
  province: 100,
  postal_code: 50,
  country_code: 2,
  phone: 50,
}

export function codePointLength(value: string): number {
  return Array.from(value).length
}

/**
 * Matches backend Oceanpayment text hygiene (strips unsafe HTML/control chars
 * before checking whether meaningful text remains).
 */
export function cleanOceanHostedText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f<>`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

export function validateCheckoutEmail(
  value: string,
  options: ValidateEmailOptions = {}
): string | null {
  const { ocean = false, context = 'default' } = options
  if (CONTROL_CHAR_RE.test(value)) {
    return 'Enter a valid email address (e.g. name@example.com).'
  }
  const clean = value.trim().toLowerCase()
  if (!clean) {
    return context === 'payer'
      ? "Enter the payer's email address."
      : 'Enter your email address.'
  }
  const maxLen = ocean ? 50 : 254
  if (codePointLength(clean) > maxLen) {
    return ocean
      ? 'Please use an email under 50 characters for this payment method.'
      : 'Email address must be 254 characters or fewer.'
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
  if (ocean && local.includes("'")) {
    return "Please use an email without apostrophes (') for this payment method."
  }
  return null
}

export function validateCheckoutPhone(
  value: string,
  options: ValidatePhoneOptions = {}
): string | null {
  const { ocean = false, maxLen } = options
  if (CONTROL_CHAR_RE.test(value)) {
    return 'Enter a valid phone number with area or country code.'
  }
  const clean = value.trim()
  if (!clean || (ocean && !cleanOceanHostedText(clean))) {
    return 'Enter your phone number.'
  }
  const limit = ocean
    ? Math.min(OCEAN_ADDRESS_LIMITS.phone, maxLen ?? OCEAN_ADDRESS_LIMITS.phone)
    : (maxLen ?? 200)
  if (codePointLength(clean) > limit) {
    return `Phone number must be ${limit} characters or fewer.`
  }
  if (!PHONE_CHARS_RE.test(clean)) {
    return 'Enter a valid phone number with area or country code.'
  }
  const digits = clean.replace(/\D/g, '')
  if (digits.length < 7 || digits.length > 15) {
    return 'Enter a valid phone number with area or country code.'
  }
  return null
}

export function validateCheckoutPostalCode(
  value: string,
  countryCode: string,
  options: ValidatePostalOptions = {}
): string | null {
  const { required = false, maxLen = 50 } = options
  if (CONTROL_CHAR_RE.test(value)) {
    return 'Enter a valid postal code using letters and numbers.'
  }
  const cc = countryCode.trim().toUpperCase()
  const us = cc === 'US'
  const ca = cc === 'CA'
  const clean = value.trim()
  if (!clean) {
    if (!required) return null
    return us ? 'Enter your ZIP code.' : 'Enter your postal code.'
  }
  if (codePointLength(clean) > maxLen) {
    return us
      ? `ZIP code must be ${maxLen} characters or fewer.`
      : `Postal code must be ${maxLen} characters or fewer.`
  }
  if (!GENERAL_POSTAL_RE.test(clean)) {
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

export function validateCheckoutAddress(
  input: Partial<CheckoutAddressShape>,
  options: ValidateCheckoutAddressOptions = {}
): CheckoutAddressErrors {
  const {
    ocean = false,
    postalRequiredMode = 'us_ca',
    allowedCountries,
    kind = 'shipping',
    limits,
  } = options

  const errors: CheckoutAddressErrors = {}
  const rawRecord = input as Record<string, unknown>

  const limitFor = (key: CheckoutAddressFieldKey): number => {
    const custom = limits?.[key]
    if (ocean) {
      return custom !== undefined
        ? Math.min(custom, OCEAN_ADDRESS_LIMITS[key])
        : OCEAN_ADDRESS_LIMITS[key]
    }
    return custom ?? 200
  }

  for (const key of ADDRESS_FIELD_ORDER) {
    const rawVal = rawRecord[key]
    if (typeof rawVal === 'string' && CONTROL_CHAR_RE.test(rawVal)) {
      errors[key] = 'Remove invalid characters.'
    }
  }

  const firstName = (input.first_name ?? '').trim()
  const lastName = (input.last_name ?? '').trim()
  const address1 = (input.address_1 ?? '').trim()
  const address2 = (input.address_2 ?? '').trim()
  const city = (input.city ?? '').trim()
  const province = (input.province ?? '').trim()
  const postalCode = (input.postal_code ?? '').trim()
  const countryCode = (input.country_code ?? '').trim().toUpperCase()
  const phone = (input.phone ?? '').trim()

  const us = countryCode === 'US'
  const ca = countryCode === 'CA'
  const postalRequired =
    postalRequiredMode === 'always'
      ? true
      : postalRequiredMode === 'optional'
        ? false
        : us || ca

  if (!errors.country_code) {
    if (!/^[A-Z]{2}$/.test(countryCode)) {
      errors.country_code = 'Select a country or region.'
    } else if (
      allowedCountries &&
      allowedCountries.length > 0 &&
      !allowedCountries.some((c) => c.iso_2.toUpperCase() === countryCode)
    ) {
      errors.country_code =
        "We don't currently ship to this region. Please select another."
    }
  }

  if (!errors.first_name) {
    if (!firstName || (ocean && !cleanOceanHostedText(firstName))) {
      errors.first_name =
        kind === 'billing' ? 'Enter first name.' : 'Enter your first name.'
    } else if (codePointLength(firstName) > limitFor('first_name')) {
      errors.first_name = `Must be ${limitFor('first_name')} characters or fewer.`
    }
  }

  if (!errors.last_name) {
    if (!lastName || (ocean && !cleanOceanHostedText(lastName))) {
      errors.last_name =
        kind === 'billing' ? 'Enter last name.' : 'Enter your last name.'
    } else if (codePointLength(lastName) > limitFor('last_name')) {
      errors.last_name = `Must be ${limitFor('last_name')} characters or fewer.`
    }
  }

  if (!errors.address_2 && address2) {
    if (codePointLength(address2) > limitFor('address_2')) {
      errors.address_2 = `Apartment or suite must be ${limitFor('address_2')} characters or fewer.`
    }
  }

  if (!errors.address_1) {
    const joinedStreet = [address1, address2].filter(Boolean).join(' ')
    if (!address1 || (ocean && !cleanOceanHostedText(address1))) {
      errors.address_1 = 'Enter your street address.'
    } else if (codePointLength(address1) > limitFor('address_1')) {
      errors.address_1 = `Street address must be ${limitFor('address_1')} characters or fewer.`
    } else if (ocean && codePointLength(joinedStreet) > 500) {
      errors.address_1 = 'Street address must be 500 characters or fewer.'
    }
  }

  if (!errors.city) {
    if (!city) {
      errors.city = 'Enter your city.'
    } else if (codePointLength(city) > limitFor('city')) {
      errors.city = 'City name is too long.'
    }
  }

  if (!errors.province) {
    if ((us || ca) && !province) {
      errors.province = us ? 'Select a state.' : 'Select a province.'
    } else if (province && codePointLength(province) > limitFor('province')) {
      errors.province = `State / Province must be ${limitFor('province')} characters or fewer.`
    }
  }

  if (!errors.postal_code) {
    const postalErr = validateCheckoutPostalCode(postalCode, countryCode, {
      required: postalRequired,
      maxLen: limitFor('postal_code'),
    })
    if (postalErr) errors.postal_code = postalErr
  }

  if (!errors.phone) {
    const phoneErr = validateCheckoutPhone(phone, {
      ocean,
      maxLen: limitFor('phone'),
    })
    if (phoneErr) errors.phone = phoneErr
  }

  return errors
}

export function addressFieldDomId(
  prefix: string,
  kind: 'shipping' | 'billing',
  key: CheckoutAddressFieldKey
): string {
  const base = prefix ? `${prefix}-${kind}` : kind
  return `${base}-${key === 'country_code' ? 'country' : key.replaceAll('_', '-')}`
}

export function buildAddressErrorMap(
  prefix: string,
  kind: 'shipping' | 'billing',
  errors: CheckoutAddressErrors
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of ADDRESS_FIELD_ORDER) {
    const msg = errors[key]
    if (msg) out[addressFieldDomId(prefix, kind, key)] = msg
  }
  return out
}

export function pickAddressVisibleErrors(
  prefix: string,
  kind: 'shipping' | 'billing',
  visibleMap: Record<string, string>
): CheckoutAddressErrors {
  const out: CheckoutAddressErrors = {}
  for (const key of ADDRESS_FIELD_ORDER) {
    const msg = visibleMap[addressFieldDomId(prefix, kind, key)]
    if (msg) out[key] = msg
  }
  return out
}

export function buildOrderedAddressIds(
  prefix: string,
  kind: 'shipping' | 'billing'
): string[] {
  return ADDRESS_FIELD_ORDER.map((key) => addressFieldDomId(prefix, kind, key))
}

export function formatSummaryBannerMessage(count: number): string {
  return count === 1
    ? 'Please complete 1 required field to continue.'
    : `Please complete ${count} required fields to continue.`
}

export function formatRemainingFieldsMessage(count: number): string {
  return count === 1
    ? '1 required field remaining'
    : `${count} required fields remaining`
}

/**
 * Pure 4-beat validation interaction state machine:
 * 1. Pristine load -> 0 visible errors
 * 2. onBlur -> validate only touched field (ignore untouched blank fields before submit)
 * 3. onSubmit -> activate all current errors simultaneously
 * 4. onChange -> clear active error immediately once valid
 */
export interface ValidationInteractionState {
  hasSubmitted: boolean
  dirty: Record<string, boolean>
  active: Record<string, boolean>
}

export type ValidationInteractionAction =
  | { type: 'change'; id: string; stillInvalid?: boolean }
  | { type: 'blur'; id: string; value: string; hasError: boolean }
  | { type: 'submit'; errorIds: string[] }
  | { type: 'reconcile_channel'; errorIds: string[] }
  | { type: 'clear_ids'; ids: string[] }
  | { type: 'reset' }

export function createInitialValidationState(): ValidationInteractionState {
  return {
    hasSubmitted: false,
    dirty: {},
    active: {},
  }
}

export function reduceValidationState(
  state: ValidationInteractionState,
  action: ValidationInteractionAction
): ValidationInteractionState {
  switch (action.type) {
    case 'reset':
      return createInitialValidationState()

    case 'change': {
      const nextDirty = state.dirty[action.id]
        ? state.dirty
        : { ...state.dirty, [action.id]: true }
      // Once a previously-active field becomes valid onChange, clear its active flag immediately
      // so subsequent edits don't flash red mid-typing until the next blur or submit.
      if (state.active[action.id] && action.stillInvalid === false) {
        const nextActive = { ...state.active }
        delete nextActive[action.id]
        return { ...state, dirty: nextDirty, active: nextActive }
      }
      return nextDirty === state.dirty ? state : { ...state, dirty: nextDirty }
    }

    case 'blur': {
      const shouldShow =
        action.hasError &&
        (state.hasSubmitted ||
          Boolean(state.dirty[action.id]) ||
          action.value.trim().length > 0)
      if (shouldShow) {
        if (state.active[action.id]) return state
        return { ...state, active: { ...state.active, [action.id]: true } }
      }
      if (!action.hasError && state.active[action.id]) {
        const nextActive = { ...state.active }
        delete nextActive[action.id]
        return { ...state, active: nextActive }
      }
      return state
    }

    case 'submit': {
      const nextActive: Record<string, boolean> = {}
      for (const id of action.errorIds) {
        nextActive[id] = true
      }
      return {
        ...state,
        hasSubmitted: true,
        active: nextActive,
      }
    }

    case 'reconcile_channel': {
      if (!state.hasSubmitted) return state
      const nextActive: Record<string, boolean> = { ...state.active }
      for (const id of action.errorIds) {
        nextActive[id] = true
      }
      return { ...state, active: nextActive }
    }

    case 'clear_ids': {
      let changed = false
      const nextActive = { ...state.active }
      const nextDirty = { ...state.dirty }
      for (const id of action.ids) {
        if (nextActive[id]) {
          delete nextActive[id]
          changed = true
        }
        if (nextDirty[id]) {
          delete nextDirty[id]
          changed = true
        }
      }
      return changed ? { ...state, active: nextActive, dirty: nextDirty } : state
    }
  }
}

export function computeVisibleErrors(
  state: ValidationInteractionState,
  rawErrors: Record<string, string | null | undefined>,
  orderedIds: readonly string[]
): {
  visibleErrors: Record<string, string>
  visibleIssues: ValidationIssue[]
  allIssues: ValidationIssue[]
} {
  const visibleErrors: Record<string, string> = {}
  const visibleIssues: ValidationIssue[] = []
  const allIssues: ValidationIssue[] = []

  for (const id of orderedIds) {
    const msg = rawErrors[id]
    if (!msg) continue
    allIssues.push({ id, message: msg })
    if (state.active[id]) {
      visibleErrors[id] = msg
      visibleIssues.push({ id, message: msg })
    }
  }

  return { visibleErrors, visibleIssues, allIssues }
}

export function cycleNextErrorFieldId(
  issues: readonly ValidationIssue[],
  activeElementId?: string | null
): string | null {
  if (issues.length === 0) return null
  if (!activeElementId) return issues[0].id
  const currentIndex = issues.findIndex((item) => item.id === activeElementId)
  if (currentIndex === -1) return issues[0].id
  return issues[(currentIndex + 1) % issues.length].id
}

export function isSubmitTriggerTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof HTMLElement === 'undefined') return false
  if (!(target instanceof HTMLElement)) return false
  return Boolean(target.closest('[data-checkout-submit="true"]'))
}

export function scrollAndFocusField(id: string | null | undefined): boolean {
  if (!id || typeof document === 'undefined') return false
  const el = document.getElementById(id)
  if (!el) return false
  const reducedMotion =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (typeof el.scrollIntoView === 'function') {
    el.scrollIntoView({
      behavior: reducedMotion ? 'auto' : 'smooth',
      block: 'center',
    })
  }
  if (typeof el.focus === 'function') {
    el.focus({ preventScroll: true })
  }
  return true
}

/**
 * Normalizes Oceanpayment client-side iframe/card callback text into calm C-end
 * English without exposing internal gateway codes or raw XML.
 */
export function sanitizeCardFrameMessage(rawMessage?: string | null): string {
  const trimmed = (rawMessage ?? '').trim()
  if (
    /card\s*(number|no)|expir|cvv|cvc|security\s*code|incomplete|empty|required/i.test(
      trimmed
    )
  ) {
    return 'Please complete your card number, expiry date, and security code.'
  }
  return 'Your card could not be authorized. Check your card details or try another payment method.'
}
