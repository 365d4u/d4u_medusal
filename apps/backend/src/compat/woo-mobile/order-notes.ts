import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { centsToMajorNumber, findLegacyDirectSettledIntent, hasD4uInvoiceTable, isD4uInvoiceId } from '../../lib/invoice-pg'
import { localDate, wooError, wpDate } from '../../lib/woocommerce-contract'
import { installmentProvider } from '../../modules/oceanpayment/installments'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { sha256 } from '../../modules/payment-shared/security'
import { hasUnifiedPayments } from '../../modules/payment-shared/target'
import { archivedContactNote, contactNote, mobileInvoiceContact } from './order-contact'

type Note = {
  id: number
  author: string
  date_created: string
  date_created_gmt: string
  note: string
  customer_note: boolean
}

// Woo caches by site and note ID. Keep the original comment IDs and use a
// separate, stable JS-safe range for events without a WordPress comment.
function eventId(orderId: string, key: string) {
  return 2 ** 48 + parseInt(sha256(JSON.stringify([orderId, key])).slice(0, 12), 16)
}

// Bind imported comments to the archived row, not just its display number.
// A promoted archive is history for exactly one native order, never a second order.
function buildSourceSql(hasD4uInvoice: boolean) {
  const d4uNativeUnion = hasD4uInvoice ? `
    UNION ALL
    SELECT di.id, di.created_at, NULL::text AS checkout_note,
      di.note AS invoice_note, di.customer_note AS customer_note,
      to_char(COALESCE(di.contact_updated_at, di.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS invoice_date,
      di.shipping_address_json AS shipping_address, di.billing_address_json AS billing_address,
      di.owner_customer_id AS customer_id, COALESCE(di.payer_email, di.recipient_email) AS email,
      di.currency_code, jsonb_build_object('is_invoice', true) AS metadata,
      true AS staff_issued, (di.amount_cents / 100.0)::text AS total,
      jsonb_build_object('storage_backend', 'd4u_invoice', 'order_id', di.id,
        'payment_collection_id', NULL, 'amount', di.amount_cents / 100.0) AS invoice
    FROM public.d4u_invoice di
    WHERE di.display_id::text=$1 AND di.deleted_at IS NULL
      AND ($2::text IS NULL OR COALESCE(di.woo_mobile_staff_id, di.created_by)=$2)
      AND ($3::text IS NULL OR (di.woo_mobile_draft_id=$3 AND di.woo_mobile_staff_id=$2))` : ''
  return `
  WITH archive AS (
    SELECT r.id,r.created_at,r.payload AS doc,r.payload->>'medusa_invoice_id' AS promoted,n.payload->'notes' AS notes
    FROM d4u_content_record r
    LEFT JOIN d4u_content_record n ON n.key='woo-order-notes:'||$1 AND n.deleted_at IS NULL
      AND n.payload->>'order_record_id'=r.id
    WHERE r.key='order:'||$1 AND r.deleted_at IS NULL AND r.payload->>'id'=$1
      AND COALESCE(r.payload->>'type','shop_order')='shop_order'
  ), native AS (
    SELECT o.id,o.created_at,o.metadata->>'checkout_note' AS checkout_note,
      i.payload->>'note' AS invoice_note, i.payload->>'customer_note' AS customer_note,
      COALESCE(i.payload->>'contact_updated_at',i.payload->>'created_at') AS invoice_date,
      to_jsonb(sh) AS shipping_address, to_jsonb(b) AS billing_address, o.customer_id, o.email, o.currency_code,
      jsonb_build_object('is_invoice',o.metadata->'is_invoice') AS metadata,
      (i.id IS NOT NULL OR COALESCE(o.metadata->>'woo_mobile_staff_id',o.metadata->>'invoice_created_by') IS NOT NULL)
        AS staff_issued,
      summary.totals->>'current_order_total' AS total,
      jsonb_build_object('order_id',i.payload->>'order_id','payment_collection_id',i.payload->>'payment_collection_id',
        'amount',i.payload->>'amount') AS invoice
    FROM "order" o
    LEFT JOIN order_address sh ON sh.id=o.shipping_address_id AND sh.deleted_at IS NULL
    LEFT JOIN order_address b ON b.id=o.billing_address_id AND b.deleted_at IS NULL
    LEFT JOIN order_summary summary ON summary.order_id=o.id AND summary.version=o.version AND summary.deleted_at IS NULL
    LEFT JOIN d4u_content_record i ON i.key='invoice:'||$1 AND i.deleted_at IS NULL AND i.payload->>'order_id'=o.id
    WHERE o.display_id::text=$1 AND o.deleted_at IS NULL AND NOT o.is_draft_order AND ${ordinaryOrderSql}
      AND ($2::text IS NULL OR COALESCE(o.metadata->>'woo_mobile_staff_id',o.metadata->>'invoice_created_by')=$2)
      AND ($3::text IS NULL OR (o.metadata->>'woo_mobile_draft_id'=$3 AND o.metadata->>'woo_mobile_staff_id'=$2))
    ${d4uNativeUnion}
  )
  SELECT o.*,a.notes,a.id AS archive_id,a.created_at AS imported_at,
    COALESCE(NULLIF(a.doc#>>'{woo_rest,date_created_gmt}',''),a.doc->>'date_created_gmt') AS archive_date,
    COALESCE(NULLIF(a.doc#>>'{woo_rest,customer_note}',''),a.doc->>'customer_note') AS archive_message,
    CASE WHEN a.id IS NOT NULL AND $2::text IS NULL AND $3::text IS NULL THEN jsonb_build_object(
      'addresses',a.doc->'addresses','billing_email',a.doc->>'billing_email',
      'shipping',COALESCE(a.doc#>'{woo_rest,shipping}',a.doc->'shipping'),
      'billing',COALESCE(a.doc#>'{woo_rest,billing}',a.doc->'billing'),
      'shipping_address',a.doc->'shipping_address','billing_address',a.doc->'billing_address'
    ) END AS archive_contact
  FROM native o FULL JOIN archive a ON a.promoted=o.id
  WHERE o.id IS NOT NULL OR (a.promoted IS NULL AND $2::text IS NULL AND $3::text IS NULL)`
}

// A verified gateway receipt is a notification, not by itself a Medusa capture.
// Only select the fields needed to render an event. Never send gateway payloads.
const paymentSql = `
  WITH collections AS (
    SELECT c.id,c.amount,c.currency_code FROM order_payment_collection l
    JOIN payment_collection c ON c.id=l.payment_collection_id AND c.deleted_at IS NULL
    WHERE l.order_id=$1 AND l.deleted_at IS NULL
  )
  SELECT p.id,p.provider_id,p.captured_at AS at,'captured' AS event,
    p.amount,p.payment_session_id,p.payment_collection_id,p.canceled_at,
    jsonb_build_object('binding',jsonb_build_object('session_id',p.data->'binding'->>'session_id'),
      'invoice_payment_version',p.data->>'invoice_payment_version') AS data
  FROM collections c JOIN payment p ON p.payment_collection_id=c.id
  WHERE p.deleted_at IS NULL AND p.captured_at IS NOT NULL
  UNION ALL
  SELECT s.id,s.provider_id,r.updated_at,r.payload->>'payment_status',NULL,NULL,NULL,NULL,NULL
  FROM collections c JOIN payment_session s ON s.payment_collection_id=c.id
  JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
  WHERE s.deleted_at IS NULL AND r.payload->>'order_number'=coalesce(s.data->'binding'->>'order_number',s.id)
    AND s.data->'binding'->>'session_id'=s.id
    AND r.payload->>'payment_id'=NULLIF(s.data->'binding'->>'trade_id','')
    AND lower(r.payload->>'methods')=lower(s.data->'binding'->>'method')
    AND r.payload->>'notice_type'='transaction' AND r.payload->>'response_type'='1'
    AND upper(r.payload->>'order_currency')=upper(c.currency_code)
    AND CASE WHEN r.payload->>'order_amount' ~ '^[0-9]{1,12}([.][0-9]{1,4})?$'
      THEN (r.payload->>'order_amount')::numeric=c.amount ELSE false END`

export async function readOrderNotes(pool: any, number: string, owner?: string, alias?: string) {
  const hasD4u = await hasD4uInvoiceTable(pool)
  const {rows} = await pool.query(buildSourceSql(hasD4u), [number, owner ?? null, alias ?? null])
  if (!rows.length) throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid order ID.',404)
  if (rows.length > 1) throw wooError('woocommerce_order_id_conflict','Duplicate order number.',409)
  const order = rows[0]
  const notes: Note[] = []
  const zone = process.env.WOO_COMPAT_TIMEZONE || 'UTC'
  const seen = new Set<string>()
  function add(id: number, at: unknown, message: unknown, author = 'WooCommerce', visible = false) {
    const utc = wpDate(at)
    const local = localDate(at, zone)
    if (!Number.isSafeInteger(id) || id <= 0 || !utc || !local || typeof message !== 'string' || !message.trim()) return
    const note = message.trim().replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
    seen.add(message.trim())
    notes.push({id, author, date_created: local, date_created_gmt: utc, note, customer_note: visible})
  }
  if (Array.isArray(order.notes)) {
    for (const item of order.notes) {
      if (item) add(item.id, item.date_created_gmt, item.note, 'WooCommerce', item.customer_note === true)
    }
  }
  const sourceId = order.id || 'archive:'+order.archive_id
  const archiveDate = wpDate(order.archive_date) || order.imported_at
  const invoiceDate = order.invoice_date || order.created_at
  for (const [field, label, at] of [
    ['checkout_note','客户留言',order.created_at], ['archive_message','客户留言',archiveDate],
    ['invoice_note','账单备注',invoiceDate], ['customer_note','账单备注',invoiceDate],
  ]) {
    const message = order[field]?.trim()
    if (!message || seen.has(message)) continue
    add(eventId(sourceId, field), at, message, label)
  }
  if (!order.id && order.archive_contact) {
    add(eventId(sourceId,'shipping'),archiveDate,archivedContactNote(order.archive_contact),'收件信息')
  }
  if (order.id) {
    if (isD4uInvoiceId(order.id)) {
      const { rows: [di] } = await pool.query(
        `SELECT id, payment_target_id, paid_at, paid_provider_id, paid_intent_id, payer_email,
                shipping_address_json, billing_address_json
           FROM public.d4u_invoice WHERE id = $1 AND deleted_at IS NULL`,
        [order.id],
      )
      if (di?.paid_at) {
        add(eventId(order.id, 'shipping'), di.paid_at,
          contactNote(di.shipping_address_json, di.billing_address_json, di.payer_email), '收件信息')
        add(eventId(order.id, 'payment:' + (di.paid_intent_id ?? di.id)), di.paid_at, 'Medusa 已登记收款。')
      }
      if (di && await hasUnifiedPayments(pool)) {
        const { rows: intents } = await pool.query(
          `SELECT id, provider_id, status, updated_at FROM d4u_payment_intent
            WHERE business_env=$1 AND target_type='invoice' AND target_id=$2
              AND channel IN ('klarna','afterpay') AND status IN ('failed','settled')`,
          [businessEnvironment(), di.payment_target_id],
        )
        for (const row of intents) {
          const plan = installmentProvider(row.provider_id)
          if (!plan) continue
          if (row.status === 'failed') {
            add(eventId(order.id, 'payment:' + row.id), row.updated_at, `已收到 ${plan.label} 的支付失败通知。`)
          }
        }
      }
      return notes.sort((a,b) => b.date_created_gmt.localeCompare(a.date_created_gmt) || b.id - a.id)
    }
    const payments = await pool.query(paymentSql, [order.id])
    const paymentRows: any[] = [...payments.rows]
    if (!paymentRows.some((row: any) => row.event === 'captured') && order.metadata?.is_invoice === true) {
      const direct = await findLegacyDirectSettledIntent(pool, order.id)
      if (direct) {
        paymentRows.push({
          id: direct.id,
          provider_id: direct.provider_id,
          at: direct.paid_at,
          event: 'captured',
          amount: centsToMajorNumber(direct.amount_cents),
          payment_session_id: direct.intent_no,
          payment_collection_id: order.invoice?.payment_collection_id ?? direct.collection_id,
          canceled_at: null,
          data: {
            binding: { session_id: direct.intent_no },
            invoice_payment_version: String(direct.payment_version),
          },
        })
      }
    }
    const captures = paymentRows.filter((row:any) => row.event === 'captured')
      .map((row:any) => ({...row, captured_at:row.at}))
    const contact = await mobileInvoiceContact(pool,order,order.invoice,captures)
    const shipping = contact?.shipping_address || order.shipping_address
    const billing = contact?.billing_address || order.billing_address
    // Invoices are created by staff. Only a verified capture identifies the actual payer.
    const email = order.staff_issued || order.metadata?.is_invoice ? contact?.email : order.email
    const at = order.shipping_address?.updated_at || (contact && captures[0].captured_at) || order.created_at
    add(eventId(order.id,'shipping'),at,contactNote(shipping,billing,email),'收件信息')
    // Keep a linked archive separate. It must never replace a capture or a corrected destination.
    if (order.archive_contact && !captures.length && !shipping && !billing) {
      const previous = archivedContactNote(order.archive_contact)
      if (previous) add(eventId('archive:'+order.archive_id,'shipping'),archiveDate,
        '原订单留存信息，发货前请核对\n'+previous,'历史收件信息')
    }
    for (const row of paymentRows) {
      const plan = installmentProvider(row.provider_id)
      const id = eventId(order.id, 'payment:' + row.id)
      if (row.event === 'captured') {
        add(id, row.at, 'Medusa 已登记收款。')
      } else if (plan && (row.event === '1' || row.event === '0')) {
        add(id, row.at, `已收到 ${plan.label} 的支付${row.event === '1' ? '成功' : '失败'}通知。`)
      }
    }
  }
  return notes.sort((a,b) => b.date_created_gmt.localeCompare(a.date_created_gmt) || b.id - a.id)
}
