import type { CheckoutDraft } from './checkout-draft.ts'
import { SITE_CONTACT_CONFIG } from '../content/pages/contact-config.ts'
import {
  ADDRESS_FIELD_ORDER,
  validateCheckoutAddress,
  validateCheckoutEmail,
  type ValidateCheckoutAddressOptions,
  type ValidateEmailOptions,
} from './checkout-validation.ts'
import { formatMajorDecimalCurrency } from './format.ts'
import { installmentIds, installmentMarket, installmentMethod } from './installments.ts'
import {
  describeStoreError,
  parseRetryAfterSeconds,
  StoreApiError,
} from './store-api.ts'

export type InvoiceProviderId =
  | (typeof installmentIds)[number]
  | 'pp_paypal_paypal'
  | 'pp_oceanpayment_oceanpayment'
  | 'pp_oceanpayment-applepay_oceanpayment'

export interface InvoiceLineItem {
  title: string
  quantity: number
  /** USD major currency unit (e.g. 850 or 19.95 — NOT cents). */
  unit_price: number
  thumbnail?: string | null
}

export interface InvoiceAddress {
  first_name?: string | null
  last_name?: string | null
  company?: string | null
  address_1?: string | null
  address_2?: string | null
  city?: string | null
  province?: string | null
  postal_code?: string | null
  country_code?: string | null
  phone?: string | null
}

export interface InvoiceAddressFormState {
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

export interface InvoicePaymentMethodOption {
  id: InvoiceProviderId | string
  label: string
  enabled: boolean
}

export interface PublicInvoiceView {
  tracking_purchases?: import('./tracking/types.ts').PurchaseSignal[]
  id: string
  display_id: number
  created_at: string
  /** USD major currency unit (e.g. 1250.5 — NOT cents). */
  amount: number
  currency_code: string
  status: 'unpaid' | 'failed' | 'on_hold' | 'approved' | 'paid' | 'refunded' | 'canceled'
  payment_reason?: 'echeck'
  receipt_payment?: { paid_at: string; provider_id: string; time_basis?: 'receipt_received_at'; held_at?: string } | null
  email: string
  items: InvoiceLineItem[]
  shipping_address?: InvoiceAddress | null
  billing_address?: InvoiceAddress | null
  customer_note?: string
  payment_choice: {
    provider_id: InvoiceProviderId | string
    version: number
  }
  ocean_allowed: boolean
  payment_methods?: InvoicePaymentMethodOption[]
  payment_config?: {
    ocean_sandbox?: boolean
    applepay_enabled?: boolean
    applepay_hosted?: boolean
    legacy_installments?: boolean
  }
  payment_path: string
}

export interface InvoicePaymentSession {
  id: string
  provider_id: InvoiceProviderId | string
  data: {
    shipping_address?: InvoiceAddress
    approval_url?: string
    fields?: Record<string, string>
    method?: 'Credit Card' | 'ApplePay' | 'Klarna' | 'Afterpay'
    sandbox?: boolean
    [key: string]: unknown
  }
}

export interface InvoicePaymentPayload {
  provider_id: InvoiceProviderId
  payment_version: number
  email: string
  terms_accepted: boolean
  shipping_address: InvoiceAddressFormState
  same_address: boolean
  billing_address?: InvoiceAddressFormState
}

export type InvoiceAddressErrors = Partial<
  Record<keyof InvoiceAddressFormState, string>
>

export const EMPTY_INVOICE_ADDRESS: InvoiceAddressFormState = {
  first_name: '',
  last_name: '',
  address_1: '',
  address_2: '',
  city: '',
  province: '',
  postal_code: '',
  country_code: 'US',
  phone: '',
}

const ALLOWED_INVOICE_PROVIDERS = new Set<string>([
  ...installmentIds,
  'pp_paypal_paypal',
  'pp_oceanpayment_oceanpayment',
  'pp_oceanpayment-applepay_oceanpayment',
])

export function isInvoiceOceanProvider(providerId: string): boolean {
  return (
    !!installmentMethod(providerId) ||
    providerId === 'pp_oceanpayment_oceanpayment' ||
    providerId === 'pp_oceanpayment-applepay_oceanpayment'
  )
}

/**
 * Formats an invoice major-unit amount (e.g. `850` -> `"$850.00"`, `19.95` -> `"$19.95"`).
 * NEVER divides by 100 — Medusa Store Invoices return major currency units, not cents.
 */
export function formatInvoiceMajorMoney(
  amount: number | string | null | undefined,
  currencyCode = 'usd'
): string {
  if (amount === null || amount === undefined) return '—'
  if (typeof amount === 'number') {
    if (!Number.isFinite(amount)) return '—'
    return formatMajorDecimalCurrency(amount.toFixed(2), currencyCode)
  }
  return formatMajorDecimalCurrency(amount, currencyCode)
}

/**
 * Computes exact major-unit line total (`unit_price * quantity`) via integer cents
 * to avoid IEEE-754 float drift like `19.99 * 3 = 59.970000000000006`.
 */
export function formatInvoiceLineTotal(
  unitPrice: number,
  quantity: number,
  currencyCode = 'usd'
): string {
  if (!Number.isFinite(unitPrice) || !Number.isFinite(quantity)) return '—'
  const lineCents = Math.round(unitPrice * 100) * Math.trunc(quantity)
  return formatMajorDecimalCurrency((lineCents / 100).toFixed(2), currencyCode)
}

/**
 * Masks an email address for receipt presentation (`alex.smith@example.com` -> `a***@example.com`).
 */
export function maskEmailForReceipt(email?: string | null): string | null {
  if (typeof email !== 'string') return null
  const trimmed = email.trim().toLowerCase()
  const atIdx = trimmed.indexOf('@')
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return null
  const local = trimmed.slice(0, atIdx)
  const domain = trimmed.slice(atIdx + 1)
  if (!domain.includes('.')) return null
  const prefix = local.slice(0, Math.min(local.length, local.length > 2 ? 2 : 1))
  return `${prefix}***@${domain}`
}

export function toInvoiceAddressForm(
  addr?: InvoiceAddress | null
): InvoiceAddressFormState {
  if (!addr) return { ...EMPTY_INVOICE_ADDRESS }
  return {
    first_name: addr.first_name?.trim() || '',
    last_name: addr.last_name?.trim() || '',
    address_1: addr.address_1?.trim() || '',
    address_2: addr.address_2?.trim() || '',
    city: addr.city?.trim() || '',
    province: addr.province?.trim() || '',
    postal_code: addr.postal_code?.trim() || '',
    country_code: (addr.country_code?.trim() || 'US').toUpperCase(),
    phone: addr.phone?.trim() || '',
  }
}

// A partial order may provide only an email or country. Restore its empty
// fields only if every populated field agrees with this payer. Never merge
// a different recipient's address with the private contact.
export function compatibleInvoiceDraft(invoice: PublicInvoiceView, draft: CheckoutDraft | null) {
  if (!draft || (invoice.email && invoice.email.trim().toLowerCase() !== draft.email.trim().toLowerCase())) return null
  function matches(order: InvoiceAddress | null | undefined, payer: InvoiceAddressFormState | undefined) {
    return ADDRESS_FIELD_ORDER.every(key => {
      const value = order?.[key]?.trim()
      if (!value) return true
      const saved = payer?.[key]?.trim()
      return key === 'country_code' ? value.toUpperCase() === saved?.toUpperCase() : value === saved
    })
  }
  return matches(invoice.shipping_address, draft.shipping) &&
    matches(invoice.billing_address, draft.sameAddress ? draft.shipping : draft.billing) ? draft : null
}

export function invoiceAddressesDiffer(
  a?: InvoiceAddress | null,
  b?: InvoiceAddress | null
): boolean {
  if (!b) return false
  if (!a) return true
  const na = toInvoiceAddressForm(a)
  const nb = toInvoiceAddressForm(b)
  return (
    na.first_name !== nb.first_name ||
    na.last_name !== nb.last_name ||
    na.address_1 !== nb.address_1 ||
    na.address_2 !== nb.address_2 ||
    na.city !== nb.city ||
    na.province !== nb.province ||
    na.postal_code !== nb.postal_code ||
    na.country_code !== nb.country_code ||
    na.phone !== nb.phone
  )
}

/**
 * Normalizes an invoice address strictly matching backend `cleanInvoiceAddress`
 * (`country_code` lowercased to 2-letter ISO code).
 */
export function normalizeInvoiceAddressForSubmit(
  input: InvoiceAddressFormState
): InvoiceAddressFormState {
  return {
    first_name: input.first_name.trim(),
    last_name: input.last_name.trim(),
    address_1: input.address_1.trim(),
    address_2: input.address_2.trim(),
    city: input.city.trim(),
    province: input.province.trim(),
    postal_code: input.postal_code.trim(),
    country_code: input.country_code.trim().toLowerCase(),
    phone: input.phone.trim(),
  }
}

export function validateInvoiceAddressFields(
  input: InvoiceAddressFormState,
  options: ValidateCheckoutAddressOptions = {}
): InvoiceAddressErrors {
  return validateCheckoutAddress(input, {
    postalRequiredMode: 'us_ca',
    limits: {
      first_name: 200,
      last_name: 200,
      address_1: 200,
      address_2: 200,
      city: 200,
      province: 200,
      postal_code: 200,
      phone: 200,
    },
    ...options,
  })
}

export function validateInvoiceEmail(
  email: string,
  options: ValidateEmailOptions = {}
): string | null {
  return validateCheckoutEmail(email, options)
}

export interface ResolvedInvoiceMethodOption {
  id: InvoiceProviderId
  label: string
  subtitle: string
  available: boolean
  badge?: string
  unavailableReason?: string
}

/**
 * Resolves the selectable payment methods for an invoice strictly honoring
 * `payment_methods[].enabled`, `ocean_allowed`, `payment_config.applepay_enabled`,
 * and browser support when the Apple Pay session runs in this page.
 */
export function resolveInvoicePaymentMethods(
  invoice: PublicInvoiceView,
  applePaySupported: boolean,
  billingCountry = invoice.billing_address?.country_code || invoice.shipping_address?.country_code || 'US'
): ResolvedInvoiceMethodOption[] {
  if (!Array.isArray(invoice.payment_methods) || typeof invoice.ocean_allowed !== 'boolean') {
    return []
  }
  const rawMethods = invoice.payment_methods
  const appleEnabledByStore = invoice.payment_config?.applepay_enabled === true
  const oceanAllowed = invoice.ocean_allowed === true
  const out: ResolvedInvoiceMethodOption[] = []

  for (const m of rawMethods) {
    if (!m || !ALLOWED_INVOICE_PROVIDERS.has(m.id)) continue
    const id = m.id as InvoiceProviderId
    if (m.enabled !== true) continue

    const plan = installmentMethod(id)
    if (plan) {
      if (!oceanAllowed && invoice.payment_config?.legacy_installments !== true) continue
      if (!installmentMarket(billingCountry, invoice.currency_code)) continue
      out.push({ id, label: m.label || plan, available: true,
        subtitle: 'Pay in installments · Subject to approval' })
      continue
    }

    if (id === 'pp_oceanpayment-applepay_oceanpayment') {
      const hosted = invoice.payment_config?.applepay_hosted === true
      if (!appleEnabledByStore || (!hosted && !applePaySupported)) continue
      out.push({
        id,
        label: hosted ? 'Apple Pay' : m.label || 'Apple Pay',
        subtitle: hosted ? 'Requires a compatible Apple device'
          : 'Express biometric checkout on Safari & Apple devices',
        available: oceanAllowed,
        badge: oceanAllowed ? 'Express' : undefined,
        unavailableReason: oceanAllowed ? undefined : 'Over Card Limit',
      })
      continue
    }

    if (id === 'pp_oceanpayment_oceanpayment') {
      out.push({
        id,
        label: m.label || 'Credit or Debit Card',
        subtitle: 'Visa, Mastercard, American Express · Secure embedded card entry',
        available: oceanAllowed,
        unavailableReason: oceanAllowed ? undefined : 'Over Card Limit',
      })
      continue
    }

    out.push({
      id: 'pp_paypal_paypal',
      label: m.label || 'PayPal',
      subtitle: 'Express checkout · Pay in Full or Pay Later inside PayPal',
      available: true,
      badge: !oceanAllowed ? 'Recommended' : 'Express',
    })
  }

  return out
}

export function pickDefaultInvoiceProvider(
  invoice: PublicInvoiceView,
  methods: ResolvedInvoiceMethodOption[]
): InvoiceProviderId | null {
  const current = invoice.payment_choice?.provider_id
  const matched = methods.find((m) => m.id === current && m.available)
  if (matched) return matched.id
  return methods.find((m) => m.available)?.id ?? null
}

export function canPayInvoice(status: PublicInvoiceView['status']): boolean {
  return status === 'unpaid' || status === 'failed'
}

function isInvoiceConflict(err: unknown): err is StoreApiError {
  return err instanceof StoreApiError && (err.status === 400 || err.status === 409)
}

export function isInvoiceVersionConflictError(err: unknown): boolean {
  return isInvoiceConflict(err) && /payment method changed in another (page|tab)/i.test(err.message)
}

export function isInvoiceOpenPaymentError(err: unknown): boolean {
  return isInvoiceConflict(err) && /a payment is already open\b/i.test(err.message)
}

export function isInvoiceTerminalError(err: unknown): boolean {
  return isInvoiceConflict(err) &&
    /\b(?:already (?:been )?paid|(?:is|was|has been) (?:cancell?ed|refunded)|payment is awaiting confirmation|(?:Klarna|The provider) approved this payment)\b/i.test(err.message)
}

export const SAVED_INVOICE_DETAILS_NOTICE =
  'A payment is already open. We restored the saved email and addresses. Please review them before continuing.'
export const INVOICE_VERSION_NOTICE =
  'The payment method changed in another tab. Please review the latest details before continuing.'

export function describeInvoiceError(err: unknown): string {
  if (err instanceof StoreApiError) {
    if (err.status === 404) {
      return 'This payment link could not be found or is no longer active.'
    }
    if (err.status === 429) return describeStoreError(err)
    if (isInvoiceOpenPaymentError(err)) {
      return SAVED_INVOICE_DETAILS_NOTICE
    }
    if (isInvoiceVersionConflictError(err)) {
      return INVOICE_VERSION_NOTICE
    }
    if (isInvoiceTerminalError(err)) {
      return 'This invoice is closed for payment. Please check the latest order status.'
    }
    if (/cancellation has not been confirmed/i.test(err.message)) {
      return 'Cancellation has not been confirmed. Check the payment status before paying again.'
    }
    if (/payment method is no longer available/i.test(err.message)) {
      return 'This payment method is unavailable. Please select another method.'
    }
    if (/invoice was changed/i.test(err.message)) {
      return 'This invoice changed. Please ask your advisor for a new payment link.'
    }
  }
  return `We could not complete your request. Please try again or contact ${SITE_CONTACT_CONFIG.email.displayValue}.`
}

const inFlightInvoiceCompletes = new Map<string, Promise<{ invoice: PublicInvoiceView }>>()

async function invoiceBffRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST'
    body?: Record<string, unknown>
    fetchImpl?: typeof fetch
  } = {}
): Promise<T> {
  const { method = 'GET', body, fetchImpl = fetch } = options
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
  }

  const response = await fetchImpl(path, {
    method,
    headers,
    credentials: 'omit',
    cache: 'no-store',
    ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
  })

  const rawText = await response.text()
  let parsed: Record<string, unknown> = {}
  if (rawText) {
    try {
      const json = JSON.parse(rawText) as unknown
      if (json && typeof json === 'object' && !Array.isArray(json)) {
        parsed = json as Record<string, unknown>
      }
    } catch {
      parsed = {}
    }
  }

  if (!response.ok) {
    const code =
      typeof parsed.code === 'string' && parsed.code.trim()
        ? parsed.code
        : typeof parsed.type === 'string' && parsed.type.trim()
          ? parsed.type.toUpperCase()
          : response.status === 404
            ? 'NOT_FOUND'
            : response.status === 429
              ? 'RATE_LIMITED'
              : `HTTP_${response.status}`
    const message =
      typeof parsed.message === 'string' && parsed.message.trim()
        ? parsed.message
        : `Request failed with status ${response.status}`
    const retryAfterSeconds =
      response.status === 429
        ? parseRetryAfterSeconds(response.headers?.get?.('Retry-After'))
        : undefined
    throw new StoreApiError(
      response.status,
      code,
      message,
      undefined,
      retryAfterSeconds
    )
  }

  return parsed as T
}

export async function fetchInvoiceByToken(
  token: string,
  fetchImpl?: typeof fetch
): Promise<{ invoice: PublicInvoiceView }> {
  return invoiceBffRequest<{ invoice: PublicInvoiceView }>(
    `/pay/api/invoices/${encodeURIComponent(token)}`,
    { method: 'GET', fetchImpl }
  )
}

export async function switchInvoicePaymentMethod(
  token: string,
  payload: { provider_id: InvoiceProviderId; payment_version: number },
  fetchImpl?: typeof fetch
): Promise<{ invoice: PublicInvoiceView }> {
  return invoiceBffRequest<{ invoice: PublicInvoiceView }>(
    `/pay/api/invoices/${encodeURIComponent(token)}/method`,
    {
      method: 'POST',
      body: {
        provider_id: payload.provider_id,
        payment_version: payload.payment_version,
      },
      fetchImpl,
    }
  )
}

export async function beginInvoicePaymentSession(
  token: string,
  payload: InvoicePaymentPayload,
  fetchImpl?: typeof fetch
): Promise<{
  session: InvoicePaymentSession
  payment_choice?: { provider_id: InvoiceProviderId | string; version: number }
}> {
  const shipping = normalizeInvoiceAddressForSubmit(payload.shipping_address)
  const billing =
    payload.same_address === false && payload.billing_address
      ? normalizeInvoiceAddressForSubmit(payload.billing_address)
      : undefined

  return invoiceBffRequest<{
    session: InvoicePaymentSession
    payment_choice?: { provider_id: InvoiceProviderId | string; version: number }
  }>(
    `/pay/api/invoices/${encodeURIComponent(token)}/payment`,
    {
      method: 'POST',
      body: {
        provider_id: payload.provider_id,
        payment_version: payload.payment_version,
        email: payload.email.trim().toLowerCase(),
        terms_accepted: payload.terms_accepted,
        shipping_address: shipping,
        same_address: payload.same_address,
        ...(payload.same_address === false && billing
          ? { billing_address: billing }
          : {}),
      },
      fetchImpl,
    }
  )
}

/**
 * Verifies invoice payment completion via anonymous BFF with StrictMode deduplication.
 * Never trusts URL parameters — only server `invoice.status === 'paid'` confirms payment.
 */
export async function completeInvoicePaymentByToken(
  token: string,
  fetchImpl?: typeof fetch
): Promise<{ invoice: PublicInvoiceView }> {
  const key = token.trim()
  if (!fetchImpl) {
    const existing = inFlightInvoiceCompletes.get(key)
    if (existing) return existing
  }

  const req = invoiceBffRequest<{ invoice: PublicInvoiceView }>(
    `/pay/api/invoices/${encodeURIComponent(token)}/complete`,
    { method: 'POST', body: {}, fetchImpl }
  ).finally(() => {
    if (!fetchImpl && inFlightInvoiceCompletes.get(key) === req) {
      inFlightInvoiceCompletes.delete(key)
    }
  })

  if (!fetchImpl) {
    inFlightInvoiceCompletes.set(key, req)
  }
  return req
}
