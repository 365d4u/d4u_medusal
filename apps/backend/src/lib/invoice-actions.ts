import { cancelOrderWorkflow } from '@medusajs/medusa/core-flows'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import { database, sha256 } from '../modules/payment-shared/security'
import { invoiceOrder, invoiceRecord, invoiceView } from './invoices'
import { enqueueInvoiceEmail } from './invoice-email'
import { validInvoiceEmail } from './invoice-note'

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA,message)
}

export async function invoiceAction(scope: MedusaContainer, number: string, actor: string,
  action: 'resend' | 'void', requestId?: string) {
  const db = database(process.env.DATABASE_URL!)
  const initial = await invoiceRecord(number)
  return scope.resolve(Modules.LOCKING).execute('invoice-payment:' + initial.payment_collection_id,async () => {
    const record = await invoiceRecord(number)
    const order = await invoiceOrder(scope,record)
    const invoice = invoiceView(record,order,true)
    if (action === 'void' && invoice.status === 'canceled') return { invoice }
    const row = await authoritativeOrder(db,record.order_id,internalAccess)
    if (invoice.status !== 'unpaid' || row.order_kind !== 'invoice' || row.order_status !== 'active' ||
        row.payment_status !== 'unpaid' || !row.priced || row.busy_id || row.open_authorization ||
        Number(row.captured) !== 0 || row.reasons.some((r: string) => r !== 'INVOICE_MANUAL'))
      invalid('Only unpaid manual invoices without unresolved payments can be changed.')
    if (action === 'resend') {
      if (!requestId || !/^[a-f0-9-]{36}$/.test(requestId)) invalid('A valid request ID is required.')
      if (process.env.INVOICE_EMAIL_ENABLED !== 'true' || !validInvoiceEmail(record.email ?? ''))
        invalid('Enable invoice email and provide a valid recipient before resending.')
      if (!record.invoice_email_enabled || record.invoice_email_recipient !== record.email) {
        record.invoice_email_enabled = true
        record.invoice_email_recipient = record.email
        await db.query('UPDATE d4u_content_record SET payload=$2,updated_at=now() WHERE key=$1 AND deleted_at IS NULL',
          ['invoice:'+number,JSON.stringify(record)])
      }
      const resend = sha256(actor + ':' + requestId)
      await enqueueInvoiceEmail(record,invoice,resend)
      return { invoice, queued: true }
    }
    if (order.payment_collections.some(p => p.payment_sessions?.some(s => !['error','canceled'].includes(s.status)) ||
        p.payments?.some(payment => !payment.canceled_at))) invalid('Resolve active payment attempts before voiding.')
    await cancelOrderWorkflow(scope).run({ input: { order_id: order.id, canceled_by: actor, no_notification: true } })
    await db.query(`UPDATE d4u_content_record SET payload=payload||'{"state":"canceled","last_error":"ORDER_CANCELLED"}'::jsonb,
      updated_at=now() WHERE key LIKE 'invoice-mail:%' AND payload->>'order_id'=$1
      AND payload->>'state' IN ('pending','retry') AND deleted_at IS NULL`,[order.id])
    return { invoice: invoiceView(record,await invoiceOrder(scope,record),true) }
  },{timeout:30})
}
