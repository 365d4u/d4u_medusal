// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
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
} | ({
  contact_version: 1
  email: string
  shipping_address: CardPaymentAddress
} & ({ same_address?: true; billing_address?: CardPaymentAddress } |
     { same_address: false; billing_address: CardPaymentAddress }))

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

const limits = {
  first_name: 50, last_name: 50, address_1: 500, address_2: 250,
  city: 500, province: 100, postal_code: 50, country_code: 2, phone: 50,
}

function invalid(field: string): never {
  throw new ContractValidationError('COMBINED_CARD_ITEM_INVALID', 'Invalid ' + field, { field })
}

function text(value: unknown, field: string, max: number, optional = false) {
  if (value === undefined && optional) return ''
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) invalid(field)
  const normalized = value.trim()
  if ((!optional && !normalized) || Array.from(normalized).length > max) invalid(field)
  return normalized
}

/** Check for meaningful content without rewriting punctuation or restricting names to Latin script. */
export function hasOceanAddressText(value: unknown): boolean {
  return typeof value === 'string' && /[\p{L}\p{N}]/u.test(value)
}

/** PayPal fields max 200. Ocean limits above apply to each address and joined street max 500. */
export function assertCardPaymentAddress(value: unknown, ocean: boolean, prefix = 'shipping_address'): CardPaymentAddress {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(k => k !== 'company' && !Object.prototype.hasOwnProperty.call(limits,k))) invalid(prefix)
  const input = value as Record<string, unknown>
  if (input.company !== undefined) text(input.company, prefix + '.company', 200, true)
  const field = (key: keyof CardPaymentAddress, optional = false) => {
    const value = text(input[key], prefix + '.' + key, ocean ? limits[key] : 200, optional)
    if (ocean && ['first_name', 'last_name', 'address_1', 'phone'].includes(key) && !hasOceanAddressText(value)) {
      invalid(prefix + '.' + key)
    }
    return value
  }
  const country_code = field('country_code').toLowerCase()
  if (!/^[a-z]{2}$/.test(country_code)) invalid(prefix + '.country_code')
  const address_1 = field('address_1'), address_2 = field('address_2',true)
  if (ocean && Array.from([address_1,address_2].filter(Boolean).join(' ')).length > 500) invalid(prefix + '.address_1')
  const usOrCanada = country_code === 'us' || country_code === 'ca'
  const postal_code = field('postal_code', !usOrCanada)
  if (postal_code && (
      (country_code === 'us' && !/^\d{5}(?:-?\d{4})?$/.test(postal_code)) ||
      (country_code === 'ca' && !/^[a-z]\d[a-z][ -]?\d[a-z]\d$/i.test(postal_code)))) invalid(prefix + '.postal_code')
  return {
    first_name: field('first_name'), last_name: field('last_name'), address_1, address_2,
    city: field('city'), province: field('province', !usOrCanada),
    postal_code, country_code, phone: field('phone'),
  }
}

/** One mailbox, max 254 characters for PayPal or 100 for Ocean. Stable output order for retries.
 * Undefined is reserved for legacy clients. Their existing billing parser remains authoritative.
 */
export function assertCardPaymentContact(input: Record<string, unknown>, provider: CardPaymentChannel): CardPaymentContactV1 | undefined {
  if (input.contact_version === undefined) {
    if (['email','shipping_address','same_address'].some(k => input[k] !== undefined)) invalid('contact_version')
    return undefined
  }
  if (input.contact_version !== 1) invalid('contact_version')
  if (input.same_address !== undefined && typeof input.same_address !== 'boolean') invalid('same_address')
  const same_address = input.same_address !== false
  const ocean = provider !== 'paypal_ppcp' && provider !== 'paypal_pay_in_4'
  const email = text(input.email, 'email', ocean ? 100 : 254).toLowerCase()
  const [local, domain, extra] = email.split('@')
  if (!domain || extra !== undefined || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
      local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
      !domain.includes('.') || domain.split('.').some(part => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) invalid('email')
  const shipping_address = assertCardPaymentAddress(input.shipping_address, ocean)
  const separate = !same_address || input.billing_address !== undefined
    ? assertCardPaymentAddress(input.billing_address, ocean, 'billing_address') : undefined
  if (same_address && separate && JSON.stringify(separate) !== JSON.stringify(shipping_address)) invalid('billing_address')
  const billing_address = same_address ? shipping_address : separate!
  if ((provider === 'klarna' || provider === 'afterpay') && billing_address.country_code !== 'us') invalid('billing_address.country_code')
  return { contact_version: 1, email, shipping_address, same_address, billing_address }
}
