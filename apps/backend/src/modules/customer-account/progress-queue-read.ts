import { nativeProgressJoin } from './native-order-owner'
import { progressLinks } from './native-progress'
import {
  computeUnifiedOrderStageThresholds, type AdminOrderProgressQueueCustomerGroup,
  type AdminOrderProgressQueueItem, type AdminOrderProgressQueueRequest, type AdminOrderProgressQueueResponse,
  type OrderProgressNotifyBucket,
} from '../../shared/contracts'
import { flowTransitionCapabilities } from '../../lib/flow-transition-guards'
import type { Connection } from '../customization/store'
import { resolveOrderRoot } from './customer-root'
import { billingOwner, progressEligible, progressOrders, remainingCents, type ProgressOrder } from './progress-owner'
import { mediaGroups, display } from './progress-read'
import { progressStatusColumns, queueRoots } from './progress-queue'
import { progressNoticeOrigin } from './live-chat-outbound'
import { deliveryColumns, deliverySummary, noticeAccounts, recipientMode, type DeliveryRow } from './progress-notice-read'

type Suggestion = Pick<AdminOrderProgressQueueItem,'threshold_status'|'target_threshold_cents'|'suggested_amount_cents'>
function suggestion(order:ProgressOrder,bucket:OrderProgressNotifyBucket,remaining:bigint|null):Suggestion {
  const free={target_threshold_cents:null,suggested_amount_cents:'0'}
  if (remaining===null || order.currency_code!=='usd' || order.minor_digits!==2)
    return {...free,threshold_status:'unpriced'}
  if (bucket==='wax' || bucket==='casting') return {...free,threshold_status:'production_update'}
  // Queue suggestions always use policy B. Existing order-specific gates are unchanged.
  const plan=computeUnifiedOrderStageThresholds({...order,threshold_policy_code:null,threshold_policy_snapshot_json:null})
  const target=bucket==='finished'?order.grand_total_cents:plan?.stages[bucket==='sketch'?1:2].threshold_cents
  if (target==null) return {...free,threshold_status:'unpriced'}
  const due=BigInt(target)-BigInt(order.total_paid_cents)
  const suggested=due<0n?0n:due>remaining?remaining:due
  return {threshold_status:suggested>0n?'below_threshold':'met_threshold',
    target_threshold_cents:target,suggested_amount_cents:suggested.toString()}
}

type Page = Omit<AdminOrderProgressQueueResponse,'groups'|'transition_capabilities'> & {
  customers: {customer_no:string;customer_name:string|null;latest_media_at:string|null;ids:string[]}[]
}

export async function listProgressQueue(db:Connection,input:AdminOrderProgressQueueRequest={}):Promise<AdminOrderProgressQueueResponse> {
  const {status='pending',bucket='all',q='',limit=20,offset=0}=input
  // Page whole customer families, never individual rows. Compute global badges even on empty pages.
  const {rows:[page]}=await db.query<Page>(`WITH RECURSIVE candidates AS (
      SELECT o.customer_no,native.owner_key native_key,native.email native_email,o.order_no,o.legacy_order_no,o.title,q.order_id,q.status,q.notify_bucket,q.latest_media_at
      FROM public.d4u_order_progress_queue q JOIN public.d4u_order o ON o.id=q.order_id ${nativeProgressJoin}
      WHERE ${progressEligible}
    ), ${queueRoots}, entries AS (
      SELECT c.*,r.customer_no root,r.display_name FROM candidates c JOIN roots r ON r.member=coalesce(c.customer_no,c.native_key)
    ), matching AS (
      SELECT root customer_no,display_name customer_name,max(latest_media_at) latest_media_at,
        array_agg(order_id ORDER BY latest_media_at DESC NULLS LAST,order_id) ids
      FROM entries e WHERE ($1='all' OR e.status=$1) AND ($2='all' OR notify_bucket=$2)
        AND ($3='' OR strpos(lower(concat_ws(' ',root,customer_no,display_name,native_email,order_no,legacy_order_no,title)),lower($3))>0
          OR EXISTS (SELECT 1 FROM public.d4u_customer_identity i
            WHERE i.customer_no IN (e.root,e.customer_no) AND i.status='active'
              AND strpos(i.email_normalized,lower($3))>0))
      GROUP BY root,display_name
    ), page AS (
      SELECT * FROM matching ORDER BY latest_media_at DESC NULLS LAST,customer_no LIMIT $4 OFFSET $5
    )
    SELECT json_build_object(
      'pending',count(*) FILTER (WHERE status='pending'),
      'notified',count(*) FILTER (WHERE status='notified'),
      'confirmed',count(*) FILTER (WHERE status='confirmed'),
      'by_bucket',json_build_object(
        'sketch',count(*) FILTER (WHERE status='pending' AND notify_bucket='sketch'),
        'cad',count(*) FILTER (WHERE status='pending' AND notify_bucket='cad'),
        'wax',count(*) FILTER (WHERE status='pending' AND notify_bucket='wax'),
        'casting',count(*) FILTER (WHERE status='pending' AND notify_bucket='casting'),
        'finished',count(*) FILTER (WHERE status='pending' AND notify_bucket='finished')
      )) counts,
      (SELECT coalesce(sum(cardinality(ids)),0)::int FROM matching) total_orders,
      (SELECT count(*)::int FROM matching) total_customers,
      coalesce((SELECT json_agg(page ORDER BY latest_media_at DESC NULLS LAST,customer_no) FROM page),'[]') customers
    FROM entries`,[status,bucket,q,limit,offset])
  const {customers,...counts}=page
  const transition_capabilities=flowTransitionCapabilities()
  const totals={...counts,transition_capabilities}
  const groups:AdminOrderProgressQueueCustomerGroup[]=[]
  if (!customers.length) return {...totals,groups}
  const ids=customers.flatMap(c=>c.ids)
  const {rows}=await db.query<ProgressOrder & AdminOrderProgressQueueItem & DeliveryRow>(`SELECT o.*,${progressStatusColumns},${deliveryColumns},
      q.stage_version_id,q.trigger_source,q.latest_media_at,q.updated_at
    FROM (${progressOrders} AND o.id=ANY($1::text[])) o
    JOIN public.d4u_order_progress_queue q ON q.order_id=o.order_id
    LEFT JOIN public.d4u_live_chat_outbound_delivery d
      ON d.id=q.latest_chat_delivery_id AND d.order_id=q.order_id AND d.automation_origin=$2
    LEFT JOIN ${progressLinks} l ON l.id=q.latest_link_id`,[ids,progressNoticeOrigin])
  const byId=new Map(rows.map(o=>[o.order_id,o]))
  const media=await mediaGroups(db,rows)
  for (const {customer_no,customer_name,latest_media_at,ids} of customers) {
    // Reuse the same mailbox conflict and ownership decisions as manual issuance.
    const native=byId.get(ids[0])?.native_email
    const root=native ? null : await resolveOrderRoot(db,{customer_no})
    const owner=root && await billingOwner(db,root)
    const accounts=await noticeAccounts(db,root,byId.get(ids[0])?.native_id??null,native??null)
    const orders=ids.map((order_id):AdminOrderProgressQueueItem=>{
      const o=byId.get(order_id)!
      const view=display(o)
      const remaining=remainingCents(o)
      const terms=suggestion(o,o.notify_bucket,remaining)
      if (native || !transition_capabilities.order_progress_payment_enabled) terms.suggested_amount_cents='0'
      const stage=media.stages.get(order_id+':'+o.notify_bucket)
      return {order_id,fulfillment_mode:o.fulfillment_mode,order_no:o.order_no,title:view.product_title,customer_no,customer_name,current_stage:view.current_stage,
        notify_bucket:o.notify_bucket,stage_version_id:stage?stage.stage_version_id:o.stage_version_id,
        version_no:stage?.version_no??o.version_no,queue_status:o.queue_status,
        trigger_source:o.trigger_source,...terms,
        product_total_cents:o.product_total_cents,grand_total_cents:o.grand_total_cents,total_paid_cents:o.total_paid_cents,
        remaining_cents:remaining?.toString()??null,
        media_count:media.groups.get(order_id)!.find(g=>g.kind===o.notify_bucket)!.media.length,
        preview_url:stage?.preview_url??view.thumbnail_url,latest_media_at:o.latest_media_at,
        latest_link_id:o.latest_link_id,latest_short_url:o.latest_short_url,notified_at:o.notified_at,
        latest_chat_delivery:deliverySummary(o),live_chat_recipient_mode:recipientMode(accounts),
        confirmed_at:o.confirmed_at,updated_at:o.updated_at}
    })
    groups.push({customer_no,customer_name,customer_email:native??owner?.customer_email??null,can_collect:!!owner?.customer_email,
      orders,total_suggested_cents:orders.reduce((sum,o)=>sum+BigInt(o.suggested_amount_cents),0n).toString(),latest_media_at})
  }
  return {...totals,groups}
}
