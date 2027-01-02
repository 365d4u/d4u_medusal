import type { Pool } from 'pg'
import type { Row } from '../../modules/customization/store'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { database } from '../../modules/payment-shared/security'
import { hasUnifiedPayments, unifiedPaymentSchema } from '../../modules/payment-shared/target'
import {
  formatPayCliUsdFromCents,
  maskPayCliEmail,
  maskPayCliTransactionId,
  PAY_CLI_STATUS_FILTER_MAP,
  type PayCliDetailData,
  type PayCliListData,
  type PayCliListItem,
  type PayCliListQuery,
} from '../../shared/contracts'
import { validInvoiceEmail } from '../invoice-note'
import { hasD4uInvoiceTable } from '../invoice-pg'
import { billProjection } from '../payment-bills-sql'
import { billSnapshot, cents, iso, paymentUrl, text } from '../payment-bills-view'

export interface PayQueryClient {
  query(sql: string, params?: any[]): Promise<{ rows: Row[] }>
}

const db = (): Pool => database(process.env.DATABASE_URL!)

function lineItemsHydrateSql(hasD4uInvoice: boolean) {
  if (!hasD4uInvoice) {
    return `LEFT JOIN LATERAL (
      SELECT jsonb_agg(
        jsonb_build_object('title', l.title, 'quantity', oi.quantity, 'unit_price', coalesce(oi.unit_price, l.unit_price))
        ORDER BY oi.created_at, oi.id
      ) AS items
      FROM "order" o
      JOIN order_item oi ON oi.order_id = o.id AND oi.version = o.version AND oi.deleted_at IS NULL
      JOIN order_line_item l ON l.id = oi.item_id AND l.deleted_at IS NULL
      WHERE o.id = p.medusa_id
    ) lines ON true`
  }
  return `LEFT JOIN LATERAL (
    SELECT CASE WHEN starts_with(p.medusa_id, 'inv_') THEN (
      SELECT jsonb_agg(
        jsonb_build_object('title', it.title, 'quantity', it.quantity, 'unit_price', it.unit_price_cents / 100.0)
        ORDER BY it.sort_order, it.id
      )
      FROM public.d4u_invoice_item it
      WHERE it.invoice_id = p.medusa_id
    ) ELSE (
      SELECT jsonb_agg(
        jsonb_build_object('title', l.title, 'quantity', oi.quantity, 'unit_price', coalesce(oi.unit_price, l.unit_price))
        ORDER BY oi.created_at, oi.id
      )
      FROM "order" o
      JOIN order_item oi ON oi.order_id = o.id AND oi.version = o.version AND oi.deleted_at IS NULL
      JOIN order_line_item l ON l.id = oi.item_id AND l.deleted_at IS NULL
      WHERE o.id = p.medusa_id
    ) END AS items
  ) lines ON true`
}

function ownedManualInvoiceCte(hasD4uInvoice: boolean) {
  const d4uBranch = hasD4uInvoice ? `
  UNION ALL
  SELECT b.*,
    jsonb_build_object(
      'storage_backend', 'd4u_invoice',
      'order_id', di.id,
      'display_id', di.display_id,
      'token', di.access_token,
      'amount', di.amount_cents / 100.0,
      'currency_code', di.currency_code,
      'created_by', di.created_by,
      'note', di.note,
      'customer_note', di.customer_note,
      'email', di.recipient_email,
      'invoice_email_recipient', di.recipient_email,
      'invoice_email_enabled', di.invoice_email_enabled,
      'contact_version', di.contact_version,
      'target_order_id', di.target_order_id
    ) AS payload
  FROM bills b
  JOIN public.d4u_invoice di
    ON di.deleted_at IS NULL
    AND di.id = b.medusa_id
    AND di.business_env = $1
  WHERE b.source = 'medusa_invoice'
    AND b.origin = 'manual'
    AND di.origin = 'manual'
    AND di.created_by = $4
    AND di.target_order_id IS NULL` : ''
  return `owned AS MATERIALIZED (
  SELECT b.*, doc.payload
  FROM bills b
  JOIN d4u_content_record doc
    ON doc.deleted_at IS NULL
    AND doc.key = 'invoice:' || b.number
    AND doc.payload->>'order_id' = b.medusa_id
  WHERE b.source = 'medusa_invoice'
    AND b.origin = 'manual'
    AND doc.payload->>'created_by' = $4
    AND coalesce(trim(doc.payload->>'target_order_id'), '') = ''${d4uBranch}
)`
}

export function isOwnedManualUnallocatedRecord(record: Row | null | undefined, actorUserId: string): boolean {
  if (!record || typeof record !== 'object') return false
  if (String(record.created_by ?? '') !== actorUserId) return false
  if (['api:woo-bill', 'api:woocommerce-compat', 'api:crm'].includes(String(record.created_by ?? ''))) return false
  if (typeof record.target_order_id === 'string' && record.target_order_id.trim() !== '') return false
  return true
}

export function shareableCliPaymentUrl(row: Row): string | null {
  if (row.info?.unified_active === true) return null
  return paymentUrl(row)
}

export function isCliMutableRow(row: Row): boolean {
  return (
    row.source === 'medusa_invoice' &&
    row.origin === 'manual' &&
    row.risk === 'clear' &&
    ['unpaid', 'failed'].includes(row.status) &&
    !row.info?.authorized &&
    row.info?.unified_active !== true
  )
}

function recipientEmailFromRow(row: Row): string | null {
  const doc = row.payload ?? {}
  const raw = text(doc.email) ?? text(doc.invoice_email_recipient)
  return raw ? raw.toLowerCase() : null
}

function titleFromRow(row: Row, items: ReturnType<typeof billSnapshot>['items']): string {
  const doc = row.payload ?? {}
  return items.map(i => i.title).filter(Boolean).join(' + ').slice(0, 250) || text(doc.title) || 'INV-' + row.number
}

export function toPayCliListItem(row: Row): PayCliListItem {
  const { items } = billSnapshot(row)
  const gross = cents(row.gross)
  const captured = cents(row.captured)
  const refunded = cents(row.refunded)
  const recipient = recipientEmailFromRow(row)
  return {
    bill_no: 'INV-' + row.number,
    invoice_number: String(row.number),
    title: titleFromRow(row, items),
    currency_code: (text(row.payload?.currency_code) ?? 'usd').toLowerCase(),
    amount: formatPayCliUsdFromCents(gross),
    gross_cents: gross,
    captured_cents: captured,
    refunded_cents: refunded,
    net_cents: captured - refunded,
    payment_status: row.status,
    risk_status: row.risk,
    gateway: text(row.gateway),
    recipient_email_masked: maskPayCliEmail(recipient),
    created_at: iso(row.created_at),
    paid_at: iso(row.paid_at),
  }
}

export function toPayCliDetail(row: Row): PayCliDetailData {
  const snap = billSnapshot(row)
  const gross = cents(row.gross)
  const captured = cents(row.captured)
  const refunded = cents(row.refunded)
  const recipient = recipientEmailFromRow(row)
  const url = shareableCliPaymentUrl(row)
  const mutable = isCliMutableRow(row)
  const doc = row.payload ?? {}
  return {
    bill_no: 'INV-' + row.number,
    invoice_number: String(row.number),
    title: titleFromRow(row, snap.items),
    items: snap.items.map(i => ({
      title: i.title,
      quantity: i.quantity,
      unit_price: i.unit_price_cents === null ? null : formatPayCliUsdFromCents(i.unit_price_cents),
      unit_price_cents: i.unit_price_cents,
      total_cents: i.total_cents,
    })),
    note: snap.note,
    recipient_email: recipient,
    contact_version: Number(doc.contact_version ?? 0),
    currency_code: (text(doc.currency_code) ?? 'usd').toLowerCase(),
    amount: formatPayCliUsdFromCents(gross),
    gross_cents: gross,
    captured_cents: captured,
    refunded_cents: refunded,
    net_cents: captured - refunded,
    payment_status: row.status,
    risk_status: row.risk,
    risk_reasons: [...new Set<string>(Array.isArray(row.issues) ? row.issues : [])],
    order_status: snap.order_status,
    gateway: text(row.gateway),
    transaction_summary: maskPayCliTransactionId(text(row.tx) ?? text(row.paypal)),
    created_at: iso(row.created_at),
    paid_at: iso(row.paid_at),
    payment_url: url,
    can_share_link: url !== null,
    can_resend: mutable && process.env.INVOICE_EMAIL_ENABLED === 'true' && validInvoiceEmail(recipient ?? ''),
    can_void: mutable && !row.info?.active,
    unified_active: row.info?.unified_active === true,
  }
}

export async function listCliPayInvoices(
  actorUserId: string,
  query: PayCliListQuery,
  client?: PayQueryClient,
  unifiedOverride?: boolean,
): Promise<PayCliListData> {
  const conn = client ?? db()
  const [unified, hasD4u] = await Promise.all([
    unifiedOverride !== undefined
      ? Promise.resolve(unifiedOverride)
      : unifiedPaymentSchema(conn as any),
    hasD4uInvoiceTable(conn as any),
  ])
  const search = Boolean(query.q)
  const normalizedQ = (query.q ?? '').replace(/^(?:#|INV-)(?=\d+$)/i, '')
  const mappedStatus = query.status ? PAY_CLI_STATUS_FILTER_MAP[query.status] : ''
  const emailFilter = query.email ? query.email.trim().toLowerCase() : ''

  // Hard filter to native manual invoices without target_order_id belonging to actorUserId BEFORE count & pagination.
  const baseSql = billProjection(true, false, search, false, false, false, false, false, unified, hasD4u)
  const order = 'paid_at DESC NULLS LAST, created_at DESC NULLS LAST, bill_key ASC'
  const sql = `${baseSql},
    ${ownedManualInvoiceCte(hasD4u)},
    filtered AS MATERIALIZED (
      SELECT *
      FROM owned
      WHERE matches
        AND ($5 = '' OR lower(trim(coalesce(nullif(trim(payload->>'email'), ''), payload->>'invoice_email_recipient', ''))) = $5)
        AND ($6 = '' OR status = $6)
    ),
    totals AS (
      SELECT count(*)::int AS total FROM filtered
    ),
    page AS (
      SELECT * FROM filtered ORDER BY ${order} LIMIT $7 OFFSET $8
    )
    SELECT t.total, p.*, lines.items AS native_items
    FROM totals t
    LEFT JOIN page p ON true
    ${lineItemsHydrateSql(hasD4u)}
    ORDER BY ${order}`

  const result = await conn.query(sql, [
    businessEnvironment(),
    normalizedQ,
    [],
    actorUserId,
    emailFilter,
    mappedStatus,
    query.limit,
    query.offset,
  ])
  const total = Number(result.rows[0]?.total ?? 0)
  const rows = result.rows.filter(r => r.bill_key).map(toPayCliListItem)
  return {
    rows,
    total,
    limit: query.limit,
    offset: query.offset,
  }
}

export async function getCliPayInvoiceRow(
  actorUserId: string,
  invoiceNumber: string,
  client?: PayQueryClient,
  unifiedOverride?: boolean,
): Promise<Row | null> {
  const conn = client ?? db()
  const [unified, hasD4u] = await Promise.all([
    unifiedOverride !== undefined
      ? Promise.resolve(unifiedOverride)
      : unifiedPaymentSchema(conn as any),
    hasD4uInvoiceTable(conn as any),
  ])
  const baseSql = billProjection(true, false, false, false, false, false, false, false, unified, hasD4u)
  const sql = `${baseSql},
    ${ownedManualInvoiceCte(hasD4u)}
    SELECT p.*, lines.items AS native_items
    FROM owned p
    ${lineItemsHydrateSql(hasD4u)}
    WHERE p.number = $5`
  const result = await conn.query(sql, [businessEnvironment(), '', [], actorUserId, invoiceNumber])
  if (result.rows.length !== 1) return null
  return result.rows[0] as Row
}
