import { cartKey, customKeys, hasUnifiedPayments, invoiceKey, lockTarget } from './target'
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
  custom?: {id:string; card:string|null; selected:string[]; versions:Record<string,number>; started:Date|string}
  invoiceContact?: {number:string; email?:string}
}

// Both generations hold the same sorted target locks here. A card can
// settle once. For a later tranche, require a *completed* earlier settlement
// and a newer snapshot of every shared order. Orphan evidence fails closed.
async function priorCustomCapture(db:Connection,c:Capture) {
  const source=c.custom
  if (!source) throw new Error('Missing custom payment snapshot')
  const env=businessEnvironment()
  const {rows}=await db.query(`SELECT intent_no,payment_card_id AS card,selected_order_ids_json AS selected,
      order_versions_json AS versions,status,settled_at FROM d4u_custom_payment_intent
    WHERE deleted_at IS NULL AND id<>$1 AND (payment_card_id=$2 OR custom_order_id=ANY($3::text[])
      OR selected_order_ids_json ?| $3::text[])
      AND (provider_payment_id IS NOT NULL OR captured_at IS NOT NULL OR verified_capture_json IS NOT NULL
        OR settlement_receipt_json IS NOT NULL OR status IN ('captured_pending_allocation','settled','unallocated_needs_refund'))
      AND COALESCE(failure_code,'') NOT IN ('ADDITIONAL_CAPTURE','unallocated_extra_capture','CAPTURE_REFUNDED')`,
    [source.id,source.card,source.selected])
  if (await hasUnifiedPayments(db)) {
    const siblings=await db.query(`SELECT intent_no,CASE WHEN target_type='payment_card' THEN target_id END AS card,
        plan_json->'selected' AS selected,plan_json->'versions' AS versions,status,settled_at
      FROM d4u_payment_intent WHERE business_env=$1 AND id<>$2 AND resource_keys && $3::text[]
        AND (status IN ('captured_pending_fulfillment','settled') OR
          (status='manual_review_required' AND COALESCE(failure_code,'')<>'unallocated_extra_capture'))`,
      [env,source.id,customKeys(source.card,source.selected)])
    rows.push(...siblings.rows)
  }
  const earlier:string[]=[]
  for (const row of rows) {
    if ((source.card && source.card===row.card) || row.status!=='settled' || !row.settled_at ||
        new Date(row.settled_at).getTime()>new Date(source.started).getTime()) return true
    const shared=source.selected.filter(id=>row.selected?.includes(id))
    if (!shared.length || shared.some(id=>!(source.versions?.[id]>row.versions?.[id]))) return true
    earlier.push(row.intent_no)
  }
  return !!(await db.query(`SELECT 1 FROM d4u_payment_gateway_evidence WHERE business_env=$1
    AND target_type='custom_order' AND target_ref=$2 AND (gateway_family,psp_transaction_id)<>($3,$4)
    AND (allocation_status='manual_resolution_required' OR
      (allocation_status='allocated' AND NOT (session_id=ANY($5::text[])))) LIMIT 1`,
    [env,c.targetRef,c.family,c.id,earlier])).rows.length
}

// Caller holds a transaction. The PSP identity is global across all three
// businesses. A cart or invoice additionally has exactly one winning debit.
export async function recordEvidence(db: Connection, c: Capture) {
  if (typeof c.id!=='string' || !c.id.trim() || c.id!==c.id.trim()) throw new Error('Invalid PSP transaction')
  const env = businessEnvironment()
  let extra = c.extra
  if (c.targetType==='custom_order') {
    extra ||= await priorCustomCapture(db,c)
  } else {
    await lockTarget(db,[c.targetType==='invoice'?invoiceKey(c.targetRef):cartKey(c.targetRef)])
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
