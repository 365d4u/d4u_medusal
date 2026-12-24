import { CustomizationError, type Connection } from '../customization/store'
import { sha256 } from '../payment-shared/security'
import { studioMedia } from './flow-order-staging-projection'
import { visibleOrderMediaBatch } from './order-stage-media'
import { resolveRootCustomer, type CustomerRoot } from './customer-root'
import { assertSameOwner, billingOwner, checkCharge, matchNumbers, progressOrders, progressOwner, type ProgressOrder } from './progress-owner'
import { computeUnifiedOrderStageThresholds, mapStudioStageToThresholdStageNo, progressMilestoneLabels, orderProgressFocusStages, studioOrderNumber, studioStages, type AdminOrderProgressSearchResponse,
  type AdminOrderProgressListResponse, type AdminOrderProgressOrdersResponse, type AdminProgressOwner, type OrderProgressItem, type OrderProgressSummary,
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
  order_id:string
  order_no:string
  paid_at_issue:string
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
  return (await db.query<LinkItem>(`SELECT i.*,i.paid_at_issue::text AS paid_at_issue,coalesce(i.paid_at,c.paid_at) AS paid_at,
    c.status='paid' OR i.paid_at IS NOT NULL AS settled,
    c.status='open' AND c.access_token=i.payment_card_token AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AS payable
    FROM public.d4u_order_progress_link_item i
    LEFT JOIN public.d4u_custom_payment_card c ON c.id=i.payment_card_id AND c.deleted_at IS NULL
    WHERE i.link_id=ANY($1::text[]) ORDER BY i.link_id,i.sort_order,i.id ${lock?'FOR UPDATE OF i':''}`,[ids])).rows
}
export async function currentOrders(db:Connection,link:Link,items:LinkItem[],lock=false) {
  if (items.some(i=>i.milestone_label!==null && !progressMilestoneLabels.includes(i.milestone_label)))
    throw new CustomizationError(409,'INVALID_MILESTONE','Check milestone labels')
  const {rows} = await db.query<ProgressOrder>(progressOrders+' AND o.id=ANY($1::text[]) ORDER BY o.id'+(lock?' FOR UPDATE OF o':''),
    [items.map(i=>i.order_id)])
  if (!items.length || rows.length!==items.length || items.some(i=>!rows.some(o=>o.order_id===i.order_id && o.order_no===i.order_no)))
    throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
  assertSameOwner(link,await progressOwner(db,rows,true),items.some(i=>i.next_amount_cents>0))
  const orders=new Map(rows.map(o=>[o.order_id,o]))
  for (const item of items) if (!item.settled)
    checkCharge(orders.get(item.order_id)!,item.next_amount_cents,item.paid_at_issue)
  return orders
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
async function mediaGroups(db:Connection,orders:ProgressOrder[]) {
  const previews=new Map<string,{at:number;url:string}>()
  const groups=new Map(orders.map(o=>[o.order_id,orderProgressFocusStages.map(kind=>({
    kind,media:[] as OrderProgressTrackItem['media_groups'][number]['media'],
  }))]))
  for (const row of await visibleOrderMediaBatch(db,[...groups.keys()])) {
    if (!publicAsset(row.media_url)) continue
    const media=studioMedia(row.media_url)
    if (media?.type!==row.media_type) continue
    groups.get(row.order_id)?.find(g=>g.kind===row.gallery_kind)?.media.push(media)
    const at=new Date(row.captured_at ?? row.snapshot_at).getTime()
    if (media.type==='image' && at>=(previews.get(row.order_id)?.at ?? -Infinity))
      previews.set(row.order_id,{at,url:media.url})
  }
  return {groups,previews}
}
function projection(i:LinkItem,order:ProgressOrder): OrderProgressItem {
  return {item_id:i.id,...display(order),focus_stage:i.focus_stage,milestone_label:i.milestone_label,
    amount_cents:i.next_amount_cents,next_amount_cents:i.next_amount_cents,confirmed_at:i.confirmed_at?.toISOString() ?? null,paid_at:i.paid_at?.toISOString() ?? null,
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
    const {groups}=await mediaGroups(db,[...orders.values()])
    const items:OrderProgressTrackItem[] = rows.map(row=>{
      const order = orders.get(row.order_id)!
      const item = projection(row,order)
      return {...item,
        timeline:studioStages.map(stage=>({stage,updated_at:order[`${stage}_at`]?.toISOString()??null})),
        media_groups:groups.get(row.order_id)!.map(g=>({...g,media:g.media.slice(0,24)})),
        payment_url:item.status==='confirmed_unpaid' && row.payable ? '/pay/'+row.payment_card_token : null}
    })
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
  const {rows:orders} = await db.query<ProgressOrder>(`SELECT id AS order_id,order_no,title,current_stage,CASE WHEN NOT EXISTS (
      SELECT 1 FROM d4u_order_stage_media m WHERE m.order_id=o.id AND m.media_url=o.preview_url AND NOT m.is_visible
    ) THEN o.preview_url END preview_url FROM d4u_order o WHERE id=ANY($1::text[])`,[all.map(i=>i.order_id)])
  const byId = new Map(orders.map(o=>[o.order_id,o]))
  return {count,limit,offset,links:rows.map(l=>{
    const items = all.filter(i=>i.link_id===l.id).map(i=>({...projection(i,byId.get(i.order_id)!),
      payment_card_id:i.payment_card_id,order_id:i.order_id}))
    return {link_id:l.id,customer_id:l.customer_id,customer_email:l.customer_email,customer_no:l.customer_no,crm_id:l.crm_id,
      short_code:l.short_code,short_url:l.short_url,currency_code:l.currency_code,created_by:l.created_by,
      created_at:l.created_at.toISOString(),expires_at:l.expires_at.toISOString(),revoked_at:l.revoked_at?.toISOString() ?? null,
      status:l.revoked_at?'revoked':l.expired?'expired':'active',summary:summary(items),items}
  })}
}

export async function searchProgressCustomers(db:Connection,q:string):Promise<AdminOrderProgressSearchResponse> {
  const roots=new Map<string,CustomerRoot>()
  if (q.includes('@')) {
    const root=await resolveRootCustomer(db,{email:q})
    if (root) roots.set(root.root_customer_no,root)
  } else {
    const {rows}=await db.query(`SELECT customer_no FROM d4u_customer_profile
      WHERE customer_no=upper($1) OR crm_id=$1
      UNION SELECT customer_no FROM (${progressOrders} AND ${matchNumbers}) matches`,[q,[q.toUpperCase()]])
    for (const {customer_no} of rows) {
      const root=await resolveRootCustomer(db,{customer_no})
      if (root) roots.set(root.root_customer_no,root)
    }
  }
  const customers:AdminOrderProgressSearchResponse['customers']=[]
  for (const root of roots.values()) {
    const customer=await familyOrders(db,root)
    if (customer?.orders.length) customers.push(customer)
  }
  return {customers}
}

async function familyOrders(db:Connection,root:CustomerRoot):Promise<AdminOrderProgressOrdersResponse|null> {
  const owner=await billingOwner(db,root)
  if (!owner) return null
  const {rows}=await db.query<ProgressOrder>(progressOrders+
    ' AND o.customer_no=ANY($1::text[]) ORDER BY o.created_at DESC,o.id',[root.all_customer_nos])
  const {groups,previews}=await mediaGroups(db,rows)
  const orders=rows.map(o=>{
    const media_counts={sketch:0,cad:0,wax:0,casting:0}
    for (const g of groups.get(o.order_id)!) media_counts[g.kind]=g.media.length
    const view=display(o)
    const thresholds=o.currency_code==='usd' && o.minor_digits===2 ? computeUnifiedOrderStageThresholds(o):null
    const due=o.grand_total_cents===null ? null : BigInt(o.grand_total_cents)-BigInt(o.total_paid_cents)
    const remaining=due===null ? null : due>0n ? due : 0n
    // Suggest the next monetary milestone, including full settlement before shipping.
    const next=view.current_stage ? Math.min(mapStudioStageToThresholdStageNo(view.current_stage),3) : 0
    const shortfall=thresholds?.stages[next].shortfall_cents
    const suggested=remaining===null || shortfall===undefined ? null :
      BigInt(shortfall)>remaining ? remaining.toString() : shortfall
    return {...view,order_id:o.order_id,legacy_order_no:o.legacy_order_no,media_counts,
      title:o.title,fulfillment_mode:o.fulfillment_mode,preview_url:previews.get(o.order_id)?.url ?? view.thumbnail_url,
      product_total_cents:o.product_total_cents,grand_total_cents:o.grand_total_cents,total_paid_cents:o.total_paid_cents,
      remaining_cents:remaining?.toString() ?? null,suggested_payment_cents:suggested,
      paid_ratio_bps:o.paid_ratio_bps,thresholds}
  })
  return {...owner,can_collect:!!owner.customer_email,orders}
}

export async function progressCustomerOrders(db:Connection,customer_no:string) {
  const root=await resolveRootCustomer(db,{customer_no})
  const customer=root && await familyOrders(db,root)
  if (!customer) throw new CustomizationError(404,'CUSTOMER_NOT_FOUND','Customer unavailable')
  return customer
}
