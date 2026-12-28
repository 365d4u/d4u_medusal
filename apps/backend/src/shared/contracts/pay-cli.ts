// AUTO-GENERATED from packages/*/src — DO NOT EDIT DIRECTLY
import * as z from 'zod'
import type { PaymentBillRiskStatus, PaymentBillStatus } from './payment-bills'

export const PAY_CLI_CONFIRM_THRESHOLD_CENTS = 200_000
export const PAY_CLI_MAX_TOTAL_CENTS = 100_000_000
export const PAY_CLI_MAX_ITEMS = 30
export const PAY_CLI_MAX_QUANTITY = 1_000
export const PAY_CLI_MAX_TITLE_LENGTH = 200
export const PAY_CLI_MAX_NOTE_LENGTH = 2_000
export const PAY_CLI_LIST_DEFAULT_LIMIT = 20
export const PAY_CLI_LIST_MAX_LIMIT = 100

export const PAY_CLI_STATUS_FILTERS = ['unpaid', 'paid', 'void'] as const
export type PayCliStatusFilter = typeof PAY_CLI_STATUS_FILTERS[number]

export const PAY_CLI_STATUS_FILTER_MAP: Record<PayCliStatusFilter, PaymentBillStatus> = {
  unpaid: 'unpaid',
  paid: 'paid',
  void: 'canceled',
}

export const PAY_CLI_MAIL_STATES = ['not_requested', 'disabled', 'pending_confirm', 'queued'] as const
export type PayCliMailState = typeof PAY_CLI_MAIL_STATES[number]

export const PAY_CLI_WARNINGS = ['SHORT_UNAVAILABLE', 'DETAIL_PENDING_RECHECK', 'EMAIL_QUEUE_PENDING_RECONCILE'] as const
export type PayCliWarning = typeof PAY_CLI_WARNINGS[number]

export const PAY_CLI_FORBIDDEN_FIELDS = [
  'target_order_id',
  'metadata',
  'no_ocean_limit',
  'request_ocean_limit_exemption',
  'provider',
  'provider_id',
  'custom_code',
  'ttl_days',
  'target_url',
  'url',
  'domain',
  'namespace',
  'sources',
  'source',
  'origin',
  'created_by',
] as const

export type PayCliErrorCode =
  | 'INVALID_INPUT'
  | 'INVALID_BODY'
  | 'INVALID_QUERY'
  | 'INVALID_INVOICE_NUMBER'
  | 'INVALID_IDEMPOTENCY_KEY'
  | 'FORBIDDEN_FIELD'
  | 'FORBIDDEN'
  | 'FORBIDDEN_ACTION'
  | 'AUTH_REQUIRED'
  | 'NOT_FOUND'
  | 'CONFIRM_REQUIRED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'CONTACT_VERSION_CONFLICT'
  | 'INVOICE_NOT_PAYABLE'
  | 'INVOICE_PAID'
  | 'INVOICE_APPROVED'
  | 'INVOICE_ON_HOLD'
  | 'INVOICE_REFUNDED'
  | 'INVOICE_CANCELED'
  | 'INVOICE_CONFLICT'
  | 'RESEND_UNAVAILABLE'
  | 'SHORT_UNAVAILABLE'
  | 'SHORT_LINK_INACTIVE'
  | 'VOID_UNCERTAIN'
  | 'PAY_CLI_DISABLED'
  | 'AUDIT_UNAVAILABLE'
  | 'PAYLOAD_TOO_LARGE'
  | 'INTERNAL_ERROR'

const USD_DECIMAL_RE = /^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/
const INVOICE_NUMBER_RE = /^(?:INV-)?([1-9]\d{0,15})$/i

export function isValidPayCliUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim())
}

export function normalizePayCliUuid(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!UUID_RE.test(trimmed)) return null
  return trimmed.toLowerCase()
}

export function isValidPayCliEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value)
}

export function normalizePayCliNote(value: unknown): string {
  if (value === undefined || value === null) return ''
  return String(value).trim().replace(/\r\n|\r/g, '\n')
}

export function parsePayCliUsdCents(value: unknown): number | null {
  if (typeof value !== 'string') return null
  if (value.trim() !== value || !USD_DECIMAL_RE.test(value)) return null
  const [wholePart, fracPart = ''] = value.split('.')
  if (wholePart.length > 9) return null
  const cents = Number(wholePart) * 100 + Number(fracPart.padEnd(2, '0'))
  if (!Number.isSafeInteger(cents) || cents <= 0 || cents > PAY_CLI_MAX_TOTAL_CENTS) return null
  return cents
}

export function formatPayCliUsdFromCents(cents: number): string {
  if (!Number.isSafeInteger(cents) || cents < 0) {
    throw new Error('Expected non-negative integer cents')
  }
  const whole = Math.floor(cents / 100)
  const frac = String(cents % 100).padStart(2, '0')
  return `${whole}.${frac}`
}

export function requiresPayCliCreateConfirmation(totalCents: number): boolean {
  return totalCents > PAY_CLI_CONFIRM_THRESHOLD_CENTS
}

export function normalizePayCliInvoiceNumber(raw: unknown): { number: string; bill_no: string } | null {
  if (typeof raw !== 'string') return null
  const match = INVOICE_NUMBER_RE.exec(raw.trim())
  if (!match || match[0] !== raw) return null
  const digits = match[1]
  if (!Number.isSafeInteger(Number(digits))) return null
  return { number: digits, bill_no: 'INV-' + digits }
}

export function maskPayCliEmail(email: string | null | undefined): string | null {
  if (!email) return null
  const clean = email.trim().toLowerCase()
  const at = clean.indexOf('@')
  if (at <= 0) return '***'
  const local = clean.slice(0, at)
  const domain = clean.slice(at + 1)
  const prefix = local.length <= 2 ? local[0] : local.slice(0, 2)
  return `${prefix}***@${domain}`
}

export function maskPayCliTransactionId(tx: string | null | undefined): string | null {
  if (!tx) return null
  const clean = tx.trim()
  if (!clean) return null
  if (clean.length <= 4) return '***'
  if (clean.length <= 8) return '***' + clean.slice(-4)
  return clean.slice(0, 4) + '***' + clean.slice(-4)
}

export const PayCliCreateItemSchema = z.strictObject({
  title: z
    .string()
    .transform(v => v.trim())
    .refine(v => v.length >= 1 && v.length <= PAY_CLI_MAX_TITLE_LENGTH, {
      message: `Item title must be between 1 and ${PAY_CLI_MAX_TITLE_LENGTH} characters.`,
    }),
  unit_price: z
    .string()
    .refine(v => parsePayCliUsdCents(v) !== null, {
      message: 'unit_price must be a positive USD decimal string with at most two decimal places (no commas, signs, or exponents).',
    }),
  quantity: z
    .number()
    .int('quantity must be a whole integer.')
    .min(1, 'quantity must be at least 1.')
    .max(PAY_CLI_MAX_QUANTITY, `quantity must not exceed ${PAY_CLI_MAX_QUANTITY}.`),
})

export const PayCliCreateInvoiceRequestSchema = z
  .strictObject({
    items: z
      .array(PayCliCreateItemSchema)
      .min(1, 'Provide at least 1 invoice item.')
      .max(PAY_CLI_MAX_ITEMS, `Invoice cannot exceed ${PAY_CLI_MAX_ITEMS} items.`),
    email: z
      .string()
      .transform(v => v.trim().toLowerCase())
      .refine(v => v === '' || isValidPayCliEmail(v), {
        message: 'Enter a valid customer email, or leave it empty.',
      })
      .optional(),
    note: z
      .string()
      .transform(v => normalizePayCliNote(v))
      .refine(v => v.length <= PAY_CLI_MAX_NOTE_LENGTH, {
        message: `Notes must be ${PAY_CLI_MAX_NOTE_LENGTH} characters or fewer.`,
      })
      .optional(),
    short: z.boolean().optional(),
    dry_run: z.boolean().optional(),
    confirmed: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    let totalCents = 0
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i]
      const unitCents = parsePayCliUsdCents(item.unit_price)
      if (unitCents === null) continue
      const lineCents = unitCents * item.quantity
      if (!Number.isSafeInteger(lineCents) || lineCents > PAY_CLI_MAX_TOTAL_CENTS) {
        ctx.addIssue({
          code: 'custom',
          path: ['items', i],
          message: 'Line item total exceeds USD 1,000,000.00.',
        })
        return
      }
      totalCents += lineCents
      if (!Number.isSafeInteger(totalCents) || totalCents > PAY_CLI_MAX_TOTAL_CENTS) {
        ctx.addIssue({
          code: 'custom',
          path: ['items'],
          message: 'Invoice total must not exceed USD 1,000,000.00.',
        })
        return
      }
    }
  })

export type PayCliCreateInvoiceRequest = z.input<typeof PayCliCreateInvoiceRequestSchema>

export interface NormalizedPayCliCreateItem {
  title: string
  quantity: number
  unit_price: string
  unit_price_cents: number
  total_cents: number
}

export interface NormalizedPayCliCreateInput {
  items: NormalizedPayCliCreateItem[]
  total_cents: number
  amount: string
  email: string
  note: string
  short: boolean
  dry_run: boolean
  confirmed: boolean
}

export function normalizePayCliCreateInput(raw: unknown): {
  ok: true
  data: NormalizedPayCliCreateInput
} | {
  ok: false
  code: 'INVALID_INPUT' | 'FORBIDDEN_FIELD'
  message: string
  field?: string
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'Request body must be a JSON object.' }
  }
  const topKeys = Object.keys(raw as Record<string, unknown>)
  for (const key of topKeys) {
    if ((PAY_CLI_FORBIDDEN_FIELDS as readonly string[]).includes(key)) {
      return {
        ok: false,
        code: 'FORBIDDEN_FIELD',
        field: key,
        message: `Field '${key}' is not allowed in d4u pay.`,
      }
    }
  }
  const parsed = PayCliCreateInvoiceRequestSchema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    if (issue?.code === 'unrecognized_keys' && 'keys' in issue && Array.isArray(issue.keys)) {
      const forbidden = issue.keys.find(k => (PAY_CLI_FORBIDDEN_FIELDS as readonly string[]).includes(k))
      if (forbidden) {
        return {
          ok: false,
          code: 'FORBIDDEN_FIELD',
          field: forbidden,
          message: `Field '${forbidden}' is not allowed in d4u pay.`,
        }
      }
      return {
        ok: false,
        code: 'INVALID_INPUT',
        message: `Unknown field(s): ${issue.keys.join(', ')}.`,
      }
    }
    return {
      ok: false,
      code: 'INVALID_INPUT',
      message: issue?.message || 'Invalid invoice create payload.',
    }
  }
  let totalCents = 0
  const items: NormalizedPayCliCreateItem[] = parsed.data.items.map(item => {
    const unitCents = parsePayCliUsdCents(item.unit_price)!
    const lineCents = unitCents * item.quantity
    totalCents += lineCents
    return {
      title: item.title,
      quantity: item.quantity,
      unit_price: formatPayCliUsdFromCents(unitCents),
      unit_price_cents: unitCents,
      total_cents: lineCents,
    }
  })
  return {
    ok: true,
    data: {
      items,
      total_cents: totalCents,
      amount: formatPayCliUsdFromCents(totalCents),
      email: parsed.data.email ?? '',
      note: parsed.data.note ?? '',
      short: parsed.data.short === true,
      dry_run: parsed.data.dry_run === true,
      confirmed: parsed.data.confirmed === true,
    },
  }
}

export const PayCliLinkRequestSchema = z.strictObject({
  short: z.boolean().optional(),
})
export type PayCliLinkRequest = z.infer<typeof PayCliLinkRequestSchema>

export const PayCliResendRequestSchema = z.strictObject({})
export type PayCliResendRequest = z.infer<typeof PayCliResendRequestSchema>

export const PayCliVoidRequestSchema = z.strictObject({
  confirmed: z.boolean().optional(),
})
export type PayCliVoidRequest = z.infer<typeof PayCliVoidRequestSchema>

export interface PayCliListQuery {
  status?: PayCliStatusFilter
  email?: string
  q?: string
  limit: number
  offset: number
}

const ALLOWED_LIST_QUERY_KEYS = new Set(['status', 'email', 'q', 'limit', 'offset'])

export function parsePayCliListQuery(raw: unknown): {
  ok: true
  data: PayCliListQuery
} | {
  ok: false
  code: 'INVALID_QUERY' | 'FORBIDDEN_FIELD'
  message: string
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: true, data: { limit: PAY_CLI_LIST_DEFAULT_LIMIT, offset: 0 } }
  }
  const input = raw as Record<string, unknown>
  for (const key of Object.keys(input)) {
    if ((PAY_CLI_FORBIDDEN_FIELDS as readonly string[]).includes(key)) {
      return { ok: false, code: 'FORBIDDEN_FIELD', message: `Query parameter '${key}' is not allowed in d4u pay.` }
    }
    if (!ALLOWED_LIST_QUERY_KEYS.has(key)) {
      return { ok: false, code: 'INVALID_QUERY', message: `Unsupported query parameter '${key}'.` }
    }
    const val = input[key]
    if (val !== undefined && typeof val !== 'string') {
      return { ok: false, code: 'INVALID_QUERY', message: `Query parameter '${key}' must be a single string.` }
    }
    if (typeof val === 'string' && (val.length > 254 || val.includes('\0'))) {
      return { ok: false, code: 'INVALID_QUERY', message: `Invalid query parameter '${key}'.` }
    }
  }
  const rawStatus = typeof input.status === 'string' ? input.status.trim() : ''
  let status: PayCliStatusFilter | undefined
  if (rawStatus) {
    if (!(PAY_CLI_STATUS_FILTERS as readonly string[]).includes(rawStatus)) {
      return { ok: false, code: 'INVALID_QUERY', message: "status must be one of 'unpaid', 'paid', or 'void'." }
    }
    status = rawStatus as PayCliStatusFilter
  }
  const rawEmail = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
  if (rawEmail && !isValidPayCliEmail(rawEmail)) {
    return { ok: false, code: 'INVALID_QUERY', message: 'Invalid email filter.' }
  }
  const rawQ = typeof input.q === 'string' ? input.q.trim() : ''
  if (rawQ.length > 200) {
    return { ok: false, code: 'INVALID_QUERY', message: 'Search query q must be 200 characters or fewer.' }
  }
  let limit = PAY_CLI_LIST_DEFAULT_LIMIT
  if (input.limit !== undefined && input.limit !== '') {
    const str = String(input.limit).trim()
    if (!/^\d+$/.test(str)) return { ok: false, code: 'INVALID_QUERY', message: 'limit must be an integer between 1 and 100.' }
    const n = Number(str)
    if (!Number.isSafeInteger(n) || n < 1 || n > PAY_CLI_LIST_MAX_LIMIT) {
      return { ok: false, code: 'INVALID_QUERY', message: 'limit must be between 1 and 100.' }
    }
    limit = n
  }
  let offset = 0
  if (input.offset !== undefined && input.offset !== '') {
    const str = String(input.offset).trim()
    if (!/^\d+$/.test(str)) return { ok: false, code: 'INVALID_QUERY', message: 'offset must be a non-negative integer.' }
    const n = Number(str)
    if (!Number.isSafeInteger(n) || n < 0 || n > 2_147_483_647) {
      return { ok: false, code: 'INVALID_QUERY', message: 'offset is out of range.' }
    }
    offset = n
  }
  return {
    ok: true,
    data: {
      ...(status ? { status } : {}),
      ...(rawEmail ? { email: rawEmail } : {}),
      ...(rawQ ? { q: rawQ } : {}),
      limit,
      offset,
    },
  }
}

export interface PayCliSuccessEnvelope<T> {
  ok: true
  request_id: string
  idempotency_key?: string
  data: T
  warnings?: PayCliWarning[]
}

export interface PayCliErrorEnvelope {
  ok: false
  request_id: string
  code: PayCliErrorCode
  message: string
  retryable: boolean
  next_action: string
  bill_no?: string
  idempotency_key?: string
  amount?: string
  gross_cents?: number
  summary?: string
  payment_url?: string
  permission?: string
}

export interface PayCliCreateData {
  dry_run: boolean
  bill_no: string | null
  invoice_number: string | null
  currency_code: 'usd'
  amount: string
  gross_cents: number
  captured_cents: number
  status: PaymentBillStatus | 'preview'
  confirm_required?: boolean
  payment_url: string | null
  short_url: string | null
  mail: PayCliMailState
  items: NormalizedPayCliCreateItem[]
}

export interface PayCliListItem {
  bill_no: string
  invoice_number: string
  title: string
  currency_code: string
  amount: string
  gross_cents: number
  captured_cents: number
  refunded_cents: number
  net_cents: number
  payment_status: PaymentBillStatus
  risk_status: PaymentBillRiskStatus
  gateway: string | null
  recipient_email_masked: string | null
  created_at: string | null
  paid_at: string | null
}

export interface PayCliListData {
  rows: PayCliListItem[]
  total: number
  limit: number
  offset: number
}

export interface PayCliDetailItem {
  title: string
  quantity: number
  unit_price: string | null
  unit_price_cents: number | null
  total_cents: number | null
}

export interface PayCliDetailData {
  bill_no: string
  invoice_number: string
  title: string
  items: PayCliDetailItem[]
  note: string | null
  recipient_email: string | null
  contact_version: number
  currency_code: string
  amount: string
  gross_cents: number
  captured_cents: number
  refunded_cents: number
  net_cents: number
  payment_status: PaymentBillStatus
  risk_status: PaymentBillRiskStatus
  risk_reasons: string[]
  order_status: string | null
  gateway: string | null
  transaction_summary: string | null
  created_at: string | null
  paid_at: string | null
  payment_url: string | null
  can_share_link: boolean
  can_resend: boolean
  can_void: boolean
  unified_active: boolean
}

export interface PayCliLinkData {
  bill_no: string
  invoice_number: string
  payment_url: string
  short_url: string | null
  short_expires_at: string | null
}

export interface PayCliResendData {
  bill_no: string
  invoice_number: string
  queued: true
  mail: 'queued'
  contact_version: number
}

export interface PayCliVoidData {
  bill_no: string
  invoice_number: string
  status: PaymentBillStatus
  order_status: string | null
  payment_url: null
}
