import { paidFact } from '../modules/unified-payment/payment-fact'
import { authoritativeOrder, internalAccess } from '../modules/customization/order-authority'
import { receiptContact } from '../modules/payment-shared/payment-contact'
import type { OrderPaidQueueEventV10 } from '../shared/contracts/events'
import { Quarantine, scanNotifications, reviewNotification } from './notification-scan'
import { deliverBusinessEmail } from './comms/email'
import { drainMailOutbox } from './mail-outbox'
import { enqueueInvoiceHolds, holdStillActive } from './invoice-hold-email'
import { installmentMailStart, retryChannel } from './installment-customer-mail'
import { enqueueInstallmentNotices, installmentApprovalSuppression, installmentNoticeCurrent, prepareCustomerRetry } from './klarna-notifications'
import { chinaTime, notificationKey, notificationTargets, saveInternalNotification } from './payment-notification-outbox'
import { paymentEmailDetails, paymentSuccessEmail } from './payment-success-email'
import { oceanFinality } from '../modules/payment-shared/ocean-finality'
import { oceanPaidTimes } from '../modules/payment-shared/ocean-payment-time'
import { isCustomNativeOrder, ordinaryOrderSql } from './custom-native-order'
import {customizedMail} from './email-management'
import { createHash } from "node:crypto"
import { database, decimal } from "../modules/payment-shared/security"
import { verifyStoredNotification } from "../modules/oceanpayment/protocol"
import { installmentProvider, planCredentials, plans, verifyPlanIdentity } from '../modules/oceanpayment/installments'
import { configuredPaymentOptions } from "./payment-connections"
import type { Pool } from 'pg'
import type { Connection, Row } from '../modules/customization/store'
import { websiteTransaction } from '../worker/enqueue'
import { graphilePaid, paidId, queuePaid, repairPaidJobs, savePaidRecord } from './paid-notifications-queue'
import { workerReaders } from './tracking/worker-readers'
import { checkoutProducts, verifiedPaidEvent } from './website-order-alert'
import { CUSTOMER_EMAIL_PROVIDERS, customerEmailCutoff, customerPaidEmailEligible, customerPaidRecipient, customerPaidEmail, customerPaidAttachment } from './customer-paid-email'
import { reconcileSelfServe, verifySelfServe } from './self-serve-paid'
import { validInvoiceEmail } from './invoice-note'
import { loadPaidOrder } from './paid-order-reader'
import { findD4uInvoiceById, hasD4uInvoiceTable, isD4uInvoiceId, recordInvoiceAuditBestEffort } from './invoice-pg'
import { hasUnifiedPayments } from '../modules/payment-shared/target'

export { chinaTime, notificationKey, notificationTargets, paidEmail } from './payment-notification-outbox'

const db = () => database(process.env.DATABASE_URL!)
export function paidPayload(order: any, payment: any, paidAt = payment.captured_at): OrderPaidQueueEventV10 | null {
  const paypal = payment.provider_id === 'pp_paypal_paypal'
  const method = paypal ? 'ppcp-gateway' : payment.provider_id === 'pp_oceanpayment-applepay_oceanpayment' ? 'oceanapplepay' : payment.provider_id === 'pp_oceanpayment_oceanpayment' ? 'oceancreditcardonepage' : installmentProvider(payment.provider_id)?.woo
  if (!method) return null // The old manual "Paypal Direct" method never sent these notifications.
  const transaction = paypal ? payment.data?.capture_id : payment.data?.ocean_payment_id
  if (!transaction) throw new Error('Verified provider transaction ID is missing')
  const details = paymentEmailDetails(order, method)
  return {
    ...details,
    shipping: { ...details.shipping, phone: details.shipping.phone?.trim() ? details.shipping.phone : details.billing.phone },
    transaction_id: transaction,
    paypal_transaction_id: paypal ? transaction : '',
    ocean_transaction_id: paypal ? '' : transaction,
    pay_time: chinaTime(paidAt),
    order_date: chinaTime(order.created_at),
  }
}

// Same additional CRM proof as sendEmail.php. Use the Woo-compatible public
// order number and the native full-capture time, never the authorization time.
function crmPaymentEvidence(order:any, payload:ReturnType<typeof paidPayload>, capturedAt:string|Date) {
  if (!payload || ['canceled','cancelled'].includes(order.status) ||
      order.payment_collections.some((c:any)=>Number(c.refunded_amount)>0)) return null
  const utc=(value:string|Date)=>new Date(value).toISOString().slice(0,19)+'+00:00'
  return {
    schema:'woo-order-paid-proof-v1',websiteOrigin:new URL(process.env.STOREFRONT_URL!).origin,observedAt:utc(new Date()),
    row:{order_id:payload.order_no,type:'shop_order',status:order.status==='completed'?'wc-completed':'wc-processing',
      currency:order.currency_code.toUpperCase(),total_amount:payload.amount.toFixed(2),
      transaction_id:payload.transaction_id,payment_method:payload.method,date_paid_gmt:utc(capturedAt),ledger_dates:[]},
  }
}

export async function enqueuePaidOrder(scope: any, orderId: string, pool?: Pool) {
  if(process.env.PAID_NOTIFICATIONS_ENABLED!=='true')return
  const cutoff=Date.parse(process.env.PAID_NOTIFICATIONS_START_AT||'')
  if(!Number.isFinite(cutoff))throw new Error('A notification start time is required; historical orders are not backfilled')
  const conn = pool ?? db()
  let order: any
  if (isD4uInvoiceId(orderId)) {
    order = await loadPaidOrder(conn, orderId)
  } else if (scope && typeof scope.resolve === 'function') {
    const {invoiceOrder}:typeof import('./invoices')=require('./invoices')
    order=await invoiceOrder(scope,{order_id:orderId})
  } else {
    order=await loadPaidOrder(conn,orderId)
  }
  if (!isD4uInvoiceId(orderId) && (isCustomNativeOrder(order.metadata) || (await conn.query(
    'SELECT 1 FROM d4u_custom_order WHERE medusa_order_id=$1 LIMIT 1',[order.id])).rows.length)) return false
  const collections=order.payment_collections||[]
  if(Number(order.total)<=0||collections.reduce((n:number,c:any)=>n+Number(c.captured_amount||0),0)<Number(order.total))return false
  const payments=collections.flatMap((c:any)=>c.payments||[]).filter((p:any)=>p.captured_at&&Date.parse(p.captured_at)>=cutoff).sort((a:any,b:any)=>Date.parse(a.captured_at)-Date.parse(b.captured_at))
  if(!payments.length)return false
  const payment=payments[0]
  const finalPayment=payments[payments.length-1]
  const fact=await paidFact(conn,payment,order.id)
  // order.placed can run before the core commits settlement. The core or
  // reconciliation will retry. Never let an incomplete posting fall back to v1.
  if (payments.some(p=>p.data?.unified_posting) &&
      (!fact || payments.length!==1 || new Date(fact.paid_at).getTime()<cutoff)) return false
  const targets=notificationTargets()
  const start=installmentProvider(finalPayment.provider_id) ? await installmentMailStart(conn,targets.environment) : undefined
  const customer=customerPaidEmailEligible(order,finalPayment,process.env,start)
  const customerKey=notificationKey(targets.environment!,order.id,'customer_email')
  let frozen:Awaited<ReturnType<typeof receiptContact>>|undefined
  if (customer || order.metadata?.is_invoice ||
      (payment.payment_session_id && CUSTOMER_EMAIL_PROVIDERS.includes(payment.provider_id))) {
    try {
      frozen=await receiptContact(conn,order)
      order=frozen.order
    } catch (error) {
      if (!(error instanceof Quarantine)) throw error
      await reviewNotification(conn,'receipt',order.id,String(order.display_id),error.message)
      if (customer) await savePaidRecord(conn,customerKey,{...targets,channel:'customer_email',order_id:order.id,
        order_no:String(order.display_id),state:'skipped',recipient:'',last_error:error.message})
      return false
    }
  }
  // Medusa can record an already-captured authorization without invoking capturePayment.
  // Recover old records only from the gateway's verified durable receipt.
  if(payment.provider_id.startsWith('pp_oceanpayment')&&!payment.data?.ocean_payment_id){
    const sessionId=payment.data?.binding?.session_id
    const receipt=(await conn.query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",['ocean-receipt:'+sessionId])).rows[0]?.payload
    if(!receipt)throw new Error('Paid notification receipt is missing')
    const apple=payment.provider_id==='pp_oceanpayment-applepay_oceanpayment'
    const envBase={
      account:process.env.OCEAN_ACCOUNT||'',
      terminal:process.env.OCEAN_TERMINAL||'',
      secure_code:process.env.OCEAN_SECURE_CODE||'',
      applepay_terminal:process.env.OCEAN_APPLEPAY_TERMINAL||process.env.OCEAN_TERMINAL||'',
      applepay_secure_code:process.env.OCEAN_APPLEPAY_SECURE_CODE||process.env.OCEAN_SECURE_CODE||'',
      database_url:process.env.DATABASE_URL!,
      session_secret:process.env.COOKIE_SECRET||'',
      runtime_config:Boolean(process.env.COOKIE_SECRET),
    }
    const resolved=await configuredPaymentOptions(apple?'applepay':'ocean',envBase,payment.data)
    const account=resolved.account||envBase.account
    const terminal=apple?(resolved.applepay_terminal||resolved.terminal||envBase.applepay_terminal):(resolved.terminal||envBase.terminal)
    const secureCode=apple?(resolved.applepay_secure_code||resolved.secure_code||envBase.applepay_secure_code):(resolved.secure_code||envBase.secure_code)
    const plan=installmentProvider(payment.provider_id)
    if (plan) {
      const creds=planCredentials(plan,process.env,payment.data.binding.environment ?? 'production')
      verifyStoredNotification(receipt,creds.account,creds.terminal,creds.code)
      verifyPlanIdentity(plan.method,payment.data.binding,receipt)
    } else verifyStoredNotification(receipt,account,terminal,secureCode)
    if(oceanFinality('notification',receipt,payment.data?.binding)!=='captured'||receipt.order_number!==(payment.data.binding.order_number || payment.data.binding.ocean_order_number || sessionId)||decimal(receipt.order_amount)!==decimal(payment.amount)||receipt.order_currency.toLowerCase()!==order.currency_code)throw new Error('Paid notification receipt mismatch')
    payment.data={...payment.data,ocean_payment_id:receipt.payment_id}
  }
  // Keep the scan cutoff and idempotency keys tied to the actual posting.
  const callback = fact?.paid_at ?? (payments.length===1 ? (await oceanPaidTimes(conn,[payment])).get(payment.id)?.paidAt : undefined)
  const paidAt = callback ?? finalPayment.captured_at
  const payload=paidPayload(order,payment,callback)
  if(!payload)throw new Quarantine('UNSUPPORTED_PAYMENT')
  const evidence = crmPaymentEvidence(order, payload, paidAt)
  const orderStatus = order.status === 'completed' ? 'completed' : 'processing'
  const email = await paymentSuccessEmail(paymentEmailDetails(order, payload.method), order.currency_code, evidence ? orderStatus : null)
  const isInvoiceOrder = isD4uInvoiceId(order.id) || order.metadata?.is_invoice === true
  const auditPaidNotification = async (
    client: Connection,
    key: string,
    channel: string,
    state: string,
    lastError: string | null = null,
  ) => {
    if (!isInvoiceOrder) return
    await recordInvoiceAuditBestEffort(client, {
      invoiceId: String(order.id),
      invoiceNumber: String(payload.order_no),
      source: 'payment_notification',
      operation: state === 'pending' ? 'ENQUEUED' : state.toUpperCase(),
      actor: 'payment_notification',
      beforeValue: null,
      afterValue: {
        invoice_id: String(order.id),
        order_id: String(order.id),
        order_no: String(payload.order_no),
        channel,
        queue: channel === 'queue' ? targets.queue : null,
        state,
        attempts: 0,
        sent_at: null,
        last_error: lastError,
      },
      eventKey: `paid-notify-audit:${key}:${state}`,
    }, { label: 'paid-notification:enqueued' })
  }
  const saveInternal=async(client:Connection)=>{
    await saveInternalNotification(client,targets,order.id,{channel:'email',order_no:payload.order_no,payload,email_body:email,
      ...(installmentProvider(payment.provider_id) && {session_id:fact?.source_session??payment.payment_session_id??payment.data?.binding?.session_id})})
    await saveInternalNotification(client,targets,order.id,{channel:'queue',order_no:payload.order_no,
      payload:{...payload,crm_payment_evidence:evidence,
        website_order:evidence ? checkoutProducts(order,frozen?.target_type) : undefined}})
  }
  // Render before acquiring a transaction client. Templates use the same pool.
  const queued=graphilePaid()
  if (!queued) await saveInternal(conn)
  let envelope:Row|undefined
  if(customer && frozen && !(await conn.query(
    'SELECT id FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL',[customerKey])).rows.length){
    const recipient=customerPaidRecipient(order)
    const mail=await customizedMail('customer_processing_order',{ORDER_ID:payload.order_no,EMAIL:recipient||'',AMOUNT:order.currency_code.toUpperCase()+' '+Number(payload.amount).toFixed(2)},customerPaidEmail(order,payload.method))
    if(recipient)mail.attachments=[await customerPaidAttachment(order)]
    envelope={...targets,channel:'customer_email',session_id:frozen.session_id,payment_version:frozen.payment_version,recipient:recipient||'',order_id:order.id,order_no:payload.order_no,state:recipient?'pending':'skipped',attempts:0,next_at:new Date().toISOString(),last_error:recipient?null:'MISSING_OR_INVALID_PAYER_EMAIL',email_body:mail,message_id:createHash('sha256').update(customerKey).digest('hex')}
  }
  if (queued) {
    await websiteTransaction(conn,async tx=>{
      await saveInternal(tx)
      if (envelope) await savePaidRecord(tx,customerKey,envelope)
    })
  } else if (envelope) {
    await savePaidRecord(conn,customerKey,envelope)
  }
  // Best-effort sidecar audit runs strictly outside delivery transactions.
  await auditPaidNotification(conn,notificationKey(targets.environment!,order.id,'email'),'email','pending')
  await auditPaidNotification(conn,notificationKey(targets.environment!,order.id,'queue'),'queue','pending')
  if (envelope) {
    await auditPaidNotification(conn,customerKey,'customer_email',String(envelope.state),envelope.last_error ?? null)
  }
}

export async function deliverNotification(envelope: any) {
  if (graphilePaid()) throw new Error('Direct paid delivery disabled')
  return transmitNotification(envelope)
}

async function transmitNotification(envelope: any) {
  const targets=notificationTargets()
  if(envelope.environment!==targets.environment||envelope.email!==targets.email||envelope.queue!==targets.queue)throw new Error('Notification environment mismatch')
  if(['email','on_hold_email','customer_email',retryChannel,'klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email'].includes(envelope.channel)){
    const recipient=['customer_email',retryChannel].includes(envelope.channel)?envelope.recipient:targets.email
    if(typeof recipient!=='string'||!validInvoiceEmail(recipient))throw new Error('Invalid payment email recipient')
    const {subject,html,text,attachments}=envelope.email_body
    return deliverBusinessEmail(envelope,recipient,{subject,html,text,attachments,
      messageId:`<${envelope.message_id}@${new URL(process.env.STOREFRONT_URL!).hostname}>`})
  }
  if(envelope.channel!=='queue')throw new Error('Unknown notification channel')
  const endpoint=process.env.PAID_RABBIT_PUBLISH_URL
  if(!endpoint||new URL(endpoint).protocol!=='https:'||!process.env.PAID_RABBIT_USER||!process.env.PAID_RABBIT_PASSWORD)throw new Error('RabbitMQ HTTPS publishing is not configured')
  const expected=targets.environment==='production'?'https://www.365d4u.com/v1/order-paid':'https://medusa.365d4u.com/v1/order-paid-test'
  if(endpoint!==expected)throw new Error('Paid queue endpoint mismatch')
  const response=await fetch(endpoint,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json',Authorization:'Basic '+Buffer.from(process.env.PAID_RABBIT_USER+':'+process.env.PAID_RABBIT_PASSWORD).toString('base64')},body:JSON.stringify({properties:{delivery_mode:2,content_type:'application/json',message_id:envelope.message_id},routing_key:targets.queue,payload:JSON.stringify(envelope.payload),payload_encoding:'string'}),signal:AbortSignal.timeout(20000)})
  if(!response.ok)throw new Error(`RabbitMQ HTTP ${response.status}`)
  const ack=await response.json() as {routed?:boolean;message_id?:string}
  if(ack.routed!==true || ack.message_id!==envelope.message_id)throw new Error('RabbitMQ did not confirm the paid-order notification')
  return {routed:true,message_id:envelope.message_id}
}

export async function drainPaidNotifications(scope:any) {
  if (graphilePaid() || process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const {invoiceOrder}:typeof import('./invoices')=require('./invoices')
  return processPaidNotifications(db(),id=>invoiceOrder(scope,{order_id:id}),scope.resolve('logger'))
}

export async function consumePaidNotification(pool:Pool,recordId:string) {
  if (!graphilePaid() || process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  if (!paidId.test(recordId)) throw new Error('Invalid paid notification job')
  // The read-only projection includes all live captures and the current
  // order total. Reuse receiptContact and the authoritative native status.
  return processPaidNotifications(pool,workerReaders(pool).invoice,undefined,recordId)
}

async function processPaidNotifications(pool:Pool,loadOrder:(id:string)=>Promise<Row>,
  logger?:{warn(message:string):void},recordId?:string) {
  const environment=notificationTargets().environment
  return drainMailOutbox(pool,{prefix:'paid-notification',environment,logger,recordId,scheduleRetry:queuePaid,
    deliver:transmitNotification,
    onSettled:async(tx,{key,payload,patch,attempts})=>{
      if (!payload.order_id || !payload.order_no) return
      try {
        let belongsToInvoice = isD4uInvoiceId(payload.order_id)
        if (!belongsToInvoice) {
          const { rows } = await tx.query(
            `SELECT 1 FROM d4u_content_record
              WHERE key = $1 AND payload->>'order_id' = $2 AND deleted_at IS NULL
              LIMIT 1`,
            ['invoice:' + String(payload.order_no), String(payload.order_id)],
          )
          belongsToInvoice = rows.length > 0
        }
        if (!belongsToInvoice) return
        const state = String(patch.state ?? 'unknown')
        await recordInvoiceAuditBestEffort(tx, {
          invoiceId: String(payload.order_id),
          invoiceNumber: String(payload.order_no),
          source: 'payment_notification',
          operation: state.toUpperCase(),
          actor: 'payment_notification',
          beforeValue: {
            invoice_id: String(payload.order_id),
            order_id: String(payload.order_id),
            order_no: String(payload.order_no),
            channel: payload.channel ?? null,
            state: 'sending',
          },
          afterValue: {
            invoice_id: String(payload.order_id),
            order_id: String(payload.order_id),
            order_no: String(payload.order_no),
            channel: payload.channel ?? null,
            queue: payload.channel === 'queue' ? (payload.queue ?? null) : null,
            state,
            attempts,
            sent_at: patch.sent_at ?? null,
            last_error: patch.last_error ?? null,
          },
          eventKey: `paid-notify-audit:${key}:${state}:a${attempts}`,
        }, { label: 'paid-notification:settled' })
      } catch (error) {
        const code = (error as { code?: string })?.code ?? 'error'
        console.warn(`[paid-notifications] Best-effort audit skipped: ${code}`)
      }
    },
    verify:async p=>{
      if(p.channel===retryChannel) return prepareCustomerRetry(pool,p)
      if (['klarna_approved_email','klarna_failed_email','afterpay_approved_email','afterpay_failed_email'].includes(p.channel))
        return await installmentNoticeCurrent(pool,p) ? null : p.channel.startsWith('klarna_') ? 'KLARNA_STATUS_CHANGED' : 'AFTERPAY_STATUS_CHANGED'
      if (p.self_serve_tranche_id) return verifySelfServe(pool,p)
      // Recheck the live link even for old envelopes missing custom metadata.
      let row: Row
      if (isD4uInvoiceId(p.order_id)) {
        const inv = await findD4uInvoiceById(pool, p.order_id)
        if (!inv) throw new Quarantine('ORDER_NOT_FOUND')
        if (p.channel === 'on_hold_email') return await holdStillActive(pool, p) ? null : 'HOLD_ENDED'
        row = {
          order_kind: 'invoice',
          order_status: inv.status === 'canceled' ? 'cancelled' : inv.completed_at ? 'completed' : 'active',
          native_status: inv.status === 'canceled' ? 'canceled' : inv.completed_at ? 'completed' : 'pending',
          display_id: String(inv.display_id),
          payment_status: inv.status === 'paid' && inv.captured_cents >= inv.amount_cents ? 'settled' : inv.status,
          refund_status: inv.refunded_cents > 0 && inv.refunded_cents >= inv.captured_cents ? 'full' : inv.refunded_cents > 0 ? 'partial' : 'none',
          priced: true,
          busy_id: null,
          reasons: ['INVOICE_MANUAL'],
          currency_code: inv.currency_code,
          minor_digits: 2,
          total: inv.amount_cents,
        }
      } else {
        row=await authoritativeOrder(pool,p.order_id,internalAccess)
      }
      if (row.order_kind==='custom') return 'CUSTOM_ORDER_FORBIDDEN'
      if (p.channel==='on_hold_email') return await holdStillActive(pool,p) ? null : 'HOLD_ENDED'
      if (p.channel!=='customer_email') {
        if (!p.payload?.transaction_id || p.payload.order_no!==row.display_id) throw new Quarantine('INVALID_PAID_PAYLOAD')
        if (p.channel==='email') {
          const reason=await installmentApprovalSuppression(pool,p)
          if (reason) return reason
        }
        // Use the order center's verified kind even for queued v1.0 messages. Keep attribution separate.
        if (p.channel==='queue') p.payload=verifiedPaidEvent(p.payload,row)
        return null
      }
      if (row.order_status==='cancelled') return 'ORDER_CANCELLED'
      if (row.refund_status==='full') return 'FULL_REFUND'
      if (!row.priced || row.payment_status!=='settled' || row.refund_status!=='none' ||
          row.reasons.some((reason:string)=>reason!=='INVOICE_MANUAL') || row.busy_id) return 'LEDGER_REVIEW'
      const order=await loadOrder(p.order_id)
      if (['canceled','cancelled'].includes(order.status ?? row.native_status)) return 'ORDER_CANCELLED'
      try {
        const frozen=await receiptContact(pool,order)
        if (frozen.session_id!==p.session_id || frozen.payment_version!==p.payment_version ||
            customerPaidRecipient(frozen.order)!==p.recipient) return 'RECIPIENT_CHANGED'
      } catch (error) {
        if (error instanceof Quarantine) return error.message
        throw error
      }
      return null
    }})
}

async function paidReconcileSourceSql(conn: Pool) {
  const [hasD4u, hasUnified] = await Promise.all([
    hasD4uInvoiceTable(conn),
    hasUnifiedPayments(conn),
  ])
  const d4uBranch = hasD4u ? `
      UNION ALL
      SELECT di.id, di.created_at, greatest(di.updated_at, u.updated_at)::text AS revision
      FROM public.d4u_invoice di
      JOIN d4u_payment_intent u ON u.id = di.paid_intent_id AND u.business_env = di.business_env
      WHERE di.business_env = $1 AND di.deleted_at IS NULL
        AND di.status = 'paid' AND di.captured_cents >= di.amount_cents
        AND u.status = 'settled' AND di.paid_at >= $5::timestamptz
        AND (NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||di.id||':email' AND r.deleted_at IS NULL)
        OR NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||di.id||':queue' AND r.deleted_at IS NULL)
        OR (((di.paid_at >= $6::timestamptz AND di.paid_provider_id=ANY($7::text[]))
           OR (di.paid_at >= $8::timestamptz AND di.paid_provider_id=ANY($9::text[])))
          AND NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||di.id||':customer_email' AND r.deleted_at IS NULL)))` : ''
  const legacyDirectBranch = hasUnified ? `
      UNION ALL
      SELECT o.id, o.created_at, greatest(o.updated_at, u.updated_at)::text AS revision
      FROM d4u_payment_intent u
      JOIN "order" o ON o.id = u.target_id AND o.deleted_at IS NULL
      JOIN d4u_content_record inv ON inv.key = 'invoice:' || o.display_id AND inv.deleted_at IS NULL
        AND inv.payload->>'order_id' = o.id
      WHERE u.business_env = $1 AND u.target_type = 'invoice'
        AND u.status = 'settled' AND u.posting_session_id IS NULL
        AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id = o.id)
        AND coalesce(u.captured_at, u.settled_at) >= $5::timestamptz
        AND ${ordinaryOrderSql}
        AND (NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||o.id||':email' AND r.deleted_at IS NULL)
        OR NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||o.id||':queue' AND r.deleted_at IS NULL)
        OR (((coalesce(u.captured_at, u.settled_at) >= $6::timestamptz AND u.provider_id=ANY($7::text[]))
           OR (coalesce(u.captured_at, u.settled_at) >= $8::timestamptz AND u.provider_id=ANY($9::text[])))
          AND o.status::text NOT IN ('canceled','cancelled')
          AND NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||o.id||':customer_email' AND r.deleted_at IS NULL)))` : ''
  return `SELECT o.id,o.created_at,greatest(o.updated_at,max(p.updated_at))::text AS revision
      FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id
      JOIN "order" o ON o.id=l.order_id AND o.deleted_at IS NULL
      WHERE ${ordinaryOrderSql} AND l.deleted_at IS NULL AND p.deleted_at IS NULL AND p.captured_at >= $5::timestamptz
      AND (NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||l.order_id||':email' AND r.deleted_at IS NULL)
      OR NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||l.order_id||':queue' AND r.deleted_at IS NULL)
      OR (((p.captured_at >= $6::timestamptz AND p.provider_id=ANY($7::text[]))
         OR (p.captured_at >= $8::timestamptz AND p.provider_id=ANY($9::text[])))
        AND o.status::text NOT IN ('canceled','cancelled')
        AND NOT EXISTS(SELECT 1 FROM d4u_content_record r WHERE r.key='paid-notification:'||$1||':'||l.order_id||':customer_email' AND r.deleted_at IS NULL)))
      GROUP BY o.id,o.created_at,o.updated_at${d4uBranch}${legacyDirectBranch}`
}

export async function reconcilePaidNotifications(scope:any) {
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) throw new Error('Notification start time is required')
  const customer=customerEmailCutoff()
  const installment=await installmentMailStart(db(),notificationTargets().environment)
  const sourceSql = await paidReconcileSourceSql(db())
  try {
    return await scanNotifications(db(),'paid',sourceSql,[cutoff,customer===null?null:new Date(customer).toISOString(),CUSTOMER_EMAIL_PROVIDERS,
        new Date(installment).toISOString(),plans.map(p=>p.id)],
      async row=>{
        if (await enqueuePaidOrder(scope,row.id)===false) throw new Quarantine('CAPTURE_NOT_VERIFIABLE')
      },scope.resolve('logger'))
  } finally {
    try {
      try { await reconcileSelfServe(db(),cutoff,scope.resolve('logger')) }
      finally { await enqueueInvoiceHolds(db()); await enqueueInstallmentNotices(db()) }
    }
    finally {
      if (graphilePaid()) await repairPaidJobs(db(),notificationTargets().environment)
      else await drainPaidNotifications(scope)
    }
  }
}

export async function reconcilePaidNotificationsWorker(pool:Pool,logger:{warn(message:string):void}=console) {
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') return
  const cutoff=process.env.PAID_NOTIFICATIONS_START_AT
  if (!cutoff || !Number.isFinite(Date.parse(cutoff))) throw new Error('Notification start time is required')
  const customer=customerEmailCutoff()
  const installment=await installmentMailStart(pool,notificationTargets().environment)
  const sourceSql = await paidReconcileSourceSql(pool)
  try {
    return await scanNotifications(pool,'paid',sourceSql,[cutoff,customer===null?null:new Date(customer).toISOString(),CUSTOMER_EMAIL_PROVIDERS,
        new Date(installment).toISOString(),plans.map(p=>p.id)],
      async row=>{
        if (await enqueuePaidOrder(null,row.id,pool)===false) throw new Quarantine('CAPTURE_NOT_VERIFIABLE')
      },logger)
  } finally {
    try {
      try { await reconcileSelfServe(pool,cutoff,logger) }
      finally { await enqueueInvoiceHolds(pool); await enqueueInstallmentNotices(pool) }
    }
    finally {
      if (graphilePaid()) await repairPaidJobs(pool,notificationTargets().environment)
      else await processPaidNotifications(pool,workerReaders(pool).invoice,logger)
    }
  }
}
