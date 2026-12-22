// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import { accountEmail } from './account'
import { ContractValidationError } from './errors'
import type { Cents, CurrencyCode } from './money'

const briefLimits = { notes: 1000, preferred_contact: 160, metal_preference: 100, size_note: 100 }
type Brief = Partial<Record<keyof typeof briefLimits, string>>

export interface SelfServeDepositRequest extends Brief {
  product_id: string
  /** Required when no Idempotency-Key header is present. */
  idempotency_key?: string
}

export interface SelfServeDepositResponse {
  draft_id: string
  draft_number?: string
  card_id: string
  card_token: string
  card_no?: string
  pay_path: `/pay/${string}`
  product_id: string
  product_title: string
  deposit_cents: Cents
  estimated_total_cents: Cents
  currency_code: CurrencyCode
  expires_at: string
  reused: boolean
}

export const SELF_SERVE_DEPOSIT_BRIEF_FIELDS = Object.keys(briefLimits) as (keyof Brief)[]
export const SELF_SERVE_DEPOSIT_FIELDS = ['product_id', 'idempotency_key', ...SELF_SERVE_DEPOSIT_BRIEF_FIELDS]

function invalid(message: string): never {
  throw new ContractValidationError('INVALID_DRAFT_REQUEST', message)
}

export function assertSelfServeDepositRequest(input: unknown, header?: unknown): SelfServeDepositRequest & { idempotency_key: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a JSON object')
  const raw = input as Record<string, unknown>
  if (Object.keys(raw).some(field => !SELF_SERVE_DEPOSIT_FIELDS.includes(field))) invalid('Unsupported request field')
  const product_id = raw.product_id
  if (typeof product_id !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(product_id)) invalid('Invalid product_id')
  if (header !== undefined && raw.idempotency_key !== undefined && header !== raw.idempotency_key)
    invalid('Idempotency keys must match')
  const key = header === undefined ? raw.idempotency_key : header
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key))
    throw new ContractValidationError('IDEMPOTENCY_KEY_REQUIRED', 'A valid idempotency key is required')
  const brief: Brief = {}
  for (const field of SELF_SERVE_DEPOSIT_BRIEF_FIELDS) {
    const value = raw[field]
    if (value === undefined) continue
    if (typeof value !== 'string' || /[<>]/.test(value) || Array.from(value).length > briefLimits[field])
      invalid('Invalid plain text for ' + field)
    const text = value.replace(/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/gu, ' ').trim()
    if (text) brief[field] = text
  }
  return { product_id, idempotency_key: key, ...brief }
}

export interface GuestDepositRequest extends SelfServeDepositRequest {
  email: string
}

export const GUEST_DEPOSIT_FIELDS = [...SELF_SERVE_DEPOSIT_FIELDS, 'email']

export function assertGuestDepositRequest(input: unknown, header?: unknown): GuestDepositRequest & { idempotency_key: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Expected a JSON object')
  const { email, ...request } = input as Record<string, unknown>
  const deposit = assertSelfServeDepositRequest(request, header)
  try {
    return { ...deposit, email: accountEmail(email) }
  } catch {
    throw new ContractValidationError('INVALID_CUSTOMER_EMAIL', 'Enter a valid email address')
  }
}
