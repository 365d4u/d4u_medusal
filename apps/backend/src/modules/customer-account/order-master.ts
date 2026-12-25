import { requireCustomOrderAdminMutations } from '../../lib/flow-transition-guards'
import { closePendingProgress, latestProgressStatus } from './progress-queue'
import type { MedusaContainer } from '@medusajs/framework/types'
import { syncNativeMilestone } from '../../adapters/order-center-native'
import { adminLine, paymentStatusSql, productFields } from './order-products'
import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { resolveCustomerProfileOrderNos, resolveRootCustomer } from './customer-root'
import { evaluateUnifiedOrderStagePaymentGate, studioStages, unifiedOrderStatuses, type AdminUnifiedOrderCreateRequest,
  type AdminUnifiedOrderMilestonesRequest, type AdminUnifiedOrderPricingRequest,
  type AdminUnifiedOrderQuery, type AdminUnifiedOrderListResponse, type UnifiedOrder,
  type UnifiedOrderSummary } from '../../shared/contracts'
import { assertPaymentCurrent, paymentLinks } from './order-payment-links'
import { listOrderStageMediaGroups, ownedOrderMedia } from './order-stage-media'

type Cents = bigint | string | number
const maxAmount = 9223372036854775807n
function invalid(): never { throw new AccountError(400,'INVALID_ORDER_REQUEST') }
function amount(value:Cents) {
  if ((typeof value==='number' && !Number.isSafeInteger(value)) ||
      !/^\d{1,19}$/.test(String(value)) || BigInt(value)>maxAmount) invalid()
  return BigInt(value)
}

export function calculateProductPaidRatioBps(totalPaidCents:Cents,productTotalCents:Cents|null) {
  if (productTotalCents==null || BigInt(productTotalCents)<=0n) return null
  const product = amount(productTotalCents)
  const ratio = (amount(totalPaidCents)*20000n + product)/(2n*product)
  if (ratio>BigInt(Number.MAX_SAFE_INTEGER)) invalid()
  return Number(ratio)
}

function grandTotal(product:Cents|null,shipping:Cents,adjustment:Cents=0) {
  const fee = amount(shipping)
  return product===null ? null : amount(amount(product)+fee+BigInt(adjustment)).toString()
}

const months = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC']

// Fixed UTC+8 company calendar. Neither the host locale nor the PG timezone
// determines the month or its English abbreviation.
function orderMonth(now:Date) {
  const beijing = new Date(now.getTime()+8*3600000)
  return beijing.toISOString().slice(2,4)+months[beijing.getUTCMonth()]
}

// An installation may have only some of the source modules. PostgreSQL resolves
// relation names at parse time, so only include tables that actually exist.
// Keep soft-deleted numbers reserved and include both aliases of each piece.
async function orderHistory(db:Connection) {
  const {rows:[tables]} = await db.query(`SELECT
    to_regclass('public.d4u_order') IS NOT NULL AS orders,
    to_regclass('public.d4u_flow_order_staging') IS NOT NULL AS flow,
    to_regclass('public.d4u_custom_order') IS NOT NULL AS custom`)
  const sources:string[] = []
  if (tables.orders) sources.push(
    'SELECT upper(btrim(order_no)) AS no FROM public.d4u_order',
    'SELECT upper(btrim(legacy_order_no)) AS no FROM public.d4u_order WHERE legacy_order_no IS NOT NULL')
  if (tables.flow) sources.push(
    'SELECT upper(btrim(order_no)) AS no FROM public.d4u_flow_order_staging',
    'SELECT upper(btrim(flow_product_no)) AS no FROM public.d4u_flow_order_staging')
  if (tables.custom) sources.push('SELECT upper(btrim(order_no)) AS no FROM public.d4u_custom_order')
  return sources.join(' UNION ALL ') || 'SELECT NULL::text AS no WHERE false'
}

// Backfill can race with live orders. Update only months that actually advance,
// without consuming a number or touching timestamps on a replay.
export async function syncOrderMonthlySequences(db:Connection) {
  const history = await orderHistory(db)
  await db.query(`INSERT INTO public.d4u_order_monthly_seq AS seq(order_month,last_seq)
    SELECT substr(no,3,5),max(substr(no,8)::bigint) FROM (${history}) history
    WHERE no ~ $1 GROUP BY 1 ORDER BY 1
    ON CONFLICT (order_month) DO UPDATE
      SET last_seq=greatest(seq.last_seq,excluded.last_seq),updated_at=now()
      WHERE seq.last_seq<excluded.last_seq`,['^CD[0-9]{2}('+months.join('|')+')[0-9]+$'])
}

// Hold the lock through order and source insertion. Historical imports can
// arrive after bootstrap, so recheck the numeric high-water mark on every issue.
export async function allocateNextOrderNo(db:Connection,now=new Date()) {
  requireCustomOrderAdminMutations()
  const month = orderMonth(now)
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['d4u:order-monthly-seq:'+month])
  const history = await orderHistory(db)
  for (;;) {
    const {rows:[counter]} = await db.query(`INSERT INTO public.d4u_order_monthly_seq AS seq(order_month,last_seq)
      SELECT $1,coalesce(max(substr(no,8)::bigint),0)+1 FROM (${history}) history WHERE no ~ $2
      ON CONFLICT (order_month) DO UPDATE
        SET last_seq=greatest(seq.last_seq+1,excluded.last_seq),updated_at=now()
      RETURNING last_seq::text`,[month,'^CD'+month+'[0-9]+$'])
    const no = 'CD'+month+counter.last_seq.padStart(4,'0')
    // A legacy writer may have committed between calibration and this check.
    const {rows} = await db.query(`SELECT 1 FROM (${history}) history WHERE no=$1 LIMIT 1`,[no])
    if (!rows.length) return no
  }
}

// Keep untrusted snapshots and audit records out of every response, including PATCH.
const summary = `${paymentStatusSql},${productFields},id,order_no,legacy_order_no,customer_no,medusa_order_id,origin,fulfillment_mode,title,
  status,preview_url,currency_code,minor_digits,product_total_cents,shipping_fee_cents,adjustment_cents,
  grand_total_cents,total_paid_cents,paid_ratio_bps,current_stage,is_test,version,created_at,updated_at`
const detail = summary + `,threshold_policy_code,threshold_policy_snapshot_json,custom_stage_thresholds_json,
  sketch_at,cad_at,production_at,ready_at,shipping_at,delivered_at,spec_json,shipping_carrier,tracking_number,tracking_url`

type Create = AdminUnifiedOrderCreateRequest & { origin?: 'website_admin'|'website_checkout'|'crm_api' }
export async function createUnifiedOrder(work:AccountWork,input:Create,scope?:MedusaContainer) {
  const grand = grandTotal(input.product_total_cents,input.shipping_fee_cents)
  const no = input.customer_no.trim().toUpperCase()
  if (!/^CUS[0-9]+$/.test(no) || !input.title.trim()) invalid()
  return work.transaction(async db=>{
    const line=await adminLine(db,input,scope)
    const root = await resolveRootCustomer(db,{customer_no:no})
    if (!root || !(await db.query(`SELECT 1 FROM public.d4u_customer_profile
      WHERE customer_no=$1 AND status='active' FOR SHARE`,[root.root_customer_no])).rows.length)
      throw new AccountError(409,'CUSTOMER_NOT_ACTIVE')
    const policy = input.threshold_policy_code===undefined ? null : (await db.query(`SELECT code,stages_json
      FROM public.d4u_custom_threshold_policy WHERE code=$1 AND active AND deleted_at IS NULL`,
      [input.threshold_policy_code])).rows[0]
    if (input.threshold_policy_code!==undefined && !policy) invalid()
    const id = 'ORD_'+randomBytes(16).toString('hex').toUpperCase()
    const orderNo = await allocateNextOrderNo(db)
    const {rows:[order]} = await db.query<UnifiedOrder>(`INSERT INTO public.d4u_order
      (id,order_no,customer_no,origin,fulfillment_mode,title,product_total_cents,shipping_fee_cents,
        grand_total_cents,threshold_policy_code,threshold_policy_snapshot_json,line_items)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING `+detail,
      [id,orderNo,root.root_customer_no,input.origin??'website_admin',input.fulfillment_mode,input.title.trim(),
        input.product_total_cents,input.shipping_fee_cents,grand,policy?.code,policy?.stages_json,JSON.stringify([line])])
    await db.query(`INSERT INTO public.d4u_order_source(id,source_system,source_key,order_id)
      VALUES ('website:'||$1,'website',$1,$1)`,[id])
    return order
  })
}

export async function readUnifiedOrder(db:Connection,id:string,version?:number) {
  const {rows:[order]} = await db.query<UnifiedOrder>('SELECT '+detail+
    ' FROM public.d4u_order WHERE deleted_at IS NULL AND id=$1'+(version===undefined?'':' FOR UPDATE'),[id])
  if (!order) throw new AccountError(404,'ORDER_NOT_FOUND')
  if (version!==undefined && version!==order.version) throw new AccountError(409,'ORDER_VERSION_CONFLICT')
  return order
}

// Classify against the locked row, never against a caller-supplied fulfillment mode.
function guardCustomOrderChange(order: UnifiedOrder) {
  if (order.fulfillment_mode !== 'standard') requireCustomOrderAdminMutations()
}

export async function updateUnifiedOrderPricing(work:AccountWork,
  input:AdminUnifiedOrderPricingRequest & {id:string,actor_id:string}) {
  if (!input.actor_id?.trim() || !Number.isInteger(input.version) ||
      (input.product_total_cents===undefined && input.shipping_fee_cents===undefined)) invalid()
  return work.transaction(async db=>{
    const order = await readUnifiedOrder(db,input.id,input.version)
    guardCustomOrderChange(order)
    const product = input.product_total_cents===undefined ? order.product_total_cents : input.product_total_cents
    const shipping = input.shipping_fee_cents??order.shipping_fee_cents
    const grand = grandTotal(product,shipping,order.adjustment_cents)
    if ((calculateProductPaidRatioBps(order.total_paid_cents,product)??0)>2147483647) invalid()
    // The locked version is the audit pre-image. A price increase never clears milestones.
    const {rows:[updated]} = await db.query<UnifiedOrder>(`UPDATE public.d4u_order SET
      product_total_cents=$2,shipping_fee_cents=$3,grand_total_cents=$4,version=version+1,updated_at=now(),
      detail_json=jsonb_set(coalesce(detail_json,'{}'),'{pricing_history}',
        coalesce(detail_json->'pricing_history','[]') || jsonb_build_object('version',version,
          'actor_id',$5::text,'at',now(),'product_total_cents',product_total_cents::text,
          'shipping_fee_cents',shipping_fee_cents::text))
      WHERE id=$1 RETURNING `+detail,[order.id,product,shipping,grand,input.actor_id])
    return updated
  })
}

const milestones = ['current_stage','status','shipping_carrier','tracking_number','tracking_url',
  'sketch_at','cad_at','production_at','ready_at','shipping_at','delivered_at'] as const

export async function updateUnifiedOrderMilestones(work:AccountWork,input:AdminUnifiedOrderMilestonesRequest & {id:string},
  native?:{scope:MedusaContainer,actorId:string}) {
  const keys = milestones.filter(key=>input[key]!==undefined)
  if (!Number.isInteger(input.version) || !keys.length || (input.status!==undefined && !unifiedOrderStatuses.includes(input.status)) ||
      (input.current_stage!==undefined && !studioStages.includes(input.current_stage))) invalid()
  return work.transaction(async db=>{
    const order = await readUnifiedOrder(db,input.id,input.version)
    if (keys.some(key=>key==='current_stage' || key==='status' || key.endsWith('_at')))
      guardCustomOrderChange(order)
    const delivered = input.delivered_at || input.current_stage==='delivered' || input.status==='delivered' || input.status==='completed'
    const shipping = input.shipping_at || input.current_stage==='shipping' || input.status==='shipping' || input.status==='shipped'
    if (shipping || delivered || input.tracking_number || input.tracking_url) {
      const deliveryGate = evaluateUnifiedOrderStagePaymentGate(order, delivered?'delivered':'shipping')
      if (deliveryGate.is_hard_blocked)
        throw new AccountError(409,'FULL_PAYMENT_REQUIRED',undefined,{
          target_stage: deliveryGate.target_stage,
          grand_total_cents: deliveryGate.grand_total_cents,
          total_paid_cents: deliveryGate.paid_cents,
          shortfall_cents: deliveryGate.shortfall_cents,
        })
      await assertPaymentCurrent(db,order.id,order.total_paid_cents)
    } else if (
      order.fulfillment_mode==='bespoke' &&
      input.current_stage!==undefined &&
      input.current_stage!==order.current_stage
    ) {
      const stageGate = evaluateUnifiedOrderStagePaymentGate(order, input.current_stage)
      if (!stageGate.is_met && input.confirm_under_threshold!==true)
        throw new AccountError(409,'STAGE_THRESHOLD_CONFIRMATION_REQUIRED',undefined,{
          target_stage: stageGate.target_stage,
          threshold_cents: stageGate.threshold_cents,
          threshold_ratio_bps: stageGate.threshold_ratio_bps,
          total_paid_cents: stageGate.paid_cents,
          paid_ratio_bps: stageGate.paid_ratio_bps,
          shortfall_cents: stageGate.shortfall_cents,
          is_unpriced: stageGate.is_unpriced,
        })
    }
    const set = keys.map((key,i)=>key+'=$'+(i+2))
    const {rows:[updated]} = await db.query<UnifiedOrder>('UPDATE public.d4u_order SET '+set.join(',')+
      ',version=version+1,updated_at=now() WHERE id=$1 RETURNING '+detail,[order.id,...keys.map(k=>input[k])])
    const stage=input.status==='cancelled'?'cancelled':delivered?'delivered':shipping?'shipping':null
    if (stage==='cancelled' || stage==='delivered' || (order.fulfillment_mode==='bespoke' &&
        (stage || input.current_stage==='ready' || input.status==='ready' || input.ready_at)))
      await closePendingProgress(db,order.id,stage==='cancelled')
    if (native && stage && order.fulfillment_mode==='standard' && order.medusa_order_id && order.origin!=='legacy_flow')
      await syncNativeMilestone(db,native.scope,native.actorId,updated,stage)
    return updated
  })
}

export async function listUnifiedOrders(db:Connection,input:AdminUnifiedOrderQuery={}):Promise<AdminUnifiedOrderListResponse> {
  const {limit=20,offset=0} = input
  const filters = ['deleted_at IS NULL'], values:unknown[] = []
  function bind(value:unknown) { return '$'+values.push(value) }
  for (const key of ['status','origin','fulfillment_mode'] as const)
    if (input[key]!==undefined) filters.push(key+'='+bind(input[key]))
  for (const key of ['order_no','legacy_order_no'] as const)
    if (input[key]) filters.push('upper(btrim('+key+'))='+bind(input[key].trim().toUpperCase()))
  async function family(term:string,email:boolean) {
    const root = await resolveRootCustomer(db,email ? {email:term} : {customer_no:term.trim().toUpperCase()})
    return 'customer_no=ANY('+bind(root?.all_customer_nos??[])+'::text[])'
  }
  if (input.customer_no) filters.push(await family(input.customer_no,false))
  if (input.customer_profile_id) {
    const memberNos = await resolveCustomerProfileOrderNos(db,input.customer_profile_id)
    filters.push('customer_no=ANY('+bind(memberNos)+'::text[])')
  }
  if (input.email) filters.push(await family(input.email,true))
  if (input.q) {
    const q = input.q.trim().toUpperCase(), term = bind(q)
    const member = await family(q,q.includes('@'))
    filters.push('(upper(btrim(order_no))='+term+' OR upper(btrim(legacy_order_no))='+term+' OR '+member+')')
  }
  const from = ' FROM public.d4u_order WHERE '+filters.join(' AND ')
  const {rows:[{count}]} = await db.query('SELECT count(*)::int AS count'+from,values)
  const {rows:orders} = await db.query<UnifiedOrderSummary>('SELECT '+summary+from+
    ' ORDER BY created_at DESC,id LIMIT '+bind(limit)+' OFFSET '+bind(offset),values)
  return {orders,count,limit,offset}
}

export async function getUnifiedOrderDetail(db:Connection,id:string) {
  const order = await readUnifiedOrder(db,id)
  const files = await ownedOrderMedia(db,id,true)
  return {...order,latest_progress_status:await latestProgressStatus(db,id),stage_media:files.filter(m=>m.is_visible),
    stage_media_groups:await listOrderStageMediaGroups(db,order,files),payment_links:await paymentLinks(db,{order:id})}
}
