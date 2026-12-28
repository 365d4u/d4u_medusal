import { isDeepStrictEqual } from 'node:util'
import { createCustomPaymentGateway, type PaymentIntent } from '../../adapters/custom-payment-gateway'
import { configuredPaymentOptions } from '../../lib/payment-connections'
import { isOceanInstallment } from '../customization/payment-provider'
import { paid, recovery } from '../customization/card-recovery'
import type { Connection, Row } from '../customization/store'
import { cancelOceanCheckout, retiredOcean } from '../oceanpayment/cancel-checkout'
import { oceanCheckoutMethod } from '../oceanpayment/checkout-binding'
import { PayPalClient, unpaidPayPalOrder } from '../paypal/client'
import { decimal } from '../payment-shared/money-amount'
import { PaymentError } from './types'

export const blocked = ():never => { throw new PaymentError('LEGACY_PAYMENT_IN_PROGRESS') }
export type LegacyBatch = { native: Row[]; custom: PaymentIntent[] }
export type Cutover = { started:number; retireSessions?: (sessions:Row[])=>Promise<void>; proof?: LegacyBatch }

// Compare the entire batch, including the original signed binding, attempt,
// row versions and selected resources. Never extend an old proof to a new row.
export function needsProbe(batch:LegacyBatch,cutover?:Cutover) {
  if (cutover?.proof) {
    if (!isDeepStrictEqual(batch,cutover.proof)) blocked()
    return false
  }
  if (!batch.custom.length && !batch.native.some(s=>s.probe)) return false
  if (!cutover) blocked()
  return true
}

const nonSuccessWebhook = (i:PaymentIntent,r:ReturnType<typeof recovery>) =>
  i.status==='failed' || ['confirmed_failed_or_closed','signed_no_order','unapproved','paypal_not_found'].includes(r.classification??'')

export function eligibleLegacyIntent(i:PaymentIntent) {
  const r=recovery(i)
  if (i.publishing || paid(i) || i.capture_lease_until || i.protected || r.authorized || r.manual_review ||
      r.authorized_trades?.length || r.clearing_until || (r.webhook_seen && !nonSuccessWebhook(i,r)) ||
      r.classification==='captured' || i.failure_code==='TARGET_NOT_PAYABLE') return false
  if (!i.provider_session_id) {
    // Newly inserted and timed-out but dispatched rows are not orphans.
    return (i.status==='created' || i.status==='failed') && i.stale && !i.gateway_session_json
  }
  return ['created','pending_gateway','pending','awaiting_customer','expired','failed'].includes(i.status)
}

async function nativeUnpaid(client:PayPalClient,s:Row) {
  const data=s.data
  const b=data?.binding
  if (s.provider_id==='pp_paypal_paypal' && !b && !data?.seal) {
    // An interrupted local insert with no external reference or action.
    return s.stale && !!data && typeof data==='object' && !Array.isArray(data) && !data.paypal_order_id && !data.order_id && !data.approval_url &&
      !data.id && !data.order_number && !data.provider_session_id && !s.attempt_id
  }
  if (!b || b.session_id!==s.id || b.amount!==decimal(s.amount) || b.currency!==s.currency_code.toUpperCase()) return false
  const secret=process.env.COOKIE_SECRET!
  if (s.provider_id==='pp_paypal_paypal') {
    const id=b.order_id
    if ((s.invoice && (!b.invoice_id || String(data.invoice_number)!==b.invoice_id)) ||
        !id || (data.paypal_order_id && data.paypal_order_id!==id) ||
        (data.order_id && data.order_id!==id)) return false
    const config=await configuredPaymentOptions('paypal',{
      database_url:process.env.DATABASE_URL!,session_secret:secret,runtime_config:true,
      client_id:'',client_secret:'',environment:'',
    },data)
    return unpaidPayPalOrder(client,config,id,unit=>unit.custom_id===s.id &&
      (!unit.invoice_id || !b.invoice_id || unit.invoice_id===b.invoice_id) &&
      decimal(unit.amount?.value)===b.amount && unit.amount.currency_code===b.currency)
  }
  return !!b.method && b.method===oceanCheckoutMethod(s.provider_id) &&
    retiredOcean(await cancelOceanCheckout(data,secret,undefined,true,true))
}

// Called only after the snapshot transaction has committed and released its
// connection. No capture callback is supplied; no PSP response is persisted.
export async function proveUnpaid(batch:LegacyBatch) {
  const paypal=new PayPalClient(fetch,7000,7000)
  const gateway=createCustomPaymentGateway()
  try {
    for (const s of batch.native) if (s.probe && !await nativeUnpaid(paypal,s)) blocked()
    for (const i of batch.custom) {
      if (!eligibleLegacyIntent(i)) blocked()
      if (!i.provider_session_id) continue
      const payment_provider=i.payment_provider==='ocean_card' && isOceanInstallment(i.payment_method)
        ?i.payment_method:i.payment_provider
      if (!await gateway.unpaidForRetirement({...i,payment_provider,amount_cents:Number(i.amount_cents)})) blocked()
    }
  } catch { blocked() }
  return batch
}

export async function retireCustom(db:Connection,batch:LegacyBatch) {
  for (const i of batch.custom) {
    const {rows}=await db.query(`UPDATE d4u_custom_payment_intent SET status='cancelled',failure_code='LEGACY_UNPAID',
      gateway_session_json=jsonb_set(coalesce(gateway_session_json,'{}'),'{recovery}',
        coalesce(gateway_session_json->'recovery','{}') || '{"retired":true,"closable":false}'::jsonb),
      version=version+1,updated_at=now()
      WHERE id=$1 AND version=$2 AND deleted_at IS NULL AND capture_lease_until IS NULL
        AND provider_payment_id IS NULL AND captured_at IS NULL AND verified_capture_json IS NULL
        AND settlement_receipt_json IS NULL RETURNING id`,[i.id,i.version])
    if (!rows.length) blocked()
  }
}

export async function retireAttempts(db:Connection,sessions:Row[]) {
  for (const s of sessions) {
    if (s.state!=='awaiting_provider') continue
    const {rows}=await db.query(`UPDATE d4u_storefront_checkout_attempt
      SET state='cancelled',action_ciphertext=NULL,failure_code='LEGACY_UNPAID',updated_at=now()
      WHERE id=$1 AND payment_session_id=$2 AND state='awaiting_provider' AND deleted_at IS NULL
        AND xmin::text=$3 RETURNING id`,[s.attempt_id,s.id,s.attempt_version])
    if (!rows.length) blocked()
    await db.query(`UPDATE d4u_catalog_sale_hold SET status='released',updated_at=now()
      WHERE attempt_id=$1 AND deleted_at IS NULL AND status='held'`,[s.attempt_id])
  }
}
