import { minimalOceanReceipt } from '../oceanpayment/protocol'
import type { Connection, Row } from '../customization/store'
import { accountDatabase } from '../customer-account/database'
import { notifyInvoiceHold } from '../../lib/invoice-hold-email'
import { plans } from '../oceanpayment/installments'
import { notifyInstallmentChange } from '../../lib/klarna-notifications'
import { businessEnvironment } from './environment'
import { extendClearingWindow } from '../storefront-checkout/holds'
import { applyCheckoutReceipt } from '../storefront-checkout/receipts'
import { database } from './security'
import { minorUnits } from './money-amount'
import { recordEvidence, type GatewayFamily } from './evidence'
import { installmentApproved, installmentApprovedSql, oceanCapturedSql, oceanDeclinedSql, oceanFinality } from './ocean-finality'

type Binding = Record<string,string>

// Retain the first terminal receipt for the provider's status API. Independent
// successful transaction IDs are recorded separately, even on a reused session.
async function saveOcean(db: Connection, fields: Row, session: string, verifiedCode?:string) {
  const {rows:[saved]} = await db.query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at)
    VALUES ($1,$2,$3,NOW(),NOW()) ON CONFLICT (key) WHERE deleted_at IS NULL DO UPDATE SET
    payload=CASE WHEN ${oceanCapturedSql('d4u_content_record.payload','$4')}
      OR (${oceanDeclinedSql('d4u_content_record.payload','$4')} AND EXCLUDED.payload->>'payment_status'='-1')
      OR (EXCLUDED.payload->>'payment_status'='-1' AND d4u_content_record.payload->>'payment_status'='-1'
        AND EXISTS (SELECT 1 FROM payment_session prior WHERE prior.id=$4
          AND ${installmentApprovedSql('d4u_content_record.payload','prior')}))
      THEN d4u_content_record.payload
      ELSE EXCLUDED.payload END,updated_at=NOW() RETURNING payload`,
    ['ocean_'+session,'ocean-receipt:'+session,JSON.stringify(minimalOceanReceipt(fields,verifiedCode)),session])
  return saved.payload
}

export async function recordOceanNotice(url: string, binding: Binding, fields: Row, verifiedCode?:string) {
  if (oceanFinality('notification',fields,binding)==='captured')
    return recordNativeCapture(url,binding,'ocean',fields.payment_id,fields,verifiedCode)
  await accountDatabase(database(url)).run(work=>work.transaction(async db=>{
    // An approval can predate this release. Only look at the same session
    // when a new, verified decline is about to replace its current receipt.
    const plan = plans.find(p=>p.method===binding.method)
    const previous = plan && oceanFinality('notification',fields,binding)==='declined'
      ? (await db.query('SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL FOR UPDATE',
        ['ocean-receipt:'+binding.session_id])).rows[0]?.payload : undefined
    const saved = await saveOcean(db,fields,binding.session_id,verifiedCode)
    // Persist the fact that this specific trade was approved before a later
    // failure replaces its receipt. Never create capture evidence here.
    const approval=previous??saved
    if (plan && String(approval.payment_status)==='-1' &&
        installmentApproved(binding.session_id,plan.id,binding,approval)) {
      if (binding.attempt_ref && saved.payment_status==='-1') await extendClearingWindow(db,binding.attempt_ref,binding.session_id)
      await db.query(`INSERT INTO d4u_content_record(id,key,payload,created_at,updated_at)
        VALUES($1,$2,$3,now(),now()) ON CONFLICT(key) WHERE deleted_at IS NULL DO NOTHING`,
        [plan.method.toLowerCase()+'_approval_'+binding.session_id,plan.method.toLowerCase()+'-approval:'+binding.session_id,JSON.stringify({
          session_id:binding.session_id,payment_id:binding.trade_id,environment:businessEnvironment(),
          order_number:approval.order_number,amount:binding.amount,currency:binding.currency,attempt_ref:binding.attempt_ref,
        })])
    }
    if (binding.attempt_ref && oceanFinality('notification',saved,binding)==='declined')
      await applyCheckoutReceipt(db,binding.attempt_ref,binding.session_id,false)
  }))
  if (plans.some(p=>p.method===binding.method)) await notifyInstallmentChange(database(url),binding.session_id)
  if (!binding.attempt_ref && binding.trade_id && String(fields.payment_status)==='-1')
    await notifyInvoiceHold(database(url),binding.session_id)
  return false
}

export async function recordNativeCapture(url: string, binding: Binding, family: GatewayFamily, id: string, fields?: Row, verifiedCode?:string) {
  return accountDatabase(database(url)).run(work=>work.transaction(async db=>{
    const session = binding.session_id
    // Resolve the target from server-owned links. Retired sessions still
    // identify late debits, but cannot authorize a replacement session.
    const {rows:[live]} = await db.query(`SELECT s.payment_collection_id,s.deleted_at,
      coalesce(a.cart_id,c.cart_id) AS cart_id, a.attempt_ref, i.payload->>'order_id' AS invoice_id
      FROM payment_session s
      LEFT JOIN d4u_storefront_checkout_attempt a ON a.payment_session_id=s.id AND a.payment_collection_id=s.payment_collection_id
      LEFT JOIN cart_payment_collection c ON c.payment_collection_id=s.payment_collection_id
      LEFT JOIN d4u_content_record i ON i.key='invoice:'||(s.data->>'invoice_number') AND i.deleted_at IS NULL
        AND i.payload->>'payment_collection_id'=s.payment_collection_id WHERE s.id=$1`,[session])
    const target = live ?? (await db.query(`SELECT payment_collection_id,cart_id,attempt_ref,true AS deleted_at
      FROM d4u_storefront_checkout_attempt WHERE payment_session_id=$1 AND gateway_binding IS NOT NULL`,[session])).rows[0]
    if (!target || (binding.attempt_ref && target.attempt_ref!==binding.attempt_ref)) throw new Error('Payment target mismatch')
    const targetRef = target.invoice_id ?? target.cart_id ?? target.payment_collection_id
    const {rows:[prior]} = await db.query(`SELECT p.payment_session_id,p.data->>'capture_id' AS paypal,
      coalesce(p.data->>'ocean_payment_id',r.payload->>'payment_id') AS ocean FROM payment p
      JOIN payment_session s ON s.id=p.payment_session_id
      LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||s.id AND r.deleted_at IS NULL
      WHERE s.payment_collection_id=$1 AND p.captured_at IS NOT NULL AND p.deleted_at IS NULL LIMIT 1`,[target.payment_collection_id])
    const old = fields ? (await db.query(`SELECT payload FROM d4u_content_record
      WHERE key=$1 AND deleted_at IS NULL`,['ocean-receipt:'+session])).rows[0]?.payload : undefined
    const settledCart = target.cart_id && (await db.query(`SELECT 1 FROM d4u_storefront_checkout_attempt
      WHERE cart_id=$1 AND state='completed' AND payment_session_id IS NOT NULL AND payment_session_id<>$2
        AND deleted_at IS NULL LIMIT 1`,[target.cart_id,session])).rows.length>0
    const extra = !!settledCart || !!(prior && (prior.payment_session_id!==session || prior[family] && prior[family]!==id)) ||
      (oceanFinality('notification',old,binding)==='captured' && old.payment_id!==id)
    const status = await recordEvidence(db,{family,id,session,targetType:target.invoice_id?'invoice':'storefront_checkout',
      targetRef,amount:minorUnits(binding.amount),currency:binding.currency,extra})
    if (status!=='allocated') return false
    if (fields) await saveOcean(db,fields,session,verifiedCode)
    if (binding.attempt_ref && !await applyCheckoutReceipt(db,binding.attempt_ref,session,true)) return false
    return !target.deleted_at
  }))
}
