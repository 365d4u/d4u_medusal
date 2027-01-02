import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { hasD4uInvoiceTable } from '../../lib/invoice-pg'
import { localDate, orderBase, positiveId, wooError, wpDate } from '../../lib/woocommerce-contract'
import { database } from '../../modules/payment-shared/security'
import { mobileOrderRepository } from './order-contact'
import type { MobileAmount } from './order-input'
import { readOrderNotes } from './order-notes'

// These client-visible draft identifiers fit a Swift Int64 and an exact JS integer,
// and do not consume or overlap Medusa's PostgreSQL serial order numbers.
export const MOBILE_DRAFT_BASE = 4_000_000_000_000_000
export const MOBILE_ORDER_PREFIX = 'woo-mobile-order:'

export type MobileOrderForm = {
  actor: string
  draftId: number
  requestId: string
  original: string
  status: string
  amount: MobileAmount
  phase: 'draft' | 'issuing' | 'issued'
  number?: number
  lastUpdate?: string
}

export type MobileOrderRow = {
  id: string
  payload: MobileOrderForm
  created_at: Date
  updated_at: Date
  deleted_at?: Date | null
}

const notFound = () => wooError('woocommerce_rest_shop_order_invalid_id', 'Invalid order ID.', 404)

export function formatMobileDraftOrder(row: MobileOrderRow) {
  const { draftId, amount, status } = row.payload
  const zone = process.env.WOO_COMPAT_TIMEZONE || 'UTC'
  const fees = amount.fees.map(fee => ({ ...fee, tax_class: '', total_tax: '0.00', taxes: [], meta_data: [] }))
  const order = orderBase(draftId)
  return {
    ...order,
    status,
    created_via: 'rest-api',
    currency_symbol: '$',
    is_editable: true,
    billing: { ...order.billing, email: amount.email },
    customer_note: amount.note,
    fee_lines: fees,
    total: (fees.reduce((sum, item) => sum + Math.round(Number(item.total) * 100), 0) / 100).toFixed(2),
    date_created: localDate(row.created_at, zone),
    date_created_gmt: wpDate(row.created_at),
    date_modified: localDate(row.updated_at, zone),
    date_modified_gmt: wpDate(row.updated_at),
    payment_url: null,
  }
}

export async function lookupMobileDraftRow(
  pool: any,
  actor: string,
  number: string,
): Promise<MobileOrderRow | undefined> {
  if (!positiveId(number)) return
  let key = MOBILE_ORDER_PREFIX + number
  if (Number(number) < MOBILE_DRAFT_BASE) {
    if (Number(number) > 2147483647) return
    let draftId: string | undefined
    if (await hasD4uInvoiceTable(pool)) {
      const pgRes = await pool.query(
        `SELECT woo_mobile_draft_id AS draft_id FROM public.d4u_invoice
          WHERE display_id=$1::bigint AND woo_mobile_staff_id=$2 AND deleted_at IS NULL`,
        [number, actor],
      )
      draftId = pgRes.rows[0]?.draft_id ?? undefined
    }
    if (!draftId) {
      const real = await pool.query(
        `SELECT metadata->>'woo_mobile_draft_id' AS draft_id FROM "order" o
          WHERE ${ordinaryOrderSql} AND o.display_id=$1 AND metadata->>'woo_mobile_staff_id'=$2 AND deleted_at IS NULL`,
        [number, actor],
      )
      draftId = real.rows[0]?.draft_id ?? undefined
    }
    if (!draftId) return
    key = MOBILE_ORDER_PREFIX + draftId
  }
  return (await pool.query(
    `SELECT id,payload,created_at,updated_at FROM d4u_content_record
      WHERE key=$1 AND payload->>'actor'=$2 AND deleted_at IS NULL`,
    [key, actor],
  )).rows[0]
}

export async function readMobileOrderDraft(
  actor: string,
  number: string,
  scope: any = null,
  pool: any = database(process.env.DATABASE_URL!),
) {
  if (!positiveId(number) || Number(number) < MOBILE_DRAFT_BASE) return null
  const row = await lookupMobileDraftRow(pool, actor, number)
  if (!row || row.payload.phase === 'issuing') return null
  if (row.payload.phase === 'draft') return formatMobileDraftOrder(row)
  return (await mobileOrderRepository(scope, pool).detail(String(row.payload.number), actor)).order
}

export async function readMobileOrderNotes(
  actor: string,
  number: string,
  owner: string | undefined,
  pool: any = database(process.env.DATABASE_URL!),
) {
  if (!positiveId(number)) throw notFound()
  if (Number(number) < MOBILE_DRAFT_BASE) return readOrderNotes(pool, number, owner)
  const row = await lookupMobileDraftRow(pool, actor, number)
  if (!row || row.payload.phase === 'issuing') throw notFound()
  if (row.payload.phase === 'draft') return []
  const issued = String(row.payload.number)
  if (!positiveId(issued) || Number(issued) >= MOBILE_DRAFT_BASE) throw notFound()
  // An alias remains private even for staff who can otherwise view the shop.
  return readOrderNotes(pool, issued, actor, number)
}
