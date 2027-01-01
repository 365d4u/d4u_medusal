import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { cancelOrderWorkflow } from '@medusajs/medusa/core-flows'
import { MedusaError } from '@medusajs/framework/utils'
import type { MedusaContainer } from '@medusajs/framework/types'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import type { Row } from '../modules/customization/store'
import { accountDatabase } from '../modules/customer-account/database'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { database, sha256 } from '../modules/payment-shared/security'
import { invoiceStaffWrite, invoiceOrder, invoiceOrderSnapshot, invoiceRecord, invoiceStatus, invoiceView } from './invoices'
import { enqueueInvoiceEmail } from './invoice-email'
import { requireMutableInvoice } from './invoice-mutations'
import { invoiceAttemptFailed } from './invoice-payment-status'
import { validInvoiceEmail } from './invoice-note'
import { InvoicePgError, isD4uInvoiceRecord, voidD4uInvoicePg } from './invoice-pg'

export interface InvoiceActionHooks {
  assertRecord?: (record: Row) => void | Promise<void>
  onVoidClaimTx?: (tx: PoolClient, record: Row, claimId: string) => Promise<void>
  onVoidUncertainTx?: (tx: PoolClient, record: Row, claimId: string, error: unknown) => Promise<void>
  onVoidAppliedTx?: (tx: PoolClient, record: Row, claimId: string) => Promise<void>
  onResendBeforeTx?: (tx: PoolClient, record: Row, resendHash: string) => Promise<void>
  onResendAfterTx?: (tx: PoolClient, record: Row, resendHash: string) => Promise<void>
}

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
async function voidInvoice(scope: MedusaContainer, record: Row, actor: string, hooks?: InvoiceActionHooks) {
  const db = database(process.env.DATABASE_URL!)
  if (isD4uInvoiceRecord(record)) {
    const claim = 'd4u_void_' + randomUUID() + ':' + record.id
    try {
      await accountDatabase(db).run(work => work.transaction(async tx => {
        if (hooks?.onVoidClaimTx) await hooks.onVoidClaimTx(tx as unknown as PoolClient, record, claim)
        await voidD4uInvoicePg(tx, record, actor)
        if (hooks?.onVoidAppliedTx) await hooks.onVoidAppliedTx(tx as unknown as PoolClient, record, claim)
      }))
    } catch (error) {
      if (error instanceof InvoicePgError) {
        if (error.httpStatus === 404) throw new MedusaError(MedusaError.Types.NOT_FOUND, error.message, error.code)
        throw new MedusaError(MedusaError.Types.CONFLICT, error.message, error.code)
      }
      throw error
    }
    return
  }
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
    if (hooks?.onVoidClaimTx) await hooks.onVoidClaimTx(tx as unknown as PoolClient, record, key)
    return key
  }))
  try {
    await cancelOrderWorkflow(scope).run({ input: { order_id: id, canceled_by: actor, no_notification: true } })
  } catch (error) {
    if (hooks?.onVoidUncertainTx) {
      await accountDatabase(db).run(work => work.transaction(async tx => {
        await tx.query("UPDATE d4u_order_action SET state='uncertain',updated_at=clock_timestamp() WHERE id=$1 AND state='running'",[claim])
        await hooks.onVoidUncertainTx!(tx as unknown as PoolClient, record, claim, error)
      }))
    } else {
      await db.query("UPDATE d4u_order_action SET state='uncertain',updated_at=clock_timestamp() WHERE id=$1 AND state='running'",[claim])
    }
    throw error
  }
  await accountDatabase(db).run(work => work.transaction(async tx => {
    await tx.query(`UPDATE d4u_content_record SET payload=payload||'{"state":"canceled","last_error":"ORDER_CANCELLED"}'::jsonb,
      updated_at=now() WHERE key LIKE 'invoice-mail:%' AND payload->>'order_id'=$1
      AND payload->>'state' IN ('pending','retry') AND deleted_at IS NULL`,[id])
    await tx.query("UPDATE d4u_order_action SET state='applied',updated_at=clock_timestamp() WHERE id=$1 AND state='running'",[claim])
    if (hooks?.onVoidAppliedTx) await hooks.onVoidAppliedTx(tx as unknown as PoolClient, record, claim)
  }))
}

export async function invoiceAction(scope: MedusaContainer, number: string, actor: string,
  action: 'resend' | 'void', requestId?: string, hooks?: InvoiceActionHooks) {
  const db = database(process.env.DATABASE_URL!)
  const initial = await invoiceRecord(number)
  return invoiceStaffWrite(scope,initial,async record => {
    if (hooks?.assertRecord) await hooks.assertRecord(record)
    if (action === 'void') await voidInvoice(scope,record,actor,hooks)
    const order = await invoiceOrder(scope,record)
    const invoice = invoiceView(record,order,true)
    if (action === 'void') return { invoice }
    requireMutableInvoice(invoice.status)
    if (!isD4uInvoiceRecord(record)) {
      requireUnsettledOrder(await authoritativeOrder(db,record.order_id,internalAccess))
    } else if (record.status !== 'unpaid' || record.captured_cents !== 0 || record.paid_intent_id !== null) {
      invalid('Only unpaid manual invoices without unresolved payments can be changed.')
    }
    if (!requestId || !/^[a-f0-9-]{36}$/.test(requestId)) invalid('A valid request ID is required.')
    if (process.env.INVOICE_EMAIL_ENABLED !== 'true' || !validInvoiceEmail(record.email ?? ''))
      invalid('Enable invoice email and provide a valid recipient before resending.')
    const needsRecordUpdate = !record.invoice_email_enabled || record.invoice_email_recipient !== record.email
    if (needsRecordUpdate) {
      record.invoice_email_enabled = true
      record.invoice_email_recipient = record.email
    }
    const resend = sha256(actor + ':' + requestId)
    const persistEnable = async (conn: { query: (sql: string, params?: any[]) => Promise<any> }) => {
      if (!needsRecordUpdate) return
      if (isD4uInvoiceRecord(record)) {
        await conn.query('UPDATE public.d4u_invoice SET invoice_email_enabled=true, updated_at=now() WHERE id=$1 AND deleted_at IS NULL', [record.id])
      } else {
        await conn.query('UPDATE d4u_content_record SET payload=$2,updated_at=now() WHERE key=$1 AND deleted_at IS NULL',
          ['invoice:'+number,JSON.stringify(record)])
      }
    }
    if (hooks?.onResendBeforeTx || hooks?.onResendAfterTx) {
      await enqueueInvoiceEmail(record,invoice,resend,{
        beforeTx: async tx => {
          if (hooks.onResendBeforeTx) await hooks.onResendBeforeTx(tx, record, resend)
          await persistEnable(tx)
        },
        onTx: hooks.onResendAfterTx ? tx => hooks.onResendAfterTx!(tx, record, resend) : undefined,
      })
    } else {
      await persistEnable(db)
      await enqueueInvoiceEmail(record,invoice,resend)
    }
    return { invoice, queued: true }
  })
}
