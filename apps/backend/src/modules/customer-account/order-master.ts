import { randomBytes } from 'node:crypto'
import type { Connection } from '../customization/store'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { resolveRootCustomer } from './customer-root'
import { studioStages, unifiedOrderStatuses, type AdminUnifiedOrderCreateRequest,
  type AdminUnifiedOrderMilestonesRequest, type AdminUnifiedOrderPricingRequest,
  type AdminUnifiedOrderQuery, type AdminUnifiedOrderListResponse, type UnifiedOrder,
  type UnifiedOrderSummary } from '../../shared/contracts'
import { visibleOrderMedia } from './order-stage-media'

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

// Company calendar is Beijing time (UTC+8), independent of process and PG timezones.
// The caller holds the daily counter row through insertion of the order and source.
export async function allocateNextOrderNo(db:Connection,now=new Date()) {
  const date = new Date(now.getTime()+8*3600000).toISOString().slice(2,10).replaceAll('-','')
  for (;;) {
    const {rows:[counter]} = await db.query(`INSERT INTO public.d4u_order_daily_seq(order_date,last_seq)
      VALUES ($1,1) ON CONFLICT (order_date) DO UPDATE
      SET last_seq=public.d4u_order_daily_seq.last_seq+1,updated_at=now() RETURNING last_seq`,[date])
    const no = 'CD'+date+String(counter.last_seq).padStart(4,'0')
    // Reserve historical and soft-deleted numbers even before the first backfill.
    const {rows} = await db.query(`SELECT 1 FROM public.d4u_order
        WHERE upper(btrim(order_no))=$1 OR upper(btrim(legacy_order_no))=$1
      UNION ALL SELECT 1 FROM public.d4u_flow_order_staging WHERE upper(btrim(order_no))=$1
      UNION ALL SELECT 1 FROM public.d4u_custom_order WHERE upper(btrim(order_no))=$1 LIMIT 1`,[no])
    if (!rows.length) return no
  }
}

// Keep untrusted snapshots and audit records out of every response, including PATCH.
const summary = `id,order_no,legacy_order_no,customer_no,medusa_order_id,origin,fulfillment_mode,title,
  status,preview_url,currency_code,minor_digits,product_total_cents,shipping_fee_cents,adjustment_cents,
  grand_total_cents,total_paid_cents,paid_ratio_bps,current_stage,is_test,version,created_at,updated_at`
const detail = summary + `,threshold_policy_code,threshold_policy_snapshot_json,custom_stage_thresholds_json,
  sketch_at,cad_at,production_at,ready_at,shipping_at,delivered_at,spec_json,shipping_carrier,tracking_number,tracking_url`

type Create = AdminUnifiedOrderCreateRequest & { origin?: 'website_admin'|'website_checkout'|'crm_api' }
export async function createUnifiedOrder(work:AccountWork,input:Create) {
  const grand = grandTotal(input.product_total_cents,input.shipping_fee_cents)
  const no = input.customer_no.trim().toUpperCase()
  if (!/^CUS[0-9]+$/.test(no) || !input.title.trim()) invalid()
  return work.transaction(async db=>{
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
        grand_total_cents,threshold_policy_code,threshold_policy_snapshot_json)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING `+detail,
      [id,orderNo,root.root_customer_no,input.origin??'website_admin',input.fulfillment_mode,input.title.trim(),
        input.product_total_cents,input.shipping_fee_cents,grand,policy?.code,policy?.stages_json])
    await db.query(`INSERT INTO public.d4u_order_source(id,source_system,source_key,order_id)
      VALUES ('website:'||$1,'website',$1,$1)`,[id])
    return order
  })
}

async function read(db:Connection,id:string,version?:number) {
  const {rows:[order]} = await db.query<UnifiedOrder>('SELECT '+detail+
    ' FROM public.d4u_order WHERE deleted_at IS NULL AND id=$1'+(version===undefined?'':' FOR UPDATE'),[id])
  if (!order) throw new AccountError(404,'ORDER_NOT_FOUND')
  if (version!==undefined && version!==order.version) throw new AccountError(409,'ORDER_VERSION_CONFLICT')
  return order
}

export async function updateUnifiedOrderPricing(work:AccountWork,
  input:AdminUnifiedOrderPricingRequest & {id:string,actor_id:string}) {
  if (!input.actor_id?.trim() || !Number.isInteger(input.version) ||
      (input.product_total_cents===undefined && input.shipping_fee_cents===undefined)) invalid()
  return work.transaction(async db=>{
    const order = await read(db,input.id,input.version)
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

export async function updateUnifiedOrderMilestones(work:AccountWork,input:AdminUnifiedOrderMilestonesRequest & {id:string}) {
  const keys = milestones.filter(key=>input[key]!==undefined)
  if (!Number.isInteger(input.version) || !keys.length || (input.status!==undefined && !unifiedOrderStatuses.includes(input.status)) ||
      (input.current_stage!==undefined && !studioStages.includes(input.current_stage))) invalid()
  return work.transaction(async db=>{
    const order = await read(db,input.id,input.version)
    const shipping = input.shipping_at || input.delivered_at || input.tracking_number || input.tracking_url ||
      input.current_stage==='shipping' || input.current_stage==='delivered' ||
      ['shipping','shipped','delivered','completed'].includes(input.status??'')
    if (shipping && (order.grand_total_cents===null || BigInt(order.total_paid_cents)<BigInt(order.grand_total_cents)))
      throw new AccountError(409,'FULL_PAYMENT_REQUIRED')
    const set = keys.map((key,i)=>key+'=$'+(i+2))
    const {rows:[updated]} = await db.query<UnifiedOrder>('UPDATE public.d4u_order SET '+set.join(',')+
      ',version=version+1,updated_at=now() WHERE id=$1 RETURNING '+detail,[order.id,...keys.map(k=>input[k])])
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
  const order = await read(db,id)
  return {...order,stage_media:await visibleOrderMedia(db,id)}
}
