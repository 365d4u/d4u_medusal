import { nativePrefix, progressItems, progressLinks } from './native-progress'
import { protectedCardSQL } from '../payment-shared/custom-protection'
import { flowTransitionCapabilities } from '../../lib/flow-transition-guards'
import { CustomizationError, type Connection } from '../customization/store'
import { sha256 } from '../payment-shared/security'
import { studioMedia } from './flow-order-staging-projection'
import { customerOrderMediaBatch, visibleOrderMediaBatch } from './order-stage-media'
import { resolveOrderRoot, type CustomerRoot } from './customer-root'
import { assertSameOwner, verifyNativeUpgrade, billingOwner, currentCharge, remainingCents, matchNumbers, issuedProgressOrders, manualProgressOrders, progressOwner, type ProgressOrder } from './progress-owner'
import { computeUnifiedOrderStageThresholds, mapStudioStageToThresholdStageNo, progressMilestoneLabels, orderProgressFocusStages, isProgressOrderNumber, studioStages, type AdminOrderProgressSearchResponse, type OrderProgressFocusStage, type AdminOrderProgressListRequest,
  type AdminOrderProgressListResponse, type AdminOrderProgressOrdersResponse, type AdminProgressOwner, type OrderProgressItem, type OrderProgressSummary,
  type OrderProgressTerms, type OrderProgressTrackItem, type OrderProgressTrackResponse } from '../../shared/contracts'

export interface Link extends AdminProgressOwner {
  native_notice?:boolean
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
  issued_amount_cents:number
  card_paid_cents:string
  confirmed_at:Date|null
  paid_at:Date|null
  payment_card_id:string|null
  payment_card_token:string|null
  payable:boolean
  settled:boolean
}
export async function readLink(db:Connection,token:string,lock=false) {
  const formal=(await db.query<Link>(`SELECT *,revoked_at IS NOT NULL OR expires_at<=clock_timestamp() AS expired
    FROM public.d4u_order_progress_link WHERE token_hash=$1 ${lock?'FOR UPDATE':''}`,[sha256(token)])).rows[0]
  if (formal) return formal
  return (await db.query<Link>(`SELECT l.*,true native_notice,
      l.revoked_at IS NOT NULL OR l.expires_at<=clock_timestamp() AS expired
    FROM public.d4u_content_record r
    CROSS JOIN LATERAL jsonb_populate_record(NULL::public.d4u_order_progress_link,r.payload) l
    WHERE r.key=$1 AND r.deleted_at IS NULL ${lock?'FOR UPDATE OF r':''}`,[nativePrefix+sha256(token)])).rows[0]
}
export async function readItems(db:Connection,ids:string[],lock=false) {
  const {sql,params}=await protectedCardSQL(db,2,false)
  return (await db.query<LinkItem>(`SELECT i.*,i.paid_at_issue::text AS paid_at_issue,
    coalesce(i.issued_amount_cents,i.next_amount_cents) AS issued_amount_cents,
    coalesce(i.card_paid_cents,i.paid_at_issue)::text AS card_paid_cents,coalesce(i.paid_at,c.paid_at) AS paid_at,
    c.status='paid' OR i.paid_at IS NOT NULL AS settled,
    c.status='open' AND NOT ${sql} AND c.access_token=i.payment_card_token AND (c.expires_at IS NULL OR c.expires_at>clock_timestamp()) AS payable
    FROM ${lock?'public.d4u_order_progress_link_item':progressItems(true)} i
    LEFT JOIN public.d4u_custom_payment_card c ON c.id=i.payment_card_id AND c.deleted_at IS NULL
    WHERE i.link_id=ANY($1::text[]) ORDER BY i.link_id,i.sort_order,i.id ${lock?'FOR UPDATE OF i':''}`,[ids,...params])).rows
}
export async function currentOrders(db:Connection,link:Link,items:LinkItem[],lock=false) {
  if (items.some(i=>i.milestone_label!==null && !progressMilestoneLabels.includes(i.milestone_label)))
    throw new CustomizationError(409,'INVALID_MILESTONE','Check milestone labels')
  const {rows} = await db.query<ProgressOrder>(issuedProgressOrders+' AND o.id=ANY($1::text[]) ORDER BY o.id'+(lock?' FOR UPDATE OF o':''),
    [items.map(i=>i.order_id)])
  if (!items.length || rows.length!==items.length || items.some(i=>!rows.some(o=>o.order_id===i.order_id && o.order_no===i.order_no)))
    throw new CustomizationError(409,'OWNER_CHANGED','Refresh the order assignment')
  if (link.native_notice && rows.every(o=>!o.native_id)) await verifyNativeUpgrade(db,link,rows)
  else assertSameOwner(link,await progressOwner(db,rows,true),items.some(i=>i.next_amount_cents>0))
  return new Map(rows.map(o=>[o.order_id,o]))
}

// Reprice the offer only. An existing checkout is immutable and must still
// match its own paid snapshot, including every member of a combined card.
export function repriceProgressItems(items:LinkItem[],orders:Map<string,ProgressOrder>) {
  const stale=new Set<string>()
  for (const item of items) {
    if (item.settled) continue
    const order=orders.get(item.order_id)!
    const cents=currentCharge(order,item.issued_amount_cents)
    if (item.payment_card_id && (cents!==item.next_amount_cents || item.card_paid_cents!==order.total_paid_cents))
      stale.add(item.payment_card_id)
    item.next_amount_cents=cents
  }
  for (const item of items) if (item.payment_card_id && stale.has(item.payment_card_id)) item.payable=false
}

function productTitle(value:string,fallback='Custom Jewelry') {
  const title=value.replace(/[\s\x00-\x1f\x7f-\x9f]+/gu,' ').trim()
  const internalId=/(?:ORD|OPL|CC)_[\w-]+|CUS\d{4,}|^CD\d[\w-]*$/i
  // Count seven digits across phone punctuation, stopping at jewelry units such as K, ct or mm.
  const phone=/\p{Nd}(?:[\s().+/\p{Pd}]*\p{Nd}){6}/u
  if (!title || internalId.test(title) || phone.test(title) || /\S+@\S+\.\S+/.test(title))
    return fallback
  return title.slice(0,120).replace(/[\ud800-\udbff]$/,'').trimEnd()
}
const cdn = 'https://img.3654u.top/'
function publicAsset(url:string) {
  return url.startsWith(cdn) && !/@|%40|%25/i.test(url)
}
export function display(order:ProgressOrder) {
  const preview = studioMedia(order.preview_url)
  return {
    order_no:isProgressOrderNumber(order.order_no,order.fulfillment_mode) ? order.order_no : '',
    product_title:order.fulfillment_mode==='standard'
      ? productTitle(order.product_title||order.title,'Jewelry Order') : productTitle(order.title),
    thumbnail_url:preview?.type==='image' && publicAsset(preview.url) ? preview.url : null,
    current_stage:order.current_stage && studioStages.includes(order.current_stage) ? order.current_stage : null,
  }
}
export async function mediaGroups(db:Connection,orders:Pick<ProgressOrder,'order_id'>[]) {
  return groupMedia(orders,await visibleOrderMediaBatch(db,orders.map(o=>o.order_id)))
}

function groupMedia(orders:Pick<ProgressOrder,'order_id'>[],files:Awaited<ReturnType<typeof visibleOrderMediaBatch>>) {
  type StageMedia={kind:OrderProgressFocusStage;at:number;version_no:number;stage_version_id:string|null;preview_url:string|null}
  const latest=new Map<string,StageMedia>()
  const stages=new Map<string,StageMedia>()
  const previews=new Map<string,{at:number;url:string}>()
  const groups=new Map(orders.map(o=>[o.order_id,orderProgressFocusStages.map(kind=>({
    kind,media:[] as OrderProgressTrackItem['media_groups'][number]['media'],
  }))]))
  const timestamp=(file:typeof files[number])=>new Date(file.captured_at??file.snapshot_at).getTime()
  // Staff uploads have no captured_at. Keep their newest files in the capped public galleries.
  for (const row of files.sort((a,b)=>timestamp(a)-timestamp(b))) {
    if (!publicAsset(row.media_url)) continue
    const media=studioMedia(row.media_url)
    if (media?.type!==row.media_type) continue
    const group=groups.get(row.order_id)?.find(g=>g.kind===row.gallery_kind)
    if (!group) continue
    group.media.push(media)
    const at=timestamp(row)
    const key=row.order_id+':'+group.kind
    const stage=stages.get(key)
    const current={kind:group.kind,at,version_no:row.version_no,stage_version_id:row.stage_version_id,
      preview_url:media.type==='image'?media.url:stage?.preview_url??null}
    stages.set(key,current)
    const previous=latest.get(row.order_id)
    if (!previous || at>previous.at || (at===previous.at &&
        orderProgressFocusStages.indexOf(group.kind)>orderProgressFocusStages.indexOf(previous.kind)))
      latest.set(row.order_id,current)
    if (media.type==='image')
      previews.set(row.order_id,{at,url:media.url})
  }
  return {groups,previews,latest,stages}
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
function standardStatus(order:ProgressOrder):OrderProgressTrackItem['order_status'] {
  const states=[order.status,order.current_stage].map(value=>value?.trim().toLowerCase())
  if (order.delivered_at || states.some(s=>s==='delivered' || s==='completed')) return 'delivered'
  if (order.shipping_at || states.some(s=>s==='shipping' || s==='shipped')) return 'shipping'
  return order.ready_at || states.includes('ready') ? 'ready' : 'processing'
}

export async function resolveProgressLink(db:Connection,token:string):Promise<OrderProgressTrackResponse> {
  const link = await readLink(db,token)
  if (!link) return {status:'not_found'}
  if (link.expired) return {status:'expired'}
  const rows = await readItems(db,[link.id])
  try {
    const orders = await currentOrders(db,link,rows)
    repriceProgressItems(rows,orders)
    const {files,previewUrl}=await customerOrderMediaBatch(db,[...orders.keys()])
    const {groups,latest}=groupMedia([...orders.values()],files)
    const payments = flowTransitionCapabilities().order_progress_payment_enabled
    const items:OrderProgressTrackItem[] = rows.map(row=>{
      const order = orders.get(row.order_id)!
      const item = projection(row,{...order,preview_url:previewUrl(row.order_id,order.preview_url)})
      const standard=order.fulfillment_mode==='standard'
      return {...item,...(standard && {fulfillment_mode:order.fulfillment_mode,order_status:standardStatus(order),
          shipping_carrier:order.shipping_carrier,tracking_number:order.tracking_number,milestone_label:null,
          current_stage:order.current_stage==='shipping' || order.current_stage==='delivered'?order.current_stage:null}),
        focus_stage:item.focus_stage??latest.get(row.order_id)?.kind??null,
        timeline:standard?[]:studioStages.map(stage=>({stage,updated_at:order[`${stage}_at`]?.toISOString()??null})),
        media_groups:groups.get(row.order_id)!.map(g=>({...g,media:g.media.slice(-24)})),
        payment_url:payments && item.status==='confirmed_unpaid' && row.payable ? '/pay/'+row.payment_card_token : null}
    })
    return {status:'active',link_id:link.id,currency_code:link.currency_code,expires_at:link.expires_at.toISOString(),
      summary:summary(items),items}
  } catch (error) {
    if (error instanceof CustomizationError) return {status:'not_found'}
    throw error
  }
}

export async function listProgressLinks(db:Connection,limit:number,offset:number,
  filters:AdminOrderProgressListRequest={}):Promise<AdminOrderProgressListResponse> {
  const root=filters.customer_no && await resolveOrderRoot(db,{customer_no:filters.customer_no.toUpperCase()})
  const params=[root?root.all_customer_nos:filters.customer_no?[filters.customer_no.toUpperCase()]:null,
    filters.status??'all',filters.q??'']
  const from=` FROM ${progressLinks} l
    WHERE ($1::text[] IS NULL OR l.customer_no=ANY($1)) AND ($2='all' OR $2=CASE
      WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at<=now() THEN 'expired' ELSE 'active' END)
    AND ($3='' OR strpos(lower(concat_ws(' ',l.id,l.short_url,l.customer_no,l.customer_email,l.crm_id)),lower($3))>0
      OR EXISTS (SELECT 1 FROM ${progressItems()} i JOIN public.d4u_order o ON o.id=i.order_id
        LEFT JOIN public.d4u_customer_profile p ON p.customer_no=o.customer_no
        WHERE i.link_id=l.id AND strpos(lower(concat_ws(' ',i.order_no,o.legacy_order_no,o.title,p.display_name)),lower($3))>0))`
  const {rows:[{count}]} = await db.query('SELECT count(*)::int AS count'+from,params)
  const {rows} = await db.query<Link>('SELECT l.*,l.expires_at<=now() AS expired'+from+
    ' ORDER BY l.created_at DESC,l.id LIMIT $4 OFFSET $5',[...params,limit,offset])
  const all = await readItems(db,rows.map(l=>l.id))
  const {rows:orders} = await db.query<ProgressOrder>(`SELECT id AS order_id,order_no,title,current_stage,fulfillment_mode,
      line_items->0->>'product_title' product_title,CASE WHEN NOT EXISTS (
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
  const nativeKeys=new Set<string>()
  if (q.includes('@')) {
    const root=await resolveOrderRoot(db,{email:q})
    if (root) roots.set(root.root_customer_no,root)
    else {
      const {rows}=await db.query(`SELECT DISTINCT customer_no FROM (${manualProgressOrders}
        AND native.email=lower($1)) matches`,[q])
      for (const row of rows) nativeKeys.add(row.customer_no)
    }
  } else {
    const {rows}=await db.query(`SELECT customer_no FROM d4u_customer_profile
      WHERE customer_no=upper($1) OR crm_id=$1
      UNION SELECT customer_no FROM (${manualProgressOrders} AND (native.owner_key=upper($1) OR ${matchNumbers})) matches`,[q,[q.toUpperCase()]])
    for (const {customer_no} of rows) {
      if (customer_no.startsWith('WEB_')) { nativeKeys.add(customer_no); continue }
      const root=await resolveOrderRoot(db,{customer_no})
      if (root) roots.set(root.root_customer_no,root)
    }
  }
  const customers:AdminOrderProgressSearchResponse['customers']=[]
  for (const root of roots.values()) {
    const customer=await familyOrders(db,root)
    if (customer?.orders.length) customers.push(customer)
  }
  for (const key of nativeKeys) {
    const customer=await nativeOrders(db,key)
    if (customer) customers.push(customer)
  }
  return {customers}
}

async function nativeOrders(db:Connection,key:string) {
  const {rows}=await db.query<ProgressOrder>(manualProgressOrders+
    ' AND native.owner_key=$1 ORDER BY o.created_at DESC,o.id',[key])
  if (!rows.length) return null
  return customerOrders(db,await progressOwner(db,rows),rows,false)
}

async function familyOrders(db:Connection,root:CustomerRoot):Promise<AdminOrderProgressOrdersResponse|null> {
  const owner=await billingOwner(db,root)
  if (!owner) return null
  const {rows}=await db.query<ProgressOrder>(manualProgressOrders+
    ' AND o.customer_no=ANY($1::text[]) ORDER BY o.created_at DESC,o.id',[root.all_customer_nos])
  return customerOrders(db,owner,rows,!!owner.customer_email)
}

async function customerOrders(db:Connection,owner:AdminProgressOwner,rows:ProgressOrder[],can_collect:boolean):
  Promise<AdminOrderProgressOrdersResponse> {
  const {groups,previews}=await mediaGroups(db,rows)
  const payments = can_collect && flowTransitionCapabilities().order_progress_payment_enabled
  const orders=rows.map(o=>{
    const media_counts={sketch:0,cad:0,wax:0,casting:0,finished:0}
    for (const g of groups.get(o.order_id)!) media_counts[g.kind]=g.media.length
    const view=display(o)
    const thresholds=o.currency_code==='usd' && o.minor_digits===2 ? computeUnifiedOrderStageThresholds(o):null
    const remaining=remainingCents(o)
    // Suggest the next monetary milestone, including full settlement before shipping.
    const next=view.current_stage ? Math.min(mapStudioStageToThresholdStageNo(view.current_stage),3) : 0
    const shortfall=thresholds?.stages[next].shortfall_cents
    const suggested=remaining===null || shortfall===undefined ? null :
      BigInt(shortfall)>remaining ? remaining.toString() : shortfall
    return {...view,order_id:o.order_id,legacy_order_no:o.legacy_order_no,media_counts,
      title:o.title,fulfillment_mode:o.fulfillment_mode,preview_url:previews.get(o.order_id)?.url ?? view.thumbnail_url,
      product_total_cents:o.product_total_cents,grand_total_cents:o.grand_total_cents,total_paid_cents:o.total_paid_cents,
      remaining_cents:remaining?.toString() ?? null,suggested_payment_cents:payments?suggested:'0',
      paid_ratio_bps:o.paid_ratio_bps,thresholds}
  })
  return {...owner,can_collect,orders}
}

export async function progressCustomerOrders(db:Connection,customer_no:string) {
  const native=customer_no.startsWith('WEB_')
  const root=!native && await resolveOrderRoot(db,{customer_no})
  const customer=native ? await nativeOrders(db,customer_no) : root && await familyOrders(db,root)
  if (!customer) throw new CustomizationError(404,'CUSTOMER_NOT_FOUND','Customer unavailable')
  return customer
}
