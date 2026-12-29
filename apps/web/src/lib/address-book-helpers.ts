import type {
  AccountAddress,
  AccountAddressInput,
} from './account-api.ts'
import type { StorefrontCartAddress } from './cart-api.ts'
import {
  normalizeCheckoutPhoneToE164,
  type CheckoutAddressShape,
} from './checkout-validation.ts'
import { matchesMaskedEmail } from './deposit-checkout-policy.ts'

function normText(value: unknown, upper = false): string {
  if (typeof value !== 'string') return ''
  const collapsed = value.trim().replace(/\s+/g, ' ')
  return upper ? collapsed.toUpperCase() : collapsed.toLowerCase()
}

export function isCheckoutAddressEmpty(
  addr?: Partial<CheckoutAddressShape> | null
): boolean {
  if (!addr) return true
  return !(
    addr.first_name?.trim() ||
    addr.last_name?.trim() ||
    addr.address_1?.trim() ||
    addr.address_2?.trim() ||
    addr.city?.trim() ||
    addr.province?.trim() ||
    addr.postal_code?.trim() ||
    addr.phone?.trim()
  )
}

/**
 * Picks the default shipping address for auto-fill:
 * 1. Explicit `is_default_shipping === true`
 * 2. Otherwise the most recently saved address (backend orders `id ASC`, ULID monotonic)
 */
export function pickDefaultShippingAddress(
  addresses: readonly AccountAddress[]
): AccountAddress | null {
  if (!addresses.length) return null
  return (
    addresses.find((addr) => addr.is_default_shipping) ??
    addresses[addresses.length - 1] ??
    null
  )
}

/**
 * Picks the explicit default billing address if one is configured.
 * Returns null if no address is explicitly marked `is_default_billing === true`.
 */
export function pickDefaultBillingAddress(
  addresses: readonly AccountAddress[]
): AccountAddress | null {
  if (!addresses.length) return null
  return addresses.find((addr) => addr.is_default_billing) ?? null
}

export function accountAddressToFormShape(
  addr: AccountAddress,
  allowedCountryCodes?: ReadonlySet<string>
): CheckoutAddressShape {
  const rawCountry = (addr.country_code || '').trim().toUpperCase()
  const country_code = allowedCountryCodes
    ? allowedCountryCodes.has(rawCountry)
      ? rawCountry
      : ''
    : rawCountry || 'US'
  return {
    first_name: addr.first_name?.trim() || '',
    last_name: addr.last_name?.trim() || '',
    address_1: addr.address_1?.trim() || '',
    address_2: addr.address_2?.trim() || '',
    city: addr.city?.trim() || '',
    province: addr.province?.trim() || '',
    postal_code: addr.postal_code?.trim() || '',
    country_code,
    phone: addr.phone?.trim() || '',
  }
}

export function accountAddressToCartForm(
  addr: AccountAddress,
  allowedCountryCodes?: ReadonlySet<string>
): StorefrontCartAddress {
  return {
    ...accountAddressToFormShape(addr, allowedCountryCodes),
    company: addr.company?.trim() || '',
  }
}

export function matchesSavedAccountAddress(
  form: Partial<CheckoutAddressShape>,
  saved: AccountAddress
): boolean {
  const formCountry = normText(form.country_code, true)
  const savedCountry = normText(saved.country_code, true)
  if (!formCountry || formCountry !== savedCountry) return false
  const formPhone = form.phone?.trim()
    ? normalizeCheckoutPhoneToE164(form.phone, formCountry)
    : ''
  const savedPhone = saved.phone?.trim()
    ? normalizeCheckoutPhoneToE164(saved.phone, savedCountry)
    : ''
  return (
    normText(form.first_name) === normText(saved.first_name) &&
    normText(form.last_name) === normText(saved.last_name) &&
    normText(form.address_1) === normText(saved.address_1) &&
    normText(form.address_2) === normText(saved.address_2) &&
    normText(form.city) === normText(saved.city) &&
    normText(form.province) === normText(saved.province) &&
    normText(form.postal_code, true) === normText(saved.postal_code, true) &&
    formPhone === savedPhone
  )
}

export function upsertSavedAccountAddress(
  existing: readonly AccountAddress[],
  saved: AccountAddress
): AccountAddress[] {
  const next = existing.map((item) => {
    if (item.id === saved.id) return saved
    return {
      ...item,
      ...(saved.is_default_shipping ? { is_default_shipping: false } : {}),
      ...(saved.is_default_billing ? { is_default_billing: false } : {}),
    }
  })
  if (next.some((item) => item.id === saved.id)) {
    return next
  }
  return [...next, saved]
}

export interface ThirdPartyPaymentContext {
  sessionEmail: string | null | undefined
  formEmail?: string | null | undefined
  orderOwnerEmail?: string | null | undefined
  maskedOwnerEmail?: string | null | undefined
}

/**
 * Returns true when the signed-in shopper appears to be paying for someone else's
 * order/invoice/payment card, or when no verified session email is available.
 * Used to prevent auto-overwriting a recipient's address and prevent polluting
 * a proxy payer's personal address book.
 */
export function isThirdPartyPayment(ctx: ThirdPartyPaymentContext): boolean {
  const me = ctx.sessionEmail?.trim().toLowerCase() || ''
  if (!me) return true
  const owner = ctx.orderOwnerEmail?.trim().toLowerCase() || ''
  if (owner && owner !== me) return true
  const masked = ctx.maskedOwnerEmail?.trim() || ''
  if (masked && !matchesMaskedEmail(me, masked)) return true
  const typed = ctx.formEmail?.trim().toLowerCase() || ''
  if (typed && typed !== me) return true
  return false
}

export function shouldAutoPrefillSavedShipping(params: {
  savedAddresses: readonly AccountAddress[]
  currentShipping?: Partial<CheckoutAddressShape> | null
  hasServerPrefill?: boolean
  draftRestored?: boolean
  userInteracted?: boolean
  isThirdParty?: boolean
}): AccountAddress | null {
  if (
    params.isThirdParty ||
    params.hasServerPrefill ||
    params.draftRestored ||
    params.userInteracted ||
    params.savedAddresses.length === 0 ||
    !isCheckoutAddressEmpty(params.currentShipping)
  ) {
    return null
  }
  return pickDefaultShippingAddress(params.savedAddresses)
}

export function shouldAutoPrefillSavedBilling(params: {
  savedAddresses: readonly AccountAddress[]
  currentBilling?: Partial<CheckoutAddressShape> | null
}): AccountAddress | null {
  if (params.savedAddresses.length === 0 || !isCheckoutAddressEmpty(params.currentBilling)) {
    return null
  }
  return pickDefaultBillingAddress(params.savedAddresses)
}

export function canOfferSaveAddressToAccount(
  ctx: ThirdPartyPaymentContext & { signedIn: boolean }
): boolean {
  if (!ctx.signedIn) return false
  return !isThirdPartyPayment(ctx)
}

export function buildAccountAddressCreatePayloadFromForm(
  shipping: Partial<CheckoutAddressShape> & { company?: string }
): AccountAddressInput | null {
  const countryCode = (shipping.country_code || '').trim().toUpperCase()
  const address1 = (shipping.address_1 || '').trim()
  const city = (shipping.city || '').trim()
  const firstName = (shipping.first_name || '').trim()
  const lastName = (shipping.last_name || '').trim()
  const rawPhone = (shipping.phone || '').trim()
  if (!countryCode || !address1 || !city || !firstName || !lastName || !rawPhone) {
    return null
  }
  const normalizedPhone = normalizeCheckoutPhoneToE164(rawPhone, countryCode)
  return {
    first_name: firstName,
    last_name: lastName,
    address_1: address1,
    city,
    country_code: countryCode,
    phone: normalizedPhone,
    ...(shipping.company?.trim() ? { company: shipping.company.trim() } : {}),
    ...(shipping.address_2?.trim() ? { address_2: shipping.address_2.trim() } : {}),
    ...(shipping.province?.trim() ? { province: shipping.province.trim() } : {}),
    ...(shipping.postal_code?.trim() ? { postal_code: shipping.postal_code.trim() } : {}),
  }
}

/**
 * Best-effort silent save of a validated checkout shipping address to the signed-in
 * shopper's address book. Always fail-open with a bounded timeout so payment is never blocked.
 */
export async function saveAddressToAccountQuietly(
  shipping: Partial<CheckoutAddressShape> & { company?: string },
  options: {
    createAddress?: (payload: AccountAddressInput) => Promise<{ address: AccountAddress }>
    timeoutMs?: number
  } = {}
): Promise<AccountAddress | null> {
  if (typeof options.createAddress !== 'function') return null
  const payload = buildAccountAddressCreatePayloadFromForm(shipping)
  if (!payload) return null
  const timeoutMs = options.timeoutMs ?? 2500
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await Promise.race([
      options.createAddress(payload).then((res) => res?.address ?? null),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs)
      }),
    ])
    return result
  } catch {
    return null
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
