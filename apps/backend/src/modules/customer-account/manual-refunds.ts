import { randomUUID } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import { manualRefundChannels, type ManualRefundResponse } from '../../shared/contracts'
import type { Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import type { AccountWork } from './database'
import { digest, lockFacts, lockOrders, paymentLinks, refreshPaid, requireFact } from './order-payment-links'
import { readUnifiedOrder } from './order-master'

const text=z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/)
export const manualRefundInput=z.object({
  idempotency_key:text.regex(/^[a-zA-Z0-9_.:-]{1,128}$/),
  amount_cents:z.union([z.number().int().safe().positive(),z.string().regex(/^[1-9]\d{0,18}$/)])
    .transform(String).refine(s=>BigInt(s)<=9223372036854775807n),
  refund_channel:z.enum(manualRefundChannels),
  external_refund_ref:text.nullish().transform(v=>v??null),
  reason:z.string().trim().min(1).max(2000).regex(/^[^\x00]+$/),
  source_payment_link_id:text.nullish().transform(v=>v??null),
  refunded_at:z.string().datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v))).transform(v=>new Date(v).toISOString()).optional(),
}).strict()

// A payment may have several positive allocations to this same order.
// Consume explicitly attributed refunds first, then older provider returns
// in allocation order. A link can never borrow another link's balance.
export function refundableLinks(rows:Row[]) {
  const sources=rows.filter(r=>BigInt(r.delta_cents)>0n).map(row=>({row,left:BigInt(row.delta_cents)}))
  const returns=rows.filter(r=>BigInt(r.delta_cents)<0n)
  for (const linked of [true,false]) for (const r of returns) {
    const source=r.manual_refund?.source_payment_link_id
    if (!!source!==linked || (r.manual_refund && !source)) continue
    let amount=-BigInt(r.delta_cents)
    for (const s of sources) {
      if (s.row.gateway_family!==r.gateway_family || s.row.external_tx_id!==r.external_tx_id ||
          (source && s.row.id!==source)) continue
      const used=s.left<amount?s.left:amount
      s.left-=used
      amount-=used
      if (!amount) break
    }
    requireFact(!amount,'REFUND_BALANCE_CONFLICT')
  }
  return sources
}

// Accounting only. This transaction has no gateway or workflow dependency.
export async function recordManualRefund(work:AccountWork,id:string,actor:string,body:unknown):Promise<ManualRefundResponse> {
  const input=manualRefundInput.parse(body)
  const env=businessEnvironment()
  const proof=digest([id,actor,input])
  const key='refund:manual:'+digest(input.idempotency_key)+':'
  const amount=BigInt(input.amount_cents)
  return work.transaction(async db=>{
    // Use the projection's lock order (capture keys before order rows).
    const {rows:keys}=await db.query(`SELECT DISTINCT gateway_family,external_tx_id
      FROM d4u_order_payment_link WHERE business_env=$1 AND order_id=$2`,[env,id])
    const captureKey=(r:Row)=>'K:'+digest([r.gateway_family,r.external_tx_id])
    const captures=keys.map(captureKey)
    await lockFacts(db,[key,...captures])
    const [order]=await lockOrders(db,[id])
    const prior=async()=> (await db.query(`SELECT id,proof_ref FROM d4u_order_payment_link
      WHERE business_env=$1 AND starts_with(fact_key,$2) AND manual_refund IS NOT NULL`,[env,key])).rows
    const old=await prior()
    if (old.length) requireFact(old.every(r=>r.proof_ref===proof),'IDEMPOTENCY_CONFLICT')
    else {
      requireFact(amount<=BigInt(order.total_paid_cents),'REFUND_EXCEEDS_NET_PAID')
      const {rows}=await db.query(`SELECT * FROM d4u_order_payment_link
        WHERE business_env=$1 AND order_id=$2 ORDER BY occurred_at,created_at,id FOR UPDATE`,[env,id])
      requireFact(rows.every(r=>captures.includes(captureKey(r))),'REFUND_BALANCE_CONFLICT')
      const net=rows.reduce((n,r)=>n+BigInt(r.delta_cents),0n)
      if (order.detail_json?.payment_basis==='links') requireFact(net===BigInt(order.total_paid_cents),'REFUND_BALANCE_CONFLICT')
      const sources=refundableLinks(rows)
      // A historical snapshot can predate all available payment evidence.
      // Keep its residual separate from every identified gateway transaction.
      if (order.detail_json?.payment_basis!=='links' && !input.source_payment_link_id && net<BigInt(order.total_paid_cents))
        sources.push({row:{id:null,gateway_family:'offline',source_kind:'flow',source_ref:id,
          external_tx_id:'opening:'+id},left:BigInt(order.total_paid_cents)-net})
      const at=input.refunded_at??new Date().toISOString()
      let remaining=amount
      for (const {row,left} of sources) {
        if (!left || (input.source_payment_link_id && row.id!==input.source_payment_link_id)) continue
        // The gateway releases the capture lock after reserving, before it calls the provider.
        if (row.source_kind==='card') {
          const pending=await db.query(`SELECT 1 FROM d4u_custom_payment_card c
            JOIN d4u_custom_refund r ON r.payment_intent_id=c.receipt_json->>'payment_intent_id'
            WHERE c.id=$1 AND c.provider_payment_id=$2 AND c.items_json->0->>'item_type'='flow_order_milestone'
              AND r.status='pending' LIMIT 1`,[row.source_ref,row.external_tx_id])
          requireFact(!pending.rows.length,'REFUND_BALANCE_CONFLICT')
        }
        const used=left<remaining?left:remaining
        const audit={actor_id:actor,reason:input.reason,refund_channel:input.refund_channel,
          external_refund_ref:input.external_refund_ref,source_payment_link_id:row.id}
        await db.query(`INSERT INTO d4u_order_payment_link(id,business_env,gateway_family,external_tx_id,
          source_kind,source_ref,fact_key,entry_kind,target_kind,order_id,delta_cents,occurred_at,actor_id,proof_ref,manual_refund)
          VALUES ($1,$2,$3,$4,$5,$6,$7,'refund','order',$8,$9,$10,$11,$12,$13)`,
          [randomUUID(),env,row.gateway_family,row.external_tx_id,row.source_kind,row.source_ref,
            key+(row.id??'opening'),id,String(-used),at,actor,proof,audit])
        remaining-=used
        if (!remaining) break
      }
      requireFact(!remaining,'REFUND_EXCEEDS_SOURCE')
      await refreshPaid(db,[order],new Map([[id,-amount]]))
    }
    const ids=new Set((old.length?old:await prior()).map(r=>r.id))
    const refunds=(await paymentLinks(db,{order:id})).filter(r=>ids.has(r.id))
    return {order:await readUnifiedOrder(db,id),refunds}
  })
}
