import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { ExecArgs } from '@medusajs/framework/types'
import type { Connection, Row } from '../modules/customization/store'
import { database } from '../modules/payment-shared/security'
import { installmentProvider } from '../modules/oceanpayment/installments'
import { ordinaryOrderSql } from '../lib/custom-native-order'
import { notificationKey, notificationTargets } from '../lib/payment-notification-outbox'
import { deliverNotification } from '../lib/paid-notifications'
import { verifySelfServe } from '../lib/self-serve-paid'
import { smtpFailure } from '../lib/mail-outbox'

const digest=(s:string)=>createHash('sha256').update(s).digest('hex')
const approvals=['klarna_approved_email','afterpay_approved_email']
const allowed=['email',...approvals]
type Mode='preview'|'record-delivery'|'send-confirmed-missing'

function validMail(row:Row,targets:ReturnType<typeof notificationTargets>,id:string,number:string) {
  const p=row.payload
  const suffix=p.channel==='email' ? p.self_serve_tranche_id : p.session_id
  return allowed.includes(p.channel) && (p.channel==='email'||!!suffix) &&
    row.key===notificationKey(targets.environment,id,p.channel+(suffix?':'+suffix:'')) &&
    p.order_id===id && p.order_no===number && p.message_id===digest(row.key) &&
    p.environment===targets.environment && p.email===targets.email && p.queue===targets.queue &&
    !p.recipient && !p.sent_at && !p.receipt && !p.lease &&
    typeof p.email_body?.subject==='string' && !!p.email_body.subject && !/[\r\n]/.test(p.email_body.subject) &&
    typeof p.email_body.html==='string' && !!p.email_body.html
}

// The approval and success mail are alternatives for the same payment.
// After capture, only the frozen success template describes the current state.
async function checkPayment(db:Connection,source:Row,success:Row) {
  const p=success.payload, original=source.payload
  if (!p.payload?.transaction_id || p.payload.order_no!==p.order_no) throw Error('Invalid payment snapshot')
  if (p.self_serve_tranche_id) {
    if (source.id!==success.id || await verifySelfServe(db,p)) throw Error('Tranche changed')
    return
  }
  const {rows}=await db.query(`SELECT p.provider_id,p.payment_session_id,
      coalesce(p.data->>'ocean_payment_id',p.data->>'capture_id') AS trade,
      p.amount=pc.amount AND pc.captured_amount=pc.amount AND pc.amount=$3::numeric AND pc.amount>0
      AND pc.refunded_amount=0 AND pc.currency_code=o.currency_code
      AND NOT EXISTS(SELECT 1 FROM refund r WHERE r.payment_id=p.id AND r.deleted_at IS NULL) AS settled
    FROM "order" o JOIN order_payment_collection l ON l.order_id=o.id AND l.deleted_at IS NULL
    JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
    JOIN payment p ON p.payment_collection_id=pc.id AND p.deleted_at IS NULL
    WHERE o.id=$1 AND o.display_id=$2 AND o.deleted_at IS NULL AND ${ordinaryOrderSql}
      AND o.status::text NOT IN ('canceled','cancelled','archived') AND NOT o.is_draft_order
      AND p.captured_at IS NOT NULL AND p.canceled_at IS NULL LIMIT 2`,[p.order_id,p.order_no,p.payload.amount])
  if (rows.length!==1 || !rows[0].settled || rows[0].trade!==p.payload.transaction_id)
    throw Error('One matching, fully captured, unrefunded payment required')
  const plan=installmentProvider(rows[0].provider_id)
  if (source.id!==success.id && (!plan || original.channel!==plan.method.toLowerCase()+'_approved_email' ||
      original.session_id!==p.session_id || p.session_id!==rows[0].payment_session_id || plan.woo!==p.payload.method ||
      p.state!=='suppressed' || p.last_error!==plan.method.toUpperCase()+'_APPROVAL_NOTIFIED' || p.recovery))
    throw Error('Approval and suppressed payment do not match')
}

// Operator attestation from the provider's delivery log. A missing SMTP ACK,
// an empty search alone, or stale evidence never authorizes a correction.
export async function reconcileInternalMail(db:Connection,number:string,original:string,mode:Mode,proof?:Row) {
  if (!/^[1-9]\d{0,17}$/.test(number) || !/^[a-f0-9]{64}$/.test(original) ||
      !['preview','record-delivery','send-confirmed-missing'].includes(mode)) throw Error('Invalid mail selector')
  const targets=notificationTargets()
  const {rows}=await db.query(`SELECT r.id,r.key,r.payload,r.updated_at,o.id AS order_id
    FROM "order" o JOIN d4u_content_record r ON starts_with(r.key,'paid-notification:'||$2||':'||o.id||':')
    WHERE o.display_id=$1 AND o.deleted_at IS NULL AND r.deleted_at IS NULL
      AND r.payload->>'channel'=ANY($3::text[]) LIMIT 101`,[number,targets.environment,allowed])
  const matches=rows.filter(r=>r.payload.message_id===original)
  if (matches.length!==1 || rows.length>100) throw Error('One internal mail required')
  const source=matches[0], p=source.payload
  if (!validMail(source,targets,source.order_id,number) ||
      !(p.state==='uncertain' && p.last_error==='SMTP_UNCONFIRMED' ||
        p.state==='failed' && ['SMTP_RECIPIENT_REJECTED','SMTP_NOT_SUBMITTED'].includes(p.last_error)))
    throw Error('Mail is not eligible for reconciliation')
  const replacement=digest('internal-mail-correction:'+targets.environment+':'+original)
  const summary={order_no:number,original,replacement,channel:p.channel,state:p.recovery?.state??p.state}
  if (mode==='preview') return summary
  const checked=Date.parse(proof?.checked_at), attempted=new Date(source.updated_at).getTime()
  if (!proof || proof.provider!=='feishu' || proof.order_no!==number || proof.original!==original ||
      proof.recipient!==targets.email || proof.subject!==p.email_body.subject ||
      !(checked>=attempted && checked<=Date.now() && Date.now()-checked<=15*60000))
    throw Error('Fresh matching provider evidence required')
  const audit={provider:'feishu',checked_at:new Date(checked).toISOString(),original}
  // Compare the entire snapshot, including any existing recovery. Never reset
  // the live job or let a worker reclaim an interrupted manual send.
  async function reserve(recovery:Row,success:Row=source) {
    const saved=await db.query(`UPDATE d4u_content_record r SET
        payload=jsonb_set(r.payload,'{recovery}',$3::jsonb),updated_at=now()
      WHERE r.id=$1 AND r.deleted_at IS NULL AND r.payload=$2::jsonb
        AND EXISTS(SELECT 1 FROM d4u_content_record s WHERE s.id=$4 AND s.payload=$5::jsonb AND s.deleted_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM d4u_content_record a WHERE a.key=$6 AND a.deleted_at IS NULL)
      RETURNING id`,[source.id,JSON.stringify(p),JSON.stringify(recovery),success.id,JSON.stringify(success.payload),
      'klarna-mail-correction:'+targets.environment+':'+success.payload.message_id])
    if (saved.rows.length!==1) throw Error('Mail changed or already claimed')
  }
  if (mode==='record-delivery') {
    const delivered=Date.parse(proof.delivered_at)
    if (p.recovery?.state==='delivered' || ![original,replacement].includes(proof.delivered_id) ||
        (p.recovery && proof.delivered_id!==p.recovery.message_id) ||
        proof.result!=='delivered_to_recipient_server' || !(delivered<=checked && delivered>=attempted-60000))
      throw Error('Recipient server confirmation required')
    await reserve({...p.recovery,...audit,state:'delivered',message_id:proof.delivered_id,delivered_at:new Date(delivered).toISOString()})
    return {...summary,state:'delivered'}
  }
  if (p.recovery || process.env.PAID_NOTIFICATIONS_ENABLED!=='true') throw Error('Already claimed or disabled')
  if (proof.result!=='confirmed_missing' || proof.subject_matches!==0 || proof.original_matches!==0 ||
      proof.replacement_matches!==0 || proof.alternative_matches!==0 || proof.controls_matched!==true ||
      !(checked-attempted>=30*60000 && Date.parse(proof.before)<attempted && Date.parse(proof.after)>attempted &&
        Date.parse(proof.after)<=checked)) throw Error('Missing or conflicting provider checks')
  const same=rows.filter(r=>r.payload.self_serve_tranche_id===p.self_serve_tranche_id)
  const success=same.find(r=>r.payload.channel==='email')
  if (!success || same.length!==(p.channel==='email'?1:2) || !validMail(success,targets,source.order_id,number) ||
      success.payload.email_body.subject!==proof.success_subject) throw Error('Missing or competing payment notice')
  await checkPayment(db,source,success)
  const recovery={...audit,message_id:replacement,template:success.payload.message_id,state:'sending',result:proof.result,
    before:new Date(proof.before).toISOString(),after:new Date(proof.after).toISOString(),started_at:new Date().toISOString()}
  await reserve(recovery,success)
  const save=async (patch:Row)=>{
    const saved=await db.query(`UPDATE d4u_content_record SET payload=jsonb_set(payload,'{recovery}',$3::jsonb),updated_at=now()
      WHERE id=$1 AND payload->'recovery'=$2::jsonb AND deleted_at IS NULL RETURNING id`,
      [source.id,JSON.stringify(recovery),JSON.stringify({...recovery,...patch})])
    if (!saved.rows.length) throw Error('Recheck the provider before any further action')
  }
  const {subject,html}=success.payload.email_body
  let receipt
  try {
    receipt=await deliverNotification({...targets,channel:'email',message_id:replacement,email_body:{subject,html}})
  } catch (error) {
    await save(smtpFailure(error)??{state:'uncertain',last_error:'DELIVERY_FAILED'})
    throw error
  }
  await save({state:'sent',sent_at:new Date().toISOString(),receipt})
  return {...summary,state:'sent'}
}

export default async function run({container,args}:ExecArgs) {
  const [order,original,mode,file]=args
  // Medusa's positional argument parser converts decimal order IDs to numbers.
  // Reject rounded values before matching the exact string in the frozen job.
  if (typeof order==='number' && !Number.isSafeInteger(order)) throw Error('Unsafe order number')
  const number=String(order)
  if (!['preview','record-delivery','send-confirmed-missing'].includes(mode) || args.length!==(mode==='preview'?3:4))
    throw Error('Expected ORDER ORIGINAL_HASH preview | record-delivery FILE | send-confirmed-missing FILE')
  let proof
  if (file) {
    try { proof=JSON.parse(readFileSync(file,'utf8')) }
    catch { throw Error('Cannot read provider evidence JSON') }
  }
  const result=await reconcileInternalMail(database(process.env.DATABASE_URL!),number,original,mode as Mode,proof)
  container.resolve('logger').info(JSON.stringify(result))
}
