import {
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
  PAYMENT_CONTACT_LIMITS,
  codePointLength,
  getPhoneCountryCallingCode,
  normalizePaymentPhoneToE164,
  parseAndNormalizePaymentPhone,
  validatePaymentAddress,
  validatePaymentEmail,
  validatePaymentPhone,
  validatePaymentPostalCode,
  type NormalizedPaymentPhone,
} from '../../../../packages/contracts/src/card-payment-contact.ts'

export {
  ORDER_NOTIFICATION_CONSENT_COPY,
  ORDER_NOTIFICATION_CONSENT_COPY_VERSION,
  ORDER_NOTIFICATION_CONSENT_DISCLOSURE,
  PAYMENT_CONTACT_LIMITS,
  codePointLength,
  getPhoneCountryCallingCode,
  normalizePaymentPhoneToE164,
  parseAndNormalizePaymentPhone,
  type NormalizedPaymentPhone,
}

export const PAYMENT_ADDRESS_MAX_LENGTHS: Record<CheckoutAddressFieldKey, number> = {
  first_name: PAYMENT_CONTACT_LIMITS.first_name,
  last_name: PAYMENT_CONTACT_LIMITS.last_name,
  address_1: PAYMENT_CONTACT_LIMITS.address_1,
  address_2: PAYMENT_CONTACT_LIMITS.address_2,
  city: PAYMENT_CONTACT_LIMITS.city,
  province: PAYMENT_CONTACT_LIMITS.province,
  postal_code: PAYMENT_CONTACT_LIMITS.postal_code,
  country_code: PAYMENT_CONTACT_LIMITS.country_code,
  phone: PAYMENT_CONTACT_LIMITS.phone,
}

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
  countryCode?: string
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

export function validateCheckoutEmail(
  value: string,
  options: ValidateEmailOptions = {}
): string | null {
  return validatePaymentEmail(value, { context: options.context })
}

export function validateCheckoutPhone(
  value: string,
  options: ValidatePhoneOptions = {}
): string | null {
  return validatePaymentPhone(value, options.countryCode)
}

export function normalizeCheckoutPhoneToE164(
  value: string,
  countryCode?: string
): string {
  return normalizePaymentPhoneToE164(value, countryCode) ?? value.trim()
}

export function validateCheckoutPostalCode(
  value: string,
  countryCode: string,
  options: ValidatePostalOptions = {}
): string | null {
  return validatePaymentPostalCode(value, countryCode, {
    required: options.required,
  })
}

export function validateCheckoutAddress(
  input: Partial<CheckoutAddressShape>,
  options: ValidateCheckoutAddressOptions = {}
): CheckoutAddressErrors {
  return validatePaymentAddress(input, {
    postalRequiredMode: options.postalRequiredMode ?? 'us_ca',
    allowedCountries: options.allowedCountries,
    kind: options.kind ?? 'shipping',
  })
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
      // Before submit, a corrected field should wait for its next blur before
      // showing another error. After submit the current errors are always visible.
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
    // After submit, the count and jump targets always reflect the current form,
    // including newly required billing fields, terms, delivery and country rules.
    if (state.hasSubmitted || state.active[id]) {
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
  if (typeof Element === 'undefined' || !(target instanceof Element)) return false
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
