import { CustomizationError, type Connection } from '../customization/store'
import { sha256 } from '../payment-shared/security'
import { storedFlowDetail, studioMedia } from './flow-order-staging-projection'
import { visibleStageMedia, activeGrant } from './flow-products-read'
import { assertSameOwner, ownerKey, progressOrders, progressOwner, type ProgressOrder } from './progress-owner'
import { progressMilestoneLabels, orderProgressFocusStages, studioOrderNumber, studioStages, type AdminOrderProgressSearchResponse,
  type AdminOrderProgressListResponse, type AdminProgressOwner, type OrderProgressItem, type OrderProgressSummary,
  type OrderProgressTerms, type OrderProgressTrackItem, type OrderProgressTrackResponse } from '../../shared/contracts'

export interface Link extends AdminProgressOwner {
  id:string
  currency_code:string
  expires_at:Date
  revoked_at:Date|null
  created_at:Date
  created_by:string
  short_url:string|null
  short_code:string|null
  expired:boolean
}
export interface LinkItem extends OrderProgressTerms {
  id:string
  link_id:string
  staging_id:string
  flow_product_no:string
  confirmed_at:Date|null
  paid_at:Date|null
  payment_card_id:string|null
  payment_card_token:string|null
  payable:boolean
  settled:boolean
}
export async function readLink(db:Connection,token:string,lock=false) {
  return (await db.query<Link>(`SELECT *,revoked_at IS NOT NULL OR expires_at<=clock_timestamp() AS expired
    FROM public.d4u_order_progress_link WHERE token_hash=$1 ${lock?'FOR UPDATE':''}`,[sha256(token)])).rows[0]
}
export async function readItems(db:Connection,ids:string[],lock=false) {
  return (await db.query<LinkItem>(`SELECT i.*,coalesce(i.paid_at,c.paid_at) AS paid_at,
    c.status='paid' OR i.paid_at IS NOT NULL AS settled,
    c.status='open' AND c.access_token=i.payment_card_token AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AS payable
    FROM public.d4u_order_progress_link_item i
    LEFT JOIN public.d4u_custom_payment_card c ON c.id=i.payment_card_id AND c.deleted_at IS NULL
    WHERE i.link_id=ANY($1::text[]) ORDER BY i.link_id,i.sort_order,i.id ${lock?'FOR UPDATE OF i':''}`,[ids])).rows
}
export async function currentOrders(db:Connection,link:Link,items:LinkItem[],lock=false) {
  if (items.some(i=>i.milestone_label!==null && !progressMilestoneLabels.includes(i.milestone_label)))
    throw new CustomizationError(409,'INVALID_MILESTONE','Check milestone labels')
  const {rows} = await db.query<ProgressOrder>(progressOrders+' AND s.id=ANY($1::text[]) ORDER BY s.id'+(lock?' FOR SHARE OF s':''),
    [items.map(i=>i.staging_id)])
  if (!items.length || rows.length!==items.length || items.some(i=>!rows.some(o=>o.staging_id===i.staging_id && o.flow_product_no===i.flow_product_no)))
    throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
  assertSameOwner(link,await progressOwner(db,rows),items.some(i=>i.next_amount_cents>0))
  return new Map(rows.map(o=>[o.staging_id,o]))
}

const titlePattern = /^(?:custom |engagement |wedding |diamond |gold |silver )?(?:jewelry|ring|band|necklace|bracelet|pendant|earrings?)$/i
const cdn = 'https://img.3654u.top/'
function publicAsset(url:string) {
  return url.startsWith(cdn) && !/@|%40|%25/i.test(url)
}
export function display(order:ProgressOrder) {
  const preview = studioMedia(order.preview_url)
  return {
    order_no:studioOrderNumber.test(order.order_no) ? order.order_no : '',
    product_title:titlePattern.test(order.title) ? order.title : 'Custom jewelry',
    thumbnail_url:preview?.type==='image' && publicAsset(preview.url) ? preview.url : null,
    current_stage:order.current_stage && studioStages.includes(order.current_stage) ? order.current_stage : null,
  }
}
async function galleries(db:Connection,order:ProgressOrder) {
  const visible = await visibleStageMedia(db,order.flow_product_no,order.staging_id)
  // Never merge historical galleries, which can contain hidden Croper assets.
  const detail = storedFlowDetail({current_stage:order.current_stage,stage_updates:order.stage_updates},
    visible.filter(m=>publicAsset(m.media_url)))
  return {
    timeline:studioStages.map(stage=>({stage,updated_at:detail.stage_updates[stage] ?? null})),
    media_groups:orderProgressFocusStages.map(kind=>({kind,media:detail.galleries.find(g=>g.kind===kind)?.media ?? []})),
  }
}
function projection(i:LinkItem,order:ProgressOrder): OrderProgressItem {
  return {item_id:i.id,...display(order),focus_stage:i.focus_stage,milestone_label:i.milestone_label,
    next_amount_cents:i.next_amount_cents,confirmed_at:i.confirmed_at?.toISOString() ?? null,paid_at:i.paid_at?.toISOString() ?? null,
    status:i.settled ? 'paid' : !i.confirmed_at ? 'pending' : i.next_amount_cents ? 'confirmed_unpaid' : 'confirmed_no_payment'}
}
function summary(items:OrderProgressItem[]): OrderProgressSummary {
  const total = items.reduce((n,i)=>n+i.next_amount_cents,0)
  return {total_items:items.length,pending_count:items.filter(i=>i.status==='pending').length,
    confirmed_unpaid_count:items.filter(i=>i.status==='confirmed_unpaid').length,
    confirmed_no_payment_count:items.filter(i=>i.status==='confirmed_no_payment').length,
    paid_count:items.filter(i=>i.status==='paid').length,total_amount_cents:total,
    remaining_amount_cents:items.reduce((n,i)=>n+(i.status==='paid'?0:i.next_amount_cents),0)}
}
export async function resolveProgressLink(db:Connection,token:string):Promise<OrderProgressTrackResponse> {
  const link = await readLink(db,token)
  if (!link) return {status:'not_found'}
  if (link.expired) return {status:'expired'}
  const rows = await readItems(db,[link.id])
  try {
    const orders = await currentOrders(db,link,rows)
    const items:OrderProgressTrackItem[] = await Promise.all(rows.map(async row=>{
      const order = orders.get(row.staging_id)!
      const item = projection(row,order)
      return {...item,...await galleries(db,order),
        payment_url:item.status==='confirmed_unpaid' && row.payable ? '/pay/'+row.payment_card_token : null}
    }))
    return {status:'active',link_id:link.id,currency_code:link.currency_code,expires_at:link.expires_at.toISOString(),
      summary:summary(items),items}
  } catch (error) {
    if (error instanceof CustomizationError) return {status:'not_found'}
    throw error
  }
}

export async function listProgressLinks(db:Connection,limit:number,offset:number):Promise<AdminOrderProgressListResponse> {
  const {rows:[{count}]} = await db.query('SELECT count(*)::int AS count FROM public.d4u_order_progress_link')
  const {rows} = await db.query<Link>(`SELECT *,expires_at<=now() AS expired FROM public.d4u_order_progress_link
    ORDER BY created_at DESC,id LIMIT $1 OFFSET $2`,[limit,offset])
  const all = await readItems(db,rows.map(l=>l.id))
  const {rows:orders} = await db.query<ProgressOrder>(`SELECT id AS staging_id,order_no,title,preview_url,
    detail_json->>'current_stage' AS current_stage FROM public.d4u_flow_order_staging WHERE id=ANY($1::text[])`,[all.map(i=>i.staging_id)])
  const byId = new Map(orders.map(o=>[o.staging_id,o]))
  return {count,limit,offset,links:rows.map(l=>{
    const items = all.filter(i=>i.link_id===l.id).map(i=>({...projection(i,byId.get(i.staging_id)!),
      payment_card_id:i.payment_card_id,staging_id:i.staging_id,flow_product_no:i.flow_product_no}))
    return {link_id:l.id,customer_id:l.customer_id,customer_email:l.customer_email,flow_cus_id:l.flow_cus_id,crm_id:l.crm_id,
      short_code:l.short_code,short_url:l.short_url,currency_code:l.currency_code,created_by:l.created_by,
      created_at:l.created_at.toISOString(),expires_at:l.expires_at.toISOString(),revoked_at:l.revoked_at?.toISOString() ?? null,
      status:l.revoked_at?'revoked':l.expired?'expired':'active',summary:summary(items),items}
  })}
}

export async function searchProgressCustomers(db:Connection,q:string):Promise<AdminOrderProgressSearchResponse> {
  const {rows} = await db.query<ProgressOrder>(`WITH matched AS (
    SELECT flow_cus_id,crm_id FROM public.d4u_flow_customer_staging WHERE flow_cus_id=upper($1) OR crm_id=$1
    UNION SELECT e.flow_cus_id,e.crm_id FROM public.d4u_flow_customer_email e WHERE e.email_normalized=lower($1) AND ${activeGrant}
  ), seeds AS (
    ${progressOrders} AND (s.flow_cus_id=upper($1) OR s.crm_id=$1 OR s.order_no=upper($1)
      OR upper(btrim(s.flow_product_no))=upper($1) OR lower(btrim(c.email))=lower($1)
      OR s.flow_cus_id IN (SELECT flow_cus_id FROM matched) OR s.crm_id IN (SELECT crm_id FROM matched))
  )
  ${progressOrders} AND (s.flow_cus_id IN (SELECT flow_cus_id FROM seeds) OR s.crm_id IN (SELECT crm_id FROM seeds)
    OR s.linked_customer_id IN (SELECT linked_customer_id FROM seeds WHERE linked_email IS NOT NULL))
    ORDER BY s.created_at DESC,s.id`,[q])
  const groups = new Map<string,ProgressOrder[]>()
  for (const row of rows) {
    const key = ownerKey(row)
    if (!key) continue
    if (!groups.has(key)) groups.set(key,[])
    groups.get(key)!.push(row)
  }
  // Count all visible media in one pass, independent of the public gallery limit.
  const {rows:counts} = await db.query<{id:string;sketch:number;cad:number;wax:number;casting:number}>(`
    SELECT s.id,count(*) FILTER(WHERE m.gallery_kind='sketch')::int AS sketch,
      count(*) FILTER(WHERE m.gallery_kind='cad')::int AS cad,
      count(*) FILTER(WHERE m.gallery_kind='wax')::int AS wax,
      count(*) FILTER(WHERE m.gallery_kind='casting')::int AS casting
    FROM public.d4u_flow_order_staging s
    JOIN public.d4u_flow_order_stage_media m ON m.flow_product_no=upper(btrim(s.flow_product_no)) AND m.is_visible
      AND (m.staging_id=s.id OR (m.staging_id IS NULL AND NOT EXISTS (
        SELECT 1 FROM public.d4u_flow_order_staging other
        WHERE upper(btrim(other.flow_product_no))=m.flow_product_no AND other.id<>s.id)))
    WHERE s.id=ANY($1::text[]) GROUP BY s.id`,[rows.map(r=>r.staging_id)])
  const byId=new Map(counts.map(({id,...counts})=>[id,counts]))
  const customers:AdminOrderProgressSearchResponse['customers'] = []
  for (const group of groups.values()) {
    const owner = await progressOwner(db,group)
    const orders:AdminOrderProgressSearchResponse['customers'][number]['orders'] = []
    for (const row of group) {
      const media_counts = byId.get(row.staging_id) ?? {sketch:0,cad:0,wax:0,casting:0}
      orders.push({...display(row),staging_id:row.staging_id,flow_product_no:row.flow_product_no,media_counts})
    }
    customers.push({...owner,can_collect:!!owner.customer_email,orders})
  }
  return {customers}
}
