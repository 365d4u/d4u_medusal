import { paymentAlert } from '../../lib/payment-alerts'
import type { Connection } from '../customization/store'
import { businessEnvironment } from './environment'
import { sha256 } from './security'

export type GatewayFamily = 'paypal' | 'ocean'
type Capture = {
  family: GatewayFamily
  id: string
  targetType: 'storefront_checkout' | 'invoice' | 'custom_order'
  targetRef: string
  session: string
  amount: bigint
  currency: string
  extra?: boolean
  invoiceContact?: {number:string; email?:string}
}

// Caller holds a transaction. The PSP identity is global across all three
// businesses. A cart or invoice additionally has exactly one winning debit.
export async function recordEvidence(db: Connection, c: Capture) {
  if (typeof c.id!=='string' || !c.id.trim() || c.id!==c.id.trim()) throw new Error('Invalid PSP transaction')
  const env = businessEnvironment()
  let extra = c.extra
  if (c.targetType!=='custom_order') {
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[JSON.stringify([env,c.targetType,c.targetRef])])
    const prior = await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$1
      AND target_type=$2 AND target_ref=$3 AND allocation_status IN ('allocated','manual_resolution_required')`,
      [env,c.targetType,c.targetRef])
    extra ||= !!prior.rows.length
  }
  const identity = [env,c.family,c.id]
  const {rows:[inserted]} = await db.query(`INSERT INTO d4u_payment_gateway_evidence
    (business_env,gateway_family,psp_transaction_id,target_type,target_ref,session_id,amount_minor,currency_code,allocation_status,note)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(business_env,gateway_family,psp_transaction_id) DO NOTHING RETURNING *`,
    [...identity,c.targetType,c.targetRef,c.session,c.amount.toString(),c.currency.toLowerCase(),
      extra?'unallocated_extra_capture':'allocated',extra?'ADDITIONAL_CAPTURE':null])
  const saved = inserted ?? (await db.query(`SELECT * FROM d4u_payment_gateway_evidence WHERE business_env=$1
    AND gateway_family=$2 AND psp_transaction_id=$3`,identity)).rows[0]
  if (saved.target_type!==c.targetType || saved.target_ref!==c.targetRef || saved.session_id!==c.session ||
      BigInt(saved.amount_minor)!==c.amount || saved.currency_code!==c.currency.toLowerCase())
    throw new Error('Gateway transaction already assigned')
  if (inserted && extra) paymentAlert('extra_capture',c.family+':'+c.id,{
    ref:c.invoiceContact?.number ?? c.targetRef,email:c.invoiceContact?.email,
    session:c.session,transaction:c.id,channel:c.family,
    amount:(Number(c.amount)/100).toFixed(2),currency:c.currency,
  })
  if (inserted && extra) console.warn('Finance: unallocated_extra_capture',c.targetType,c.family,sha256(c.id).slice(0,12))
  return saved.allocation_status as string
}

export async function updateCustomEvidence(db: Connection, intent: {payment_provider:string,provider_payment_id?:string|null},
  status: 'manual_resolution_required'|'resolved', note: string) {
  await db.query(`UPDATE d4u_payment_gateway_evidence SET allocation_status=$4,note=$5,updated_at=now()
    WHERE business_env=$1 AND gateway_family=$2 AND psp_transaction_id=$3 AND target_type='custom_order'
    AND (allocation_status='allocated' OR $4='resolved')`,
    [businessEnvironment(),intent.payment_provider.startsWith('ocean')?'ocean':'paypal',intent.provider_payment_id,status,note])
}
