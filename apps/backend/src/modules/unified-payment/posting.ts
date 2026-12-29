import { isDeepStrictEqual } from 'node:util'
import type { Row } from '../customization/store'
import { AsyncLocalStorage } from 'node:async_hooks'
import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules, PaymentSessionStatus } from '@medusajs/framework/utils'
import type { Pool } from 'pg'
import { formatCentsToMajorString } from '../../shared/contracts'
import { minorUnits } from '../payment-shared/money-amount'
import { businessEnvironment } from '../payment-shared/environment'
import { PaymentError, type Intent } from './types'
import { blockingLegacyReceiptSql, intent, transaction } from './store'

// The Payment Module calls deletePayment before deleting its session. A
// server-only scope permits precisely the prechecked provider/data pair,
// never a flag supplied via Store API. Unknown providers cannot enter it.
const retiring=new AsyncLocalStorage<Row>()
export function localRetirement(provider:string,data:unknown) {
  const session=retiring.getStore()
  if (!session) return false
  if (session.provider_id!==provider || !isDeepStrictEqual(session.data,data) ||
      (session.data?.binding && session.data.binding.session_id!==session.id))
    throw new PaymentError('LEGACY_PAYMENT_IN_PROGRESS')
  return true
}
export async function retireCartSessions(scope:MedusaContainer,sessions:Row[]) {
  const supported=['pp_paypal_paypal','pp_oceanpayment_oceanpayment','pp_oceanpayment-applepay_oceanpayment',
    'pp_oceanpayment-klarna_oceanpayment','pp_oceanpayment-afterpay_oceanpayment','pp_system_default']
  if (sessions.some(s=>!supported.includes(s.provider_id))) throw new PaymentError('LEGACY_PAYMENT_IN_PROGRESS')
  const service=scope.resolve(Modules.PAYMENT)
  if (!sessions.some(s=>s.probe)) {
    for (const s of sessions) await retiring.run(s,()=>service.deletePaymentSession(s.id))
    return
  }
  // In this Medusa release deletePaymentSession calls the provider and then
  // physically deletes the row. Keep the binding for late notifications.
  // Check the whole batch before the module's single provider-free soft delete.
  for (const s of sessions) await retiring.run(s,async()=>{
    const live=await service.retrievePaymentSession(s.id)
    if (live.authorized_at || live.status!==s.status || !localRetirement(live.provider_id,live.data))
      throw new PaymentError('LEGACY_PAYMENT_IN_PROGRESS')
  })
  await (service as unknown as {softDeletePaymentSessions(ids:string[]):Promise<unknown>})
    .softDeletePaymentSessions(sessions.map(s=>s.id))
}

// A PSP-free path through the region's existing provider IDs. No proof goes in
// a Store request, workflow input or public session. The durable mapping alone
// cannot activate this branch. It also requires a live server-only lease.
export const postingContext=new AsyncLocalStorage<{pool:Pool; row:Intent; collection:string}>()

export async function localPosting(data:Record<string,unknown>,provider:string,stage:'init'|'authorize'|'capture',
  amount?:unknown,currency?:string) {
  const context=postingContext.getStore()
  const session=String(data.session_id)
  if (!context || !session.startsWith('payses_') || data.unified_posting!==context.row.id ||
      context.row.provider_id!==provider || (stage==='init' &&
        (minorUnits(amount)!==BigInt(context.row.amount_cents)||currency?.toLowerCase()!==context.row.currency_code)))
    throw new PaymentError('INVALID_POSTING')
  const {pool,row,collection}=context
  const {rows}=await pool.query(`SELECT 1 FROM d4u_payment_intent u
    JOIN d4u_payment_gateway_evidence e ON e.business_env=u.business_env AND e.psp_transaction_id=u.provider_payment_id
      AND e.gateway_family=CASE WHEN u.channel='paypal' THEN 'paypal' ELSE 'ocean' END
      AND e.target_ref=u.target_id AND e.target_type=CASE WHEN u.target_type='cart' THEN 'storefront_checkout' ELSE 'invoice' END
      AND e.amount_minor=u.amount_cents AND e.currency_code=u.currency_code AND e.allocation_status='allocated'
    JOIN payment_collection c ON c.id=$4 AND c.deleted_at IS NULL AND c.amount*100=u.amount_cents
      AND lower(c.currency_code)=u.currency_code
    JOIN payment_session s ON s.id=$5 AND s.payment_collection_id=c.id AND s.deleted_at IS NULL
      AND s.provider_id=u.provider_id AND s.amount=c.amount AND lower(s.currency_code)=u.currency_code
    WHERE u.business_env=$1 AND u.id=$2 AND u.recovery_lease_token=$3 AND u.recovery_lease_until>now()
      AND u.status='captured_pending_fulfillment' AND u.provider_id=$6
      AND ((u.target_type='cart' AND EXISTS (SELECT 1 FROM cart_payment_collection l WHERE l.cart_id=u.target_id
        AND l.payment_collection_id=c.id AND l.deleted_at IS NULL)) OR
        (u.target_type='invoice' AND EXISTS (SELECT 1 FROM order_payment_collection l WHERE l.order_id=u.target_id
        AND l.payment_collection_id=c.id AND l.deleted_at IS NULL)))
      AND CASE WHEN $7 THEN e.session_id=u.intent_no AND u.posting_session_id IS NULL
        ELSE e.session_id=s.id AND u.posting_session_id=s.id AND u.posting_collection_id=c.id END`,
    [businessEnvironment(),row.id,row.recovery_lease_token,collection,session,provider,stage==='init'])
  if (rows.length!==1) throw new PaymentError('INVALID_POSTING')
  const invoice=row.target_type==='invoice'
  return {id:session,status:stage==='init'?PaymentSessionStatus.PENDING:
      // completeCartWorkflow may compensate an authorization. Never expose
      // captured_at to its refund step. Capture locally only after it returns.
      stage==='authorize'?PaymentSessionStatus.AUTHORIZED:PaymentSessionStatus.CAPTURED,
    data:{unified_posting:row.id,session_id:session,
      ...(invoice && {invoice_payment_version:row.plan_json.paymentVersion,invoice_number:row.target_display_ref}),
      ...(row.channel==='paypal' && row.provider_session_id && {binding:{order_id:row.provider_session_id}}),
      [row.channel==='paypal'?'capture_id':'ocean_payment_id']:row.provider_payment_id}}
}

export async function postLocally<T>(scope:MedusaContainer,pool:Pool,row:Intent,collection:string,
  run:(session:string)=>Promise<T>) {
  return postingContext.run({pool,row,collection},async()=>{
    const service=scope.resolve(Modules.PAYMENT)
    const sessions=await service.listPaymentSessions({payment_collection_id:collection})
    const matching=sessions.filter(s=>s.data?.unified_posting===row.id && s.provider_id===row.provider_id)
    const foreign=sessions.filter(s=>s.id!==matching[0]?.id)
    if (matching.length>1 || (row.posting_session_id && matching[0]?.id!==row.posting_session_id) ||
        foreign.some(s=>row.target_type==='cart' || s.authorized_at || !['error','canceled'].includes(s.status) ||
          s.data?.capture_id || s.data?.ocean_payment_id || s.data?.authorization_id || s.data?.unified_posting) ||
        (foreign.length && (await pool.query(`SELECT 1 FROM unnest($1::text[]) AS other(id)
          WHERE EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$2 AND session_id=other.id)
          OR EXISTS (SELECT 1 FROM d4u_content_record r WHERE r.deleted_at IS NULL AND ${blockingLegacyReceiptSql('other.id','r')})
          LIMIT 1`,[foreign.map(s=>s.id),row.business_env])).rows.length))
      throw new PaymentError('POSTING_SESSION_CONFLICT')
    // Unlike createPaymentSessionsWorkflow, this service call never deletes a
    // legacy invoice's other sessions. Recover a crash after create by mapping.
    const session=matching[0]??await service.createPaymentSession(collection,{
      provider_id:row.provider_id,currency_code:row.currency_code,amount:formatCentsToMajorString(Number(row.amount_cents)),
      data:{unified_posting:row.id},
    })
    await transaction(pool,async db=>{
      const live=await intent(db,row.id,true)
      if (live.recovery_lease_token!==row.recovery_lease_token || live.status!=='captured_pending_fulfillment')
        throw new Error('Posting lease lost')
      if (live.posting_session_id===session.id && live.posting_collection_id===collection) return
      if (live.posting_session_id) throw new PaymentError('POSTING_SESSION_CONFLICT')
      const {rows}=await db.query(`UPDATE d4u_payment_gateway_evidence e SET session_id=$3,note=$2,updated_at=now()
        FROM payment_session s WHERE e.business_env=$1 AND e.session_id=$2 AND e.psp_transaction_id=$4
        AND e.allocation_status='allocated' AND s.id=$3 AND s.payment_collection_id=$5 AND s.deleted_at IS NULL
        AND s.provider_id=$6 AND s.data->>'unified_posting'=$7 AND s.amount*100=e.amount_minor
        AND lower(s.currency_code)=e.currency_code RETURNING e.session_id`,
        [row.business_env,row.intent_no,session.id,row.provider_payment_id,collection,row.provider_id,row.id])
      if (rows.length!==1) throw new PaymentError('POSTING_EVIDENCE_CONFLICT')
      const mirror=await db.query(`INSERT INTO d4u_payment_contact
        (business_env,session_id,collection_id,target_type,target_id,provider_id,payment_version,contact_json)
        SELECT business_env,$3,$4,target_type,target_id,provider_id,payment_version,contact_json FROM d4u_payment_contact
        WHERE business_env=$1 AND session_id=$2 AND target_id=$5 AND provider_id=$6 RETURNING session_id`,
        [row.business_env,row.intent_no,session.id,collection,row.target_id,row.provider_id])
      if (!mirror.rows.length) throw new PaymentError('POSTING_CONTACT_CONFLICT')
      await db.query('UPDATE d4u_payment_intent SET posting_session_id=$2,posting_collection_id=$3 WHERE id=$1',
        [row.id,session.id,collection])
    })
    return run(session.id)
  })
}
