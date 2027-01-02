import { randomBytes } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { invoiceKey, lockTarget, hasUnifiedPayments } from '../modules/payment-shared/target'
import { invoiceEvidence, invoiceProtection } from './invoice-payment-protection'
import { parseInvoiceNote, validInvoiceEmail } from './invoice-note'
import { legacyPaymentStatus } from './woo-payment-status'

export type D4uInvoiceStatus = 'unpaid' | 'paid' | 'canceled' | 'refunded'
export type D4uInvoiceOrigin = 'manual' | 'crm' | 'woo_mobile' | 'woo_migrated'
export type D4uInvoiceWriteMode = 'off' | 'channels' | 'all'
export type D4uInvoiceWriteChannel = 'admin' | 'cli' | 'crm' | 'woo_mobile' | 'woo_bill'
export type D4uInvoicePaidChannel = 'paypal' | 'ocean_card' | 'applepay_hosted' | 'klarna' | 'afterpay'

export const D4U_INVOICE_WRITE_CHANNELS: readonly D4uInvoiceWriteChannel[] = [
  'admin',
  'cli',
  'crm',
  'woo_mobile',
  'woo_bill',
] as const

const VALID_WRITE_CHANNELS = new Set<string>(D4U_INVOICE_WRITE_CHANNELS)

const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

function generateUlid(): string {
  let ts = Date.now()
  let timePart = ''
  for (let i = 0; i < 10; i++) {
    timePart = ULID_ALPHABET[ts % 32] + timePart
    ts = Math.floor(ts / 32)
  }
  const rand = randomBytes(10)
  let bits = 0n
  for (const b of rand) bits = (bits << 8n) | BigInt(b)
  let randPart = ''
  for (let i = 0; i < 16; i++) {
    randPart = ULID_ALPHABET[Number(bits & 31n)] + randPart
    bits >>= 5n
  }
  return timePart + randPart
}

export interface D4uInvoiceItemRow {
  id: string
  invoice_id: string
  sort_order: number
  title: string
  quantity: number
  unit_price_cents: string
  line_total_cents: string
  thumbnail: string | null
  metadata_json: Record<string, unknown>
  created_at: Date | string
}

export interface D4uInvoiceRefundRow {
  id: string
  business_env: string
  invoice_id: string
  idempotency_key: string
  amount_cents: string
  refund_channel: string
  reason: string
  external_refund_ref: string | null
  recorded_by: string
  refunded_at: Date | string
  created_at: Date | string
}

export interface D4uInvoiceRow {
  id: string
  business_env: string
  display_id: string
  payment_target_id: string
  access_token: string
  status: D4uInvoiceStatus
  currency_code: string
  amount_cents: string
  captured_cents: string
  refunded_cents: string
  origin: D4uInvoiceOrigin
  created_by: string
  owner_customer_id: string | null
  target_order_id: string | null
  recipient_email: string
  note: string
  customer_note: string
  invoice_email_enabled: boolean
  contact_version: number
  contact_updated_by: string | null
  contact_updated_at: Date | string | null
  payment_provider: string | null
  payment_version: number
  no_ocean_limit: boolean
  ocean_limit_changed_by: string | null
  ocean_limit_changed_at: Date | string | null
  request_key: string
  request_fingerprint: string
  paid_intent_id: string | null
  paid_at: Date | string | null
  paid_time_basis: 'receipt_received_at' | 'payment_captured_at' | null
  held_at: Date | string | null
  completed_at: Date | string | null
  paid_provider_id: string | null
  paid_channel: D4uInvoicePaidChannel | null
  paid_transaction_id: string | null
  paid_paypal_order_id: string | null
  paid_gateway_order_no: string | null
  payer_email: string | null
  shipping_address_json: Record<string, unknown> | null
  billing_address_json: Record<string, unknown> | null
  canceled_at: Date | string | null
  canceled_by: string | null
  woo_mobile_staff_id: string | null
  woo_mobile_draft_id: string | null
  woo_bill_number: string | null
  crm_ref: string | null
  metadata_json: Record<string, unknown>
  version: number
  created_at: Date | string
  updated_at: Date | string
  deleted_at: Date | string | null
}

// Unified record shape compatible with legacy d4u_content_record('invoice:*') consumers.
export interface D4uInvoiceRecord {
  storage_backend: 'd4u_invoice'
  id: string
  order_id: string
  payment_target_id: string
  display_id: number
  token: string
  payment_collection_id: null
  status: D4uInvoiceStatus
  currency_code: string
  amount: number
  amount_cents: number
  captured_cents: number
  refunded_cents: number
  origin: D4uInvoiceOrigin
  created_by: string
  owner_id: string | null
  target_order_id: string | null
  email: string
  invoice_email_recipient: string
  invoice_email_enabled: boolean
  note: string
  customer_note: string
  contact_version: number
  contact_updated_by: string | null
  contact_updated_at: string | null
  payment_provider: string | null
  payment_version: number
  no_ocean_limit: boolean
  ocean_limit_changed_by: string | null
  ocean_limit_changed_at: string | null
  request_key: string
  request_fingerprint: string
  paid_intent_id: string | null
  paid_at: string | null
  paid_time_basis: 'receipt_received_at' | 'payment_captured_at' | null
  held_at: string | null
  completed_at: string | null
  paid_provider_id: string | null
  paid_channel: D4uInvoicePaidChannel | null
  paid_transaction_id: string | null
  paid_paypal_order_id: string | null
  paid_gateway_order_no: string | null
  payer_email: string | null
  shipping_address_json: Record<string, unknown> | null
  billing_address_json: Record<string, unknown> | null
  canceled_at: string | null
  canceled_by: string | null
  woo_mobile_staff_id: string | null
  woo_mobile_draft_id: string | null
  woo_bill_number: string | null
  crm_ref: string | null
  metadata_json: Record<string, unknown>
  version: number
  created_at: string
  updated_at: string
  items: {
    id: string
    title: string
    quantity: number
    unit_price: number
    unit_price_cents: number
    line_total_cents: number
    thumbnail?: string
    metadata?: Record<string, unknown>
  }[]
  refunds: D4uInvoiceRefundRow[]
}

export class InvoicePgError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly httpStatus = 409,
  ) {
    super(message)
    this.name = 'InvoicePgError'
  }
}

export function isD4uInvoiceId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith('inv_')
}

export function isD4uInvoiceRecord(record: unknown): record is D4uInvoiceRecord {
  if (!record || typeof record !== 'object') return false
  const candidate = record as Record<string, unknown>
  return candidate.storage_backend === 'd4u_invoice' || isD4uInvoiceId(candidate.order_id)
}

/**
 * Expand a non-negative finite number's shortest decimal string (e.g. `1e-2`, `1e6`)
 * into a plain decimal string using pure string manipulation (zero floating-point math).
 */
function numberToPlainDecimalString(input: number): string {
  if (!Number.isFinite(input) || input < 0) throw new Error('Invalid payment amount')
  const raw = String(input)
  const expMatch = /^([0-9]+)(?:\.([0-9]+))?[eE]([+-]?[0-9]+)$/.exec(raw)
  if (!expMatch) return raw
  const intPart = expMatch[1]
  const fracPart = expMatch[2] ?? ''
  const exp = Number(expMatch[3])
  if (!Number.isSafeInteger(exp)) throw new Error('Invalid payment amount')
  const digits = intPart + fracPart
  const dotPos = intPart.length + exp
  if (dotPos <= 0) {
    return '0.' + '0'.repeat(-dotPos) + digits
  }
  if (dotPos >= digits.length) {
    return digits + '0'.repeat(dotPos - digits.length)
  }
  return digits.slice(0, dotPos) + '.' + digits.slice(dotPos)
}

/**
 * Fixed-point decimal parser converting major-unit USD strings/numbers into integer cents.
 * Strictly avoids floating-point multiplication (e.g. `parseFloat("19.99") * 100`)
 * and `toFixed(10)` binary noise (e.g. `(999999.06).toFixed(10)`).
 */
export function parseMajorToCentsBigInt(
  input: string | number,
  options: { allowZero?: boolean; maxCents?: bigint } = {},
): bigint {
  const maxCents = options.maxCents ?? 100_000_000n
  let raw: string
  if (typeof input === 'number') {
    raw = numberToPlainDecimalString(input)
  } else if (typeof input === 'string') {
    raw = input.trim()
  } else {
    throw new Error('Invalid payment amount')
  }
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec(raw)
  if (!match) throw new Error('Invalid payment amount')
  const whole = match[1]
  const fracRaw = match[2] ?? ''
  if (fracRaw.length > 2) {
    // Only insignificant trailing zeros beyond two decimals are allowed.
    if (/[^0]/.test(fracRaw.slice(2))) throw new Error('Amount cannot have more than two decimal places')
  }
  const frac = fracRaw.slice(0, 2).padEnd(2, '0')
  const cents = BigInt(whole) * 100n + BigInt(frac)
  if (!options.allowZero && cents <= 0n) throw new Error('Amount must be positive')
  if (cents > maxCents) throw new Error('Amount exceeds maximum limit')
  return cents
}

export function parseMajorToCents(
  input: string | number,
  options: { allowZero?: boolean; maxCents?: bigint } = {},
): number {
  const value = parseMajorToCentsBigInt(input, options)
  const asNum = Number(value)
  if (!Number.isSafeInteger(asNum)) throw new Error('Amount exceeds safe integer range')
  return asNum
}

export function formatCentsToMajor(cents: bigint | number | string): string {
  const raw = typeof cents === 'bigint' ? cents : BigInt(Math.trunc(Number(cents)))
  const neg = raw < 0n
  const abs = neg ? -raw : raw
  const whole = abs / 100n
  const frac = (abs % 100n).toString().padStart(2, '0')
  return `${neg ? '-' : ''}${whole.toString()}.${frac}`
}

export function centsToMajorNumber(cents: bigint | number | string): number {
  return Number(formatCentsToMajor(cents))
}

/**
 * Step 3B write-mode reader. Defaults strictly to 'off' when unset or invalid.
 */
export function invoiceWriteMode(env: NodeJS.ProcessEnv = process.env): D4uInvoiceWriteMode {
  const raw = (env.D4U_INVOICE_WRITE_MODE ?? '').trim().toLowerCase()
  if (raw === 'all') return 'all'
  if (raw === 'channels') return 'channels'
  return 'off'
}

/**
 * Step 3C runtime switch for direct-settling historical unpaid Medusa `"order"` invoices
 * without calling `postLocally()`. Strictly defaults to `false` so blue-green rollouts
 * remain zero-cliff reversible until both slots run >= Step 3C.
 */
export function isUnifiedInvoiceDirectSettleLegacyEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = (env.UNIFIED_INVOICE_DIRECT_SETTLE_LEGACY ?? '').trim().toLowerCase()
  return raw === 'true' || raw === '1'
}

export function invoiceWriteChannels(env: NodeJS.ProcessEnv = process.env): Set<D4uInvoiceWriteChannel> {
  const out = new Set<D4uInvoiceWriteChannel>()
  for (const part of (env.D4U_INVOICE_WRITE_CHANNELS ?? '').split(',')) {
    const normalized = part.trim().toLowerCase()
    if (VALID_WRITE_CHANNELS.has(normalized)) {
      out.add(normalized as D4uInvoiceWriteChannel)
    }
  }
  return out
}

export function shouldWriteD4uInvoice(
  channel: D4uInvoiceWriteChannel,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const mode = invoiceWriteMode(env)
  if (mode === 'all') return true
  if (mode === 'channels') return invoiceWriteChannels(env).has(channel)
  return false
}

export function resolveInvoiceWriteChannel(
  actor: string,
  options?: {
    writeChannel?: D4uInvoiceWriteChannel
    legacy?: { display_id: number | string; token: string }
    metadata?: Record<string, unknown>
  },
): D4uInvoiceWriteChannel {
  if (actor === 'api:woo-bill' || options?.legacy?.display_id !== undefined) return 'woo_bill'
  if (actor === 'api:woocommerce-compat') return 'crm'
  if (
    typeof options?.metadata?.woo_mobile_staff_id === 'string' &&
    options.metadata.woo_mobile_staff_id.trim() !== ''
  ) {
    return 'woo_mobile'
  }
  if (options?.writeChannel && VALID_WRITE_CHANNELS.has(options.writeChannel)) {
    return options.writeChannel
  }
  return 'admin'
}

export function originForInvoiceWriteChannel(channel: D4uInvoiceWriteChannel): D4uInvoiceOrigin {
  switch (channel) {
    case 'woo_bill':
      return 'woo_migrated'
    case 'crm':
      return 'crm'
    case 'woo_mobile':
      return 'woo_mobile'
    case 'cli':
    case 'admin':
      return 'manual'
  }
}

export async function hasD4uInvoiceTable(db: Connection): Promise<boolean> {
  try {
    const { rows } = await db.query<{ installed: boolean }>(
      "SELECT to_regclass('public.d4u_invoice') IS NOT NULL AS installed",
    )
    return rows[0]?.installed === true
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return false
    throw error
  }
}

export async function hasD4uInvoiceRefundTable(db: Connection): Promise<boolean> {
  try {
    const { rows } = await db.query<{ installed: boolean }>(
      "SELECT to_regclass('public.d4u_invoice_refund') IS NOT NULL AS installed",
    )
    return rows[0]?.installed === true
  } catch (error) {
    if ((error as { code?: string })?.code === '42P01') return false
    throw error
  }
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isFinite(d.getTime()) ? d.toISOString() : null
}

function hydrateRecord(
  row: D4uInvoiceRow,
  items: D4uInvoiceItemRow[],
  refunds: D4uInvoiceRefundRow[],
): D4uInvoiceRecord {
  const amountCents = Number(row.amount_cents)
  const capturedCents = Number(row.captured_cents)
  const refundedCents = Number(row.refunded_cents)
  return {
    storage_backend: 'd4u_invoice',
    id: row.id,
    order_id: row.id,
    payment_target_id: row.payment_target_id,
    display_id: Number(row.display_id),
    token: row.access_token,
    payment_collection_id: null,
    status: row.status,
    currency_code: row.currency_code,
    amount: centsToMajorNumber(amountCents),
    amount_cents: amountCents,
    captured_cents: capturedCents,
    refunded_cents: refundedCents,
    origin: row.origin,
    created_by: row.created_by,
    owner_id: row.owner_customer_id ?? null,
    target_order_id: row.target_order_id ?? null,
    email: row.recipient_email || '',
    invoice_email_recipient: row.recipient_email || '',
    invoice_email_enabled: Boolean(row.invoice_email_enabled),
    note: row.note || '',
    customer_note: row.customer_note || '',
    contact_version: Number(row.contact_version ?? 0),
    contact_updated_by: row.contact_updated_by ?? null,
    contact_updated_at: toIso(row.contact_updated_at),
    payment_provider: row.payment_provider ?? null,
    payment_version: Number(row.payment_version ?? 0),
    no_ocean_limit: Boolean(row.no_ocean_limit),
    ocean_limit_changed_by: row.ocean_limit_changed_by ?? null,
    ocean_limit_changed_at: toIso(row.ocean_limit_changed_at),
    request_key: row.request_key,
    request_fingerprint: row.request_fingerprint,
    paid_intent_id: row.paid_intent_id ?? null,
    paid_at: toIso(row.paid_at),
    paid_time_basis: row.paid_time_basis ?? null,
    held_at: toIso(row.held_at),
    completed_at: toIso(row.completed_at),
    paid_provider_id: row.paid_provider_id ?? null,
    paid_channel: row.paid_channel ?? null,
    paid_transaction_id: row.paid_transaction_id ?? null,
    paid_paypal_order_id: row.paid_paypal_order_id ?? null,
    paid_gateway_order_no: row.paid_gateway_order_no ?? null,
    payer_email: row.payer_email ?? null,
    shipping_address_json: row.shipping_address_json ?? null,
    billing_address_json: row.billing_address_json ?? null,
    canceled_at: toIso(row.canceled_at),
    canceled_by: row.canceled_by ?? null,
    woo_mobile_staff_id: row.woo_mobile_staff_id ?? null,
    woo_mobile_draft_id: row.woo_mobile_draft_id ?? null,
    woo_bill_number: row.woo_bill_number ?? null,
    crm_ref: row.crm_ref ?? null,
    metadata_json: row.metadata_json ?? {},
    version: Number(row.version ?? 1),
    created_at: toIso(row.created_at) ?? new Date().toISOString(),
    updated_at: toIso(row.updated_at) ?? new Date().toISOString(),
    items: items.map(item => ({
      id: item.id,
      title: item.title,
      quantity: Number(item.quantity),
      unit_price: centsToMajorNumber(item.unit_price_cents),
      unit_price_cents: Number(item.unit_price_cents),
      line_total_cents: Number(item.line_total_cents),
      ...(item.thumbnail ? { thumbnail: item.thumbnail } : {}),
      ...(item.metadata_json ? { metadata: item.metadata_json } : {}),
    })),
    refunds,
  }
}

export async function findD4uInvoiceItems(db: Connection, invoiceId: string): Promise<D4uInvoiceItemRow[]> {
  const { rows } = await db.query<D4uInvoiceItemRow>(
    `SELECT id, invoice_id, sort_order, title, quantity, unit_price_cents::text,
            line_total_cents::text, thumbnail, metadata_json, created_at
       FROM public.d4u_invoice_item
      WHERE invoice_id = $1
      ORDER BY sort_order ASC, id ASC`,
    [invoiceId],
  )
  return rows
}

export async function findD4uInvoiceRefunds(db: Connection, invoiceId: string): Promise<D4uInvoiceRefundRow[]> {
  if (!await hasD4uInvoiceRefundTable(db)) return []
  const { rows } = await db.query<D4uInvoiceRefundRow>(
    `SELECT id, business_env, invoice_id, idempotency_key, amount_cents::text,
            refund_channel, reason, external_refund_ref, recorded_by, refunded_at, created_at
       FROM public.d4u_invoice_refund
      WHERE invoice_id = $1
      ORDER BY refunded_at DESC, id DESC`,
    [invoiceId],
  )
  return rows
}

async function hydrateSingle(db: Connection, row: D4uInvoiceRow | undefined): Promise<D4uInvoiceRecord | null> {
  if (!row) return null
  const [items, refunds] = await Promise.all([
    findD4uInvoiceItems(db, row.id),
    findD4uInvoiceRefunds(db, row.id),
  ])
  return hydrateRecord(row, items, refunds)
}

export async function findD4uInvoiceById(db: Connection, id: string): Promise<D4uInvoiceRecord | null> {
  if (!isD4uInvoiceId(id)) return null
  if (!await hasD4uInvoiceTable(db)) return null
  const { rows } = await db.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  )
  return hydrateSingle(db, rows[0])
}

export async function findD4uInvoiceByDisplayId(
  db: Connection,
  displayId: string | number,
): Promise<D4uInvoiceRecord | null> {
  const num = String(displayId)
  if (!/^[1-9]\d{0,17}$/.test(num)) return null
  if (!await hasD4uInvoiceTable(db)) return null
  const { rows } = await db.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE display_id = $1::bigint AND deleted_at IS NULL`,
    [num],
  )
  return hydrateSingle(db, rows[0])
}

export async function findD4uInvoiceByAccessToken(
  db: Connection,
  accessToken: string,
): Promise<D4uInvoiceRecord | null> {
  if (!/^[a-f0-9]{64}$/.test(accessToken)) return null
  if (!await hasD4uInvoiceTable(db)) return null
  const { rows } = await db.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE access_token = $1 AND deleted_at IS NULL`,
    [accessToken],
  )
  return hydrateSingle(db, rows[0])
}

export async function findD4uInvoiceByRequestKey(
  db: Connection,
  requestKey: string,
  env = businessEnvironment(),
): Promise<D4uInvoiceRecord | null> {
  if (!/^[a-f0-9]{64}$/.test(requestKey)) return null
  if (!await hasD4uInvoiceTable(db)) return null
  const { rows } = await db.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice
      WHERE business_env = $1 AND request_key = $2 AND deleted_at IS NULL`,
    [env, requestKey],
  )
  return hydrateSingle(db, rows[0])
}

export async function hasD4uInvoiceByDisplayId(
  db: Connection,
  displayId: string | number,
  env = businessEnvironment(),
): Promise<boolean> {
  const num = String(displayId)
  if (!/^[1-9]\d{0,17}$/.test(num)) return false
  if (!await hasD4uInvoiceTable(db)) return false
  const { rows } = await db.query(
    `SELECT 1 FROM public.d4u_invoice
      WHERE display_id = $1::bigint AND business_env = $2 AND deleted_at IS NULL
      LIMIT 1`,
    [num, env],
  )
  return rows.length > 0
}

/**
 * Resolve the immutable payment owner_email for a d4u_invoice.
 * Once a payment attempt begins, editing recipient_email freezes the original
 * owner_email in metadata_json.owner_email so in-flight captures never fail check().
 */
export function effectiveD4uInvoiceOwnerEmail(
  record: Pick<D4uInvoiceRecord, 'email' | 'metadata_json'>,
): string {
  return typeof record.metadata_json?.owner_email === 'string'
    ? record.metadata_json.owner_email
    : record.email
}

// Explicit field allowlist + PAN redaction matching scripts/sql/invoice-audit.sql
// Payer PII (payer_email, shipping_address, billing_address) is intentionally excluded
// from audit snapshots to uphold Step 3C P0-1 redaction boundaries.
const AUDIT_ALLOWLIST = new Set([
  'id', 'invoice_id', 'order_id', 'display_id', 'invoice_number', 'order_no', 'status',
  'amount', 'amount_cents', 'captured_cents', 'refunded_cents', 'currency_code', 'origin',
  'created_by', 'target_order_id', 'owner_customer_id', 'email', 'recipient_email', 'note',
  'customer_note', 'invoice_email_enabled', 'contact_version', 'payment_provider',
  'payment_version', 'no_ocean_limit', 'paid_intent_id', 'paid_at', 'paid_time_basis',
  'held_at', 'completed_at', 'paid_provider_id', 'paid_channel', 'paid_transaction_id',
  'paid_paypal_order_id', 'paid_gateway_order_no', 'canceled_at', 'canceled_by',
  'refund_id', 'refund_channel', 'reason', 'external_refund_ref', 'recorded_by',
  'refunded_at', 'channel', 'queue', 'state', 'attempts', 'sent_at', 'last_error', 'items',
])

const REDACT_PAN_RE = /(?:\d[ -]?){13,19}/g
const LONE_SURROGATE_RE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/**
 * Truncate by complete Unicode code points and neutralize any unpaired UTF-16 surrogates
 * so PostgreSQL `jsonb` audit columns never reject valid emoji-containing notes.
 */
function truncateAuditUnicode(input: string, maxCodePoints: number): string {
  const chars = Array.from(input)
  const sliced = chars.length > maxCodePoints ? chars.slice(0, maxCodePoints).join('') : input
  return sliced.replace(LONE_SURROGATE_RE, '\uFFFD')
}

function sanitizeAuditValue(value: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (!AUDIT_ALLOWLIST.has(k)) continue
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      out[k] = v
    } else if (typeof v === 'string') {
      out[k] = truncateAuditUnicode(v, 500).replace(REDACT_PAN_RE, '[redacted]')
    } else if (k === 'items' && Array.isArray(v)) {
      out.items = v.map(item => ({
        title: typeof item?.title === 'string' ? truncateAuditUnicode(item.title, 200) : '',
        quantity: Number(item?.quantity ?? 0),
        unit_price: Number(item?.unit_price ?? (item?.unit_price_cents != null ? Number(item.unit_price_cents) / 100 : 0)),
      }))
    } else if ((k === 'shipping_address' || k === 'billing_address') && v && typeof v === 'object') {
      const addr = v as Record<string, unknown>
      const safe: Record<string, string> = {}
      for (const f of ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'province', 'postal_code', 'country_code', 'phone']) {
        if (typeof addr[f] === 'string' && addr[f]) {
          safe[f] = truncateAuditUnicode(addr[f] as string, 200)
        }
      }
      out[k] = safe
    }
  }
  return out
}

export interface InvoiceAuditInput {
  invoiceId: string
  invoiceNumber: string | number
  source?: string
  operation: string
  actor?: string | null
  beforeValue?: Record<string, unknown> | null
  afterValue?: Record<string, unknown> | null
  eventKey?: string | null
  provenance?: string
}

export async function recordInvoiceAudit(db: Connection, input: InvoiceAuditInput): Promise<boolean> {
  const { rows: [meta] } = await db.query<{
    ready: boolean
    columns: string[] | null
    has_event_key_index: boolean
  }>(`SELECT to_regclass('public.d4u_invoice_audit') IS NOT NULL AS ready,
      (SELECT array_agg(attname::text) FROM pg_attribute
        WHERE attrelid = to_regclass('public.d4u_invoice_audit')
          AND attnum > 0 AND NOT attisdropped) AS columns,
      EXISTS (
        SELECT 1
          FROM pg_index idx
          JOIN pg_class cls ON cls.oid = idx.indexrelid
         WHERE idx.indrelid = to_regclass('public.d4u_invoice_audit')
           AND idx.indisunique
           AND cls.relname = 'd4u_invoice_audit_event_key'
      ) AS has_event_key_index`)
  if (!meta?.ready || !Array.isArray(meta.columns)) return false
  const colSet = new Set(meta.columns)
  if (!colSet.has('invoice_number') || !colSet.has('source') || !colSet.has('operation')) {
    return false
  }

  const hasEventKeyCol = colSet.has('event_key')
  if (hasEventKeyCol && input.eventKey && !meta.has_event_key_index) {
    const existing = await db.query(
      `SELECT 1 FROM public.d4u_invoice_audit WHERE event_key = $1 LIMIT 1`,
      [input.eventKey],
    )
    if (existing.rows.length > 0) return false
  }

  const before = sanitizeAuditValue(input.beforeValue)
  const after = sanitizeAuditValue(input.afterValue)
  const cols = ['invoice_number', 'source', 'operation']
  const vals: unknown[] = [
    String(input.invoiceNumber),
    input.source ?? 'd4u_invoice',
    input.operation,
  ]
  if (colSet.has('actor')) {
    cols.push('actor')
    vals.push(input.actor ?? null)
  }
  if (colSet.has('before_value')) {
    cols.push('before_value')
    vals.push(before ? JSON.stringify(before) : null)
  }
  if (colSet.has('after_value')) {
    cols.push('after_value')
    vals.push(after ? JSON.stringify(after) : null)
  }
  if (colSet.has('invoice_id')) {
    cols.push('invoice_id')
    vals.push(input.invoiceId)
  }
  if (colSet.has('provenance')) {
    cols.push('provenance')
    vals.push(input.provenance ?? 'recorded')
  }
  if (hasEventKeyCol && input.eventKey) {
    cols.push('event_key')
    vals.push(input.eventKey)
  }
  const placeholders = vals.map((_, idx) => `$${idx + 1}`).join(', ')
  const conflict = hasEventKeyCol && meta.has_event_key_index && input.eventKey
    ? ' ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING'
    : ''
  const res = await db.query(
    `INSERT INTO public.d4u_invoice_audit (${cols.join(', ')}) VALUES (${placeholders})${conflict} RETURNING 1`,
    vals,
  )
  return res.rows.length > 0
}

/**
 * Fault-isolated best-effort audit write for non-transactional sidecar paths
 * (invoice email and paid notification outbox/delivery). Never throws, never
 * aborts an outer transaction (uses SAVEPOINT when `inTransaction: true`), and
 * never logs raw payloads or PII.
 */
export async function recordInvoiceAuditBestEffort(
  db: Connection,
  input: InvoiceAuditInput,
  options: { inTransaction?: boolean; label?: string } = {},
): Promise<boolean> {
  const savepoint = options.inTransaction ? 'd4u_invoice_audit_sp' : null
  try {
    if (savepoint) await db.query(`SAVEPOINT ${savepoint}`)
    const recorded = await recordInvoiceAudit(db, input)
    if (savepoint) await db.query(`RELEASE SAVEPOINT ${savepoint}`)
    return recorded
  } catch (error) {
    if (savepoint) {
      try {
        await db.query(`ROLLBACK TO SAVEPOINT ${savepoint}`)
        await db.query(`RELEASE SAVEPOINT ${savepoint}`)
      } catch {
        // Ignore savepoint cleanup error if connection already closed.
      }
    }
    const code = (error as { code?: string })?.code ?? 'error'
    console.warn(`[invoice-audit] best-effort audit skipped (${options.label ?? input.source ?? 'audit'}): ${code}`)
    return false
  }
}

export function d4uInvoiceReceiptPayment(record: D4uInvoiceRecord) {
  if (!record.paid_at || !record.paid_provider_id) return null
  return {
    paid_at: record.paid_at,
    provider_id: record.paid_provider_id,
    ...(record.paid_time_basis === 'receipt_received_at' && { time_basis: 'receipt_received_at' as const }),
    ...(record.held_at && { held_at: record.held_at }),
  }
}

async function readWooBillLegacyStatus(
  db: Connection,
  record: Pick<D4uInvoiceRecord, 'created_by' | 'display_id'>,
): Promise<ReturnType<typeof legacyPaymentStatus> | undefined> {
  if (record.created_by !== 'api:woo-bill') return undefined
  const { rows: [legacy] } = await db.query<{ payload: Row }>(
    `SELECT payload FROM d4u_content_record WHERE key = $1 AND deleted_at IS NULL`,
    ['order:' + String(record.display_id)],
  )
  return legacy ? legacyPaymentStatus(legacy.payload) : 'on_hold'
}

export async function d4uInvoicePaymentState(
  db: Connection,
  record: D4uInvoiceRecord,
  includeProtection = true,
): Promise<{
  status: 'unpaid' | 'paid' | 'approved' | 'failed' | 'on_hold' | 'refunded' | 'canceled'
  payment_reason?: 'echeck'
  protection?: Awaited<ReturnType<typeof invoiceProtection>>
}> {
  if (record.captured_cents > 0 && record.refunded_cents >= record.captured_cents) {
    return { status: 'refunded' }
  }
  if (record.status === 'refunded') return { status: 'refunded' }
  if (record.status === 'canceled') return { status: 'canceled' }
  if (record.status === 'paid' && record.captured_cents >= record.amount_cents) {
    return { status: 'paid' }
  }
  const legacyStatus = await readWooBillLegacyStatus(db, record)
  if (legacyStatus && legacyStatus !== 'unpaid') {
    return { status: legacyStatus }
  }
  if (!includeProtection) return { status: 'unpaid' }

  const protection = await invoiceProtection(db, record.payment_target_id)
  if (protection.status === 'approved') {
    return { status: 'approved', protection }
  }
  if (protection.status === 'on_hold') {
    let reason: 'echeck' | undefined
    if (await hasUnifiedPayments(db)) {
      const { rows } = await db.query<{ clearing_kind: string | null }>(
        `SELECT clearing_kind FROM d4u_payment_intent
          WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
            AND status = 'awaiting_clearing' AND clearing_kind = 'paypal_pending'
          ORDER BY created_at DESC LIMIT 1`,
        [businessEnvironment(), record.payment_target_id],
      )
      if (rows.length) reason = 'echeck'
    }
    return { status: 'on_hold', ...(reason ? { payment_reason: reason } : {}), protection }
  }
  if (await invoiceEvidence(db, record.payment_target_id) === 'allocated') {
    return { status: 'on_hold', protection }
  }
  if (protection.attempt?.status === 'failed') {
    return { status: 'failed', protection }
  }
  return { status: 'unpaid', protection }
}

/**
 * Construct a Medusa-compatible read-only order snapshot directly from `d4u_invoice`.
 * Zero Medusa container/query.graph dependency.
 */
export async function buildD4uInvoiceOrderSnapshot(
  db: Connection,
  record: D4uInvoiceRecord,
  options: { includeProtection?: boolean; paymentSettings?: Row } = {},
): Promise<Row> {
  const [rawProtection, legacyStatus] = await Promise.all([
    options.includeProtection
      ? invoiceProtection(db, record.payment_target_id)
      : Promise.resolve(undefined),
    readWooBillLegacyStatus(db, record),
  ])
  let protection = rawProtection
  if (
    protection &&
    !protection.status &&
    record.status === 'unpaid' &&
    record.captured_cents === 0 &&
    (await invoiceEvidence(db, record.payment_target_id)) === 'allocated'
  ) {
    protection = { ...protection, status: 'on_hold' }
  }
  const paid = record.status === 'paid' || record.status === 'refunded'
  const syntheticCollectionId = 'd4u_inv:' + record.id
  let paidIntentNo: string | null = null
  if (paid && record.paid_intent_id && await hasUnifiedPayments(db)) {
    const { rows } = await db.query<{ intent_no: string }>(
      `SELECT intent_no FROM d4u_payment_intent WHERE id = $1 LIMIT 1`,
      [record.paid_intent_id],
    )
    paidIntentNo = rows[0]?.intent_no ?? null
  }
  const paymentData: Record<string, unknown> = {
    invoice_payment_version: String(record.payment_version),
    ...(record.paid_intent_id && { unified_posting: record.paid_intent_id }),
    ...(record.paid_channel === 'paypal' && record.paid_transaction_id && { capture_id: record.paid_transaction_id }),
    ...(record.paid_channel !== 'paypal' && record.paid_transaction_id && { ocean_payment_id: record.paid_transaction_id }),
    ...(record.paid_paypal_order_id && { binding: { order_id: record.paid_paypal_order_id } }),
  }
  const payments = paid && record.paid_provider_id && record.paid_at
    ? [{
        id: record.paid_intent_id ?? record.id,
        provider_id: record.paid_provider_id,
        amount: centsToMajorNumber(record.captured_cents),
        currency_code: record.currency_code,
        captured_at: record.paid_at,
        payment_session_id: paidIntentNo ?? record.paid_intent_id ?? record.id,
        payment_collection_id: syntheticCollectionId,
        data: paymentData,
        captures: [{
          id: record.paid_transaction_id ?? record.paid_intent_id ?? record.id,
          amount: centsToMajorNumber(record.captured_cents),
          created_at: record.paid_at,
        }],
        refunds: record.refunds.map(r => ({
          id: r.id,
          amount: centsToMajorNumber(r.amount_cents),
          status: 'succeeded',
          note: r.reason,
          created_at: toIso(r.refunded_at) ?? toIso(r.created_at),
        })),
      }]
    : []

  const metadata: Record<string, unknown> = {
    ...(record.metadata_json ?? {}),
    is_invoice: true,
    no_ocean_limit: record.no_ocean_limit,
    invoice_created_by: record.created_by,
    ...(record.target_order_id ? { target_order_id: record.target_order_id } : {}),
    ...(record.woo_mobile_staff_id ? { woo_mobile_staff_id: record.woo_mobile_staff_id } : {}),
    ...(record.woo_mobile_draft_id ? { woo_mobile_draft_id: record.woo_mobile_draft_id } : {}),
    ...(record.woo_bill_number ? { woo_bill_number: record.woo_bill_number } : {}),
    ...(record.crm_ref ? { _crm: record.crm_ref } : {}),
  }

  return {
    storage_backend: 'd4u_invoice',
    id: record.id,
    payment_target_id: record.payment_target_id,
    display_id: record.display_id,
    status: record.status === 'canceled' ? 'canceled' : record.completed_at ? 'completed' : 'pending',
    created_at: record.created_at,
    updated_at: record.updated_at,
    customer_id: record.owner_id,
    email: (paid && record.payer_email) ? record.payer_email : record.email,
    owner_email: effectiveD4uInvoiceOwnerEmail(record),
    currency_code: record.currency_code,
    total: record.amount,
    metadata,
    items: record.items.map(i => ({
      id: i.id,
      title: i.title,
      quantity: i.quantity,
      unit_price: i.unit_price,
      ...(i.thumbnail ? { thumbnail: i.thumbnail } : {}),
      metadata: { invoice_item: true, ...(i.metadata ?? {}) },
    })),
    shipping_address: record.shipping_address_json ?? null,
    billing_address: record.billing_address_json ?? null,
    payment_collections: [{
      id: syntheticCollectionId,
      amount: record.amount,
      currency_code: record.currency_code,
      captured_amount: centsToMajorNumber(record.captured_cents),
      refunded_amount: centsToMajorNumber(record.refunded_cents),
      authorized_amount: paid ? centsToMajorNumber(record.captured_cents) : 0,
      payment_sessions: [],
      payments,
    }],
    invoice_receipts: {},
    ...(legacyStatus ? { legacy_status: legacyStatus } : {}),
    ...(protection ? { invoice_protection: protection } : {}),
    ...(options.paymentSettings ? { payment_settings: options.paymentSettings } : {}),
  }
}

export async function updateD4uInvoiceContactPg(
  tx: Connection,
  record: D4uInvoiceRecord,
  input: { email: string; note: string; contact_version: number },
  actor: string,
): Promise<D4uInvoiceRecord> {
  await lockTarget(tx, [invoiceKey(record.payment_target_id)])
  const { rows: [live] } = await tx.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [record.id],
  )
  if (!live) throw new InvoicePgError('INVOICE_NOT_FOUND', 'Invoice not found.', 404)
  if (live.status !== 'unpaid') {
    throw new InvoicePgError(`INVOICE_${live.status.toUpperCase()}`, `Invoice cannot be changed in status ${live.status}.`, 409)
  }
  const state = await d4uInvoicePaymentState(tx, await hydrateSingle(tx, live) as D4uInvoiceRecord, true)
  if (!['unpaid', 'failed'].includes(state.status)) {
    throw new InvoicePgError(`INVOICE_${state.status.toUpperCase()}`, 'Resolve the existing payment before changing this invoice.', 409)
  }
  if (Number(live.contact_version) !== input.contact_version) {
    throw new InvoicePgError('CONTACT_VERSION_CONFLICT', 'Invoice details changed in another page. Refresh before saving.', 400)
  }
  let freezeOwnerEmail: string | null = null
  if (input.email !== live.recipient_email && typeof live.metadata_json?.owner_email !== 'string') {
    const env = businessEnvironment()
    const hasUnified = await hasUnifiedPayments(tx)
    const { rows: [attempt] } = await tx.query<{ exists: boolean }>(
      `SELECT (
         EXISTS (
           SELECT 1 FROM d4u_payment_contact
            WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
         )${hasUnified ? ` OR EXISTS (
           SELECT 1 FROM d4u_payment_intent
            WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
         )` : ''}
       ) AS exists`,
      [env, live.payment_target_id],
    )
    if (attempt?.exists) {
      freezeOwnerEmail = live.recipient_email
    }
  }
  const emailEnabled = process.env.INVOICE_EMAIL_ENABLED === 'true'
  const { rows: [updated] } = await tx.query<D4uInvoiceRow>(
    `UPDATE public.d4u_invoice
        SET recipient_email = $2,
            note = $3,
            customer_note = $3,
            invoice_email_enabled = $4,
            contact_version = contact_version + 1,
            contact_updated_by = $5,
            contact_updated_at = now(),
            metadata_json = CASE
              WHEN $7::text IS NOT NULL
                THEN coalesce(metadata_json, '{}'::jsonb) || jsonb_build_object('owner_email', $7::text)
              ELSE metadata_json
            END,
            version = version + 1,
            updated_at = now()
      WHERE id = $1 AND contact_version = $6 AND status = 'unpaid' AND deleted_at IS NULL
      RETURNING *`,
    [record.id, input.email, input.note, emailEnabled, actor, input.contact_version, freezeOwnerEmail],
  )
  if (!updated) {
    throw new InvoicePgError('CONTACT_VERSION_CONFLICT', 'Invoice details changed in another page. Refresh before saving.', 409)
  }
  if (input.email !== live.recipient_email) {
    await tx.query(
      `UPDATE d4u_content_record
          SET payload = payload || '{"state":"canceled","last_error":"RECIPIENT_CHANGED"}'::jsonb,
              updated_at = now()
        WHERE key LIKE 'invoice-mail:%'
          AND payload->>'order_id' = $1
          AND payload->>'channel' = 'customer'
          AND payload->>'customer_recipient' <> $2
          AND payload->>'state' IN ('pending', 'retry')
          AND deleted_at IS NULL`,
      [record.id, input.email],
    )
  }
  await recordInvoiceAudit(tx, {
    invoiceId: record.id,
    invoiceNumber: updated.display_id,
    source: 'd4u_invoice',
    operation: 'CONTACT_UPDATED',
    actor,
    beforeValue: {
      id: live.id,
      display_id: Number(live.display_id),
      recipient_email: live.recipient_email,
      note: live.note,
      contact_version: live.contact_version,
    },
    afterValue: {
      id: updated.id,
      invoice_id: updated.id,
      display_id: Number(updated.display_id),
      recipient_email: updated.recipient_email,
      note: updated.note,
      contact_version: updated.contact_version,
    },
    eventKey: `invoice-contact:${record.id}:v${updated.contact_version}`,
  })
  return (await hydrateSingle(tx, updated))!
}

export async function voidD4uInvoicePg(
  tx: Connection,
  record: D4uInvoiceRecord,
  actor: string,
): Promise<D4uInvoiceRecord> {
  const env = businessEnvironment()
  await lockTarget(tx, [invoiceKey(record.payment_target_id)])
  const { rows: [live] } = await tx.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [record.id],
  )
  if (!live) throw new InvoicePgError('INVOICE_NOT_FOUND', 'Invoice not found.', 404)
  if (live.status !== 'unpaid' || BigInt(live.captured_cents) !== 0n || live.paid_intent_id !== null) {
    throw new InvoicePgError(
      `INVOICE_${live.status.toUpperCase()}`,
      'Only unpaid invoices without unresolved payments can be voided.',
      409,
    )
  }
  if (live.created_by === 'api:woo-bill') {
    const legacyStatus = await readWooBillLegacyStatus(tx, {
      created_by: live.created_by,
      display_id: Number(live.display_id),
    })
    if (legacyStatus !== 'unpaid') {
      throw new InvoicePgError('INVOICE_ON_HOLD', 'Resolve existing payment before voiding.', 409)
    }
  }
  if (await hasUnifiedPayments(tx)) {
    const { rows: activeIntents } = await tx.query(
      `SELECT 1 FROM d4u_payment_intent
        WHERE business_env = $1 AND target_type = 'invoice' AND target_id = $2
          AND status IN ('created', 'awaiting_customer', 'capturing', 'awaiting_clearing',
                         'captured_pending_fulfillment', 'settled', 'manual_review_required')
        LIMIT 1`,
      [env, live.payment_target_id],
    )
    if (activeIntents.length) {
      throw new InvoicePgError('INVOICE_ON_HOLD', 'Resolve active payment attempts before voiding.', 409)
    }
  }
  const { rows: evidence } = await tx.query(
    `SELECT 1 FROM d4u_payment_gateway_evidence
      WHERE business_env = $1 AND target_type = 'invoice' AND target_ref = $2
        AND allocation_status <> 'resolved'
      LIMIT 1`,
    [env, live.payment_target_id],
  )
  if (evidence.length) {
    throw new InvoicePgError('INVOICE_ON_HOLD', 'Resolve existing payment evidence before voiding.', 409)
  }

  const { rows: [updated] } = await tx.query<D4uInvoiceRow>(
    `UPDATE public.d4u_invoice
        SET status = 'canceled',
            canceled_at = now(),
            canceled_by = $2,
            version = version + 1,
            updated_at = now()
      WHERE id = $1 AND status = 'unpaid' AND captured_cents = 0 AND deleted_at IS NULL
      RETURNING *`,
    [record.id, actor],
  )
  if (!updated) {
    throw new InvoicePgError('INVOICE_CONFLICT', 'Invoice state changed concurrently.', 409)
  }
  await tx.query(
    `UPDATE d4u_content_record
        SET payload = payload || '{"state":"canceled","last_error":"ORDER_CANCELLED"}'::jsonb,
            updated_at = now()
      WHERE key LIKE 'invoice-mail:%'
        AND payload->>'order_id' = $1
        AND payload->>'state' IN ('pending', 'retry')
        AND deleted_at IS NULL`,
    [record.id],
  )
  await recordInvoiceAudit(tx, {
    invoiceId: record.id,
    invoiceNumber: updated.display_id,
    source: 'd4u_invoice',
    operation: 'VOIDED',
    actor,
    beforeValue: { id: live.id, display_id: Number(live.display_id), status: live.status },
    afterValue: {
      id: updated.id,
      invoice_id: updated.id,
      display_id: Number(updated.display_id),
      status: updated.status,
      canceled_at: toIso(updated.canceled_at),
      canceled_by: updated.canceled_by,
    },
    eventKey: `invoice-void:${record.id}`,
  })
  return (await hydrateSingle(tx, updated))!
}

export async function updateD4uInvoicePaymentPolicyPg(
  tx: Connection,
  record: D4uInvoiceRecord,
  noOceanLimit: boolean,
  actor: string,
): Promise<D4uInvoiceRecord> {
  await lockTarget(tx, [invoiceKey(record.payment_target_id)])
  const { rows: [live] } = await tx.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [record.id],
  )
  if (!live) throw new InvoicePgError('INVOICE_NOT_FOUND', 'Invoice not found.', 404)
  if (live.status !== 'unpaid') {
    throw new InvoicePgError(`INVOICE_${live.status.toUpperCase()}`, 'Invoice cannot be changed.', 409)
  }
  const { rows: [updated] } = await tx.query<D4uInvoiceRow>(
    `UPDATE public.d4u_invoice
        SET no_ocean_limit = $2,
            ocean_limit_changed_by = $3,
            ocean_limit_changed_at = now(),
            version = version + 1,
            updated_at = now()
      WHERE id = $1 AND status = 'unpaid' AND deleted_at IS NULL
      RETURNING *`,
    [record.id, noOceanLimit, actor],
  )
  if (!updated) throw new InvoicePgError('INVOICE_CONFLICT', 'Invoice state changed concurrently.', 409)
  await recordInvoiceAudit(tx, {
    invoiceId: record.id,
    invoiceNumber: updated.display_id,
    source: 'd4u_invoice',
    operation: 'PAYMENT_POLICY_UPDATED',
    actor,
    beforeValue: { id: live.id, invoice_id: live.id, display_id: Number(live.display_id), no_ocean_limit: live.no_ocean_limit },
    afterValue: { id: updated.id, invoice_id: updated.id, display_id: Number(updated.display_id), no_ocean_limit: updated.no_ocean_limit },
    eventKey: `invoice-policy:${record.id}:v${updated.version}`,
  })
  return (await hydrateSingle(tx, updated))!
}

export interface ManualInvoiceRefundInput {
  invoiceId: string
  idempotencyKey: string
  amountCents: number
  refundChannel: string
  reason?: string
  externalRefundRef?: string | null
  recordedBy: string
  refundedAt?: Date | string
}

/**
 * Pure local manual refund ledger for standalone d4u_invoice (P1-02).
 * Bookkeeping only — NEVER calls any PSP refund API.
 */
export async function recordD4uInvoiceManualRefundPg(
  tx: Connection,
  input: ManualInvoiceRefundInput,
): Promise<{ refund: D4uInvoiceRefundRow; invoice: D4uInvoiceRecord; replayed: boolean }> {
  const env = businessEnvironment()
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents <= 0 || input.amountCents > 100_000_000) {
    throw new InvoicePgError('INVALID_REFUND_AMOUNT', 'Refund amount must be a positive integer in cents.', 400)
  }
  if (!input.idempotencyKey?.trim()) {
    throw new InvoicePgError('IDEMPOTENCY_KEY_REQUIRED', 'Idempotency key is required.', 400)
  }
  if (!input.refundChannel?.trim() || !input.recordedBy?.trim()) {
    throw new InvoicePgError('INVALID_REFUND_INPUT', 'Refund channel and recordedBy are required.', 400)
  }

  const { rows: [probe] } = await tx.query<{ payment_target_id: string }>(
    `SELECT payment_target_id FROM public.d4u_invoice
      WHERE id = $1 AND business_env = $2 AND deleted_at IS NULL`,
    [input.invoiceId, env],
  )
  if (!probe) throw new InvoicePgError('INVOICE_NOT_FOUND', 'Invoice not found.', 404)
  await lockTarget(tx, [invoiceKey(probe.payment_target_id)])

  const { rows: [live] } = await tx.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice WHERE id = $1 AND business_env = $2 AND deleted_at IS NULL FOR UPDATE`,
    [input.invoiceId, env],
  )
  if (!live || live.payment_target_id !== probe.payment_target_id) {
    throw new InvoicePgError('INVOICE_NOT_FOUND', 'Invoice not found.', 404)
  }
  if (live.target_order_id) {
    throw new InvoicePgError(
      'INVOICE_LINKED_TO_ORDER',
      'Invoices linked to an order must record manual refunds through the order center.',
      409,
    )
  }
  const { rows: [linkTable] } = await tx.query<{ ready: boolean }>(
    "SELECT to_regclass('public.d4u_order_payment_link') IS NOT NULL AS ready",
  )
  if (linkTable?.ready) {
    const { rows: orderLinks } = await tx.query(
      `SELECT 1 FROM public.d4u_order_payment_link
        WHERE business_env = $1 AND source_kind = 'invoice' AND source_ref = $2
          AND target_kind = 'order'
        GROUP BY order_id
       HAVING coalesce(sum(delta_cents), 0) > 0
        LIMIT 1`,
      [env, live.id],
    )
    if (orderLinks.length) {
      throw new InvoicePgError(
        'INVOICE_ALLOCATED_TO_ORDER',
        'Invoices allocated to an order must record manual refunds through the order center.',
        409,
      )
    }
  }

  const { rows: [existing] } = await tx.query<D4uInvoiceRefundRow>(
    `SELECT id, business_env, invoice_id, idempotency_key, amount_cents::text,
            refund_channel, reason, external_refund_ref, recorded_by, refunded_at, created_at
       FROM public.d4u_invoice_refund
      WHERE business_env = $1 AND invoice_id = $2 AND idempotency_key = $3`,
    [env, live.id, input.idempotencyKey.trim()],
  )
  if (existing) {
    if (Number(existing.amount_cents) !== input.amountCents || existing.refund_channel !== input.refundChannel.trim()) {
      throw new InvoicePgError('IDEMPOTENCY_CONFLICT', 'Idempotency key already used with different refund details.', 409)
    }
    return { refund: existing, invoice: (await hydrateSingle(tx, live))!, replayed: true }
  }

  const captured = BigInt(live.captured_cents)
  const refunded = BigInt(live.refunded_cents)
  const delta = BigInt(input.amountCents)
  if (!['paid', 'refunded'].includes(live.status) || captured <= 0n) {
    throw new InvoicePgError('INVOICE_NOT_PAID', 'Only paid invoices can record manual refunds.', 409)
  }
  if (refunded + delta > captured) {
    throw new InvoicePgError('REFUND_EXCEEDS_CAPTURED', 'Refund exceeds remaining captured amount.', 409)
  }

  const refundId = 'invr_' + randomBytes(14).toString('hex')
  const refundedAt = input.refundedAt ? new Date(input.refundedAt) : new Date()
  const { rows: [refund] } = await tx.query<D4uInvoiceRefundRow>(
    `INSERT INTO public.d4u_invoice_refund
       (id, business_env, invoice_id, idempotency_key, amount_cents, refund_channel, reason, external_refund_ref, recorded_by, refunded_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     RETURNING id, business_env, invoice_id, idempotency_key, amount_cents::text,
               refund_channel, reason, external_refund_ref, recorded_by, refunded_at, created_at`,
    [
      refundId,
      env,
      live.id,
      input.idempotencyKey.trim(),
      String(delta),
      input.refundChannel.trim(),
      (input.reason ?? '').trim().slice(0, 1000),
      input.externalRefundRef?.trim() || null,
      input.recordedBy.trim(),
      refundedAt.toISOString(),
    ],
  )

  const nextRefunded = refunded + delta
  const nextStatus: D4uInvoiceStatus = nextRefunded >= captured ? 'refunded' : 'paid'
  const { rows: [updated] } = await tx.query<D4uInvoiceRow>(
    `UPDATE public.d4u_invoice
        SET refunded_cents = $2,
            status = $3,
            version = version + 1,
            updated_at = now()
      WHERE id = $1
      RETURNING *`,
    [live.id, String(nextRefunded), nextStatus],
  )

  await recordInvoiceAudit(tx, {
    invoiceId: live.id,
    invoiceNumber: updated.display_id,
    source: 'd4u_invoice_refund',
    operation: 'MANUAL_REFUND_RECORDED',
    actor: input.recordedBy.trim(),
    beforeValue: {
      id: live.id,
      display_id: Number(live.display_id),
      status: live.status,
      refunded_cents: Number(live.refunded_cents),
    },
    afterValue: {
      id: updated.id,
      invoice_id: updated.id,
      display_id: Number(updated.display_id),
      status: updated.status,
      refunded_cents: Number(updated.refunded_cents),
      refund_id: refund.id,
      amount_cents: Number(refund.amount_cents),
      refund_channel: refund.refund_channel,
      reason: refund.reason,
      external_refund_ref: refund.external_refund_ref,
      recorded_by: refund.recorded_by,
      refunded_at: toIso(refund.refunded_at),
    },
    eventKey: `invoice-manual-refund:${refund.id}`,
  })

  return { refund, invoice: (await hydrateSingle(tx, updated))!, replayed: false }
}

export interface CreateD4uInvoiceItemInput {
  title: string
  quantity: number
  unit_price: string | number
  thumbnail?: string
  metadata?: Record<string, unknown>
}

export interface CreateD4uInvoicePgInput {
  items: CreateD4uInvoiceItemInput[]
  currency_code?: string
  email?: string
  note?: string
  target_order_id?: string | null
  owner_customer_id?: string | null
  actor: string
  requestKey: string
  requestFingerprint: string
  writeChannel?: D4uInvoiceWriteChannel
  metadata?: Record<string, unknown>
  suppressEmail?: boolean
  legacy?: { display_id: number | string; token: string }
  onRecordTx?: (tx: Connection, info: { orderId: string; displayId: string; replayed: boolean }) => Promise<void>
}

export interface CreateD4uInvoicePgResult {
  record: D4uInvoiceRecord | null
  replayed: boolean
  legacyOrderId: string | null
  legacyDisplayId: string | null
  incompleteLegacy?: boolean
}

/**
 * Pure-PG atomic single-transaction invoice creation into `public.d4u_invoice`,
 * `public.d4u_invoice_item`, and `public.d4u_invoice_audit`.
 * Zero `@medusajs/*` imports, zero writes to native `"order"` / `payment_collection` / `d4u_content_record('invoice:%')`.
 */
export async function createD4uInvoicePg(
  tx: Connection,
  input: CreateD4uInvoicePgInput,
): Promise<CreateD4uInvoicePgResult> {
  const env = businessEnvironment()
  const actor = String(input.actor ?? '').trim()
  if (!actor) throw new InvoicePgError('INVALID_ACTOR', 'Actor is required.', 400)
  if (!/^[a-f0-9]{64}$/.test(input.requestKey) || !/^[a-f0-9]{64}$/.test(input.requestFingerprint)) {
    throw new InvoicePgError('INVALID_REQUEST_KEY', 'A valid request ID is required.', 400)
  }
  if (input.currency_code && input.currency_code !== 'usd') {
    throw new InvoicePgError('INVALID_CURRENCY', 'This store invoices in USD.', 400)
  }
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > 30) {
    throw new InvoicePgError('INVALID_ITEMS', 'Add between 1 and 30 invoice items.', 400)
  }

  const normalizedItems: Array<{
    title: string
    quantity: number
    unit_price_cents: number
    thumbnail: string | null
    metadata: Record<string, unknown>
  }> = []
  let totalCentsBigInt = 0n
  for (const item of input.items) {
    if (!item || typeof item !== 'object') {
      throw new InvoicePgError('INVALID_ITEMS', 'Each item needs a title, positive price and whole quantity.', 400)
    }
    const title = String(item.title ?? '').trim()
    const quantity = Number(item.quantity)
    let unitPriceCents: number
    try {
      unitPriceCents = parseMajorToCents(item.unit_price)
    } catch {
      throw new InvoicePgError('INVALID_ITEMS', 'Enter a valid price with at most two decimal places.', 400)
    }
    if (!title || title.length > 200 || !Number.isInteger(quantity) || quantity < 1 || quantity > 1000 || unitPriceCents <= 0) {
      throw new InvoicePgError('INVALID_ITEMS', 'Each item needs a title, positive price and whole quantity.', 400)
    }
    const thumbnailRaw = String(item.thumbnail ?? '').trim()
    if (thumbnailRaw && !/^https:\/\/[^\s]+$/.test(thumbnailRaw)) {
      throw new InvoicePgError('INVALID_ITEMS', 'Image URLs must use HTTPS.', 400)
    }
    totalCentsBigInt += BigInt(unitPriceCents) * BigInt(quantity)
    normalizedItems.push({
      title,
      quantity,
      unit_price_cents: unitPriceCents,
      thumbnail: thumbnailRaw || null,
      metadata: { invoice_item: true, ...(item.metadata ?? {}) },
    })
  }
  if (totalCentsBigInt < 1n || totalCentsBigInt > 100_000_000n) {
    throw new InvoicePgError('INVALID_AMOUNT', 'Invoice total must not exceed USD 1,000,000.', 400)
  }
  const amountCents = Number(totalCentsBigInt)

  const email = String(input.email ?? '').trim().toLowerCase()
  if (email && !validInvoiceEmail(email)) {
    throw new InvoicePgError('INVALID_EMAIL', 'Enter a valid customer email, or leave it empty.', 400)
  }
  const note = parseInvoiceNote(input.note)
  if (note.length > 2000) {
    throw new InvoicePgError('INVALID_NOTE', 'Notes must be 2,000 characters or fewer.', 400)
  }

  const targetOrderId = typeof input.target_order_id === 'string' && input.target_order_id.trim()
    ? input.target_order_id.trim()
    : null
  if (targetOrderId && !/^[a-zA-Z0-9_-]{1,128}$/.test(targetOrderId)) {
    throw new InvoicePgError('INVALID_TARGET_ORDER', 'Invalid target order.', 400)
  }

  const ownerCustomerId = typeof input.owner_customer_id === 'string' && input.owner_customer_id.trim()
    ? input.owner_customer_id.trim()
    : null

  const legacy = input.legacy
  if (
    legacy &&
    (actor !== 'api:woo-bill' || !/^1\d{5}$/.test(String(legacy.display_id)) || !/^[a-f0-9]{64}$/.test(legacy.token))
  ) {
    throw new InvoicePgError('INVALID_MIGRATED_INVOICE', 'Invalid migrated invoice.', 400)
  }

  // Deterministic advisory lock order: invoice-create first, then woo-bill target lock (if applicable).
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    'd4u:invoice-create:' + env + ':' + input.requestKey,
  ])
  if (legacy) {
    await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
      'd4u:pay-target:' + env + ':woo-bill:' + String(legacy.display_id),
    ])
  }

  // Cross-table idempotency dual-check 1: public.d4u_invoice
  const { rows: [existingPg] } = await tx.query<D4uInvoiceRow>(
    `SELECT * FROM public.d4u_invoice
      WHERE business_env = $1 AND request_key = $2 AND deleted_at IS NULL
      LIMIT 1`,
    [env, input.requestKey],
  )
  if (existingPg) {
    if (existingPg.request_fingerprint !== input.requestFingerprint) {
      throw new InvoicePgError(
        'IDEMPOTENCY_CONFLICT',
        'This request ID was already used for a different invoice.',
        400,
      )
    }
    const hydrated = (await hydrateSingle(tx, existingPg))!
    if (input.onRecordTx) {
      await input.onRecordTx(tx, { orderId: hydrated.id, displayId: String(hydrated.display_id), replayed: true })
    }
    return { record: hydrated, replayed: true, legacyOrderId: null, legacyDisplayId: null }
  }

  // Cross-table idempotency dual-check 2: legacy public."order"
  const { rows: [orderTable] } = await tx.query<{ installed: boolean }>(
    `SELECT to_regclass('public."order"') IS NOT NULL AS installed`,
  )
  const hasNativeOrderTable = orderTable?.installed === true
  if (hasNativeOrderTable) {
    const { rows: [existingLegacy] } = await tx.query<{
      id: string
      display_id: string
      metadata: Record<string, unknown> | null
    }>(
      `SELECT id, display_id::text AS display_id, metadata
         FROM public."order"
        WHERE metadata->>'invoice_request_key' = $1 AND deleted_at IS NULL
        LIMIT 1`,
      [input.requestKey],
    )
    if (existingLegacy) {
      if (existingLegacy.metadata?.invoice_fingerprint !== input.requestFingerprint) {
        throw new InvoicePgError(
          'IDEMPOTENCY_CONFLICT',
          'This request ID was already used for a different invoice.',
          400,
        )
      }
      // Verify the legacy invoice is complete (has both d4u_content_record('invoice:<no>')
      // pointing to this order_id and a live order_payment_collection). An interrupted
      // half-built native order MUST be handed back to the legacy path to finish idempotently
      // rather than reported as a completed replay.
      const { rows: [docRow] } = await tx.query<{
        order_id: string | null
        payment_collection_id: string | null
      }>(
        `SELECT payload->>'order_id' AS order_id,
                payload->>'payment_collection_id' AS payment_collection_id
           FROM public.d4u_content_record
          WHERE key = $1 AND deleted_at IS NULL
          LIMIT 1`,
        ['invoice:' + existingLegacy.display_id],
      )
      const docMatches =
        docRow?.order_id === existingLegacy.id &&
        typeof docRow.payment_collection_id === 'string' &&
        docRow.payment_collection_id.length > 0
      let collectionMatches = false
      if (docMatches && (await hasLegacyOrderPgTables(tx))) {
        const { rows: pcRows } = await tx.query(
          `SELECT 1
             FROM public.order_payment_collection opc
             JOIN public.payment_collection pc
               ON pc.id = opc.payment_collection_id AND pc.deleted_at IS NULL
            WHERE opc.order_id = $1
              AND opc.payment_collection_id = $2
              AND opc.deleted_at IS NULL
            LIMIT 1`,
          [existingLegacy.id, docRow.payment_collection_id],
        )
        collectionMatches = pcRows.length > 0
      }
      if (!docMatches || !collectionMatches) {
        return {
          record: null,
          replayed: false,
          legacyOrderId: existingLegacy.id,
          legacyDisplayId: existingLegacy.display_id,
          incompleteLegacy: true,
        }
      }
      if (input.onRecordTx) {
        await input.onRecordTx(tx, {
          orderId: existingLegacy.id,
          displayId: existingLegacy.display_id,
          replayed: true,
        })
      }
      return {
        record: null,
        replayed: true,
        legacyOrderId: existingLegacy.id,
        legacyDisplayId: existingLegacy.display_id,
        incompleteLegacy: false,
      }
    }
  }

  // Validate target_order_id and optional owner_customer_id for brand-new invoices.
  if (targetOrderId) {
    const { rows: targetRows } = await tx.query(
      `SELECT 1 FROM public.d4u_order
        WHERE id = $1
          AND deleted_at IS NULL AND NOT is_test
          AND status NOT IN ('cancelled', 'canceled', 'review', 'hold')
          AND currency_code = 'usd' AND minor_digits = 2 AND customer_no IS NOT NULL
          AND detail_json#>>'{classification,pending}' IS DISTINCT FROM 'true'`,
      [targetOrderId],
    )
    if (!targetRows.length) {
      throw new InvoicePgError('INVALID_TARGET_ORDER', 'Invalid or cancelled target order.', 400)
    }
  }
  if (ownerCustomerId) {
    const { rows: [custTable] } = await tx.query<{ installed: boolean }>(
      "SELECT to_regclass('public.customer') IS NOT NULL AS installed",
    )
    if (custTable?.installed) {
      const { rows: custRows } = await tx.query(
        `SELECT 1 FROM public.customer WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
        [ownerCustomerId],
      )
      if (!custRows.length) {
        throw new InvoicePgError('INVALID_OWNER_CUSTOMER', 'Invalid owner customer.', 400)
      }
    }
  }

  // Allocate display_id from shared order_display_id_seq (or verified legacy woo_bill range 1xxxxx).
  let displayId: string
  if (legacy) {
    const legacyDisplay = String(legacy.display_id)
    const { rows: d4uCollision } = await tx.query(
      `SELECT 1 FROM public.d4u_invoice WHERE display_id = $1::bigint AND deleted_at IS NULL LIMIT 1`,
      [legacyDisplay],
    )
    if (d4uCollision.length) {
      throw new InvoicePgError('DISPLAY_ID_CONFLICT', 'Migrated invoice number already exists.', 409)
    }
    if (hasNativeOrderTable) {
      const { rows: nativeCollision } = await tx.query(
        `SELECT 1 FROM public."order" WHERE display_id = $1::bigint AND deleted_at IS NULL LIMIT 1`,
        [legacyDisplay],
      )
      if (nativeCollision.length) {
        throw new InvoicePgError('DISPLAY_ID_CONFLICT', 'Migrated invoice number already exists.', 409)
      }
    }
    displayId = legacyDisplay
  } else {
    const { rows: [seq] } = await tx.query<{ id: string }>(
      "SELECT nextval('public.order_display_id_seq')::text AS id",
    )
    displayId = seq.id
  }

  const channel = resolveInvoiceWriteChannel(actor, {
    writeChannel: input.writeChannel,
    legacy,
    metadata: input.metadata,
  })
  const origin = originForInvoiceWriteChannel(channel)
  const meta = input.metadata ?? {}
  const wooMobileStaffId =
    typeof meta.woo_mobile_staff_id === 'string' && meta.woo_mobile_staff_id.trim()
      ? meta.woo_mobile_staff_id.trim()
      : null
  const wooMobileDraftId =
    typeof meta.woo_mobile_draft_id === 'string' && meta.woo_mobile_draft_id.trim()
      ? meta.woo_mobile_draft_id.trim()
      : null
  const wooBillNumber = legacy
    ? String(legacy.display_id)
    : typeof meta.woo_bill_number === 'string' && meta.woo_bill_number.trim()
      ? meta.woo_bill_number.trim()
      : null
  const crmRef =
    typeof meta._crm === 'string' && meta._crm.trim()
      ? meta._crm.trim()
      : typeof meta.crm_id === 'string' && meta.crm_id.trim()
        ? meta.crm_id.trim()
        : null
  const noOceanLimit = meta.no_ocean_limit === true
  const invoiceEmailEnabled = !input.suppressEmail && process.env.INVOICE_EMAIL_ENABLED === 'true'

  const id = 'inv_' + generateUlid()
  const paymentTargetId = id
  const accessToken = legacy ? legacy.token : randomBytes(32).toString('hex')
  const metadataJson: Record<string, unknown> = {
    ...meta,
    is_invoice: true,
    invoice_request_key: input.requestKey,
    invoice_fingerprint: input.requestFingerprint,
    invoice_created_by: actor,
    ...(targetOrderId ? { target_order_id: targetOrderId } : {}),
  }

  const { rows: [inserted] } = await tx.query<D4uInvoiceRow>(
    `INSERT INTO public.d4u_invoice (
       id, business_env, display_id, payment_target_id, access_token,
       status, currency_code, amount_cents, captured_cents, refunded_cents,
       origin, created_by, owner_customer_id, target_order_id,
       recipient_email, note, customer_note, invoice_email_enabled,
       no_ocean_limit, request_key, request_fingerprint,
       woo_mobile_staff_id, woo_mobile_draft_id, woo_bill_number, crm_ref,
       metadata_json
     ) VALUES (
       $1, $2, $3::bigint, $4, $5,
       'unpaid', 'usd', $6::bigint, 0, 0,
       $7, $8, $9, $10,
       $11, $12, $12, $13,
       $14, $15, $16,
       $17, $18, $19, $20,
       $21::jsonb
     )
     RETURNING *`,
    [
      id,
      env,
      displayId,
      paymentTargetId,
      accessToken,
      String(amountCents),
      origin,
      actor,
      ownerCustomerId,
      targetOrderId,
      email,
      note,
      invoiceEmailEnabled,
      noOceanLimit,
      input.requestKey,
      input.requestFingerprint,
      wooMobileStaffId,
      wooMobileDraftId,
      wooBillNumber,
      crmRef,
      JSON.stringify(metadataJson),
    ],
  )

  const itemValues: unknown[] = []
  const itemTuples: string[] = []
  for (let idx = 0; idx < normalizedItems.length; idx++) {
    const it = normalizedItems[idx]
    const base = itemValues.length
    itemValues.push(
      'invi_' + generateUlid(),
      id,
      idx,
      it.title,
      it.quantity,
      String(it.unit_price_cents),
      it.thumbnail,
      JSON.stringify(it.metadata),
    )
    itemTuples.push(
      `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::bigint, $${base + 7}, $${base + 8}::jsonb)`,
    )
  }
  const { rows: insertedItems } = await tx.query<D4uInvoiceItemRow>(
    `INSERT INTO public.d4u_invoice_item (
       id, invoice_id, sort_order, title, quantity, unit_price_cents, thumbnail, metadata_json
     ) VALUES ${itemTuples.join(', ')}
     RETURNING id, invoice_id, sort_order, title, quantity, unit_price_cents::text,
               line_total_cents::text, thumbnail, metadata_json, created_at`,
    itemValues,
  )

  await recordInvoiceAudit(tx, {
    invoiceId: id,
    invoiceNumber: inserted.display_id,
    source: 'd4u_invoice',
    operation: 'CREATE',
    actor,
    beforeValue: null,
    afterValue: {
      id,
      invoice_id: id,
      display_id: Number(inserted.display_id),
      status: 'unpaid',
      amount: centsToMajorNumber(amountCents),
      amount_cents: amountCents,
      currency_code: 'usd',
      origin,
      created_by: actor,
      owner_customer_id: ownerCustomerId,
      target_order_id: targetOrderId,
      recipient_email: email,
      note,
      invoice_email_enabled: invoiceEmailEnabled,
      no_ocean_limit: noOceanLimit,
      items: normalizedItems.map(i => ({
        title: i.title,
        quantity: i.quantity,
        unit_price: centsToMajorNumber(i.unit_price_cents),
      })),
    },
    eventKey: 'invoice-create:' + id,
  })

  if (input.onRecordTx) {
    await input.onRecordTx(tx, { orderId: id, displayId: String(inserted.display_id), replayed: false })
  }

  return {
    record: hydrateRecord(inserted, insertedItems, []),
    replayed: false,
    legacyOrderId: null,
    legacyDisplayId: null,
  }
}

export async function hasLegacyOrderPgTables(db: Connection): Promise<boolean> {
  const { rows: [row] } = await db.query<{ ready: boolean }>(
    `SELECT to_regclass('public."order"') IS NOT NULL
        AND to_regclass('public.order_payment_collection') IS NOT NULL
        AND to_regclass('public.payment_collection') IS NOT NULL AS ready`,
  )
  return row?.ready === true
}

/**
 * Pure-PG read-only snapshot for legacy Medusa `"order"` invoices.
 * Eliminates `scope.resolve('query').graph('order')` dependency for reporting,
 * staff detail, and Fastify read routes.
 */
export async function loadLegacyInvoiceOrderSnapshotPg(
  connection: Connection,
  orderId: string,
): Promise<Row | null> {
  const { rows: [tables] } = await connection.query<{
    has_order: boolean
    has_summary: boolean
    has_address: boolean
    has_item: boolean
    has_line_item: boolean
    has_opc: boolean
    has_pc: boolean
    has_ps: boolean
    has_pay: boolean
    has_cap: boolean
    has_ref: boolean
    has_cl: boolean
    has_tx: boolean
    has_osh: boolean
    has_sm: boolean
    has_li_tax: boolean
    has_li_adj: boolean
    has_li_adj_version: boolean
    has_sm_tax: boolean
    has_sm_adj: boolean
    has_sm_adj_version: boolean
  }>(`SELECT
    to_regclass('public."order"') IS NOT NULL AS has_order,
    to_regclass('public.order_summary') IS NOT NULL AS has_summary,
    to_regclass('public.order_address') IS NOT NULL AS has_address,
    to_regclass('public.order_item') IS NOT NULL AS has_item,
    to_regclass('public.order_line_item') IS NOT NULL AS has_line_item,
    to_regclass('public.order_payment_collection') IS NOT NULL AS has_opc,
    to_regclass('public.payment_collection') IS NOT NULL AS has_pc,
    to_regclass('public.payment_session') IS NOT NULL AS has_ps,
    to_regclass('public.payment') IS NOT NULL AS has_pay,
    to_regclass('public.capture') IS NOT NULL AS has_cap,
    to_regclass('public.refund') IS NOT NULL AS has_ref,
    to_regclass('public.order_credit_line') IS NOT NULL AS has_cl,
    to_regclass('public.order_transaction') IS NOT NULL AS has_tx,
    to_regclass('public.order_shipping') IS NOT NULL AS has_osh,
    to_regclass('public.order_shipping_method') IS NOT NULL AS has_sm,
    to_regclass('public.order_line_item_tax_line') IS NOT NULL AS has_li_tax,
    to_regclass('public.order_line_item_adjustment') IS NOT NULL AS has_li_adj,
    EXISTS (
      SELECT 1 FROM pg_attribute
       WHERE attrelid = to_regclass('public.order_line_item_adjustment')
         AND attname = 'version' AND attnum > 0 AND NOT attisdropped
    ) AS has_li_adj_version,
    to_regclass('public.order_shipping_method_tax_line') IS NOT NULL AS has_sm_tax,
    to_regclass('public.order_shipping_method_adjustment') IS NOT NULL AS has_sm_adj,
    EXISTS (
      SELECT 1 FROM pg_attribute
       WHERE attrelid = to_regclass('public.order_shipping_method_adjustment')
         AND attname = 'version' AND attnum > 0 AND NOT attisdropped
    ) AS has_sm_adj_version`)
  if (!tables?.has_order) return null

  const { rows: [orderRow] } = await connection.query<{ raw: Row }>(
    `SELECT to_jsonb(o) AS raw FROM public."order" o WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
    [orderId],
  )
  if (!orderRow?.raw) return null
  const raw = orderRow.raw
  const version = raw.version != null ? Number(raw.version) : 1

  const [summaryRes, addrRes, itemsRes, pcRes, clRes, txRes, smRes] = await Promise.all([
    tables.has_summary
      ? connection.query(
          `SELECT to_jsonb(s) AS raw FROM public.order_summary s
            WHERE s.order_id = $1 AND s.version = $2 AND s.deleted_at IS NULL LIMIT 1`,
          [orderId, version],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_address && (raw.shipping_address_id || raw.billing_address_id)
      ? connection.query(
          `SELECT id, to_jsonb(a) AS raw FROM public.order_address a
            WHERE a.id = ANY($1::text[]) AND a.deleted_at IS NULL`,
          [[raw.shipping_address_id, raw.billing_address_id].filter(Boolean)],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_item && tables.has_line_item
      ? connection.query(
          `SELECT i.item_id, i.quantity, to_jsonb(i) AS oi_raw, to_jsonb(l) AS li_raw
             FROM public.order_item i
             JOIN public.order_line_item l ON l.id = i.item_id AND (to_jsonb(l)->>'deleted_at') IS NULL
            WHERE i.order_id = $1 AND i.version = $2 AND i.deleted_at IS NULL
            ORDER BY (to_jsonb(i)->>'created_at') NULLS LAST, i.item_id`,
          [orderId, version],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_opc && tables.has_pc
      ? connection.query(
          `SELECT c.id, to_jsonb(c) AS raw
             FROM public.order_payment_collection opc
             JOIN public.payment_collection c ON c.id = opc.payment_collection_id AND c.deleted_at IS NULL
            WHERE opc.order_id = $1 AND opc.deleted_at IS NULL
            ORDER BY (to_jsonb(c)->>'created_at') NULLS LAST, c.id`,
          [orderId],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_cl
      ? connection.query(
          `SELECT to_jsonb(cl) AS raw FROM public.order_credit_line cl
            WHERE cl.order_id = $1 AND cl.deleted_at IS NULL`,
          [orderId],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_tx
      ? connection.query(
          `SELECT to_jsonb(t) AS raw FROM public.order_transaction t
            WHERE t.order_id = $1 AND t.deleted_at IS NULL`,
          [orderId],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    tables.has_osh && tables.has_sm
      ? connection.query(
          `SELECT to_jsonb(sm) AS raw
             FROM public.order_shipping sh
             JOIN public.order_shipping_method sm
               ON sm.id = sh.shipping_method_id AND sm.deleted_at IS NULL
            WHERE sh.order_id = $1
              AND sh.version = $2
              AND sh.deleted_at IS NULL
              AND sh.return_id IS NULL
            ORDER BY (to_jsonb(sm)->>'created_at') NULLS LAST, sm.id`,
          [orderId, version],
        )
      : Promise.resolve({ rows: [] as Row[] }),
  ])

  const addrById = new Map<string, Row>()
  for (const r of addrRes.rows) addrById.set(String(r.id), r.raw)

  const collectionIds = pcRes.rows.map(r => String(r.id))
  const sessionsByPc = new Map<string, Row[]>()
  const paymentsByPc = new Map<string, Row[]>()
  if (collectionIds.length) {
    const [psRes, payRes] = await Promise.all([
      tables.has_ps
        ? connection.query(
            `SELECT payment_collection_id, to_jsonb(s) AS raw FROM public.payment_session s
              WHERE s.payment_collection_id = ANY($1::text[]) AND s.deleted_at IS NULL
              ORDER BY (to_jsonb(s)->>'created_at') DESC NULLS LAST, s.id`,
            [collectionIds],
          )
        : Promise.resolve({ rows: [] as Row[] }),
      tables.has_pay
        ? connection.query(
            `SELECT id, payment_collection_id, to_jsonb(p) AS raw FROM public.payment p
              WHERE p.payment_collection_id = ANY($1::text[]) AND p.deleted_at IS NULL
              ORDER BY (to_jsonb(p)->>'created_at') DESC NULLS LAST, p.id`,
            [collectionIds],
          )
        : Promise.resolve({ rows: [] as Row[] }),
    ])
    for (const r of psRes.rows) {
      const pcId = String(r.payment_collection_id)
      const list = sessionsByPc.get(pcId) ?? []
      list.push({
        ...r.raw,
        ...(r.raw.amount !== undefined && r.raw.amount !== null ? { amount: Number(r.raw.amount) } : {}),
      })
      sessionsByPc.set(pcId, list)
    }

    const paymentIds = payRes.rows.map(r => String(r.id))
    const capturesByPay = new Map<string, Row[]>()
    const refundsByPay = new Map<string, Row[]>()
    if (paymentIds.length) {
      const [capRes, refRes] = await Promise.all([
        tables.has_cap
          ? connection.query(
              `SELECT payment_id, to_jsonb(c) AS raw FROM public.capture c
                WHERE c.payment_id = ANY($1::text[]) AND c.deleted_at IS NULL
                ORDER BY (to_jsonb(c)->>'created_at') NULLS LAST, c.id`,
              [paymentIds],
            )
          : Promise.resolve({ rows: [] as Row[] }),
        tables.has_ref
          ? connection.query(
              `SELECT payment_id, to_jsonb(r) AS raw FROM public.refund r
                WHERE r.payment_id = ANY($1::text[]) AND r.deleted_at IS NULL
                ORDER BY (to_jsonb(r)->>'created_at') DESC NULLS LAST, r.id`,
              [paymentIds],
            )
          : Promise.resolve({ rows: [] as Row[] }),
      ])
      for (const r of capRes.rows) {
        const payId = String(r.payment_id)
        const list = capturesByPay.get(payId) ?? []
        list.push({
          ...r.raw,
          ...(r.raw.amount !== undefined && r.raw.amount !== null ? { amount: Number(r.raw.amount) } : {}),
        })
        capturesByPay.set(payId, list)
      }
      for (const r of refRes.rows) {
        const payId = String(r.payment_id)
        const list = refundsByPay.get(payId) ?? []
        list.push({
          ...r.raw,
          ...(r.raw.amount !== undefined && r.raw.amount !== null ? { amount: Number(r.raw.amount) } : {}),
        })
        refundsByPay.set(payId, list)
      }
    }

    for (const r of payRes.rows) {
      const pcId = String(r.payment_collection_id)
      const list = paymentsByPc.get(pcId) ?? []
      list.push({
        ...r.raw,
        ...(r.raw.amount !== undefined && r.raw.amount !== null ? { amount: Number(r.raw.amount) } : {}),
        captures: capturesByPay.get(String(r.id)) ?? [],
        refunds: refundsByPay.get(String(r.id)) ?? [],
      })
      paymentsByPc.set(pcId, list)
    }
  }

  const paymentCollections = pcRes.rows.map(r => {
    const pc = r.raw
    const pcId = String(r.id)
    return {
      ...pc,
      amount: Number(pc.amount ?? 0),
      authorized_amount: Number(pc.authorized_amount ?? 0),
      captured_amount: Number(pc.captured_amount ?? 0),
      refunded_amount: Number(pc.refunded_amount ?? 0),
      payment_sessions: sessionsByPc.get(pcId) ?? [],
      payments: paymentsByPc.get(pcId) ?? [],
    }
  })

  const summary = summaryRes.rows[0]?.raw ?? null
  const summaryTotal = summary?.totals?.current_order_total ?? summary?.totals?.original_order_total
  const fallbackPcTotal = paymentCollections.reduce((n, pc) => n + Number(pc.amount || 0), 0)

  const lineItemIds = itemsRes.rows.map(r => String(r.item_id ?? r.li_raw?.id ?? '')).filter(Boolean)
  const shippingMethodIds = smRes.rows.map(r => String(r.raw?.id ?? '')).filter(Boolean)
  const taxLinesByItem = new Map<string, Row[]>()
  const adjustmentsByItem = new Map<string, Row[]>()
  const taxLinesBySm = new Map<string, Row[]>()
  const adjustmentsBySm = new Map<string, Row[]>()

  const [liTaxRes, liAdjRes, smTaxRes, smAdjRes] = await Promise.all([
    lineItemIds.length && tables.has_li_tax
      ? connection.query(
          `SELECT item_id, to_jsonb(t) AS raw FROM public.order_line_item_tax_line t
            WHERE t.item_id = ANY($1::text[]) AND t.deleted_at IS NULL`,
          [lineItemIds],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    lineItemIds.length && tables.has_li_adj
      ? tables.has_li_adj_version
        ? connection.query(
            `SELECT item_id, to_jsonb(a) AS raw FROM public.order_line_item_adjustment a
              WHERE a.item_id = ANY($1::text[]) AND a.version = $2 AND a.deleted_at IS NULL`,
            [lineItemIds, version],
          )
        : connection.query(
            `SELECT item_id, to_jsonb(a) AS raw FROM public.order_line_item_adjustment a
              WHERE a.item_id = ANY($1::text[]) AND a.deleted_at IS NULL`,
            [lineItemIds],
          )
      : Promise.resolve({ rows: [] as Row[] }),
    shippingMethodIds.length && tables.has_sm_tax
      ? connection.query(
          `SELECT shipping_method_id, to_jsonb(t) AS raw FROM public.order_shipping_method_tax_line t
            WHERE t.shipping_method_id = ANY($1::text[]) AND t.deleted_at IS NULL`,
          [shippingMethodIds],
        )
      : Promise.resolve({ rows: [] as Row[] }),
    shippingMethodIds.length && tables.has_sm_adj
      ? tables.has_sm_adj_version
        ? connection.query(
            `SELECT shipping_method_id, to_jsonb(a) AS raw FROM public.order_shipping_method_adjustment a
              WHERE a.shipping_method_id = ANY($1::text[]) AND a.version = $2 AND a.deleted_at IS NULL`,
            [shippingMethodIds, version],
          )
        : connection.query(
            `SELECT shipping_method_id, to_jsonb(a) AS raw FROM public.order_shipping_method_adjustment a
              WHERE a.shipping_method_id = ANY($1::text[]) AND a.deleted_at IS NULL`,
            [shippingMethodIds],
          )
      : Promise.resolve({ rows: [] as Row[] }),
  ])

  for (const r of liTaxRes.rows) {
    const id = String(r.item_id)
    const list = taxLinesByItem.get(id) ?? []
    list.push(r.raw)
    taxLinesByItem.set(id, list)
  }
  for (const r of liAdjRes.rows) {
    const id = String(r.item_id)
    const list = adjustmentsByItem.get(id) ?? []
    list.push(r.raw)
    adjustmentsByItem.set(id, list)
  }
  for (const r of smTaxRes.rows) {
    const id = String(r.shipping_method_id)
    const list = taxLinesBySm.get(id) ?? []
    list.push(r.raw)
    taxLinesBySm.set(id, list)
  }
  for (const r of smAdjRes.rows) {
    const id = String(r.shipping_method_id)
    const list = adjustmentsBySm.get(id) ?? []
    list.push(r.raw)
    adjustmentsBySm.set(id, list)
  }

  // Match Medusa 2.23.2 @medusajs/utils/dist/totals/{adjustment,line-item,shipping-method,cart}
  const cleanNum = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(10)) : 0)
  const calcAdjustments = (adjustments: Row[], taxRate: number, quantity: number) => {
    let adjustmentsSubtotal = 0
    let adjustmentsTaxTotal = 0
    let adjustmentsTotal = 0
    for (const adj of adjustments) {
      if (adj.amount === undefined || adj.amount === null) continue
      const amount = Number(adj.amount)
      if (!Number.isFinite(amount)) continue
      const adjSub = adj.is_tax_inclusive === true ? amount / (1 + taxRate) : amount
      const adjTax = adjSub * taxRate
      adjustmentsSubtotal += adjSub
      adjustmentsTaxTotal += adjTax
      adjustmentsTotal += adjSub + adjTax
    }
    const adjustmentSubtotalPerItem = quantity !== 0 ? adjustmentsSubtotal / quantity : 0
    return { adjustmentsSubtotal, adjustmentsTaxTotal, adjustmentsTotal, adjustmentSubtotalPerItem }
  }
  const calcTax = (taxLines: Row[], taxableAmount: number) => {
    let sum = 0
    for (const tl of taxLines) {
      const rate = Number(tl.rate ?? 0)
      if (Number.isFinite(rate)) sum += taxableAmount * (rate / 100)
    }
    return sum
  }

  const items = itemsRes.rows.map(r => {
    const oi = r.oi_raw ?? {}
    const li = r.li_raw ?? {}
    const itemId = String(r.item_id ?? li.id)
    const unitPrice = Number(oi.unit_price ?? li.unit_price ?? 0)
    const quantity = Number(r.quantity ?? oi.quantity ?? 1)
    const returnedQty = Number(oi.return_received_quantity ?? 0) + Number(oi.return_dismissed_quantity ?? 0)
    const currentQuantity = quantity - returnedQty
    const taxLines = taxLinesByItem.get(itemId) ?? []
    const adjustments = adjustmentsByItem.get(itemId) ?? []
    const sumTaxRate = taxLines.reduce((s, t) => s + Number(t.rate ?? 0), 0) / 100
    const isTaxInclusive = li.is_tax_inclusive === true
    const { adjustmentSubtotalPerItem } = calcAdjustments(adjustments, sumTaxRate, quantity)
    const currentTotalItemPrice = unitPrice * currentQuantity
    const currentSubtotal = isTaxInclusive ? currentTotalItemPrice / (1 + sumTaxRate) : currentTotalItemPrice
    const currentDiscountsSubtotal = adjustmentSubtotalPerItem * currentQuantity
    const taxTotal = calcTax(taxLines, currentSubtotal - currentDiscountsSubtotal)
    const originalTaxTotal = calcTax(taxLines, currentSubtotal)
    const discountTaxTotal = originalTaxTotal - taxTotal
    const discountTotal = currentDiscountsSubtotal + discountTaxTotal
    const lineTotal = currentSubtotal - currentDiscountsSubtotal + taxTotal
    return {
      id: r.item_id ?? li.id,
      title: li.title ?? '',
      product_title: li.product_title ?? null,
      product_id: li.product_id ?? null,
      variant_id: li.variant_id ?? null,
      variant_sku: li.variant_sku ?? null,
      is_tax_inclusive: isTaxInclusive,
      quantity,
      unit_price: unitPrice,
      subtotal: cleanNum(currentSubtotal),
      total: cleanNum(lineTotal),
      tax_total: cleanNum(taxTotal),
      discount_subtotal: cleanNum(currentDiscountsSubtotal),
      discount_tax_total: cleanNum(discountTaxTotal),
      discount_total: cleanNum(discountTotal),
      detail: oi,
      ...(li.thumbnail ? { thumbnail: li.thumbnail } : {}),
      metadata: li.metadata ?? {},
      tax_lines: taxLines,
      adjustments,
    }
  })

  const shippingMethods = smRes.rows.map(r => {
    const sm = r.raw
    const smId = String(sm.id ?? '')
    const taxLines = taxLinesBySm.get(smId) ?? []
    const adjustments = adjustmentsBySm.get(smId) ?? []
    const amount = Number(sm.amount ?? 0)
    const sumTaxRate = taxLines.reduce((s, t) => s + Number(t.rate ?? 0), 0) / 100
    const isTaxInclusive = sm.is_tax_inclusive === true
    const subtotal = isTaxInclusive ? amount / (1 + sumTaxRate) : amount
    const {
      adjustmentsSubtotal: discountsSubtotal,
      adjustmentsTaxTotal: discountsTaxTotal,
      adjustmentsTotal: discountsTotal,
    } = calcAdjustments(adjustments, sumTaxRate, 1)
    const taxTotal = calcTax(taxLines, subtotal - discountsSubtotal)
    const smTotal = subtotal - discountsSubtotal + taxTotal
    return {
      ...sm,
      amount,
      subtotal: cleanNum(subtotal),
      total: cleanNum(smTotal),
      tax_total: cleanNum(taxTotal),
      discount_subtotal: cleanNum(discountsSubtotal),
      discount_tax_total: cleanNum(discountsTaxTotal),
      discount_total: cleanNum(discountsTotal),
      tax_lines: taxLines,
      adjustments,
    }
  })

  const creditLines = clRes.rows.map(r => r.raw)
  const creditLinesTotal = creditLines.reduce((s, cl) => s + Number(cl.amount ?? 0), 0)
  const computedShippingTotal = cleanNum(shippingMethods.reduce((s, sm) => s + Number(sm.total ?? 0), 0))
  const computedTaxTotal = cleanNum(
    items.reduce((s, it) => s + Number(it.tax_total ?? 0), 0) +
    shippingMethods.reduce((s, sm) => s + Number(sm.tax_total ?? 0), 0),
  )
  const computedDiscountSubtotal = cleanNum(
    items.reduce((s, it) => s + Number(it.discount_subtotal ?? 0), 0) +
    shippingMethods.reduce((s, sm) => s + Number(sm.discount_subtotal ?? 0), 0),
  )
  const computedDiscountTotal = cleanNum(
    items.reduce((s, it) => s + Number(it.discount_total ?? 0), 0) +
    shippingMethods.reduce((s, sm) => s + Number(sm.discount_total ?? 0), 0),
  )
  const computedSubtotal = cleanNum(
    items.reduce((s, it) => s + Number(it.subtotal ?? 0), 0) +
    shippingMethods.reduce((s, sm) => s + Number(sm.subtotal ?? 0), 0),
  )
  const computedOrderTotal = cleanNum(computedSubtotal + computedTaxTotal - computedDiscountSubtotal - creditLinesTotal)
  const total = summaryTotal !== undefined && summaryTotal !== null
    ? Number(summaryTotal)
    : fallbackPcTotal > 0
      ? fallbackPcTotal
      : computedOrderTotal
  const numOrFallback = (val: unknown, fallback: number) =>
    val !== undefined && val !== null && Number.isFinite(Number(val)) ? Number(val) : fallback

  return {
    id: raw.id,
    display_id: raw.display_id != null ? Number(raw.display_id) : raw.display_id,
    status: raw.status,
    created_at: raw.created_at,
    updated_at: raw.updated_at,
    customer_id: raw.customer_id ?? null,
    email: raw.email ?? null,
    currency_code: raw.currency_code ?? 'usd',
    total,
    subtotal: computedSubtotal,
    tax_total: numOrFallback(summary?.totals?.tax_total, computedTaxTotal),
    discount_subtotal: computedDiscountSubtotal,
    discount_total: numOrFallback(summary?.totals?.discount_total, computedDiscountTotal),
    shipping_total: numOrFallback(summary?.totals?.shipping_total, computedShippingTotal),
    metadata: raw.metadata ?? {},
    items,
    shipping_methods: shippingMethods,
    credit_lines: creditLines,
    transactions: txRes.rows.map(r => r.raw),
    summary,
    shipping_address: raw.shipping_address_id ? (addrById.get(String(raw.shipping_address_id)) ?? null) : null,
    billing_address: raw.billing_address_id ? (addrById.get(String(raw.billing_address_id)) ?? null) : null,
    payment_collections: paymentCollections,
  }
}

export interface LegacyDirectSettledIntent {
  id: string
  intent_no: string
  provider_id: string
  channel: D4uInvoicePaidChannel
  provider_payment_id: string
  provider_session_id: string | null
  gateway_order_no: string | null
  amount_cents: number
  currency_code: string
  paid_at: string
  held_at: string | null
  time_basis: 'receipt_received_at' | 'payment_captured_at'
  payment_version: number
  collection_id: string | null
  gateway_family: 'paypal' | 'ocean'
}

/**
 * Locate a verified direct-settled unified payment intent (`status = 'settled'` AND
 * `posting_session_id IS NULL`) for a historical Medusa `"order"` invoice.
 * Requires matching allocated gateway evidence and frozen payment contact.
 */
export async function findLegacyDirectSettledIntent(
  db: Connection,
  orderId: string,
): Promise<LegacyDirectSettledIntent | null> {
  if (!orderId || isD4uInvoiceId(orderId)) return null
  if (!await hasUnifiedPayments(db)) return null
  let rows: Row[]
  try {
    const res = await db.query(
      `SELECT u.id, u.intent_no, u.provider_id, u.channel, u.provider_payment_id,
              u.provider_session_id, u.gateway_order_no, u.amount_cents::text,
              u.currency_code, coalesce(u.captured_at, u.settled_at) AS paid_at,
              u.authorized_at AS held_at, u.plan_json,
              e.gateway_family, f.collection_id, f.payment_version
         FROM d4u_payment_intent u
         JOIN d4u_payment_gateway_evidence e
           ON e.business_env = u.business_env
          AND e.session_id = u.intent_no
          AND e.psp_transaction_id = u.provider_payment_id
          AND e.target_type = 'invoice'
          AND e.target_ref = u.target_id
          AND e.allocation_status = 'allocated'
          AND e.amount_minor = u.amount_cents
          AND lower(e.currency_code) = lower(u.currency_code)
          AND e.gateway_family = CASE WHEN u.channel = 'paypal' THEN 'paypal' ELSE 'ocean' END
         JOIN d4u_payment_contact f
           ON f.business_env = u.business_env
          AND f.session_id = u.intent_no
          AND f.target_type = 'invoice'
          AND f.target_id = u.target_id
          AND f.provider_id = u.provider_id
        WHERE u.business_env = $1
          AND u.target_type = 'invoice'
          AND u.target_id = $2
          AND u.status = 'settled'
          AND u.posting_session_id IS NULL
          AND u.provider_payment_id IS NOT NULL
          AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id = $2)
        ORDER BY u.settled_at DESC NULLS LAST, u.created_at DESC, u.id DESC
        LIMIT 1`,
      [businessEnvironment(), orderId],
    )
    rows = res.rows
  } catch (error) {
    const code = (error as { code?: string })?.code
    if (code === '42P01' || code === '42703') return null
    throw error
  }
  const row = rows[0]
  if (!row) return null
  const paidAtIso = toIso(row.paid_at)
  if (!paidAtIso) return null
  const channel = String(row.channel) as D4uInvoicePaidChannel
  const planVersion = row.plan_json && typeof row.plan_json === 'object'
    ? Number((row.plan_json as Record<string, unknown>).paymentVersion ?? row.payment_version ?? 0)
    : Number(row.payment_version ?? 0)
  return {
    id: String(row.id),
    intent_no: String(row.intent_no),
    provider_id: String(row.provider_id),
    channel,
    provider_payment_id: String(row.provider_payment_id),
    provider_session_id: row.provider_session_id ? String(row.provider_session_id) : null,
    gateway_order_no: row.gateway_order_no ? String(row.gateway_order_no) : null,
    amount_cents: Number(row.amount_cents),
    currency_code: String(row.currency_code).toLowerCase(),
    paid_at: paidAtIso,
    held_at: toIso(row.held_at),
    time_basis: channel === 'paypal' ? 'payment_captured_at' : 'receipt_received_at',
    payment_version: Number.isFinite(planVersion) ? planVersion : 0,
    collection_id: row.collection_id ? String(row.collection_id) : null,
    gateway_family: row.gateway_family === 'paypal' ? 'paypal' : 'ocean',
  }
}

export function legacyDirectSettledReceiptPayment(intent: LegacyDirectSettledIntent) {
  return {
    paid_at: intent.paid_at,
    provider_id: intent.provider_id,
    ...(intent.time_basis === 'receipt_received_at' && { time_basis: 'receipt_received_at' as const }),
    ...(intent.held_at && { held_at: intent.held_at }),
  }
}

/**
 * Enrich a historical Medusa `"order"` invoice snapshot with its verified direct-settled
 * `d4u_payment_intent` (when no native `payment`/`capture` rows exist), enabling every
 * downstream read/receipt/notification/tracking consumer to treat it identically to a
 * posted invoice without touching Medusa payment tables.
 */
export async function attachLegacyDirectSettlement(
  db: Connection,
  order: Row,
  record?: Row | null,
): Promise<Row> {
  if (!order || order.storage_backend === 'd4u_invoice' || isD4uInvoiceId(order.id)) return order
  if (order.metadata?.is_invoice !== true) return order
  const collections: Row[] = Array.isArray(order.payment_collections) ? order.payment_collections : []
  const hasNativeCapture = collections.some(
    c => Number(c.captured_amount ?? 0) > 0 ||
      (Array.isArray(c.payments) && c.payments.some((p: Row) => p.captured_at || (p.captures?.length ?? 0) > 0)),
  )
  if (hasNativeCapture) return order
  const direct = await findLegacyDirectSettledIntent(db, String(order.id))
  if (!direct) return order
  if (direct.currency_code !== String(order.currency_code ?? '').toLowerCase()) return order
  const expectedAmount = record?.amount ?? order.total
  if (expectedAmount !== undefined && expectedAmount !== null) {
    try {
      const expectedCents = parseMajorToCents(expectedAmount)
      if (direct.amount_cents < expectedCents) return order
    } catch {
      return order
    }
  }
  const targetCollectionId = record?.payment_collection_id ?? direct.collection_id ?? collections[0]?.id ?? null
  const targetCollection = targetCollectionId
    ? collections.find(c => c.id === targetCollectionId)
    : collections[0]
  if (!targetCollection) return order
  const major = centsToMajorNumber(direct.amount_cents)
  const paymentData: Record<string, unknown> = {
    invoice_payment_version: String(direct.payment_version),
    unified_posting: direct.id,
    ...(direct.channel === 'paypal'
      ? { capture_id: direct.provider_payment_id }
      : { ocean_payment_id: direct.provider_payment_id }),
    ...(direct.channel === 'paypal' && direct.provider_session_id
      ? { binding: { order_id: direct.provider_session_id } }
      : {}),
  }
  const syntheticPayment = {
    id: direct.id,
    provider_id: direct.provider_id,
    amount: major,
    currency_code: direct.currency_code,
    captured_at: direct.paid_at,
    payment_session_id: direct.intent_no,
    payment_collection_id: targetCollection.id,
    data: paymentData,
    captures: [{
      id: direct.provider_payment_id,
      amount: major,
      created_at: direct.paid_at,
    }],
    refunds: [],
  }
  targetCollection.captured_amount = major
  targetCollection.authorized_amount = major
  targetCollection.payments = [...(Array.isArray(targetCollection.payments) ? targetCollection.payments : []), syntheticPayment]
  order.direct_settled_intent = direct
  return order
}
