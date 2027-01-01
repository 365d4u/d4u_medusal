import { randomBytes } from 'node:crypto'
import type { Connection, Row } from '../modules/customization/store'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { invoiceKey, lockTarget, hasUnifiedPayments } from '../modules/payment-shared/target'
import { invoiceProtection } from './invoice-payment-protection'

export type D4uInvoiceStatus = 'unpaid' | 'paid' | 'canceled' | 'refunded'
export type D4uInvoiceOrigin = 'manual' | 'crm' | 'woo_mobile' | 'woo_migrated'
export type D4uInvoiceWriteMode = 'off' | 'channels' | 'all'
export type D4uInvoicePaidChannel = 'paypal' | 'ocean_card' | 'applepay_hosted' | 'klarna' | 'afterpay'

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
 * Fixed-point decimal parser converting major-unit USD strings/numbers into integer cents.
 * Strictly avoids floating-point multiplication (e.g. `parseFloat("19.99") * 100`).
 */
export function parseMajorToCentsBigInt(
  input: string | number,
  options: { allowZero?: boolean; maxCents?: bigint } = {},
): bigint {
  const maxCents = options.maxCents ?? 100_000_000n
  let raw: string
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input < 0) throw new Error('Invalid payment amount')
    raw = input.toFixed(10).replace(/(?:\.0+|(\.\d*?[1-9])0+)$/, '$1')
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
 * Step 3A write-mode reader. Defaults strictly to 'off'.
 * Step 3A keeps all creation routes on legacy write; Step 3B enables phased cutover.
 */
export function invoiceWriteMode(env: NodeJS.ProcessEnv = process.env): D4uInvoiceWriteMode {
  const raw = (env.D4U_INVOICE_WRITE_MODE ?? '').trim().toLowerCase()
  if (raw === 'all') return 'all'
  if (raw === 'channels') return 'channels'
  return 'off'
}

export function invoiceWriteChannels(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env.D4U_INVOICE_WRITE_CHANNELS ?? '')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean),
  )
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
const AUDIT_ALLOWLIST = new Set([
  'id', 'invoice_id', 'order_id', 'display_id', 'status', 'amount', 'amount_cents',
  'captured_cents', 'refunded_cents', 'currency_code', 'origin', 'created_by',
  'target_order_id', 'owner_customer_id', 'email', 'recipient_email', 'note',
  'customer_note', 'invoice_email_enabled', 'contact_version', 'payment_provider',
  'payment_version', 'no_ocean_limit', 'paid_intent_id', 'paid_at', 'paid_time_basis',
  'held_at', 'completed_at', 'paid_provider_id', 'paid_channel', 'paid_transaction_id',
  'paid_paypal_order_id', 'paid_gateway_order_no', 'payer_email', 'canceled_at',
  'canceled_by', 'refund_id', 'refund_channel', 'reason', 'external_refund_ref',
  'recorded_by', 'refunded_at', 'items', 'shipping_address', 'billing_address',
])

const REDACT_PAN_RE = /(?:\d[ -]?){13,19}/g

function sanitizeAuditValue(value: Record<string, unknown> | null | undefined): Record<string, unknown> | null {
  if (!value || typeof value !== 'object') return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(value)) {
    if (!AUDIT_ALLOWLIST.has(k)) continue
    if (v === null || typeof v === 'boolean' || typeof v === 'number') {
      out[k] = v
    } else if (typeof v === 'string') {
      out[k] = v.slice(0, 500).replace(REDACT_PAN_RE, '[redacted]')
    } else if (k === 'items' && Array.isArray(v)) {
      out.items = v.map(item => ({
        title: typeof item?.title === 'string' ? item.title.slice(0, 200) : '',
        quantity: Number(item?.quantity ?? 0),
        unit_price: Number(item?.unit_price ?? (item?.unit_price_cents != null ? Number(item.unit_price_cents) / 100 : 0)),
      }))
    } else if ((k === 'shipping_address' || k === 'billing_address') && v && typeof v === 'object') {
      const addr = v as Record<string, unknown>
      const safe: Record<string, string> = {}
      for (const f of ['first_name', 'last_name', 'company', 'address_1', 'address_2', 'city', 'province', 'postal_code', 'country_code', 'phone']) {
        if (typeof addr[f] === 'string' && addr[f]) {
          safe[f] = (addr[f] as string).slice(0, 200)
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
    has_invoice_id: boolean
    has_event_key: boolean
    has_provenance: boolean
  }>(`SELECT to_regclass('public.d4u_invoice_audit') IS NOT NULL AS ready,
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.d4u_invoice_audit')
        AND attname = 'invoice_id' AND attnum > 0 AND NOT attisdropped) AS has_invoice_id,
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.d4u_invoice_audit')
        AND attname = 'event_key' AND attnum > 0 AND NOT attisdropped) AS has_event_key,
      EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('public.d4u_invoice_audit')
        AND attname = 'provenance' AND attnum > 0 AND NOT attisdropped) AS has_provenance`)
  if (!meta?.ready) return false

  const before = sanitizeAuditValue(input.beforeValue)
  const after = sanitizeAuditValue(input.afterValue)
  const cols = ['invoice_number', 'source', 'operation', 'actor', 'before_value', 'after_value']
  const vals: unknown[] = [
    String(input.invoiceNumber),
    input.source ?? 'd4u_invoice',
    input.operation,
    input.actor ?? null,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
  ]
  if (meta.has_invoice_id) {
    cols.push('invoice_id')
    vals.push(input.invoiceId)
  }
  if (meta.has_provenance) {
    cols.push('provenance')
    vals.push(input.provenance ?? 'recorded')
  }
  if (meta.has_event_key && input.eventKey) {
    cols.push('event_key')
    vals.push(input.eventKey)
  }
  const placeholders = vals.map((_, idx) => `$${idx + 1}`).join(', ')
  const conflict = meta.has_event_key && input.eventKey
    ? ' ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING'
    : ''
  const res = await db.query(
    `INSERT INTO public.d4u_invoice_audit (${cols.join(', ')}) VALUES (${placeholders})${conflict} RETURNING id`,
    vals,
  )
  return res.rows.length > 0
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
  const protection = options.includeProtection
    ? await invoiceProtection(db, record.payment_target_id)
    : undefined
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
    beforeValue: { id: live.id, display_id: Number(live.display_id), no_ocean_limit: live.no_ocean_limit },
    afterValue: { id: updated.id, display_id: Number(updated.display_id), no_ocean_limit: updated.no_ocean_limit },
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
