import { protectedCardSQL } from '../payment-shared/custom-protection'
import { publicProductSql } from '../../lib/generic-custom-product'
import { paymentStatusSql, productFields } from './order-products'
import {
  accountInput, computeUnifiedOrderStageThresholds, parseStoreUnifiedOrderQuery, storeUnifiedOrderId,
  studioStages, type StoreUnifiedOrderSummary, type StoreUnifiedOrderDetail, type StorePendingPayment,
  type StoreUnifiedOrderListResponse, type StoreUnifiedOrderDetailResponse, type UnifiedFulfillmentMode,
  stageMediaLimit, ORDER_STAGE_MEDIA_BUCKETS, type StoreMediaStage, type StoreStageMedia,
  type StoreStageMediaGroup, type StoreUnifiedOrderQuery,
} from '../../shared/contracts'
import type { Connection, Row } from '../customization/store'
import { pendingIntent } from '../customization/card-recovery'
import { cardSharePath } from '../customization/payment-urls'
import { invoicePayPath } from '../../lib/invoices'
import { hasD4uInvoiceTable } from '../../lib/invoice-pg'
import { businessEnvironment } from '../payment-shared/environment'
import { hasUnifiedPayments } from '../payment-shared/target'
import { resolveOrderRoot, type CustomerRoot } from './customer-root'
import type { AccountWork } from './database'
import { AccountError } from './errors'
import { cleanNativeCustomer, nativeWebsiteOrder } from './native-order-owner'
import { storeOrderVisibility } from './order-visibility'
import { customerOrderMediaBatch } from './order-stage-media'
import { studioMedia } from './flow-order-staging-projection'

type Audience = { preview:false } | { preview:true, modes:UnifiedFulfillmentMode[] }
export type StoreOrderRead = { query:unknown, id?:string }
type Result = StoreUnifiedOrderListResponse | StoreUnifiedOrderDetailResponse

export function requireOrderMaster() {
  if (process.env.ACCOUNT_ORDER_MASTER_ENABLED!=='true') throw new AccountError(404,'ORDER_MASTER_DISABLED')
}

function missing():never { throw new AccountError(404,'ORDER_NOT_FOUND') }
function iso(date:Date|null) { return date?.toISOString()??null }

function cover(value:unknown) {
  if (typeof value!=='string') return null
  // Native product thumbnails can also use the public catalog CDN.
  const cdn='https://img.365d4u.com/'
  const media=studioMedia(value.startsWith(cdn)?'https://img.3654u.top/'+value.slice(cdn.length):value)
  return media?.type==='image' ? new URL(value).href : null
}

function summary(r:Row):StoreUnifiedOrderSummary {
  const common={
    payment_status:r.payment_status,is_generic_custom_product:r.is_generic_custom_product,
    product_id:r.product_id,variant_id:r.variant_id,product_title:r.product_title,
    product_thumbnail:cover(r.product_thumbnail),product_handle:r.live_handle,
    product_public_url:r.live_handle && !r.is_generic_custom_product?'/product/'+encodeURIComponent(r.live_handle):null,
    line_items:(r.line_items??[]).map((l:Row)=>({
      product_id:l.product_id,variant_id:l.variant_id,product_title:l.product_title,product_thumbnail:cover(l.product_thumbnail),
      product_handle:l.product_id===r.product_id?r.live_handle:null,is_generic_custom_product:l.is_generic_custom_product,
      sku:l.sku,quantity:l.quantity,
    })),
    id:r.id,order_no:r.order_no,legacy_order_no:r.legacy_order_no,title:r.title,status:r.status,
    preview_url:cover(r.preview_url),created_at:r.created_at.toISOString(),currency_code:r.currency_code,
    minor_digits:r.minor_digits,product_total_cents:r.product_total_cents,shipping_fee_cents:r.shipping_fee_cents,
    adjustment_cents:r.adjustment_cents,grand_total_cents:r.grand_total_cents,total_paid_cents:r.total_paid_cents,
    balance_cents:r.balance_cents,paid_ratio_bps:r.paid_ratio_bps,shipping_carrier:r.shipping_carrier,
    tracking_number:r.tracking_number,shipping_at:iso(r.shipping_at),delivered_at:iso(r.delivered_at),
  }
  if (r.fulfillment_mode==='standard') return {...common,fulfillment_mode:'standard'}
  return {...common,fulfillment_mode:'bespoke',
    current_stage:studioStages.includes(r.current_stage)?r.current_stage:null,
    milestones:{sketch:iso(r.sketch_at),cad:iso(r.cad_at),production:iso(r.production_at),ready:iso(r.ready_at),
      shipping:common.shipping_at,delivered:common.delivered_at},
    // Reference B uses a fixed USD deposit. Never forward an internal policy snapshot.
    thresholds:r.currency_code==='usd' && r.minor_digits===2 ? computeUnifiedOrderStageThresholds(common):null,
  }
}

const visible=` FROM public.d4u_order o
  WHERE o.customer_no=ANY($1::text[]) AND o.fulfillment_mode=ANY($2::text[])
    AND ${storeOrderVisibility}`

const nativeVisible=` FROM public.d4u_order o
  WHERE o.customer_no IS NULL AND o.fulfillment_mode=ANY($2::text[])
    AND EXISTS (SELECT 1 FROM public."order" n WHERE n.customer_id=$1 AND ${nativeWebsiteOrder})
    AND ${storeOrderVisibility}`

const fields=`${paymentStatusSql},${productFields},
  (SELECT p.handle FROM product p WHERE p.id=o.line_items->0->>'product_id' AND ${publicProductSql}
    AND EXISTS (SELECT 1 FROM product_sales_channel sc JOIN sales_channel c ON c.id=sc.sales_channel_id
      WHERE sc.product_id=p.id AND sc.deleted_at IS NULL AND c.deleted_at IS NULL AND NOT c.is_disabled)) live_handle,
  o.id,o.order_no,o.legacy_order_no,o.title,o.status,o.fulfillment_mode,o.created_at,
  o.currency_code,o.minor_digits,o.product_total_cents,o.shipping_fee_cents,o.adjustment_cents,
  o.grand_total_cents,o.total_paid_cents,o.paid_ratio_bps,
  CASE WHEN o.grand_total_cents IS NOT NULL THEN greatest(o.grand_total_cents-o.total_paid_cents,0)::text END balance_cents,
  o.current_stage,o.sketch_at,o.cad_at,o.production_at,o.ready_at,o.shipping_at,o.delivered_at,
  o.shipping_carrier,o.tracking_number,CASE WHEN NOT EXISTS (
    SELECT 1 FROM d4u_order_stage_media m WHERE m.order_id=o.id AND m.media_url=o.preview_url
      AND NOT m.is_visible
  ) THEN coalesce(o.preview_url,(
    SELECT l.thumbnail FROM public."order" n JOIN public.order_item i ON i.order_id=n.id AND i.version=n.version
    JOIN public.order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL
    WHERE n.id=o.medusa_order_id AND n.deleted_at IS NULL AND i.deleted_at IS NULL
      AND o.fulfillment_mode='standard' AND l.thumbnail IS NOT NULL ORDER BY i.id LIMIT 1
  )) END preview_url`

async function pending(db:Connection,r:Row,root:CustomerRoot):Promise<StorePendingPayment[]> {
  if (!r.balance_cents || r.balance_cents==='0' || r.currency_code!=='usd' || r.minor_digits!==2 ||
      !['active','pending','ready','processing'].includes(r.status) || !root.active_medusa_customer_ids.length) return []
  // A pay URL grants access to the entire card. Resolve every item against
  // the same visible family before returning even a single item's link.
  const args=[r.id,root.active_medusa_customer_ids,r.balance_cents]
  const protection=await protectedCardSQL(db,5,false)
  const {rows:cards}=r.fulfillment_mode!=='bespoke'?{rows:[]}:await db.query(`WITH owned AS (
    SELECT o.id,o.grand_total_cents-o.total_paid_cents AS due ${visible}
      AND o.currency_code='usd' AND o.minor_digits=2 AND o.status IN ('active','pending','ready','processing')
  ), eligible AS (
    SELECT c.id,c.access_token,c.total_amount_cents,c.created_at,x.id target,o.id order_id,
      CASE WHEN part->>'suggested_amount_cents' ~ '^[1-9][0-9]{0,18}$'
        THEN (part->>'suggested_amount_cents')::numeric
        WHEN jsonb_array_length(c.items_json)=1 THEN c.total_amount_cents END amount,
      least(o.due,x.product_total_cents::bigint+x.shipping_fee_cents-x.paid_total_cents+x.refunded_total_cents) remaining,
      jsonb_array_length(c.items_json) item_count
    FROM d4u_custom_payment_card c
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.items_json)='array' THEN c.items_json ELSE '[]' END) part
    JOIN d4u_custom_order x ON x.id=part->>'custom_order_id' AND x.customer_id=c.customer_id
    JOIN d4u_order_source s ON s.source_system='legacy_custom_order' AND s.source_key=x.id
    JOIN owned o ON o.id=s.order_id
    WHERE c.customer_id=ANY($3::text[]) AND c.deleted_at IS NULL AND c.status='open' AND NOT ${protection.sql}
      AND (c.expires_at IS NULL OR c.expires_at>now()) AND c.currency_code='usd'
      AND part->>'shipping_fee_bill_id' IS NULL AND x.status='active' AND x.currency_code='usd'
      AND x.deleted_at IS NULL AND o.due>0
      AND c.access_token ~ '^[A-Za-z0-9_-]{43}$' AND c.provider_payment_id IS NULL AND c.paid_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM d4u_custom_payment_intent i WHERE i.payment_card_id=c.id
        AND i.deleted_at IS NULL AND i.status='settled')
  )
  SELECT id,access_token,array_agg(target) targets,total_amount_cents::bigint::text AS total,
    (max(amount) FILTER (WHERE order_id=$4))::bigint::text amount
  FROM eligible GROUP BY id,access_token,total_amount_cents,created_at,item_count
  HAVING bool_or(order_id=$4) AND count(*)=item_count AND count(DISTINCT order_id)=item_count
    AND count(amount)=item_count AND sum(amount)=total_amount_cents AND bool_and(amount<=remaining)
  ORDER BY created_at DESC,id`,[root.all_customer_nos,['bespoke'],root.active_medusa_customer_ids,r.id,...protection.params])
  // A targeted invoice can have no customer, or a guest contact created by Medusa from the billing email.
  // Older invoices still require the native source and a matching member.
  const [hasD4u, hasUnified] = await Promise.all([
    hasD4uInvoiceTable(db),
    hasUnifiedPayments(db),
  ])
  const legacyUnifiedExclude = hasUnified
    ? `
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent u WHERE u.business_env=$4
        AND u.target_type='invoice' AND u.target_id=n.id
        AND u.status IN ('awaiting_clearing','captured_pending_fulfillment','manual_review_required','settled'))`
    : ''
  const d4uPendingUnion = hasD4u ? `
    UNION ALL
    SELECT di.display_id, di.access_token AS token, di.amount_cents::text AS amount
    FROM public.d4u_invoice di
    WHERE di.business_env=$4 AND di.deleted_at IS NULL
      AND di.target_order_id=$1
      AND (di.owner_customer_id IS NULL OR di.owner_customer_id=ANY($2::text[])
        OR EXISTS (SELECT 1 FROM customer c WHERE c.id=di.owner_customer_id AND NOT c.has_account AND c.deleted_at IS NULL))
      AND di.status='unpaid' AND di.currency_code='usd'
      AND di.amount_cents BETWEEN 1 AND $3::bigint
      AND di.captured_cents=0 AND di.paid_intent_id IS NULL
      AND di.access_token ~ '^[0-9a-f]{64}$' AND di.display_id BETWEEN 1 AND 9007199254740991
      ${hasUnified ? `AND NOT EXISTS (SELECT 1 FROM d4u_payment_intent u WHERE u.business_env=$4
        AND u.target_type='invoice' AND u.target_id=di.payment_target_id
        AND u.status IN ('awaiting_clearing','captured_pending_fulfillment','manual_review_required','settled'))` : ''}
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$4
        AND e.target_type='invoice' AND e.target_ref=di.payment_target_id AND e.allocation_status<>'resolved')` : ''
  const {rows:invoices}=await db.query(`SELECT n.display_id,i.payload->>'token' token,(pc.amount*100)::bigint::text amount
    FROM "order" n
    JOIN d4u_content_record i ON i.key='invoice:'||n.display_id AND i.deleted_at IS NULL AND i.payload->>'order_id'=n.id
    JOIN order_payment_collection l ON l.order_id=n.id AND l.deleted_at IS NULL
    JOIN payment_collection pc ON pc.id=l.payment_collection_id AND pc.deleted_at IS NULL
      AND pc.id=i.payload->>'payment_collection_id'
    WHERE n.deleted_at IS NULL AND i.payload->>'display_id'=n.display_id::text
      AND (i.payload->>'owner_id') IS NOT DISTINCT FROM n.customer_id
      AND ((i.payload->>'target_order_id'=$1 AND (n.customer_id IS NULL OR n.customer_id=ANY($2::text[])
          OR EXISTS (SELECT 1 FROM customer c WHERE c.id=n.customer_id AND NOT c.has_account AND c.deleted_at IS NULL)))
        OR (i.payload->>'target_order_id' IS NULL AND n.customer_id=ANY($2::text[]) AND EXISTS (
          SELECT 1 FROM d4u_order_source s WHERE s.order_id=$1 AND s.source_system='medusa_native' AND s.source_key=n.id)))
      AND n.metadata->>'is_invoice'='true' AND n.status='pending' AND NOT n.is_draft_order
      AND n.currency_code='usd' AND pc.currency_code='usd' AND i.payload->>'currency_code'='usd'
      AND pc.status='not_paid' AND pc.amount*100 BETWEEN 1 AND $3::bigint AND trunc(pc.amount*100)=pc.amount*100
      AND CASE WHEN i.payload->>'amount' ~ '^[0-9]+([.][0-9]+)?$' THEN (i.payload->>'amount')::numeric=pc.amount END
      AND coalesce(pc.authorized_amount,0)=0 AND coalesce(pc.captured_amount,0)=0
      AND i.payload->>'token' ~ '^[0-9a-f]{64}$' AND n.display_id BETWEEN 1 AND 9007199254740991
      AND NOT EXISTS (SELECT 1 FROM order_payment_collection x WHERE x.payment_collection_id=pc.id AND x.order_id<>n.id AND x.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM payment p WHERE p.payment_collection_id=pc.id AND p.deleted_at IS NULL)
      AND NOT EXISTS (SELECT 1 FROM payment_session ps WHERE ps.payment_collection_id=pc.id
        AND ps.deleted_at IS NULL AND ps.status NOT IN ('error','canceled'))
      AND NOT EXISTS (SELECT 1 FROM d4u_payment_gateway_evidence e WHERE e.business_env=$4
        AND e.target_type='invoice' AND e.target_ref=n.id AND e.allocation_status<>'resolved')${legacyUnifiedExclude}${d4uPendingUnion}`,[...args,businessEnvironment()])
  const links:StorePendingPayment[]=[]
  for (const card of cards) {
    if (await pendingIntent(db,card.id,card.targets)) continue
    links.push({amount_cents:card.amount,bill_total_cents:card.total,payment_path:cardSharePath(card.access_token) as `/pay/${string}`})
  }
  for (const i of invoices) {
    const path=invoicePayPath({display_id:i.display_id,token:i.token})
    links.push({amount_cents:i.amount,bill_total_cents:i.amount,payment_path:path as `/pay/${string}`})
  }
  return links
}

async function detail(db:Connection,r:Row,root:CustomerRoot|null,preview:boolean,id:string):Promise<StoreUnifiedOrderDetail> {
  const base=summary(r)
  const {rows}=await db.query(`SELECT occurred_at,abs(delta_cents::numeric)::text amount,
    CASE WHEN entry_kind='refund' THEN 'refunded' ELSE 'paid' END kind
    FROM d4u_order_payment_link WHERE business_env=$1 AND order_id=$2 AND target_kind='order' AND currency_code=$3
    ORDER BY occurred_at DESC,id`,[businessEnvironment(),r.id,r.currency_code])
  const items:StoreUnifiedOrderDetail['items']=[]
  let lines=r.line_items?.map((l:Row)=>({title:l.product_title,sku:l.sku,quantity:l.quantity})) ??
    (Array.isArray(r.lines)?r.lines:[])
  // Older #display_id imports predate the checkout line snapshot.
  if (base.fulfillment_mode==='standard' && !lines.length && r.medusa_order_id) {
    lines=(await db.query(`SELECT l.title,l.variant_sku sku,i.quantity::text quantity
      FROM "order" n JOIN order_item i ON i.order_id=n.id AND i.version=n.version AND i.deleted_at IS NULL
      JOIN order_line_item l ON l.id=i.item_id AND l.deleted_at IS NULL
      WHERE n.id=$1 AND n.deleted_at IS NULL AND n.customer_id=ANY($2::text[])
        AND n.metadata->>'is_invoice' IS DISTINCT FROM 'true' AND i.quantity>0 ORDER BY i.id`,
      [r.medusa_order_id,root?.active_medusa_customer_ids??[id]])).rows
  }
  if (base.fulfillment_mode==='standard') for (const line of lines) {
    if (typeof line?.title==='string' && /^\d+(?:\.\d+)?$/.test(line.quantity))
      items.push({title:line.title,sku:typeof line.sku==='string'?line.sku:null,quantity:String(line.quantity)})
  }
  if (!items.length) items.push({title:r.title,sku:typeof r.sku==='string'?r.sku:null,quantity:'1'})
  const extras={items,payments:rows.map(p=>({kind:p.kind,amount_cents:p.amount,occurred_at:p.occurred_at.toISOString()})),
    pending_payments:preview || !root?[]:await pending(db,r,root)}
  const stage_media:Record<StoreMediaStage,StoreStageMedia[]>={
    sketch:[],cad:[],production:[],finished:[],
  }
  const {files,previewUrl}=await customerOrderMediaBatch(db,[r.id])
  const buckets = new Map<string,StoreStageMedia[]>()
  for (const m of files) {
    const parsed=studioMedia(m.media_url)
    if (!parsed || parsed.type!==m.media_type) continue
    // The legacy wire format uses v1 when no revision has been assigned.
    const media={...parsed,version_no:m.version_no ?? 1}
    const items=buckets.get(m.gallery_kind) ?? []
    items.push(media)
    buckets.set(m.gallery_kind,items)
    switch (m.gallery_kind) {
      case 'sketch': case 'cad': stage_media[m.gallery_kind].push(media); break
      case 'wax': case 'casting': case 'polish': case 'production': stage_media.production.push(media); break
      case 'finished': case 'additional': stage_media.finished.push(media)
    }
  }
  const group=(bucket:StoreStageMediaGroup['bucket']):StoreStageMediaGroup=>{
    const media=buckets.get(bucket)
    return {bucket,max_items_per_version:stageMediaLimit(bucket),
      versions:media ? [{version_no:media[0].version_no,media}] : []}
  }
  return {...base,...extras,preview_url:cover(previewUrl(r.id,r.preview_url)),
    stage_media,stage_media_groups:ORDER_STAGE_MEDIA_BUCKETS.map(group)}
}

export async function readStoreOrders(work:AccountWork,id:string,email:string|null,audience:Audience,
  input:StoreOrderRead):Promise<Result> {
  requireOrderMaster()
  const modes:UnifiedFulfillmentMode[]=audience.preview?audience.modes:['standard','bespoke']
  const query:StoreUnifiedOrderQuery=input.id===undefined?parseStoreUnifiedOrderQuery(input.query):accountInput.empty(input.query)
  return work.transaction(async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const root=email ? await resolveOrderRoot(db,{email,medusa_customer_id:id}) : null
    if (root ? !root.active_medusa_customer_ids.includes(id) :
        audience.preview || !email || !await cleanNativeCustomer(db,id,email))
      throw new AccountError(403,'ORDER_ACCESS_DENIED')
    const scope=root ? visible : nativeVisible
    const owner=root?.all_customer_nos??id
    if (input.id!==undefined) {
      if (!storeUnifiedOrderId.test(input.id)) missing()
      const {rows:[r]}=await db.query('SELECT '+fields+`,o.medusa_order_id,o.spec_json->'lines' lines,o.spec_json->'sku' sku`+
        scope+' AND o.id=$3',[owner,modes,input.id])
      if (!r) missing()
      return {order:await detail(db,r,root,audience.preview,id)}
    }
    const {limit=20,offset=0,fulfillment_mode,q}=query
    const params=[owner,modes.filter(m=>!fulfillment_mode || m===fulfillment_mode),q??'']
    const from=scope+` AND ($3='' OR strpos(lower(o.order_no),lower($3))>0 OR
      strpos(lower(o.legacy_order_no),lower($3))>0 OR strpos(lower(o.title),lower($3))>0)`
    const {rows:[count]}=await db.query('SELECT count(*)::int n'+from,params)
    const {rows}=await db.query('SELECT '+fields+from+' ORDER BY o.created_at DESC,o.id LIMIT $4 OFFSET $5',[...params,limit,offset])
    return {orders:rows.map(summary),count:count.n,limit,offset}
  })
}
