import { createHash } from 'node:crypto'
import type { ExecArgs } from '@medusajs/framework/types'
import { invoiceOrder } from '../lib/invoices'
import { deliverNotification } from '../lib/paid-notifications'
import { notificationKey, notificationTargets } from '../lib/payment-notification-outbox'
import { checkoutProducts, verifiedPaidEvent } from '../lib/website-order-alert'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import type { Connection, Row } from '../modules/customization/store'
import { capturedSessions, receiptContact } from '../modules/payment-shared/payment-contact'
import { database } from '../modules/payment-shared/security'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')

// A single approved order, never a historical sweep. Do not reset the original
// payment outbox or construct a top-level payment that Flow could ingest.
export async function websiteOrderReplay(db: Connection, scope: any, orderNo: string) {
  const targets = notificationTargets()
  if (!/^[1-9]\d{0,19}$/.test(orderNo)) throw new Error('One exact order number required')
  const { rows } = await db.query('SELECT id FROM "order" WHERE display_id=$1 AND deleted_at IS NULL LIMIT 2', [orderNo])
  if (rows.length !== 1) throw new Error('Order missing or ambiguous')
  const id = rows[0].id
  const key = notificationKey(targets.environment, id, 'queue')
  const { rows: [record] } = await db.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL', [key])
  const original = record?.payload
  const paid = original?.payload
  if (original?.state !== 'sent' || original.channel !== 'queue' || original.queue !== targets.queue ||
      original.environment !== targets.environment || original.order_id !== id || original.order_no !== orderNo ||
      original.message_id !== digest(key) || original.receipt?.routed !== true ||
      original.receipt.message_id !== original.message_id || paid?.order_no !== orderNo || !paid.transaction_id)
    throw new Error('Confirmed original order_paid delivery required')

  const order = await invoiceOrder(scope, { order_id: id })
  const contact = await receiptContact(db, order)
  const [payment] = capturedSessions(order)
  const transaction = payment.data?.capture_id || payment.data?.ocean_payment_id
  if (!payment.captured_at || payment.canceled_at || transaction !== paid.transaction_id ||
      Number(order.total) !== paid.amount || contact.order.email !== paid.email)
    throw new Error('Captured payment does not match original notification')
  const row = await authoritativeOrder(db, id, internalAccess)
  const website_order = checkoutProducts(order, contact.target_type)
  const event: Row = verifiedPaidEvent({ ...paid, website_order }, row)
  if (!event.website_order) throw new Error('Not an eligible settled storefront order')
  const contactFields = ({ firstName, lastName, phone }: Row) => ({ firstName, lastName, phone })
  const { order_no, amount, method, source_type, order_kind, transaction_id, email, crm_payment_evidence } = event
  // The existing HTTPS relay requires order_no and method. The reserved
  // method and nested data keep amounts and transactions out of the outer object.
  const payload = { order_no, method: 'website-order-alert-only-v1', website_order_only: {
    order_no, amount, method, source_type, order_kind, transaction_id, email, crm_payment_evidence, website_order,
    billing: contactFields(event.billing), shipping: contactFields(event.shipping),
  } }
  return { ...targets, channel: 'queue', message_id: digest(payload.method + ':' + original.message_id), payload }
}

export default async function replay({ container, args }: ExecArgs) {
  if (args.length !== 2 || !['preview', 'publish-crm-only'].includes(args[1]))
    throw new Error('Expected ORDER_NUMBER and preview or publish-crm-only')
  if (process.env.PAID_NOTIFICATIONS_ENABLED !== 'true' || notificationTargets().environment !== 'production')
    throw new Error('Production order_paid publisher required')
  const envelope = await websiteOrderReplay(database(process.env.DATABASE_URL!), container, args[0])
  if (args[1] === 'publish-crm-only') await deliverNotification(envelope)
  container.resolve('logger').info(`Website alert only ${args[0]} ${args[1]} ${envelope.message_id}`)
}
