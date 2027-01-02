import { actualCardProvider, customCaptureChannel, postingFact } from '../unified-payment/payment-fact'
import { hasD4uInvoiceTable, isD4uInvoiceId } from '../../lib/invoice-pg'
import { hasUnifiedPayments } from '../payment-shared/target'
import { nativeLineColumns, nativeLineTables } from './order-products'
import { shipping, total } from './native-order-backfill'
import { nativeProductLedger } from '../../adapters/order-center-ledgers'
import { ordinaryOrderSql } from '../../lib/custom-native-order'
import { createHash, randomUUID } from 'node:crypto'
import type { Connection, Row } from '../customization/store'
import { businessEnvironment } from '../payment-shared/environment'
import type { OrderPaymentLink, PaymentLinkClaimRequest } from '../../shared/contracts'
import { resolveRootCustomer } from './customer-root'
import { AccountError } from './errors'

export type Capture = {
  family:string, tx:string, kind:'native'|'invoice'|'tranche'|'card'|'flow', ref:string,
  amount:string, at:Date|string
}
export type Split = { target:string, cents:bigint }
export type Claim = PaymentLinkClaimRequest & { key:string, actor:string }
export type VerifiedRefund = {
  id:string, amount:string, at:string, actor?:string, proof?:string, splits?:Split[]
}

export function requireFact(ok:unknown, code='PAYMENT_REVIEW_REQUIRED'):asserts ok {
  if (!ok) throw new AccountError(409,code)
}
export function digest(input:unknown) {
  return createHash('sha256').update(JSON.stringify(input,(_,v)=>typeof v==='bigint'?String(v):v)).digest('hex')
}
export function sum(items:Split[]) { return items.reduce((s,i)=>s+i.cents,0n) }

export async function lockFacts(db:Connection,keys:string[]) {
  for (const key of [...new Set(keys)].sort())
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:projection:'||$1,0))",[key])
}

const match = 'business_env=$1 AND gateway_family=$2 AND external_tx_id=$3'
const args = (c:Capture)=>[businessEnvironment(),c.family,c.tx]
const toSplit = (r:Row):Split=>({target:r.target_key,cents:BigInt(r.delta_cents)})

export async function lockOrders(db:Connection,ids:string[]) {
  const unique = [...new Set(ids)]
  const {rows} = await db.query(`SELECT * FROM d4u_order WHERE id=ANY($1) AND deleted_at IS NULL
    AND currency_code='usd' AND minor_digits=2 ORDER BY id FOR UPDATE`,[unique])
  requireFact(rows.length===unique.length)
  return rows
}

// Private to the projection transaction. Compare an entire immutable group on
// replay, including its provenance. Never silently fill in a missing split.
export async function allocations(db:Connection,c:Capture,preview=false) {
  const key = args(c)
  const {rows} = await db.query(`SELECT * FROM d4u_order_payment_link WHERE business_env=$1 AND
    ((gateway_family=$2 AND external_tx_id=$3) OR (source_kind=$4 AND source_ref=$5))`,[...key,c.kind,c.ref])
  requireFact(rows.every(r=>r.gateway_family===c.family && r.external_tx_id===c.tx &&
    r.source_kind===c.kind && r.source_ref===c.ref))
  const existing = (fact:string)=>rows.filter(r=>r.fact_key===fact)
  const balance = (target:string)=>sum(rows.filter(r=>r.target_key===target).map(toSplit))
  const targets = ()=>[...new Set(rows.map(r=>String(r.target_key)))]
  const ids = ()=>targets().filter(t=>t.startsWith('order:')).map(t=>t.slice(6))
  async function append(fact:string,kind:string,items:Split[],at:Date|string,actor?:string,proof?:string) {
    const old = existing(fact)
    requireFact(items.length && new Set(items.map(i=>i.target)).size===items.length)
    if (old.length) {
      requireFact(old.length===items.length && items.every(i=>old.some(r=>r.target_key===i.target &&
        BigInt(r.delta_cents)===i.cents)), 'ALLOCATION_CONFLICT')
      return
    }
    for (const {target,cents} of items) {
      if (preview) {
        rows.push({target_key:target,delta_cents:String(cents),entry_kind:kind,fact_key:fact})
        continue
      }
      const [type] = target.split(':')
      const {rows:[row]} = await db.query(`INSERT INTO d4u_order_payment_link
        (business_env,gateway_family,external_tx_id,id,source_kind,source_ref,fact_key,entry_kind,target_kind,
         order_id,shipping_fee_bill_id,delta_cents,occurred_at,actor_id,proof_ref)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
        [...key,randomUUID(),c.kind,c.ref,fact,kind,type,type==='order'?target.slice(6):null,
          type==='shipping_fee_bill'?target.slice(18):null,String(cents),at,actor,proof])
      rows.push(row)
    }
  }
  async function refund(r:VerifiedRefund) {
    const fact = 'refund:'+r.id
    requireFact(r.id && r.at && BigInt(r.amount)>0n && !(await db.query(`SELECT 1 FROM d4u_order_payment_link
      WHERE business_env=$1 AND gateway_family=$2 AND external_tx_id<>$3 AND fact_key=$4`,[...key,fact])).rows.length)
    const old = existing(fact)
    const positive = targets().map(target=>({target,cents:balance(target)})).filter(i=>i.cents>0n)
    let splits = r.splits?.map(i=>({...i,cents:-i.cents}))
    if (!splits) {
      if (old.length) splits = old.map(toSplit)
      else if (positive.length===1) splits = [{target:positive[0].target,cents:-BigInt(r.amount)}]
      else splits = positive.map(i=>({...i,cents:-i.cents}))
    }
    requireFact(sum(splits)===-BigInt(r.amount) && splits.every(i=>i.cents<0n))
    await append(fact,'refund',splits,r.at,r.actor,r.proof)
  }
  async function claim(input:Claim,owner:string|null,orders:Row[]) {
    const fact='claim:'+digest(input.key)
    const proof=digest([input.actor,input.source,input.ref,input.reason,input.items])
    const items=input.items.map(i=>({target:'order:'+i.order_id,cents:BigInt(i.amount_cents)}))
    const amount=sum(items)
    const prior=await db.query(`SELECT * FROM d4u_order_payment_link WHERE business_env=$1 AND fact_key=$2`,[key[0],fact])
    if (prior.rows.length) {
      requireFact(prior.rows.every(r=>r.proof_ref===proof && r.external_tx_id===c.tx && r.gateway_family===c.family),
        'IDEMPOTENCY_CONFLICT')
    } else {
      requireFact(balance('unallocated')>=amount && items.every(i=>i.cents>0n),'CLAIM_UNAVAILABLE')
      // Bind subsequent partial claims to the same family, even for a guest invoice.
      let family=owner
      for (const order of orders) {
        const root=await allocationRoot(db,order)
        requireFact(root && (!family || family===root),'CLAIM_UNAVAILABLE')
        family=root
      }
      for (const i of input.items) {
        const o=orders.find(row=>row.id===i.order_id)
        requireFact(o && o.version===i.version,'ORDER_VERSION_CONFLICT')
        requireFact(eligibleTarget(o),'CLAIM_UNAVAILABLE')
      }
    }
    await append(fact,'claim',[{target:'unallocated',cents:-amount},...items],new Date(),input.actor,proof)
    return {claimed_cents:String(amount)}
  }
  async function historical(payment:string,items:Split[],evidence:unknown) {
    const fact='claim:flow:'+digest(payment)
    const proof=digest(evidence)
    requireFact(!rows.some(r=>r.fact_key.startsWith('claim:flow:') && r.fact_key!==fact))
    const {rows:other}=await db.query(`SELECT 1 FROM d4u_order_payment_link
      WHERE business_env=$1 AND fact_key=$2 AND (gateway_family<>$3 OR external_tx_id<>$4 OR proof_ref<>$5)`,
      [key[0],fact,c.family,c.tx,proof])
    requireFact(!other.length)
    // A finance allocation may already have arrived through another path.
    // Only the unfunded part can move, never the same gross a second time.
    if (existing(fact).length) return
    const missing=items.map(i=>({...i,cents:i.cents-sum(rows.filter(r=>r.target_key===i.target &&
      r.entry_kind==='claim' && r.fact_key!==fact).map(toSplit))}))
    requireFact(missing.every(i=>i.cents>=0n))
    const extra=missing.filter(i=>i.cents>0n)
    if (extra.length) await append(fact,'claim',[{target:'unallocated',cents:-sum(extra)},...extra],c.at,'flow-reconciliation',proof)
  }
  async function verify() {
    if (preview) {
      requireFact(sum(existing('cap').map(toSplit))===BigInt(c.amount) && targets().every(t=>balance(t)>=0n))
      return
    }
    const {rows:[r]}=await db.query(`SELECT sum(delta_cents) FILTER(WHERE entry_kind='capture') AS gross,
      coalesce(sum(delta_cents) FILTER(WHERE entry_kind='refund'),0) AS refunds,sum(delta_cents) AS net
      FROM d4u_order_payment_link WHERE `+match,key)
    requireFact(BigInt(r.gross)===BigInt(c.amount) && BigInt(r.net)===BigInt(c.amount)+BigInt(r.refunds) &&
      targets().every(t=>balance(t)>=0n) && rows.every(r=>r.entry_kind!=='claim'||sum(existing(r.fact_key).map(toSplit))===0n))
  }
  return {historical,ids,balance,existing,refund,claim,verify,
    capture:(items:Split[])=>append('cap','capture',items,c.at)}
}

export function eligibleTarget(o:Row) {
  return !o.is_test && !o.deleted_at && o.customer_no && o.currency_code==='usd' && o.minor_digits===2 &&
    !['cancelled','canceled','review','hold'].includes(o.status) && !o.detail_json?.classification?.pending
}

export async function allocationRoot(db:Connection,o:Row) {
  const no=o.customer_no && (await resolveRootCustomer(db,{customer_no:o.customer_no}))?.root_customer_no
  if (no && (await db.query("SELECT 1 FROM d4u_customer_profile WHERE customer_no=$1 AND status='active' FOR SHARE",[no])).rows.length)
    return no as string
  return null
}

export async function refreshPaid(db:Connection,orders:Row[],changes=new Map<string,bigint>()) {
  for (const o of orders) {
    const {rows:[{net}]}=await db.query(`SELECT coalesce(sum(delta_cents),0)::text net
      FROM d4u_order_payment_link WHERE business_env=$1 AND order_id=$2`,[businessEnvironment(),o.id])
    // A historical snapshot remains authoritative until the whole group agrees.
    const snapshot=o.detail_json?.payment_basis!=='links' && (o.origin!=='website_admin'||o.total_paid_cents!=='0')
    // New allocations and manual refunds are incremental to an unreconciled
    // historical snapshot. Never erase its opening balance or add it twice.
    const expected=String(BigInt(o.total_paid_cents)+(changes.get(o.id)??0n))
    const basis=snapshot && net!==expected?'snapshot':'links'
    await db.query(`UPDATE d4u_order SET total_paid_cents=$2,version=version+1,updated_at=now(),
      status=CASE WHEN status='draft' AND $2::bigint>0 THEN 'active' ELSE status END,
      detail_json=coalesce(detail_json,'{}')||jsonb_build_object('payment_basis',$3::text)
      WHERE id=$1 AND (total_paid_cents<>$2 OR detail_json->>'payment_basis' IS DISTINCT FROM $3
        OR (status='draft' AND $2::bigint>0))`,
      [o.id,basis==='links'?net:expected,basis])
  }
}

export async function paymentLinks(db:Connection,scope:{order?:string,invoice?:string,custom?:string}) {
  const [hasD4u, hasUnified] = await Promise.all([
    hasD4uInvoiceTable(db),
    hasUnifiedPayments(db),
  ])
  const d4uJoin = hasD4u
    ? `LEFT JOIN public.d4u_invoice di ON di.id=l.source_ref AND l.source_kind='invoice' AND di.deleted_at IS NULL`
    : ''
  const directOrderJoin = `LEFT JOIN "order" n_direct ON n_direct.id=l.source_ref AND l.source_kind='invoice'`
  const directIntentJoin = hasUnified
    ? `LEFT JOIN d4u_payment_intent u_direct ON u_direct.business_env=l.business_env
        AND u_direct.target_type='invoice' AND u_direct.target_id=n_direct.id
        AND u_direct.status='settled' AND u_direct.posting_session_id IS NULL
        AND u_direct.provider_payment_id=l.external_tx_id`
    : ''
  const channelParts: string[] = []
  if (hasD4u) channelParts.push(`CASE di.paid_channel WHEN 'applepay_hosted' THEN 'apple_pay' ELSE di.paid_channel END`)
  if (hasUnified) channelParts.push(`CASE u_direct.channel WHEN 'applepay_hosted' THEN 'apple_pay' ELSE u_direct.channel END`)
  channelParts.push(customCaptureChannel)
  const channelExpr = channelParts.length > 1 ? `coalesce(${channelParts.join(', ')})` : channelParts[0]
  const invoiceRefExpr = hasD4u
    ? `CASE WHEN l.source_kind='invoice' THEN coalesce(di.display_id::text, n.display_id::text, n_direct.display_id::text) END`
    : `CASE WHEN l.source_kind='invoice' THEN coalesce(n.display_id::text, n_direct.display_id::text) END`
  const invoiceMatch = hasD4u ? `(n.id=$3 OR n_direct.id=$3 OR di.id=$3)` : `(n.id=$3 OR n_direct.id=$3)`
  const {rows}=await db.query<OrderPaymentLink>(`SELECT l.id,l.gateway_family,l.entry_kind,l.target_kind,
    ${channelExpr} AS channel,
    l.order_id,o.order_no,l.delta_cents::text,l.currency_code,l.occurred_at,
    l.manual_refund,
    ${invoiceRefExpr} invoice_ref
    FROM d4u_order_payment_link l LEFT JOIN d4u_order o ON o.id=l.order_id
    LEFT JOIN payment p ON p.id=l.source_ref AND l.source_kind IN ('invoice','native')
    LEFT JOIN order_payment_collection pc ON pc.payment_collection_id=p.payment_collection_id AND pc.deleted_at IS NULL
    LEFT JOIN "order" n ON n.id=pc.order_id
    ${directOrderJoin}
    ${directIntentJoin}
    ${d4uJoin}
    WHERE l.business_env=$1 AND (l.order_id=$2 OR ${invoiceMatch} OR EXISTS (
      SELECT 1 FROM d4u_custom_payment_tranche t WHERE t.custom_order_id=$4 AND
        ((l.source_kind='card' AND t.payment_card_id=l.source_ref) OR (l.source_kind='tranche' AND t.id=l.source_ref))))
    ORDER BY l.occurred_at,l.id`,[businessEnvironment(),scope.order,scope.invoice,scope.custom])
  return rows
}

type Part = { progressOrder?:string, order?:Row, bill?:string, amount:string, tranche?:string }
export type Fact = Capture & { parts:Part[], refunds:VerifiedRefund[], owner?:string, target?:string, display?:string }

// Collection, capture, refund guard and evidence tests are shared with Order Center.
// Bind the original capture, not today's net or the payment event payload.
const nativeSql = `WITH scoped AS (
  SELECT o.id,lower(o.currency_code) currency_code,100::numeric scale,
    CASE WHEN attempt.found THEN attempt.actor ELSE o.customer_id END customer_id,
    attempt.found AND attempt.actor IS NOT NULL AND attempt.actor IS DISTINCT FROM o.customer_id AS identity_conflict,
    o.display_id::text display,o.version,i.payload->>'owner_id' owner,i.payload->>'target_order_id' target,
    i.payload->>'payment_collection_id' invoice_collection,
    CASE WHEN i.id IS NOT NULL OR o.metadata->>'is_invoice'='true' THEN 'invoice' ELSE 'standard' END order_kind,
    coalesce(${total('current_order_total')},(i.payload->>'amount')::numeric)*100 grand,
    (i.payload->>'amount')::numeric*100 invoice_amount,
    round(coalesce(${total('shipping_total')},delivery.fee,0)*100) freight
  FROM "order" o
  LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL AND i.payload->>'order_id'=o.id
  LEFT JOIN LATERAL (SELECT count(*)>0 found,min(x.customer_id) actor FROM d4u_storefront_checkout_attempt x
    WHERE x.order_id=o.id AND x.deleted_at IS NULL AND x.state='completed'
      AND EXISTS (SELECT 1 FROM payment p JOIN capture cap ON cap.payment_id=p.id
        WHERE p.payment_session_id=x.payment_session_id AND cap.deleted_at IS NULL AND p.deleted_at IS NULL)
    HAVING count(DISTINCT coalesce(x.customer_id,''))<=1) attempt ON true
  LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
  LEFT JOIN LATERAL (${shipping}) delivery ON true
  WHERE o.id=$2 AND attempt.found IS NOT NULL AND o.deleted_at IS NULL AND NOT o.is_draft_order AND (o.status IN ('pending','completed') OR
      (o.status='canceled' AND EXISTS (SELECT 1 FROM order_payment_collection op
        JOIN payment p USING(payment_collection_id) JOIN d4u_order_payment_link l ON l.source_ref=p.id
        WHERE op.order_id=o.id AND l.business_env=$1 AND l.source_kind IN ('native','invoice'))))
    AND lower(o.currency_code)='usd' AND ${ordinaryOrderSql}
    AND NOT EXISTS (SELECT 1 FROM d4u_custom_order archived WHERE archived.medusa_order_id=o.id)
    AND NOT EXISTS (SELECT 1 FROM d4u_storefront_checkout_attempt x
      WHERE x.order_id=o.id AND x.state='captured_order_pending' AND x.deleted_at IS NULL)
), ${nativeProductLedger}
SELECT b.id,b.display,b.owner,b.target,b.customer_id,b.identity_conflict,b.order_kind,b.version,
  b.grand::bigint::text AS grand,b.freight::bigint::text AS freight,a.allocation_id AS ref,
  e.gateway_family AS family,e.psp_transaction_id AS tx,a.captured::bigint::text AS amount,a.captured_at AS at,
  ps.data->>'unified_posting' posting,a.payment_session_id,
  a.refunded::bigint::text AS returned,
  (SELECT jsonb_agg(jsonb_build_object('id',g.psp_refund_id,'amount',f.amount::bigint::text,'at',f.updated_at))
    FROM native_refunds f JOIN guards g ON g.request_key=f.request_key AND g.session_id=a.payment_session_id
    AND g.status='succeeded' AND g.amount_minor=f.amount AND g.capture_id=e.psp_transaction_id
    WHERE f.allocation_id=a.allocation_id AND f.status='succeeded') refunds
FROM scoped b JOIN collection_totals c USING(id) JOIN native_evidence n USING(id)
JOIN native_allocations a USING(id) JOIN live_evidence e ON e.session_id=a.payment_session_id
JOIN payment_session ps ON ps.id=a.payment_session_id AND ps.payment_collection_id=a.collection_id
  AND ps.deleted_at IS NULL AND lower(ps.currency_code)='usd'
WHERE NOT (c.invalid OR c.drift OR c.bad_currency OR c.bad_link OR c.open_authorization OR c.refund_review OR n.unresolved)
  AND c.captured=b.grand AND c.amount*100=b.grand AND b.grand>0 AND b.freight BETWEEN 0 AND b.grand
  AND (b.order_kind='standard' OR (b.invoice_collection=c.single_collection AND b.invoice_amount=b.grand))
  AND e.allocation_status='allocated' AND e.amount_minor=a.captured AND a.captures=1 AND a.captured_at IS NOT NULL
  AND e.target_type=CASE WHEN b.order_kind='invoice' THEN 'invoice' ELSE 'storefront_checkout' END
ORDER BY a.allocation_id`

export async function d4uInvoiceFacts(db: Connection, id: string): Promise<Fact[]> {
  if (!isD4uInvoiceId(id) || !await hasD4uInvoiceTable(db)) return []
  const env = businessEnvironment()
  const { rows } = await db.query(
    `SELECT di.id, di.display_id::text AS display, di.owner_customer_id AS owner,
            di.target_order_id AS target, di.amount_cents::text AS amount,
            di.captured_cents::text AS captured, di.paid_at AS at,
            di.paid_transaction_id AS tx, e.gateway_family AS family
       FROM public.d4u_invoice di
       JOIN d4u_payment_intent u ON u.id = di.paid_intent_id
         AND u.business_env = di.business_env
         AND u.target_type = 'invoice'
         AND u.target_id = di.payment_target_id
         AND u.status = 'settled'
         AND u.amount_cents = di.amount_cents
         AND lower(u.currency_code) = lower(di.currency_code)
         AND u.provider_payment_id = di.paid_transaction_id
       JOIN d4u_payment_gateway_evidence e ON e.business_env = u.business_env
         AND e.session_id = u.intent_no
         AND e.psp_transaction_id = u.provider_payment_id
         AND e.target_type = 'invoice'
         AND e.target_ref = di.payment_target_id
         AND e.allocation_status = 'allocated'
         AND e.amount_minor = di.amount_cents
         AND lower(e.currency_code) = lower(di.currency_code)
       JOIN d4u_payment_contact f ON f.business_env = u.business_env
         AND f.session_id = u.intent_no
         AND f.target_type = 'invoice'
         AND f.target_id = di.payment_target_id
         AND f.provider_id = u.provider_id
      WHERE di.business_env = $1 AND di.id = $2 AND di.deleted_at IS NULL
        AND di.status IN ('paid', 'refunded')
        AND lower(di.currency_code) = 'usd'
        AND di.captured_cents = di.amount_cents
        AND di.amount_cents > 0
        AND NOT EXISTS (
          SELECT 1 FROM d4u_payment_gateway_evidence x
           WHERE x.business_env = $1 AND x.target_type = 'invoice'
             AND x.target_ref = di.payment_target_id
             AND x.allocation_status NOT IN ('allocated', 'resolved')
        )`,
    [env, id],
  )
  if (rows.length !== 1) return []
  const r = rows[0]
  return [{
    family: r.family,
    tx: r.tx,
    kind: 'invoice',
    ref: r.id,
    amount: r.captured,
    at: r.at,
    owner: r.owner ?? undefined,
    target: r.target ?? undefined,
    display: r.display,
    refunds: [],
    parts: [],
  }]
}

export async function legacyDirectSettledInvoiceFacts(db: Connection, id: string): Promise<Fact[]> {
  if (isD4uInvoiceId(id) || !await hasUnifiedPayments(db)) return []
  const env = businessEnvironment()
  const { rows } = await db.query(
    `SELECT o.id, o.display_id::text AS display,
            coalesce(inv.payload->>'owner_id', o.customer_id) AS owner,
            coalesce(inv.payload->>'target_order_id', o.metadata->>'target_order_id') AS target,
            u.amount_cents::text AS amount,
            coalesce(u.captured_at, u.settled_at) AS at,
            u.provider_payment_id AS tx, e.gateway_family AS family
       FROM "order" o
       JOIN d4u_content_record inv ON inv.key = 'invoice:' || o.display_id
         AND inv.deleted_at IS NULL AND inv.payload->>'order_id' = o.id
       JOIN order_payment_collection opc ON opc.order_id = o.id AND opc.deleted_at IS NULL
       JOIN payment_collection pc ON pc.id = opc.payment_collection_id
         AND pc.id = inv.payload->>'payment_collection_id' AND pc.deleted_at IS NULL
       JOIN d4u_payment_intent u ON u.business_env = $1
         AND u.target_type = 'invoice'
         AND u.target_id = o.id
         AND u.status = 'settled'
         AND u.posting_session_id IS NULL
         AND (u.fulfilled_order_id IS NULL OR u.fulfilled_order_id = o.id)
         AND u.amount_cents = round((inv.payload->>'amount')::numeric * 100)
         AND lower(u.currency_code) = 'usd'
         AND u.provider_payment_id IS NOT NULL
       JOIN d4u_payment_gateway_evidence e ON e.business_env = u.business_env
         AND e.session_id = u.intent_no
         AND e.psp_transaction_id = u.provider_payment_id
         AND e.target_type = 'invoice'
         AND e.target_ref = o.id
         AND e.allocation_status = 'allocated'
         AND e.amount_minor = u.amount_cents
         AND lower(e.currency_code) = 'usd'
         AND e.gateway_family = CASE WHEN u.channel = 'paypal' THEN 'paypal' ELSE 'ocean' END
       JOIN d4u_payment_contact f ON f.business_env = u.business_env
         AND f.session_id = u.intent_no
         AND f.target_type = 'invoice'
         AND f.target_id = o.id
         AND f.provider_id = u.provider_id
      WHERE o.id = $2 AND o.deleted_at IS NULL AND NOT o.is_draft_order
        AND o.metadata->>'is_invoice' = 'true'
        AND lower(o.currency_code) = 'usd'
        AND ${ordinaryOrderSql}
        AND (o.status IN ('pending', 'completed') OR (
          o.status = 'canceled' AND EXISTS (
            SELECT 1 FROM d4u_order_payment_link l
             WHERE l.business_env = $1 AND l.source_kind = 'invoice' AND l.source_ref = o.id
          )
        ))
        AND coalesce(pc.captured_amount, 0) = 0 AND coalesce(pc.refunded_amount, 0) = 0
        AND pc.amount * 100 = u.amount_cents
        AND u.amount_cents > 0
        AND NOT EXISTS (SELECT 1 FROM d4u_custom_order archived WHERE archived.medusa_order_id = o.id)
        AND NOT EXISTS (
          SELECT 1 FROM payment p
           WHERE p.payment_collection_id = pc.id AND p.deleted_at IS NULL
             AND (p.captured_at IS NOT NULL OR EXISTS (
               SELECT 1 FROM capture c WHERE c.payment_id = p.id AND c.deleted_at IS NULL
             ))
        )
        AND NOT EXISTS (
          SELECT 1 FROM d4u_payment_gateway_evidence x
           WHERE x.business_env = $1 AND x.target_type = 'invoice'
             AND x.target_ref = o.id
             AND x.allocation_status NOT IN ('allocated', 'resolved')
        )`,
    [env, id],
  )
  if (rows.length !== 1) return []
  const r = rows[0]
  return [{
    family: r.family,
    tx: r.tx,
    kind: 'invoice',
    ref: r.id,
    amount: r.amount,
    at: r.at,
    owner: r.owner ?? undefined,
    target: r.target ?? undefined,
    display: r.display,
    refunds: [],
    parts: [],
  }]
}

export async function nativeFacts(db:Connection,id:string):Promise<Fact[]> {
  if (isD4uInvoiceId(id)) return d4uInvoiceFacts(db, id)
  const {rows}=await db.query(nativeSql,[businessEnvironment(),id])
  if (!rows.length) return legacyDirectSettledInvoiceFacts(db, id)
  for (const row of rows) if (row.posting) {
    const fact=await postingFact(db,row.payment_session_id,id)
    if (!fact || fact.status!=='settled' || fact.transaction_id!==row.tx || fact.amount_cents!==row.amount) return []
    row.at=fact.paid_at
    if (row.order_kind==='standard') {
      row.identity_conflict=!!fact.customer_id && row.customer_id!==fact.customer_id
      row.customer_id=fact.customer_id
    }
  }
  const b=rows[0]
  requireFact(rows.reduce((n,r)=>n+BigInt(r.amount),0n)===BigInt(b.grand))
  const invoice=b.order_kind==='invoice'
  const {rows:lines}=invoice?{rows:[]}:await db.query(`SELECT ${nativeLineColumns},coalesce(i.unit_price,l.unit_price)::text unit_price,
    (SELECT coalesce(sum(a.amount),0)::text FROM order_line_item_adjustment a
      WHERE a.item_id=l.id AND a.version=i.version AND a.deleted_at IS NULL) discount
    FROM ${nativeLineTables}
    WHERE i.order_id=$1 AND i.version=$2 AND i.deleted_at IS NULL AND i.quantity>0 ORDER BY i.id`,[id,b.version])
  requireFact(invoice || lines.length)
  return rows.map(r=>{
    const refunds:VerifiedRefund[]=r.refunds??[]
    requireFact(refunds.reduce((n,f)=>n+BigInt(f.amount),0n)===BigInt(r.returned))
    return {family:r.family,tx:r.tx,kind:invoice?'invoice':'native',ref:r.ref,amount:r.amount,at:r.at,
      owner:r.owner,target:invoice?r.target:null,display:r.display,refunds,parts:invoice?[]:[{amount:r.amount,order:{
        id,customer_id:r.customer_id,identity_conflict:r.identity_conflict,medusa_order_id:id,order_no:'#'+r.display,title:lines[0].title,
        product_total_cents:String(BigInt(r.grand)-BigInt(r.freight)),shipping_fee_cents:r.freight,
        spec_json:{lines,version:r.version}
      }}]}
  })
}

// Reconstruct a progress capture from the locked allocation, the immutable
// receipt and the same gateway evidence used by the regular card projector.
async function progressFact(db:Connection,i:Row,posting:boolean):Promise<Fact> {
  const {rows}=await db.query(`SELECT p.id,p.order_id,p.order_no,p.next_amount_cents::text amount
    FROM d4u_order_progress_link_item p JOIN d4u_order_progress_link l ON l.id=p.link_id
    WHERE p.payment_card_id=$1 AND p.paid_at IS NOT NULL AND p.confirmed_at IS NOT NULL
      AND l.customer_id=$2 AND l.currency_code='usd' ORDER BY p.sort_order,p.id`,[i.card,i.customer_id])
  requireFact(i.intent_id===i.id && rows.length===i.settled.length && rows.length===i.items.length &&
    new Set(rows.map(r=>r.order_id)).size===rows.length)
  const parts=rows.map(r=>{
    const matches=(item:Row)=>item.item_type==='flow_order_milestone' && item.progress_link_item_id===r.id &&
      item.order_id===r.order_id && item.order_no===r.order_no && String(item.amount_cents)===r.amount
    requireFact(i.items.some(matches) && i.settled.some((item:Row)=>matches(item) && String(item.allocated_amount_cents)===r.amount))
    return {progressOrder:r.order_id,amount:r.amount}
  })
  requireFact(parts.reduce((n,p)=>n+BigInt(p.amount),0n)===BigInt(i.amount))
  // Post completed returns independently during recovery. Reconciliation must
  // still see and reject any pending reservation below.
  const {rows:returns}=await db.query(`SELECT provider_refund_id id,completed_at at,amount_cents::bigint::text amount,
      status,currency_code,provider_family FROM d4u_custom_refund WHERE payment_intent_id=$1
      AND deleted_at IS NULL AND (status='succeeded' OR (NOT $2::boolean AND status<>'failed'))
      ORDER BY completed_at,id`,[i.id,posting])
  const refunds=returns.map(r=>{
    requireFact(r.id && r.at && r.status==='succeeded' && r.currency_code==='usd' && r.provider_family===i.family)
    return {id:r.id,at:r.at,amount:r.amount}
  })
  if (i.allocation_status==='resolved') requireFact(refunds.reduce((n,r)=>n+BigInt(r.amount),0n)===BigInt(i.amount))
  return {family:i.family,tx:i.tx,kind:'card',ref:i.card,amount:i.amount,at:i.at,parts,refunds}
}

export async function customFacts(db:Connection,id:string,postingCard?:string):Promise<Fact[]> {
  const {rows:matches}=await db.query(`SELECT i.id,i.customer_id,i.payment_card_id card,i.custom_order_id,
    i.provider_payment_id tx,${actualCardProvider} provider,i.amount_cents::bigint::text amount,
    coalesce(i.settled_at,c.paid_at) at,e.gateway_family family,e.allocation_status,
    c.receipt_json->'card'->'settled_items' settled,c.receipt_json->>'payment_intent_id' intent_id,c.items_json items
    FROM d4u_custom_payment_intent i JOIN d4u_payment_gateway_evidence e
      ON e.target_type='custom_order' AND e.target_ref=coalesce(i.payment_card_id,i.custom_order_id)
      AND e.business_env=$1 AND e.session_id=i.intent_no AND e.psp_transaction_id=i.provider_payment_id
      AND (e.allocation_status='allocated' OR (e.allocation_status='resolved' AND e.note='CAPTURE_REFUNDED'))
      AND e.amount_minor=i.amount_cents AND lower(e.currency_code)='usd'
      AND e.gateway_family=split_part(i.payment_provider,'_',1)
    LEFT JOIN d4u_custom_payment_card c ON c.id=i.payment_card_id AND c.deleted_at IS NULL AND c.status='paid'
      AND c.customer_id=i.customer_id AND c.provider_payment_id=i.provider_payment_id AND c.provider=${actualCardProvider}
      AND lower(c.currency_code)='usd' AND (c.receipt_json->'card'->>'settled_total_cents')::numeric=i.amount_cents
    WHERE i.id=$2 AND i.deleted_at IS NULL AND ((i.status='settled' AND i.settled_at IS NOT NULL)
        OR (c.id=$3 AND i.status='captured_pending_allocation' AND i.verified_capture_json IS NOT NULL))
      AND lower(i.currency_code)='usd' AND (i.payment_card_id IS NULL OR c.id IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence x WHERE x.business_env=$1
        AND x.session_id=i.intent_no AND x.allocation_status NOT IN ('allocated','resolved'))`,[businessEnvironment(),id,postingCard])
  if (!matches.length) return []
  requireFact(matches.length===1)
  const i=matches[0]
  if (i.settled?.[0]?.item_type==='flow_order_milestone') return [await progressFact(db,i,postingCard===i.card)]
  if (postingCard || i.allocation_status!=='allocated') return []
  const {rows}=await db.query(`SELECT t.id tranche,t.amount_cents::bigint::text amount,o.*,
    coalesce(n.display_id::text,nullif(to_jsonb(o)->>'display_id',''),o.order_no) display
    FROM d4u_custom_payment_tranche t JOIN d4u_custom_order o ON o.id=t.custom_order_id
    LEFT JOIN "order" n ON n.id=o.medusa_order_id AND n.deleted_at IS NULL
    WHERE t.payment_card_id IS NOT DISTINCT FROM $1::text AND ($1 IS NOT NULL OR t.custom_order_id=$2)
      AND t.provider_payment_id=$3 AND t.provider=$4 AND t.deleted_at IS NULL AND t.status='captured'
      AND lower(t.currency_code)='usd' AND o.customer_id=$5 AND lower(o.currency_code)='usd'
      AND o.deleted_at IS NULL AND o.status<>'draft'
      AND ((o.medusa_order_id IS NULL AND o.promoted_at IS NOT NULL) OR n.id IS NOT NULL)
    ORDER BY o.id`,[i.card,i.custom_order_id,i.tx,i.provider,i.customer_id])
  const parts:Part[]=rows.map(o=>({order:o,amount:o.amount,tranche:o.tranche}))
  if (i.card) {
    const bills=await db.query(`SELECT id,paid_total_cents::bigint::text amount FROM d4u_shipping_fee_bill
      WHERE paid_payment_card_id=$1 AND provider_payment_id=$2 AND provider=$3 AND customer_id=$4 AND deleted_at IS NULL
        AND lower(currency_code)='usd' AND status IN ('paid','refunded')`,[i.card,i.tx,i.provider,i.customer_id])
    for (const b of bills.rows) parts.push({bill:b.id,amount:b.amount})
    requireFact(Array.isArray(i.settled) && i.settled.length===parts.length && parts.every(p=>
      i.settled.filter((s:Row)=>String(s.allocated_amount_cents)===p.amount && (p.bill?
        s.shipping_fee_bill_id===p.bill && !s.custom_order_id:s.custom_order_id===p.order!.id && !s.shipping_fee_bill_id)).length===1))
  } else requireFact(rows.length===1)
  requireFact(parts.reduce((n,p)=>n+BigInt(p.amount),0n)===BigInt(i.amount))
  const {rows:returns}=await db.query(`SELECT provider_refund_id id,completed_at at,amount_cents::bigint::text amount,
    tranche_id,metadata_json->>'shipping_fee_bill_id' bill,status,currency_code,provider_family
    FROM d4u_custom_refund WHERE (tranche_id=ANY($1) OR payment_intent_id=$2)
      AND deleted_at IS NULL AND status<>'failed'`,[rows.map(o=>o.tranche),id])
  const refunds=returns.map(r=>{
    const p=parts.find(p=>p.bill?p.bill===r.bill:p.tranche===r.tranche_id)
    requireFact(p && r.id && r.status==='succeeded' && r.currency_code==='usd' && r.provider_family===i.family)
    return {id:r.id,at:r.at,amount:r.amount,splits:[{target:p.bill?'shipping_fee_bill:'+p.bill:'custom:'+p.order!.id,cents:BigInt(r.amount)}]}
  })
  return [{...i,kind:i.card?'card':'tranche',ref:i.card??rows[0].tranche,parts,refunds} as Fact]
}


// Re-read each original payment before release. An unmatched guard, pending
// refund, changed allocation or missing session makes the source unprovable.
export async function assertPaymentCurrent(db:Connection,id:string,paid:string) {
  const {rows:[order]}=await db.query(`SELECT detail_json->>'payment_basis' basis,
    detail_json#>>'{classification,pending}' pending,customer_no FROM d4u_order WHERE id=$1`,[id])
  requireFact(order.pending!=='true' && order.basis!=='snapshot','PAYMENT_REVIEW_REQUIRED')
  const hasD4u = await hasD4uInvoiceTable(db)
  const d4uJoin = hasD4u
    ? `LEFT JOIN public.d4u_invoice di ON l.source_kind='invoice' AND di.id=l.source_ref AND di.deleted_at IS NULL`
    : ''
  const nativeIdExpr = hasD4u ? `coalesce(di.id, pc.order_id, n_direct.id)` : `coalesce(pc.order_id, n_direct.id)`
  const {rows}=await db.query(`SELECT DISTINCT l.source_kind,l.source_ref,l.gateway_family,l.external_tx_id,
    ${nativeIdExpr} native_id,i.id intent FROM d4u_order_payment_link l
    LEFT JOIN payment p ON l.source_kind IN ('native','invoice') AND p.id=l.source_ref AND p.deleted_at IS NULL
    LEFT JOIN order_payment_collection pc ON pc.payment_collection_id=p.payment_collection_id AND pc.deleted_at IS NULL
    LEFT JOIN "order" n_direct ON l.source_kind='invoice' AND n_direct.id=l.source_ref AND n_direct.deleted_at IS NULL
    ${d4uJoin}
    LEFT JOIN d4u_custom_payment_tranche t ON l.source_kind='tranche' AND t.id=l.source_ref AND t.deleted_at IS NULL
    LEFT JOIN d4u_custom_payment_intent i ON i.provider_payment_id=l.external_tx_id AND i.deleted_at IS NULL
      AND ((l.source_kind='card' AND i.payment_card_id=l.source_ref) OR i.custom_order_id=t.custom_order_id)
    WHERE l.business_env=$1 AND l.order_id=$2`,[businessEnvironment(),id])
  if (!rows.length && order.basis!=='links') return
  requireFact(order.customer_no && rows.length)
  let net=0n
  for (const row of rows) {
    const facts=row.native_id?await nativeFacts(db,row.native_id):row.intent?await customFacts(db,row.intent):[]
    const c=facts.find(f=>f.family===row.gateway_family && f.tx===row.external_tx_id && f.ref===row.source_ref)
    requireFact(c)
    const ledger=await allocations(db,c)
    await ledger.verify()
    for (const r of c.refunds)
      requireFact(ledger.existing('refund:'+r.id).reduce((n,i)=>n-BigInt(i.delta_cents),0n)===BigInt(r.amount))
    net+=ledger.balance('order:'+id)
  }
  requireFact(net===BigInt(paid))
}
