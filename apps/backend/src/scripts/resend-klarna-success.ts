import { createHash, randomUUID } from 'node:crypto'
import type { ExecArgs } from '@medusajs/framework/types'
import type { Connection } from '../modules/customization/store'
import { KLARNA_PROVIDER } from '../modules/payment-shared/ocean-finality'
import { database } from '../modules/payment-shared/security'
import { ordinaryOrderSql } from '../lib/custom-native-order'
import { deliverNotification } from '../lib/paid-notifications'
import { notificationKey, notificationTargets } from '../lib/payment-notification-outbox'

const digest=(value:string)=>createHash('sha256').update(value).digest('hex')

// Explicit single-order operation only. Reuse the already-rendered, suppressed
// internal mail. Never reset the original approval or enqueue a payment event.
export async function resendKlarnaSuccess(db:Connection, number:string, mode:'preview'|'send-internal') {
  if (!/^[1-9]\d{0,17}$/.test(number) || !['preview','send-internal'].includes(mode))
    throw new Error('One order number and an explicit action required')
  const targets=notificationTargets()
  const {rows}=await db.query(`SELECT o.id, p.payment_session_id AS session, n.payload AS success, a.payload AS approval
    FROM "order" o
    JOIN order_payment_collection l ON l.order_id=o.id AND l.deleted_at IS NULL
    JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
    JOIN payment p ON p.payment_collection_id=pc.id AND p.deleted_at IS NULL
    JOIN d4u_content_record n ON n.key='paid-notification:'||$2||':'||o.id||':email' AND n.deleted_at IS NULL
    JOIN d4u_content_record a ON a.key='paid-notification:'||$2||':'||o.id||':klarna_approved_email:'||p.payment_session_id
      AND a.deleted_at IS NULL
    WHERE o.display_id=$1 AND o.deleted_at IS NULL AND o.status::text NOT IN ('canceled','cancelled')
      AND ${ordinaryOrderSql} AND o.metadata->>'is_invoice'='true'
      AND p.provider_id=$3 AND p.captured_at IS NOT NULL AND p.canceled_at IS NULL
      AND p.data->>'ocean_payment_id'=n.payload#>>'{payload,transaction_id}'
      AND p.amount=pc.amount AND pc.amount>0 AND pc.captured_amount=pc.amount AND pc.refunded_amount=0
      AND pc.amount::numeric=(n.payload#>>'{payload,amount}')::numeric AND pc.currency_code=o.currency_code
      AND NOT EXISTS (SELECT 1 FROM refund r WHERE r.payment_id=p.id AND r.deleted_at IS NULL)
    LIMIT 2`,[number,targets.environment,KLARNA_PROVIDER])
  if (rows.length!==1) throw new Error('One fully captured, unrefunded Klarna invoice required')
  const {id,session,success,approval}=rows[0]
  const key=notificationKey(targets.environment,id,'email')
  const approvedKey=notificationKey(targets.environment,id,'klarna_approved_email:'+session)
  if (!session || [success,approval].some(m=>m.order_id!==id || m.order_no!==number || m.session_id!==session ||
      m.environment!==targets.environment || m.email!==targets.email || m.recipient || m.queue!==targets.queue) ||
      approval.channel!=='klarna_approved_email' || approval.message_id!==digest(approvedKey) ||
      approval.state!=='sent' || approval.receipt?.accepted!==true ||
      !approval.email_body?.html?.includes('Klarna payment approved') || approval.email_body.html.includes('Shipping Address') ||
      success.channel!=='email' || success.message_id!==digest(key) || success.state!=='suppressed' ||
      success.last_error!=='KLARNA_APPROVAL_NOTIFIED' || success.sent_at || success.receipt ||
      !success.payload?.shipping?.address1 || !success.payload?.billing?.address1 ||
      success.email_body?.subject!==`Order Pay Success#${number}` ||
      !['Shipping Address','Shipping Phone','Billing Address','Billing Phone'].every(s=>success.email_body.html?.includes(s)))
    throw new Error('Expected a sent short approval and its suppressed complete internal success mail')
  const auditKey='klarna-mail-correction:'+targets.environment+':'+success.message_id
  const message_id=digest(auditKey)
  if (mode==='preview') {
    const {rows:[prior]}=await db.query("SELECT payload->>'state' AS state FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",[auditKey])
    return {order_no:number,state:prior?.state==='rejected' ? 'eligible' : prior?.state ?? 'eligible'}
  }
  if (process.env.PAID_NOTIFICATIONS_ENABLED!=='true') throw new Error('Internal notifications are disabled')
  // Reserve a unique attempt before SMTP. An ambiguous or interrupted send is
  // never retried automatically, even if the operator runs the command again.
  const audit={order_no:number,environment:targets.environment,message_id,original:success.message_id,state:'sending'}
  // A definite SMTP rejection means no acceptance. An explicit operator retry
  // may reclaim only that state, with the same recipient, message and audit ID.
  const claim=await db.query(`INSERT INTO d4u_content_record AS a(id,key,payload,created_at,updated_at)
    VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO UPDATE
    SET payload=a.payload||excluded.payload,updated_at=now()
    WHERE a.payload->>'state'='rejected' AND a.payload->>'message_id'=excluded.payload->>'message_id'
      AND a.payload->>'original'=excluded.payload->>'original' AND a.payload->>'order_no'=excluded.payload->>'order_no'
    RETURNING id`,
    ['correction_'+randomUUID(),auditKey,JSON.stringify(audit)])
  if (!claim.rows.length) throw new Error('Correction already claimed. Check the existing delivery record.')
  const update=(patch:object)=>db.query(`UPDATE d4u_content_record SET payload=payload||$2::jsonb,updated_at=now()
    WHERE id=$1 AND payload->>'state'='sending' RETURNING id`,[claim.rows[0].id,JSON.stringify(patch)])
  const {subject,html}=success.email_body
  let receipt
  try {
    receipt=await deliverNotification({...targets,channel:'email',message_id,email_body:{subject,html}})
  } catch (error) {
    if (error instanceof Error && ['SMTP_RECIPIENT_REJECTED','SMTP_NOT_SUBMITTED'].includes(error.message))
      await update({state:'rejected',last_rejection_at:new Date().toISOString()})
    else await update({state:'unconfirmed'})
    throw error
  }
  const saved=await update({state:'sent',sent_at:new Date().toISOString(),receipt})
  if (!saved.rows.length) throw new Error('SMTP accepted mail but receipt could not be saved')
  return {order_no:number,state:'sent'}
}

export default async function run({container,args}:ExecArgs) {
  const [number,mode]=args
  if (args.length!==2 || (mode!=='preview' && mode!=='send-internal'))
    throw new Error('Expected ORDER_NUMBER and preview or send-internal')
  const result=await resendKlarnaSuccess(database(process.env.DATABASE_URL!),number,mode)
  container.resolve('logger').info(`Internal Klarna mail correction #${result.order_no} ${result.state}`)
}
