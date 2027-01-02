import type { Pool } from 'pg'
import { receiptContact } from '../modules/payment-shared/payment-contact'
import type { Row } from '../modules/customization/store'
import { invoiceSharePath } from './invoice-links'
import {
  attachLegacyDirectSettlement,
  buildD4uInvoiceOrderSnapshot,
  findD4uInvoiceById,
  isD4uInvoiceId,
  isD4uInvoiceRecord,
} from './invoice-pg'

const addressJson = (alias: string) => `CASE WHEN ${alias}.id IS NOT NULL THEN json_build_object(
  'first_name',${alias}.first_name,'last_name',${alias}.last_name,'company',${alias}.company,
  'address_1',${alias}.address_1,'address_2',${alias}.address_2,'city',${alias}.city,
  'province',${alias}.province,'postal_code',${alias}.postal_code,'country_code',${alias}.country_code,
  'phone',${alias}.phone) END`

// Pure-PG read-only snapshot used by worker 69 reconciliation crons (no Medusa container).
export async function loadPaidOrder(db: Pool, orderId: string): Promise<Row> {
  if (isD4uInvoiceId(orderId)) {
    const inv = await findD4uInvoiceById(db, orderId)
    if (!inv) throw new Error('Paid notification order unavailable')
    const snapshot = await buildD4uInvoiceOrderSnapshot(db, inv, { includeProtection: false })
    try {
      const frozen = await receiptContact(db, snapshot)
      return frozen.order
    } catch {
      return snapshot
    }
  }
  const {
    rows: [order],
  } = await db.query(
    `SELECT o.id, o.display_id, o.status, o.created_at, o.customer_id, o.email, o.currency_code, o.metadata,
      coalesce(s.totals->>'current_order_total', s.totals->>'original_order_total', '0') AS total,
      ${addressJson('sa')} AS shipping_address,
      ${addressJson('ba')} AS billing_address,
      coalesce((
        SELECT json_agg(json_build_object(
          'id', i.item_id,
          'title', to_jsonb(l)->>'title',
          'product_title', to_jsonb(l)->>'product_title',
          'product_id', to_jsonb(l)->>'product_id',
          'variant_id', l.variant_id,
          'quantity', i.quantity,
          'unit_price', coalesce((to_jsonb(l)->>'unit_price')::numeric, 0),
          'thumbnail', to_jsonb(l)->>'thumbnail',
          'metadata', coalesce(to_jsonb(l)->'metadata', '{}'::jsonb)
        ) ORDER BY i.item_id)
        FROM order_item i
        JOIN order_line_item l ON l.id = i.item_id AND (to_jsonb(l)->>'deleted_at') IS NULL
        WHERE i.order_id = o.id AND i.version = o.version AND i.deleted_at IS NULL
      ), '[]'::json) AS items,
      coalesce((
        SELECT json_agg(json_build_object(
          'id', c.id,
          'amount', c.amount,
          'captured_amount', coalesce(c.captured_amount, 0),
          'refunded_amount', coalesce(c.refunded_amount, 0),
          'payments', coalesce((
            SELECT json_agg(json_build_object(
              'id', p.id,
              'amount', p.amount,
              'captured_at', p.captured_at,
              'payment_session_id', p.payment_session_id,
              'provider_id', p.provider_id,
              'data', p.data,
              'captures', coalesce((
                SELECT json_agg(json_build_object('id', cap.id, 'amount', cap.amount))
                FROM capture cap WHERE cap.payment_id = p.id AND cap.deleted_at IS NULL
              ), '[]'::json)
            ))
            FROM payment p WHERE p.payment_collection_id = c.id AND p.deleted_at IS NULL
          ), '[]'::json)
        ))
        FROM order_payment_collection opc
        JOIN payment_collection c ON c.id = opc.payment_collection_id AND c.deleted_at IS NULL
        WHERE opc.order_id = o.id AND opc.deleted_at IS NULL
      ), '[]'::json) AS payment_collections
    FROM "order" o
    JOIN order_summary s ON s.order_id = o.id AND s.version = o.version AND s.deleted_at IS NULL
    LEFT JOIN order_address sa ON sa.id = (to_jsonb(o)->>'shipping_address_id') AND sa.deleted_at IS NULL
    LEFT JOIN order_address ba ON ba.id = (to_jsonb(o)->>'billing_address_id') AND ba.deleted_at IS NULL
    WHERE o.id = $1 AND o.deleted_at IS NULL`,
    [orderId],
  )
  if (!order) throw new Error('Paid notification order unavailable')
  // Preserve direct-settled legacy invoice snapshot and invoiceReceiptView behavior.
  if (order.metadata?.is_invoice === true) {
    const ownerEmail = order.email ?? ''
    await attachLegacyDirectSettlement(db, order)
    try {
      const frozen = await receiptContact(db, order)
      return { ...frozen.order, owner_email: ownerEmail }
    } catch {
      return order
    }
  }
  return order
}

// Pure-PG invoice email snapshot used by worker 69 invoice reconciliation cron.
export async function loadInvoiceEmailView(db: Pool, record: Row): Promise<Row> {
  if (isD4uInvoiceRecord(record) || isD4uInvoiceId(record.order_id)) {
    const inv = await findD4uInvoiceById(db, record.order_id ?? record.id)
    if (!inv) throw new Error('Invoice order not found')
    const origin = (process.env.STOREFRONT_URL || '').replace(/\/+$/, '')
    return {
      id: inv.id,
      display_id: inv.display_id,
      amount: inv.amount,
      currency_code: inv.currency_code,
      email: inv.email || '',
      items: inv.items,
      customer_note: inv.customer_note || '',
      payment_url: origin + invoiceSharePath({ display_id: inv.display_id, token: inv.token }),
    }
  }
  const {
    rows: [order],
  } = await db.query(
    `SELECT o.id, o.email, to_jsonb(o)->>'version' AS version FROM "order" o
    WHERE o.id = $1 AND o.deleted_at IS NULL`,
    [record.order_id],
  )
  if (!order) throw new Error('Invoice order not found')
  let items: Row[] = []
  if (order.version != null) {
    const {
      rows: [tables],
    } = await db.query<{ ready: boolean }>(
      `SELECT to_regclass('public.order_item') IS NOT NULL AND to_regclass('public.order_line_item') IS NOT NULL AS ready`,
    )
    if (tables?.ready) {
      const { rows } = await db.query(
        `SELECT to_jsonb(l)->>'title' AS title, i.quantity,
          coalesce((to_jsonb(l)->>'unit_price')::numeric, 0) AS unit_price,
          to_jsonb(l)->>'thumbnail' AS thumbnail
        FROM order_item i
        JOIN order_line_item l ON l.id = i.item_id AND (to_jsonb(l)->>'deleted_at') IS NULL
        WHERE i.order_id = $1 AND i.version = $2::int AND i.deleted_at IS NULL
        ORDER BY i.item_id`,
        [record.order_id, order.version],
      )
      items = rows
    }
  }
  if (!items.length && Array.isArray(record.items)) items = record.items
  const origin = (process.env.STOREFRONT_URL || '').replace(/\/+$/, '')
  return {
    id: record.order_id,
    display_id: record.display_id,
    amount: record.amount,
    currency_code: record.currency_code,
    email: order.email || '',
    items,
    customer_note: record.customer_note || '',
    payment_url: origin + invoiceSharePath(record as { display_id: number | string; token: string }),
  }
}
