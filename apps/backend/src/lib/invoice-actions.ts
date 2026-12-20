import { randomUUID } from 'node:crypto'
import { cancelOrderWorkflow } from '@medusajs/medusa/core-flows'
import { MedusaError, Modules } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import type { Row } from '../modules/customization/store'
import { accountDatabase } from '../modules/customer-account/database'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { database, sha256 } from '../modules/payment-shared/security'
import { invoiceOrder, invoiceOrderSnapshot, invoiceRecord, invoiceStatus, invoiceView } from './invoices'
import { enqueueInvoiceEmail } from './invoice-email'
import { requireMutableInvoice } from './invoice-mutations'
import { invoiceAttemptFailed } from './invoice-payment-status'
import { validInvoiceEmail } from './invoice-note'

function invalid(message: string): never {
  throw new MedusaError(MedusaError.Types.INVALID_DATA,message)
}

function requireUnsettledOrder(row: Row) {
  if (row.order_kind !== 'invoice' || row.order_status !== 'active' ||
      row.payment_status !== 'unpaid' || !row.priced || row.busy_id || row.open_authorization ||
      Number(row.captured) !== 0 || row.reasons.some((r: string) => r !== 'INVOICE_MANUAL'))
    invalid('Only unpaid manual invoices without unresolved payments can be changed.')
}

// The caller holds invoice-payment. Reserve the same native_write slot as the
// Medusa admin routes so the workflow can run without holding a pool client.
async function voidInvoice(scope: MedusaContainer, record: Row, actor: string) {
  const db = database(process.env.DATABASE_URL!)
  const id = record.order_id
  const claim = await accountDatabase(db).run(work => work.transaction(async tx => {
    const lock = await tx.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS acquired',['oc:'+id])
    if (!lock.rows[0].acquired) throw new MedusaError(MedusaError.Types.CONFLICT,'Order is busy.')
    const row = await authoritativeOrder(tx,id,internalAccess)
    if (row.busy_id) throw new MedusaError(MedusaError.Types.CONFLICT,'Order is busy.')
    const order = await invoiceOrderSnapshot(scope,record,tx)
    const status = invoiceStatus(record,order)
    requireMutableInvoice(status)
    requireUnsettledOrder(row)
    if (order.payment_collections.some(p => p.payment_sessions?.some(s => !invoiceAttemptFailed(s,order.invoice_receipts)) ||
        p.payments?.some(payment => !payment.canceled_at))) invalid('Resolve active payment attempts before voiding.')
    const request = randomUUID()
    const key = 'ocn_'+request+':'+id
    await tx.query(`INSERT INTO d4u_order_action
      (id,business_env,order_id,actor_type,actor_id,request_key,request_hash,action,previous_version,state)
      VALUES ($1,$2,$3,'staff',$4,$5,$6,'native_write',$7,'running')`,
      [key,businessEnvironment(),id,actor,request,sha256('invoice-void:'+id),row.native_version])
    return key
  }))
  try {
    await cancelOrderWorkflow(scope).run({ input: { order_id: id, canceled_by: actor, no_notification: true } })
  } catch (error) {
    await db.query("UPDATE d4u_order_action SET state='uncertain',updated_at=clock_timestamp() WHERE id=$1 AND state='running'",[claim])
    throw error
  }
  await accountDatabase(db).run(work => work.transaction(async tx => {
    await tx.query(`UPDATE d4u_content_record SET payload=payload||'{"state":"canceled","last_error":"ORDER_CANCELLED"}'::jsonb,
      updated_at=now() WHERE key LIKE 'invoice-mail:%' AND payload->>'order_id'=$1
      AND payload->>'state' IN ('pending','retry') AND deleted_at IS NULL`,[id])
    await tx.query("UPDATE d4u_order_action SET state='applied',updated_at=clock_timestamp() WHERE id=$1 AND state='running'",[claim])
  }))
}

export async function invoiceAction(scope: MedusaContainer, number: string, actor: string,
  action: 'resend' | 'void', requestId?: string) {
  const db = database(process.env.DATABASE_URL!)
  const initial = await invoiceRecord(number)
  return scope.resolve(Modules.LOCKING).execute('invoice-payment:' + initial.payment_collection_id,async () => {
    const record = await invoiceRecord(number)
    if (action === 'void') await voidInvoice(scope,record,actor)
    const order = await invoiceOrder(scope,record)
    const invoice = invoiceView(record,order,true)
    if (action === 'void') return { invoice }
    requireMutableInvoice(invoice.status)
    requireUnsettledOrder(await authoritativeOrder(db,record.order_id,internalAccess))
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
  },{timeout:30})
}
