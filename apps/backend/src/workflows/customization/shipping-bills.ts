import { assertCustomWritable } from '../../modules/customization/store'
import { businessEnvironment } from '../../modules/payment-shared/environment'
import { randomBytes } from 'node:crypto'
import { assertCancelShippingFeeBillInput, assertCreateShippingFeeBillInput } from '../../shared/contracts'
import { billView, changeBill, findBills, getBill, rawCents } from '../../modules/customization/shipping-bills'
import { conflict, getOrder, insert, newId, notFound, staff, type CustomizationRuntime } from '../../modules/customization/store'
import type { Command } from './orders'

export async function createShippingFeeBill(rt: CustomizationRuntime, { actor, body }: Command) {
  const employee = staff(actor)
  const input = assertCreateShippingFeeBillInput(body)
  return rt.transaction(async tx => {
    const id = input.source_order_id!
    if (input.source_order_type !== 'legacy_order') {
      if (input.source_order_type === 'native_order') {
        // Native workflows commit outside this transaction. Share their order
        // lock and respect the durable claim until the operation completes.
        await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['oc:'+id])
        const active = await tx.query(`SELECT 1 FROM d4u_order_action WHERE order_id=$1 AND business_env=$2
          AND action IN ('fulfill','ship','native_write') AND state IN ('running','uncertain')`,[id,businessEnvironment()])
        if (active.rows.length) conflict('Order has an active fulfillment or native operation')
      }
      const order = input.source_order_type === 'custom_order' ? await getOrder(tx,id,true) : null
      const source = order ? { order_no: order.order_no, email: order.customer_email, customer_id: order.customer_id }
        : await rt.acl.shippingSource?.(id) ?? notFound()
      if (source.order_no !== input.source_order_no || (source.email && source.email.trim().toLowerCase() !== input.customer_email) ||
          (source.customer_id && input.customer_id && source.customer_id !== input.customer_id)) conflict('Source order details differ')
      input.customer_id ??= source.customer_id ?? null
    }
    if (input.customer_id) await rt.acl.resolveOrEnsureCustomer({ customer_id: input.customer_id, customer_email: input.customer_email })
    const date = new Date().toISOString().slice(0,10).replaceAll('-','')
    const row = await insert(tx,'shipping_fee_bill',{ ...input, id: newId('shp'),
      bill_no: 'SHP-' + date + '-' + randomBytes(6).toString('hex').toUpperCase(),
      raw_amount_cents: rawCents(input.amount_cents), created_by_staff_id: employee.id })
    return { bill: billView(row) }
  })
}

export async function listShippingFeeBills(rt: CustomizationRuntime, { actor, body }: Command) {
  staff(actor)
  return rt.reader.snapshot(db => findBills(db,body))
}

export async function shippingFeeBillDetail(rt: CustomizationRuntime, { actor, id }: Command) {
  staff(actor)
  return { bill: await getBill(rt.reader,id!) }
}

export async function cancelShippingFeeBill(rt: CustomizationRuntime, { actor, id, body }: Command) {
  const employee = staff(actor)
  const { reason } = assertCancelShippingFeeBillInput(body)
  return rt.transaction(async tx => {
    await assertCustomWritable(tx,null,[id!])
    const bill = await getBill(tx,id!,true)
    if (bill.status !== 'unpaid') conflict('Only unpaid bills can be cancelled')
    return { bill: await changeBill(tx,bill.id,{ status: 'cancelled', cancelled_at: new Date(),
      cancelled_by_staff_id: employee.id, cancel_reason: reason }) }
  })
}
