// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { isSimpleEmail } from './custom-order'
import { trackingId } from './tracking'

export type AccountProvider = 'google' | 'apple'
export type AccountOtpPurpose = 'login' | 'password_reset' | 'set_password'
export interface AccountCustomerProfile {
  customer_no?: string | null
  id: string
  email: string
  first_name: string | null
  last_name: string | null
  phone: string | null
  /** Only the native customer-emailpass credential for this mailbox counts. */
  has_password: boolean
  linked_providers: AccountProvider[]
  active_session_count: number
  custom_orders_summary: {
    active_count: number
    pending_review_count: number
    unpaid_balance_cents?: number
    unpaid_balances_by_currency: Array<{ currency_code: string; amount_cents: number }>
  }
}
export interface AccountAuthResponse {
  access_token: string
  refresh_token: string
  token_type: 'Bearer'
  refresh_expires_at: string
  expires_in: number
  customer: AccountCustomerProfile
}
/** HTTP 401 for every unverified password rejection, regardless of mailbox state. */
export const accountInvalidCredentials = {
  code: 'INVALID_CREDENTIALS',
  message: 'Invalid email or password.',
} as const
export interface AccountRateLimited {
  code: 'RATE_LIMITED'
  /** HTTP 429, also returned as the Retry-After header in seconds. */
  retry_after_seconds: number
}
/** POST /store/account/auth/google/challenge with {}. Pass nonce verbatim to GIS. */
export interface GoogleChallenge {
  nonce: string
  challenge_token: string
  expires_in_seconds: number
}
export type GoogleChallengeError =
  | { code: 'INVALID_GOOGLE_CHALLENGE' } // 401. Start a new GIS flow.
  | { code: 'GOOGLE_EMAIL_VERIFICATION_REQUIRED' } // 409. Request a login OTP.
export type WishlistAction = 'toggle' | 'save' | 'add' | 'remove'
export interface WishlistUpdate {
  product_id: string
  /** Omission toggles for older clients. 'save' and 'add' are idempotent synonyms. */
  action?: WishlistAction
}
export interface WishlistResult {
  ids: string[]
  saved: boolean
  /** Authoritative count for the requested product after this change. */
  favorites_count?: number
}
/** All requests need a Store publishable key. Send the guest credential only
 * in this header, alongside customer authentication when merging. */
export const guestFavoriteTokenHeader = 'x-guest-favorite-token'
export const guestFavoriteLimit = 200
/** POST /store/guest-favorites/session with {}. The token is returned only here. */
export interface GuestFavoriteSession {
  token: string
  expires_at: string
}
/** GET /store/guest-favorites. Successful reads and writes renew the session. */
export interface GuestFavorites {
  product_ids: string[]
  expires_at: string
}
/** POST /store/guest-favorites. Keep the same pre-click state on retries. */
export type GuestFavoriteUpdate = { product_id: string } & (
  | { action: 'save' | 'remove' }
  | { action: 'toggle'; expected_saved: boolean }
)
export interface GuestFavoriteResult {
  saved: boolean
  favorites_count: number
  expires_at: string
}
/** POST /store/customers/me/wishlist/merge-guest with {}. */
export interface GuestFavoriteMergeResult {
  /** New memberships only. product_ids is the entire resulting member wishlist. */
  merged_count: number
  product_ids: string[]
  /** Public totals for every guest product, including duplicates. */
  counts: Array<{ product_id: string; favorites_count: number }>
}
export type GuestFavoriteError = AccountRateLimited | {
  code: 'INVALID_INPUT' | 'INVALID_GUEST_TOKEN' | 'PRODUCT_NOT_FOUND' | 'GUEST_FAVORITE_LIMIT'
    | 'SALES_CHANNEL_REQUIRED' | 'FORBIDDEN' | 'AUTH_REQUIRED' | 'SESSION_REVOKED' | 'FAVORITES_UNAVAILABLE'
}
export interface AccountStandardOrderSummary {
  id: string
  display_id: string
  status: string
  currency_code: string
  total: string | null
  created_at: string
}
export interface AccountAddress {
  id: string
  address_name: string | null
  first_name: string | null
  last_name: string | null
  company: string | null
  address_1: string | null
  address_2: string | null
  city: string | null
  province: string | null
  postal_code: string | null
  country_code: string | null
  phone: string | null
  is_default_shipping: boolean
  is_default_billing: boolean
}

export class AccountInputError extends Error {}
function invalid(field: string): never { throw new AccountInputError('Invalid ' + field) }
type Parser<T> = (v: unknown, field: string) => T
function string(max: number, pattern?: RegExp): Parser<string> {
  return (v, f) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max || /[\u0000-\u001f\u007f]/u.test(v) || (pattern && !pattern.test(v))) invalid(f)
    return v.trim()
  }
}
export function accountAddressId(value: unknown) {
  return string(128, /^[A-Za-z0-9_-]+$/)(value, 'addressId')
}
export function accountEmail(value: unknown) {
  const email = string(254)(value, 'email').toLowerCase()
  // One mailbox only. Display names and address lists are never SMTP recipients.
  if (!isSimpleEmail(email) || !/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(email)) invalid('email')
  return email
}
export function accountNewPassword(value: unknown) {
  if (typeof value !== 'string' || value.length > 256 || [...value].length < 8 || [...value].length > 128 ||
      !/\p{L}/u.test(value) || !/\p{Nd}/u.test(value) || value.includes('\0')) invalid('new_password')
  return value
}
const password: Parser<string> = (v, f) => typeof v === 'string' && v.length && v.length <= 4096 ? v : invalid(f)
const bool: Parser<boolean> = (v, f) => typeof v === 'boolean' ? v : invalid(f)
const code = string(6, /^\d{6}$/)
const token = string(128, /^[A-Za-z0-9_-]+$/)
const wishlistAction: Parser<WishlistAction> = (v, f) =>
  v === 'toggle' || v === 'save' || v === 'add' || v === 'remove' ? v : invalid(f)
const phone = string(40, /^[+0-9(). xX#-]+$/)
const name = string(100, /^[\p{L}\p{M} .’'‐‑-]+$/u)
const deviceFields = { device_label: string(120), device_id: string(128) }
// Optional analytics must never invalidate an otherwise valid sign-in.
function anonymousId(value: unknown) {
  try { return trackingId(value) }
  catch { return undefined }
}
const nullable = <T>(parse: Parser<T>): Parser<T | null> => (value, field) => value === null ? null : parse(value,field)
const countries = new Set(('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW').split(' '))
const country: Parser<string> = (v, f) => typeof v === 'string' && countries.has(v) ? v : invalid(f)
const purpose: Parser<'login' | 'password_reset'> = (v, f) => v === 'login' || v === 'password_reset' ? v : invalid(f)
const int = (min: number,max: number): Parser<number> => (v, f) => {
  if ((typeof v !== 'number' && typeof v !== 'string') || !/^\d{1,10}$/.test(String(v)) || Number(v) < min || Number(v) > max) invalid(f)
  return Number(v)
}

type Schema = Record<string, Parser<unknown>>
type Fields<S extends Schema> = { [K in keyof S]: ReturnType<S[K]> }
function object<R extends Schema, O extends Schema>(required: R, optional: O, nonempty = false) {
  return (value: unknown): Fields<R> & Partial<Fields<O>> => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid('request')
    const keys = Object.keys(value)
    if (nonempty && !keys.length) invalid('request')
    const rules = { ...required, ...optional }
    const output: Record<string, unknown> = {}
    const input = value as Record<string, unknown>
    for (const key of keys) {
      if (!Object.prototype.hasOwnProperty.call(rules, key)) invalid('field')
      const parsed = rules[key](input[key], key)
      if (parsed !== undefined) output[key] = parsed
    }
    for (const key of Object.keys(required)) if (!Object.prototype.hasOwnProperty.call(output,key)) invalid(key)
    return output as Fields<R> & Partial<Fields<O>>
  }
}
const identity = { email: accountEmail }
const names = { first_name: name, last_name: name }
const profile = { ...names, phone }
const addressRequired = { address_1: string(200), city: string(100), country_code: country }
const addressOptional = { ...profile, address_name: string(100), company: string(100), address_2: string(200), province: string(100),
  postal_code: string(32), is_default_shipping: bool, is_default_billing: bool }

export const accountInput = {
  requestOtp: object(identity, { purpose }),
  verifyOtp: object({ ...identity, code }, { ...names, ...deviceFields, anonymous_id: anonymousId }),
  login: object({ ...identity, password }, { ...deviceFields }),
  reset: object({ ...identity, code, new_password: accountNewPassword }, { ...deviceFields }),
  googleChallenge: object({}, {}),
  /**
   * Web must submit challenge_token. Native clients should use the same raw nonce
   * flow. Only explicitly allowed native audiences may omit it on nonce-less tokens.
   * On 409, resubmit the identical id_token + challenge_token with the six-digit
   * login OTP in code before the original challenge expires. Single use on success.
   */
  google: object({ id_token: string(16384) }, { ...deviceFields, anonymous_id: anonymousId, code, challenge_token: string(43, /^[A-Za-z0-9_-]{43}$/) }),
  wishlist: object({ product_id: string(128, /^[A-Za-z0-9_-]+$/) }, { action: wishlistAction }),
  guestFavorite(value: unknown): GuestFavoriteUpdate {
    const input = object({ product_id: token, action: wishlistAction }, { expected_saved: bool })(value)
    const { product_id, action, expected_saved } = input
    if (action === 'toggle' && expected_saved !== undefined) return { product_id, action, expected_saved }
    if ((action === 'save' || action === 'remove') && expected_saved === undefined) return { product_id, action }
    return invalid('action')
  },
  wishlistShare: object({ action: string(5, /^share$/) }, {}),
  refresh: object({ refresh_token: token }, { device_id: deviceFields.device_id }),
  logout: object({}, { refresh_token: token, all_devices: bool, current_device: bool }),
  empty: object({}, {}),
  changePassword: object({ new_password: accountNewPassword }, { current_password: password, code, keep_current_device: bool, keep_refresh_token: token }),
  profile: object({}, profile, true),
  createAddress: object(addressRequired, addressOptional),
  updateAddress: object({}, { ...addressRequired, ...addressOptional, first_name: nullable(name), last_name: nullable(name),
    phone: nullable(phone), address_name: nullable(addressOptional.address_name), company: nullable(addressOptional.company),
    address_2: nullable(addressOptional.address_2), province: nullable(addressOptional.province), postal_code: nullable(addressOptional.postal_code) }, true),
  orders: object({}, { limit: int(1,50), offset: int(0,2147483647) }),
}
