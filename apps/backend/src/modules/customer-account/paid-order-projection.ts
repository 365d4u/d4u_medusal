import { flowTransitionCapabilities } from '../../lib/flow-transition-guards'
import { confirmProgressQueue } from './progress-queue'
import type { MedusaContainer } from '@medusajs/framework/types'
import type { Pool } from 'pg'
import { checkoutLines, customLine } from './order-products'
import { randomBytes } from 'node:crypto'
import { guestDepositCardPrefix, type Connection, type Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import { database } from '../payment-shared/security'
import { allocateNextCustomerNo, ensureWebsiteCustomerProfile, websiteCusIssuanceEnabled } from './customer-profile-issuance'
import { cleanNativeCustomer } from './native-order-owner'
import { resolveRootCustomer, resolveOrderRoot } from './customer-root'
import { accountDatabase } from './database'
import { allocateNextOrderNo } from './order-number'
import { hasD4uInvoiceTable } from '../../lib/invoice-pg'
import { allocationRoot, eligibleTarget, allocations, nativeFacts, customFacts, type Fact, digest, lockFacts, lockOrders, refreshPaid, requireFact, sum,
  type Capture, type Claim, type Split, type VerifiedRefund } from './order-payment-links'

type Source = 'order'|'payment'|'intent'|'invoice'|'external'
export type FlowProof = {
  payment_id:string, gateway_family:string, external_tx_id:string, amount_cents:string,
  source_kind:'standard'|'custom_tranche'|'invoice', source_order_number:string, customer_no:string,
  items:{allocation_id:string,product_no:string,amount_cents:string,tranche_id?:string}[]
}
type Mode = { scope?:MedusaContainer, db?:Pool, claim?:Claim, flow?:FlowProof, refund?:VerifiedRefund & {family:string}, dryRun?:boolean }

async function root(db:Connection,no:string,preview=false) {
  const owner=no && (await resolveRootCustomer(db,{customer_no:no}))?.root_customer_no
  requireFact(owner && (await db.query("SELECT 1 FROM d4u_customer_profile WHERE customer_no=$1 AND status='active'"+
    (preview?'':' FOR SHARE'),[owner])).rows.length)
  return owner
}

// A corrected guest address has no native customer. Only the specific
// card that issued the guest draft may supply its isolated owner ID.
export function isIsolatedGuestOrder(order: Row) {
  return order.source === 'storefront_self_serve' && order.spec_json?.origin === 'guest_self_serve' &&
    typeof order.customer_id === 'string' && order.customer_id.startsWith(guestDepositCardPrefix) &&
    order.customer_id === order.spec_json.guest_card_id
}

async function customer(db:Connection,o:Row,standard:boolean) {
  if (o.identity_conflict) return null
  const selfServe=o.source==='storefront_self_serve'
  // Guest checkout may reuse a native contact by email. That is not a sign-in.
  const anonymous=selfServe && o.spec_json?.origin==='guest_self_serve'
  const isolatedGuest = !standard && isIsolatedGuestOrder(o)
  const {rows:[a]}=await db.query('SELECT has_account,email FROM customer WHERE id=$1 AND deleted_at IS NULL',[o.customer_id])
  if (a?.has_account && !anonymous) {
    const no=await ensureWebsiteCustomerProfile(db,{medusa_customer_id:o.customer_id,email:a.email})
    if (no) {
      const family=await resolveOrderRoot(db,{email:a.email,medusa_customer_id:o.customer_id})
      if (family?.root_customer_no!==no || !family.active_medusa_customer_ids.includes(o.customer_id)) return null
      return {no:await root(db,no)}
    }
    if (standard && !websiteCusIssuanceEnabled() && await cleanNativeCustomer(db,o.customer_id,a.email))
      return {no:null}
    return null
  }
  if ((!standard && !selfServe) || (o.customer_id && !a && !isolatedGuest) || (await db.query(
    `SELECT 1 FROM d4u_customer_identity WHERE medusa_customer_id=$1 AND (NOT $2 OR status IN ('conflict','hold'))`,
    [o.customer_id,anonymous && a?.has_account===true])).rows.length) return null
  if (!websiteCusIssuanceEnabled()) return null
  // No identity, email, or sign-in capability. The order source is the sole dedup key.
  const no=await allocateNextCustomerNo(db)
  await db.query('INSERT INTO d4u_customer_profile(customer_no) VALUES($1)',[no])
  return {no}
}

async function bindOrder(db:Connection,o:Row,standard:boolean,preferred?:Row,preview=false,scope?:MedusaContainer) {
  const system=standard?'medusa_native':'legacy_custom_order'
  const {rows:[prior]}=await db.query(`SELECT d.* FROM d4u_order_source s JOIN d4u_order d ON d.id=s.order_id
    WHERE s.source_system=$1 AND s.source_key=$2`,[system,o.id])
  const canIssue = flowTransitionCapabilities().custom_order_admin_mutations_enabled
  // Preserve existing allocations and explicit Flow matches. Never provision a
  // custom guest (including review repair) or an unmapped CD during cutover.
  if (!canIssue && !standard && !preferred) return prior ? String(prior.id) : null
  const same=prior && (!preferred || prior.id===preferred.id)
  if (canIssue && same && !preview && o.source==='storefront_self_serve' && o.status==='active' &&
      prior.origin==='website_checkout' && prior.status==='review' && !prior.customer_no) {
    const owner=await customer(db,o,standard)
    if (owner) await db.query(`UPDATE d4u_order SET customer_no=$2,status='active',version=version+1,updated_at=now()
      WHERE id=$1 AND status='review' AND customer_no IS NULL`,[prior.id,owner.no])
  }
  if (same && (preview || prior.line_items)) return String(prior.id)
  const lines=preview?null:JSON.stringify(standard?checkoutLines(o.spec_json.lines):[await customLine(db,o,scope)])
  if (same) {
    await db.query('UPDATE d4u_order SET line_items=$2 WHERE id=$1 AND line_items IS NULL',[prior.id,lines])
    return String(prior.id)
  }
  let id=preferred?.id
  if (preferred) {
    const expected=BigInt(o.product_total_cents)+BigInt(o.shipping_fee_cents)
    requireFact(preferred.grand_total_cents!=null && BigInt(preferred.grand_total_cents)===expected &&
      (!preferred.medusa_order_id || preferred.medusa_order_id===o.medusa_order_id) &&
      preferred.fulfillment_mode===(standard?'standard':'bespoke'))
    if (prior) {
      // Only merge an untouched Phase 2 alias, never a second issued CD.
      const locked=preview?[prior,preferred]:await lockOrders(db,[prior.id,id])
      requireFact(locked.every(r=>r.version===(r.id===id?preferred.version:prior.version)) &&
        prior.order_no===o.order_no && (standard || prior.origin==='legacy_custom') && prior.version===1 && prior.medusa_order_id===o.medusa_order_id &&
        prior.grand_total_cents===preferred.grand_total_cents && prior.total_paid_cents===preferred.total_paid_cents &&
        await root(db,prior.customer_no,preview)===await root(db,preferred.customer_no,preview) &&
        !(await db.query('SELECT 1 FROM d4u_order_payment_link WHERE order_id=$1',[prior.id])).rows.length)
      if (preview) return String(id)
      await db.query(`UPDATE d4u_order SET deleted_at=now(),medusa_order_id=NULL,
        detail_json=coalesce(detail_json,'{}')||jsonb_build_object('merged_into',$2::text),version=version+1 WHERE id=$1`,[prior.id,id])
      await db.query('UPDATE d4u_order_source SET order_id=$2 WHERE order_id=$1',[prior.id,id])
      await db.query('UPDATE d4u_order_stage_media SET order_id=$2 WHERE order_id=$1',[prior.id,id])
    }
    if (preview) return String(id)
    const result=await db.query(`UPDATE d4u_order SET medusa_order_id=$2,legacy_order_no=$3,line_items=$5,version=version+1,
      updated_at=now() WHERE id=$1 AND version=$4 AND deleted_at IS NULL RETURNING id`,[id,o.medusa_order_id,o.order_no,preferred.version,lines])
    requireFact(result.rows.length)
  } else {
    requireFact(!preview)
    const owner=await customer(db,o,standard)
    id='ORD_'+randomBytes(16).toString('hex').toUpperCase()
    // The native backfill also uses #<display_id>. Replays keep their original number.
    const no=standard && !canIssue ? o.order_no : await allocateNextOrderNo(db)
    const origin=standard||o.source==='storefront_self_serve'?'website_checkout':o.source==='crm_inbox'?'crm_api':'website_admin'
    await db.query(`INSERT INTO d4u_order(id,order_no,legacy_order_no,medusa_order_id,customer_no,origin,
      fulfillment_mode,title,status,product_total_cents,shipping_fee_cents,grand_total_cents,spec_json,
      threshold_policy_code,threshold_policy_snapshot_json,custom_stage_thresholds_json,current_stage,
      shipping_at,delivered_at,detail_json,line_items)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$10::bigint+$11::bigint,$12,$13,$14,$15,$16,$17,$18,
        '{"payment_basis":"links"}',$19)`,[id,no,o.order_no,o.medusa_order_id,owner?.no??null,origin,standard?'standard':'bespoke',
      o.title,owner?o.status??'active':'review',o.product_total_cents,o.shipping_fee_cents,
      standard?o.spec_json:{...o.spec_json,sku:o.sku,variant_id:o.variant_id,product_id:o.product_id},
      o.threshold_policy_code,o.threshold_policy_snapshot_json,o.custom_stage_thresholds_json,
      o.completed_at?'delivered':o.shipped_at?'shipping':o.stage_started?['sketch','cad','production','ready'][o.current_stage-1]:null,
      o.shipped_at,o.completed_at,lines])
  }
  if (!prior) await db.query(`INSERT INTO d4u_order_source(id,source_system,source_key,order_id,legacy_id,legacy_order_no)
    VALUES ($1,$2,$3,$4,$3,$5)`,[system+':'+o.id,system,o.id,id,o.order_no])
  return String(id)
}

async function historicalTargets(db:Connection,c:Fact,flow:FlowProof,preview=false) {
  requireFact(c.family===flow.gateway_family && c.tx===flow.external_tx_id && c.amount===flow.amount_cents &&
    flow.source_kind===(c.kind==='native'?'standard':c.kind==='invoice'?'invoice':'custom_tranche'))
  const owner=await root(db,flow.customer_no,preview)
  if (c.owner) requireFact((await resolveRootCustomer(db,{medusa_customer_id:c.owner}))?.root_customer_no===owner)
  const mapped=new Map<string,Row>()
  const splits:Split[]=[]
  for (const item of flow.items) {
    const {rows}=await db.query(`SELECT d.* FROM d4u_flow_order_staging f JOIN d4u_order_source s
      ON s.source_system='flow_staging' AND s.source_key=f.id JOIN d4u_order d ON d.id=s.order_id
      WHERE f.flow_product_no=$1 AND f.link_source<>'hold' AND d.deleted_at IS NULL AND NOT d.is_test`,[item.product_no])
    const d=rows[0]
    requireFact(rows.length===1 && await root(db,d.customer_no,preview)===owner && d.currency_code==='usd' &&
      d.detail_json?.classification?.pending===false)
    const part=c.parts.find(p=>p.tranche===item.tranche_id && p.order)
    if (c.kind!=='invoice') {
      requireFact(part?.order && part.amount===item.amount_cents && !mapped.has(part.order.id))
      if (part.order.customer_id) {
        const native=await resolveRootCustomer(db,{medusa_customer_id:part.order.customer_id})
        requireFact(native?.root_customer_no===owner)
      }
      mapped.set(part.order.id,d)
    }
    requireFact((c.display??part?.order?.display)===flow.source_order_number.replace(/^#/,''))
    const target='order:'+d.id
    const prior=splits.find(s=>s.target===target)
    if (prior) prior.cents+=BigInt(item.amount_cents)
    else splits.push({target,cents:BigInt(item.amount_cents)})
  }
  requireFact((c.kind==='invoice'?c.display===flow.source_order_number.replace(/^#/,''):mapped.size===c.parts.length)
    && sum(splits)<=BigInt(c.amount))
  return {mapped,splits,owner}
}

async function readFacts(db:Connection,source:Source,ref:string,mode:Mode,postingCard?:string):Promise<Fact[]> {
  if (source==='intent') return customFacts(db,ref,postingCard)
  if (source==='external') {
    const r=mode.refund
    requireFact(r?.actor && r.proof)
    const {rows:[c]}=await db.query<Capture>(`SELECT gateway_family family,external_tx_id tx,source_kind kind,source_ref ref,
      sum(delta_cents)::text amount,min(occurred_at) at FROM d4u_order_payment_link
      WHERE business_env=$1 AND gateway_family=$2 AND external_tx_id=$3 AND fact_key='cap' GROUP BY 1,2,3,4`,
      [businessEnvironment(),r.family,ref])
    requireFact(c)
    return [{...c,parts:[],refunds:[r]} as Fact]
  }
  if (source==='order') return nativeFacts(db,ref)
  if (source==='invoice') {
    if (/^[1-9]\d{0,17}$/.test(ref) && await hasD4uInvoiceTable(db)) {
      const { rows: pgRows } = await db.query(
        `SELECT id FROM public.d4u_invoice WHERE display_id=$1::bigint AND deleted_at IS NULL`,
        [ref],
      )
      if (pgRows.length === 1) return nativeFacts(db, pgRows[0].id)
    }
    const { rows } = await db.query(
      "SELECT payload->>'order_id' id FROM d4u_content_record WHERE key='invoice:'||$1 AND deleted_at IS NULL",
      [ref],
    )
    return rows.length === 1 ? nativeFacts(db, rows[0].id) : []
  }
  const {rows}=await db.query(
    `SELECT l.order_id id FROM payment p JOIN order_payment_collection l USING(payment_collection_id)
      WHERE p.id=$1 AND p.deleted_at IS NULL AND l.deleted_at IS NULL`,[ref])
  return rows.length===1?nativeFacts(db,rows[0].id):[]
}

export async function projectPaidOrder(source:Source,ref:string,mode:Mode={}) {
  return accountDatabase(mode.db ?? database(process.env.DATABASE_URL!)).run(work=>work.transaction(async db=>{
    if (mode.dryRun) await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    await db.query("SET LOCAL statement_timeout='6s'")
    await db.query("SET LOCAL lock_timeout='3s'")
    return projectFacts(db,source,ref,mode)
  }))
}

// Run inside the card writer's transaction. A missing or mismatched fact must
// roll back the local settlement so recovery can replay it from evidence.
export async function projectProgressCard(db:Connection,intent:string,card:string) {
  const result=await projectFacts(db,'intent',intent,{},card)
  requireFact('state' in result && result.state==='verified')
}

async function projectFacts(db:Connection,source:Source,ref:string,mode:Mode,postingCard?:string) {
    const facts=await readFacts(db,source,ref,mode,postingCard)
    const {claim,flow}=mode
    if (!facts.length && !flow && !claim) return {state:'waiting'}
    requireFact(facts.length && (!(claim||flow) || facts.length===1))
    const keys=facts.flatMap(c=>['K:'+digest([c.family,c.tx]),c.kind+':'+c.ref,
      ...c.parts.map(p=>'order:'+(p.progressOrder??p.order?.id)),...c.refunds.map(r=>'refund:'+digest([c.family,r.id]))])
    if (claim) keys.push('claim:'+claim.key)
    if (flow) keys.push('flow:'+flow.payment_id,...flow.items.map(i=>'allocation:'+i.allocation_id))
    if (!mode.dryRun) {
      await lockFacts(db,keys)
      requireFact(digest(facts)===digest(await readFacts(db,source,ref,mode,postingCard)))
    }
    let result:{claimed_cents:string}|undefined
    let inserted=0
    for (const c of facts) {
      const ledger=await allocations(db,c,mode.dryRun)
      const history=flow?await historicalTargets(db,c,flow,mode.dryRun):null
      const old=ledger.existing('cap')
      if (old.length) requireFact(sum(old.map(r=>({target:r.target_key,cents:BigInt(r.delta_cents)})))===BigInt(c.amount))
      const ids=new Map<string,string>()
      for (const p of c.parts) if (p.order) {
        const id=await bindOrder(db,p.order,c.kind==='native',history?.mapped.get(p.order.id),mode.dryRun,mode.scope)
        // A combined capture must never post only a subset of its allocations.
        if (id===null) return {state:'managed_by_flow'}
        ids.set(p.order.id,id)
      }
      const splits=c.parts.map(p=>({target:p.bill?'shipping_fee_bill:'+p.bill:'order:'+(p.progressOrder??ids.get(p.order!.id)),cents:BigInt(p.amount)}))
      const owner=(claim || (c.target && !old.length)) && c.owner?(await resolveRootCustomer(db,{medusa_customer_id:c.owner}))?.root_customer_no:null
      if (owner) await root(db,owner,mode.dryRun)
      if (c.kind==='invoice') {
        // Capture destinations are immutable on replay. A target cancelled
        // after issuance leaves a claimable receipt instead of losing the fact.
        let target=old[0]?.target_key??'unallocated'
        if (!old.length && c.target && !mode.dryRun) {
          const {rows:[o]}=await db.query('SELECT * FROM d4u_order WHERE id=$1 FOR UPDATE',[c.target])
          const family=o && eligibleTarget(o) && await allocationRoot(db,o)
          if (family && (!owner || family===owner)) target='order:'+o.id
        }
        splits.push({target,cents:BigInt(c.amount)})
      }
      const orders=mode.dryRun?[]:await lockOrders(db,[...ledger.ids(),...ids.values(),...claim?.items.map(i=>i.order_id)??[],
        ...splits.filter(s=>s.target.startsWith('order:')).map(s=>s.target.slice(6)),
        ...history?.splits.map(i=>i.target.slice(6))??[]])
      const before=new Map(orders.map(o=>[o.id,ledger.balance('order:'+o.id)]))
      if (source!=='external') {
        await ledger.capture(splits)
        if (!mode.dryRun && !old.length) inserted++
      }
      if (history && flow && c.kind==='invoice' && history.splits.length)
        await ledger.historical(flow.payment_id,history.splits,flow.items)
      for (const r of c.refunds) {
        if (r.splits) for (const s of r.splits) if (s.target.startsWith('custom:')) s.target='order:'+ids.get(s.target.slice(7))
        await ledger.refund(r)
      }
      if (claim) {
        requireFact(source==='invoice' && c.kind==='invoice' && c.display===claim.ref && ref===claim.ref)
        result=await ledger.claim(claim,owner||null,orders)
      }
      await ledger.verify()
      if (!mode.dryRun) {
        const changes=new Map<string,bigint>()
        if (!flow && (c.kind==='invoice' || c.parts.some(p=>p.progressOrder))) for (const o of orders)
          changes.set(o.id,ledger.balance('order:'+o.id)-before.get(o.id)!)
        await refreshPaid(db,orders,changes)
        if (c.parts.some(p=>p.progressOrder)) await confirmProgressQueue(db,{card:c.ref})
      }
    }
    return result??{state:'verified',inserted}
}
