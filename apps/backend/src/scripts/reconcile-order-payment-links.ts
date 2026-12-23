// Operator-only, reviewed JSON snapshot. One payment per row, including payments
// with no allocations. IDs must be strings, including all leading zeros.
// node .medusa/server/src/scripts/reconcile-order-payment-links.js --input snapshot.json [--apply]
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { z } from '@medusajs/framework/zod'
import { database } from '../modules/payment-shared/security'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { projectPaidOrder } from '../modules/customer-account/paid-order-projection'
import { digest, requireFact } from '../modules/customer-account/order-payment-links'

const id=z.string().regex(/^[^\s\x00-\x1f]{1,256}$/)
const amount=z.string().regex(/^[1-9]\d{0,18}$/)
const gateway={gateway_family:z.enum(['ocean','paypal']),external_tx_id:id,currency_code:z.literal('usd'),
  amount_cents:amount}
const payment=z.object({...gateway,status:z.literal('paid'),payment_id:id,
  source_kind:z.enum(['standard','custom_tranche','invoice']),source_order_number:z.string().regex(/^#?\d+$/),
  customer_no:z.string().regex(/^CUS\d+$/),items:z.array(z.object({
    product_no:id,allocation_id:id,amount_cents:amount,tranche_id:id.optional()
  }).strict())}).strict()
const refund=z.object({...gateway,status:z.literal('succeeded'),refund_id:id,occurred_at:z.string().datetime({offset:true}),
  actor_id:id,proof_ref:id,items:z.array(z.object({target:id.regex(/^(order:.+|shipping_fee_bill:.+|unallocated)$/),
    amount_cents:amount}).strict()).min(1).optional()}).strict()
const snapshot=z.object({business_env:id,watermark:id,payments:z.array(payment),refunds:z.array(refund).default([])}).strict()

export async function reconcileManifest(input:unknown,apply=false) {
  const data=snapshot.parse(input)
  requireFact(data.business_env===businessEnvironment())
  const db=database(process.env.DATABASE_URL!)
  const stats={mode:apply?'apply':'dry-run',sha256:digest(data),payments:data.payments.length,duplicates:0,
    verified:0,inserted:0,review:0,standard:0,custom_tranche:0,invoice:0,refunds:0}
  const seen=new Map<string,string>()
  const unique:typeof data.payments=[]
  // Validate both directions before writing anything. A second payment_id for
  // the same K is not evidence of a second capture.
  for (const p of data.payments) {
    const hash=digest(p)
    const keys=['payment:'+p.payment_id,p.gateway_family+':'+p.external_tx_id,...p.items.map(i=>'allocation:'+i.allocation_id)]
    requireFact(new Set(keys).size===keys.length && keys.every(k=>!seen.has(k)||seen.get(k)===hash))
    if (seen.has(keys[0])) { stats.duplicates++;continue }
    keys.forEach(k=>seen.set(k,hash))
    unique.push(p)
  }
  for (const p of unique) {
    try {
      // Lookup only. No matching by payer, date, amount or transaction prefix.
      const {rows}=await db.query(`SELECT p.id payment,i.id intent FROM d4u_payment_gateway_evidence e
        LEFT JOIN payment p ON e.target_type<>'custom_order' AND p.payment_session_id=e.session_id AND p.deleted_at IS NULL
        LEFT JOIN d4u_custom_payment_intent i ON e.target_type='custom_order' AND i.intent_no=e.session_id AND i.deleted_at IS NULL
        WHERE e.business_env=$1 AND e.gateway_family=$2 AND e.psp_transaction_id=$3
          AND e.allocation_status='allocated' AND e.amount_minor=$4 AND lower(e.currency_code)='usd'`,
        [data.business_env,p.gateway_family,p.external_tx_id,p.amount_cents])
      requireFact(rows.length===1 && (rows[0].payment||rows[0].intent))
      const result=await projectPaidOrder(rows[0].intent?'intent':'payment',rows[0].intent??rows[0].payment,
        {flow:p,dryRun:!apply})
      requireFact('state' in result && result.state==='verified')
      stats.inserted+=result.inserted??0
      stats.verified++
      stats[p.source_kind]++
    } catch { stats.review++ }
  }
  for (const f of data.refunds) {
    try {
      await projectPaidOrder('external',f.external_tx_id,{dryRun:!apply,refund:{
        family:f.gateway_family,id:f.refund_id,actor:f.actor_id,proof:f.proof_ref,amount:f.amount_cents,at:f.occurred_at,
        splits:f.items?.map(i=>({target:i.target,cents:BigInt(i.amount_cents)}))
      }})
      stats.refunds++
    } catch { stats.review++ }
  }
  return stats
}

export async function reconcileOrderPaymentLinks(args:string[]) {
  const {values}=parseArgs({args,options:{input:{type:'string'},apply:{type:'boolean'},'dry-run':{type:'boolean'}}})
  requireFact(values.input && !(values.apply && values['dry-run']) && process.env.DATABASE_URL)
  return reconcileManifest(JSON.parse(await readFile(values.input,'utf8')),!!values.apply)
}

if (require.main===module) reconcileOrderPaymentLinks(process.argv.slice(2)).then(stats=>{
  console.log(JSON.stringify(stats))
  if (stats.review) process.exitCode=2
}).catch(()=>{console.error('Invalid reconciliation snapshot or database unavailable');process.exitCode=1})
  .finally(async()=>{if (process.env.DATABASE_URL) await database(process.env.DATABASE_URL).end()})
