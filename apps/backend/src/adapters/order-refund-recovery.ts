import type OrderModule from '@medusajs/medusa/order'
import { bestEffort } from '../lib/tracking/authoritative'
import { trackNative } from '../lib/tracking/native'
import type { MedusaContainer } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { createOrderCreditLinesWorkflow } from '@medusajs/medusa/core-flows'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { restoreGuardedRefund } from '../modules/payment-shared/refund-guard'
import { sha256 } from '../modules/payment-shared/security'
import { conflict, type Connection, type Row } from '../modules/customization/store'
import type { OrderCommand } from '../shared/contracts'

type Refund = Extract<OrderCommand,{action:'refund'}>
export type RefundOutcome = 'pending' | 'applied' | 'rejected' | 'uncertain'

// Store the pre-refund totals before invoking Medusa. Its credit lines reference
// the collection (not the refund), and are copied into each new order version.
export async function refundBasis(db: Connection,row: Row,cmd: Refund,reasonId?: string) {
  const {rows}=await db.query(`SELECT p.payment_collection_id AS collection,p.payment_session_id AS session,
      p.provider_id AS provider,p.data->>'capture_id' AS capture,c.id AS native_capture,
      coalesce(rr.label,'payment_collection') AS reference,coalesce(rr.code,p.payment_collection_id) AS reference_id,
      greatest(0,$3::numeric+least(0,(s.totals->>'pending_difference')::numeric*$4)) AS credit,
      (SELECT count(*) FROM order_credit_line l WHERE l.order_id=o.id AND l.version=o.version
        AND l.deleted_at IS NULL) AS lines
    FROM "order" o JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
    JOIN order_payment_collection link ON link.order_id=o.id AND link.deleted_at IS NULL
    JOIN payment p ON p.payment_collection_id=link.payment_collection_id AND p.id=$2 AND p.deleted_at IS NULL
    JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
    LEFT JOIN refund_reason rr ON rr.id=$5 AND rr.deleted_at IS NULL
    WHERE o.id=$1 AND ($5::text IS NULL OR rr.id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM refund old WHERE old.payment_id=p.id AND old.idempotency_key=$6)`,
    [row.id,cmd.allocation_id,cmd.amount_minor,row.scale,reasonId??null,cmd.idempotency_key])
  if (rows.length!==1 || !Number.isSafeInteger(Number(rows[0].credit))) conflict('Refund basis unavailable')
  return {...rows[0],version:row.native_version,total:Number(row.total),refunded:Number(row.refunded),
    credit:Number(rows[0].credit),lines:Number(rows[0].lines),reasonId}
}

// Older claims (including applied/pending) have no saved basis. Use only
// the last summary already present when this claim was created. Medusa
// mutates the transaction totals of that version in place, so subtract the
// exact transaction if it was posted there. Never infer it from net cash.
export async function historicalRefundBasis(db: Connection,row: Row,cmd: Refund,key: string) {
  const {rows}=await db.query(`SELECT s.version,(s.totals->>'current_order_total')::numeric*$3 AS total,
      ((s.totals->>'refunded_total')::numeric+coalesce(t.amount,0))*$3 AS refunded,
      greatest(0,$4::numeric+least(0,((s.totals->>'pending_difference')::numeric+coalesce(t.amount,0))*$3)) AS credit,
      (SELECT count(*) FROM order_credit_line l WHERE l.order_id=a.order_id AND l.version=s.version
        AND l.deleted_at IS NULL) AS lines
    FROM d4u_order_action a JOIN refund r ON r.idempotency_key=a.id AND r.payment_id=$2
    JOIN LATERAL (SELECT v.version,v.totals FROM order_summary v WHERE v.order_id=a.order_id
      AND v.created_at<=a.created_at AND v.deleted_at IS NULL ORDER BY v.version DESC LIMIT 1) s ON true
    LEFT JOIN order_transaction t ON t.order_id=a.order_id AND t.reference='refund' AND t.reference_id=r.id
      AND t.version=s.version AND t.deleted_at IS NULL
    WHERE a.id=$1 AND a.order_id=$5 AND r.created_at>=a.created_at AND r.refund_reason_id IS NULL`,
    [key,cmd.allocation_id,row.scale,cmd.amount_minor,row.id])
  if (rows.length!==1) return
  const {version,total,refunded,credit,lines}=rows[0]
  if (![total,refunded,credit].every(n=>n!=null && Number.isSafeInteger(Number(n)) && Number(n)>=0)) return
  return {...await refundBasis(db,row,cmd),version,total:Number(total),refunded:Number(refunded),
    credit:Number(credit),lines:Number(lines)}
}

export function majorAmount(minor: number,digits: number) {
  const value=String(minor).padStart(digits+1,'0')
  return digits ? value.slice(0,-digits)+'.'+value.slice(-digits) : value
}

async function paymentEvidence(db: Connection,row: Row,key: string,cmd: Refund,basis: Row) {
  const {rows}=await db.query(`SELECT r.id,r.status,r.deleted_at,h.status AS guard,h.psp_refund_id,
      h.request_key IS NULL OR (h.session_id=p.payment_session_id AND h.capture_id=p.data->>'capture_id'
        AND h.amount_minor=$5 AND lower(h.currency_code)=$6 AND h.created_at>=a.created_at) AS matches
    FROM d4u_order_action a
    JOIN order_payment_collection link ON link.order_id=a.order_id AND link.deleted_at IS NULL
    JOIN payment p ON p.payment_collection_id=link.payment_collection_id AND p.deleted_at IS NULL
    JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
    JOIN payment_session ps ON ps.id=p.payment_session_id AND ps.payment_collection_id=p.payment_collection_id
      AND ps.provider_id=p.provider_id AND lower(ps.currency_code)=$6 AND ps.deleted_at IS NULL
    JOIN refund r ON r.payment_id=p.id AND r.idempotency_key=a.id AND r.created_at>=a.created_at
      AND r.created_by=a.actor_id
    LEFT JOIN d4u_payment_refund_guard h ON h.request_key=$7 AND h.business_env=a.business_env
    WHERE a.order_id=$1 AND a.id=$2 AND a.action='refund' AND p.id=$3 AND r.amount*$4::numeric=$5
      AND lower(p.currency_code)=$6 AND a.business_env=$8 AND p.payment_collection_id=$9
      AND p.payment_session_id IS NOT DISTINCT FROM $10 AND p.provider_id=$11 AND c.id=$12
      AND p.data->>'capture_id' IS NOT DISTINCT FROM $13 AND p.captured_at IS NOT NULL AND p.canceled_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM order_payment_collection other WHERE other.payment_collection_id=p.payment_collection_id
        AND other.order_id<>a.order_id AND other.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM capture other WHERE other.payment_id=p.id AND other.id<>c.id AND other.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM refund other WHERE other.idempotency_key=a.id AND other.id<>r.id)`,
    [row.id,key,cmd.allocation_id,row.scale,cmd.amount_minor,cmd.currency_code,sha256(key),businessEnvironment(),
      basis.collection,basis.session,basis.provider,basis.native_capture,basis.capture])
  return rows.length===1 && rows[0].matches ? rows[0] : undefined
}

async function projection(db: Connection,row: Row,refundId: string,cmd: Refund,basis: Row) {
  const {rows}=await db.query(`SELECT o.version,
      (s.totals->>'current_order_total')::numeric*$3 AS total,
      (s.totals->>'refunded_total')::numeric*$3 AS refunded,
      (SELECT count(*) FROM order_transaction t WHERE t.reference='refund'
        AND t.reference_id=$2 AND t.deleted_at IS NULL) AS transactions,
      EXISTS (SELECT 1 FROM order_transaction t WHERE t.order_id=o.id AND t.reference='refund'
        AND t.reference_id=$2 AND lower(t.currency_code)=$4 AND t.amount*$3=-$5::numeric
        AND t.version BETWEEN $6 AND o.version AND t.deleted_at IS NULL) AS posted,
      (SELECT count(*) FROM order_credit_line l WHERE l.order_id=o.id AND l.version=o.version
        AND l.deleted_at IS NULL) AS lines,
      EXISTS (SELECT 1 FROM order_credit_line l WHERE l.order_id=o.id AND l.version=o.version
        AND l.reference=$7 AND l.reference_id=$8 AND l.amount*$3=$9 AND l.deleted_at IS NULL
        AND l.metadata->>'created_in_version'=o.version::text) AS credited
    FROM "order" o JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
    WHERE o.id=$1 AND o.deleted_at IS NULL AND lower(o.currency_code)=$4 AND o.status='pending'`,
    [row.id,refundId,row.scale,cmd.currency_code,cmd.amount_minor,basis.version,basis.reference,basis.reference_id,basis.credit])
  if (rows.length!==1) return
  const p=rows[0]
  if (p.refunded==null || p.total==null) return
  const original=p.version===basis.version && Number(p.total)===basis.total && Number(p.lines)===basis.lines
  const credited=basis.credit>0 && p.version===basis.version+1 && p.credited &&
    Number(p.lines)===basis.lines+1 && Number(p.total)===basis.total-basis.credit
  if (!original && !credited) return
  if (Number(p.transactions)===0) {
    if (Number(p.refunded)===basis.refunded) return 'transaction'
    if (credited && Number(p.refunded)===basis.refunded+cmd.amount_minor) return 'transaction_only'
  }
  if (!p.posted || Number(p.transactions)!==1 || Number(p.refunded)!==basis.refunded+cmd.amount_minor) return
  return basis.credit>0 && !credited ? 'credit' : 'complete'
}

// The caller holds a per-action execution lock through the entire original
// workflow or repair. A competing observer may only report a live reservation.
export async function reconcileNativeRefund(db: Connection,scope: MedusaContainer,row: Row,key: string,
  cmd: Refund,basis: Row,mode: 'observe'|'verify'|'repair'): Promise<RefundOutcome> {
  if (!basis || row.currency_code!==cmd.currency_code) return 'uncertain'
  let r=await paymentEvidence(db,row,key,cmd,basis)
  if (!r) return 'uncertain'
  if (!r.deleted_at && r.status==='pending') return 'pending'
  if (mode==='observe') return 'uncertain'
  const amount=majorAmount(cmd.amount_minor,row.minor_digits)
  if (r.status==='failed' && r.deleted_at) {
    // A soft deletion alone proves neither a decline nor a successful transfer.
    if (await projection(db,row,r.id,cmd,basis)!=='transaction' || Number(row.refunded)!==basis.refunded)
      return 'uncertain'
    if (r.guard==='failed_confirmed') return row.priced && !row.uncertain && !Number(row.reserved) ? 'rejected' : 'uncertain'
    if (mode!=='repair' || r.guard!=='succeeded' || !r.psp_refund_id || !basis.session || !basis.capture ||
        !(basis.provider==='pp_paypal_paypal' || (basis.provider==='pp_system_default' && businessEnvironment()==='test'))) return 'uncertain'
    // Public payment API restores the same tombstone. The PayPal provider
    // reuses the succeeded guard and returns the saved PSP id without sending.
    await restoreGuardedRefund(key,r.psp_refund_id,()=>scope.resolve(Modules.PAYMENT).refundPayment({
      payment_id:cmd.allocation_id,amount,idempotency_key:key,
    }))
    r=await paymentEvidence(db,row,key,cmd,basis)
  }
  if (!r || r.deleted_at || r.status!=='succeeded' || (r.guard && (r.guard!=='succeeded' || !r.psp_refund_id)))
    return 'uncertain'
  let stage=await projection(db,row,r.id,cmd,basis)
  if (mode==='repair' && (stage==='transaction' || stage==='transaction_only')) {
    const orders=scope.resolve<InstanceType<typeof OrderModule.service>>(Modules.ORDER)
    const entry={order_id:row.id,reference:'refund',reference_id:r.id,currency_code:cmd.currency_code,amount:'-'+amount}
    if (stage==='transaction_only') {
      // Compensation can delete the previous-version transaction after
      // credit confirmation copied its totals. The current summary already
      // counts this refund. Use the generated CRUD method to avoid doubling it.
      await orders.createOrderTransactions([{...entry,version:basis.version+1}])
    } else await orders.addOrderTransactions([entry])
    stage=await projection(db,row,r.id,cmd,basis)
  }
  if (mode==='repair' && stage==='credit') {
    await createOrderCreditLinesWorkflow(scope).run({input:{id:row.id,credit_lines:[{
      amount:majorAmount(basis.credit,row.minor_digits),reference:basis.reference,reference_id:basis.reference_id,
    }]}})
    stage=await projection(db,row,r.id,cmd,basis)
  }
  if (stage==='complete' && mode==='repair') {
    const refundId = r.id
    bestEffort(()=>trackNative(scope,cmd.allocation_id,'payment.refunded',refundId))
  }
  return stage==='complete' ? 'applied' : 'uncertain'
}
