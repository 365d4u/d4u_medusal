import { randomBytes } from 'node:crypto'
import type { FlowBatch,FlowSyncState } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { genericLine } from './order-products'
import { closePendingProgress } from './progress-queue'
import { blockedFlowProfiles } from './flow-profile-guard'
import { syncFlowCustomers } from './flow-sync-customers'
import { acceptShippingMedia,pendingTransfers } from './flow-sync-media'

async function orderSummary(db:Connection) {
  return (await db.query<NonNullable<FlowSyncState['summary']>>(`SELECT count(*)::int order_count,
      encode(sha256(convert_to(coalesce(string_agg(no,chr(10) ORDER BY no COLLATE "C"),''),'UTF8')),'hex') order_digest
    FROM (SELECT upper(btrim(order_no)) no FROM public.d4u_order
      WHERE fulfillment_mode='bespoke' AND deleted_at IS NULL AND NOT is_test AND status NOT IN ('cancelled','canceled')) o`)).rows[0]
}

export async function syncState(db:Connection,limit:number,claim:boolean,reconcile:boolean,conflicts=false):Promise<FlowSyncState> {
  const {rows:streams}=await db.query<FlowSyncState['streams'][number]>(`SELECT stream_key,cursor_ts,cursor_text,
      cursor_bigint::text,last_run_at,last_success_at,consecutive_failures,last_stats
    FROM public.d4u_flow_sync_state ORDER BY stream_key`)
  const {rows:[counts]}=await db.query<{pending_media_jobs:number,failed_media_jobs:number}>(`SELECT
    count(*) FILTER (WHERE status='pending')::int pending_media_jobs,
    count(*) FILTER (WHERE status='failed')::int failed_media_jobs FROM public.d4u_media_transfer_job`)
  const conflict_emails=conflicts?(await db.query<{email_normalized:string}>(`SELECT DISTINCT email_normalized
    FROM public.d4u_customer_identity WHERE status='conflict' ORDER BY email_normalized`)).rows.map(r=>r.email_normalized):undefined
  return {streams,conflict_emails,...counts,media_jobs:await pendingTransfers(db,limit,claim),
    summary:reconcile?await orderSummary(db):undefined}
}

const terminal=new Set(['ready','shipping','shipped','delivered','completed','cancelled','canceled'])
async function findOrder(db:Connection,no:string) {
  const {rows}=await db.query<{id:string,fulfillment_mode:string,origin:string}>(`SELECT id,fulfillment_mode,origin FROM public.d4u_order
    WHERE upper(btrim(order_no))=$1 AND deleted_at IS NULL FOR UPDATE`,[no])
  if (rows.length>1) throw new AccountError(409,'FLOW_ORDER_AMBIGUOUS')
  return rows[0]
}

async function syncOrders(db:Connection,batch:FlowBatch) {
  const numbers=batch.orders.flatMap(o=>o.customer_no?[o.customer_no]:[])
  const blocked=numbers.length ? (await blockedFlowProfiles(db,numbers)).numbers : new Set<string>()
  const skipped=new Set<string>()
  let line:string|undefined
  for (const order of batch.orders) {
    if (order.fulfillment_mode!=='bespoke') continue
    const existing=await findOrder(db,order.order_no)
    // Quarantine both new and previously misassigned Flow rows. Never attach
    // incoming data to a local bespoke order just because its number matches.
    const collision=order.customer_no!==null && blocked.has(order.customer_no)
    if (collision && existing && existing.origin!=='legacy_flow') {
      skipped.add(order.order_no)
      continue
    }
    if (existing?.fulfillment_mode==='standard') continue
    line??=JSON.stringify([await genericLine(db)])
    const id=existing?.id??'ORD_'+randomBytes(16).toString('hex').toUpperCase()
    const stage=order.current_stage
    const cancelled=['cancelled','canceled'].some(s=>s===order.status || s===stage)
    await db.query(`INSERT INTO public.d4u_order AS o
        (id,order_no,origin,fulfillment_mode,customer_no,title,current_stage,status,
          product_total_cents,shipping_fee_cents,grand_total_cents,total_paid_cents,line_items)
      VALUES ($1,$2,'legacy_flow','bespoke',$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT(id) DO UPDATE SET customer_no=excluded.customer_no,title=excluded.title,
        current_stage=excluded.current_stage,status=excluded.status,product_total_cents=excluded.product_total_cents,
        shipping_fee_cents=excluded.shipping_fee_cents,grand_total_cents=excluded.grand_total_cents,
        total_paid_cents=excluded.total_paid_cents,line_items=coalesce(o.line_items,excluded.line_items),
        version=o.version+1,updated_at=now()
      WHERE o.fulfillment_mode='bespoke' AND (o.line_items IS NULL OR
        (o.customer_no,o.title,o.current_stage,o.status,o.product_total_cents,o.shipping_fee_cents,o.grand_total_cents,o.total_paid_cents)
        IS DISTINCT FROM ($3,$4,$5,$6,$7,$8,$9,$10))`,
      [id,order.order_no,collision?null:order.customer_no,order.title,stage,cancelled?'cancelled':order.status,order.product_total_cents,
        order.shipping_total_cents,order.grand_total_cents,order.total_paid_cents,line])
    if (terminal.has(order.status) || terminal.has(stage??'')) await closePendingProgress(db,id,cancelled)
  }
  for (const no of batch.deleted_order_nos) {
    if (skipped.has(no)) continue
    const order=await findOrder(db,no)
    if (order?.fulfillment_mode!=='bespoke') continue
    await db.query(`UPDATE public.d4u_order SET status='cancelled',updated_at=now(),version=version+1
      WHERE id=$1 AND status<>'cancelled'`,[order.id])
    await closePendingProgress(db,order.id,true)
  }
  for (const media of batch.shipping_media) {
    if (skipped.has(media.order_no)) continue
    const order=await findOrder(db,media.order_no)
    if (!order) throw new AccountError(409,'FLOW_MEDIA_ORDER_MISSING')
    await acceptShippingMedia(db,order.id,media)
  }
}

export async function applyFlowBatch(db:Connection,batch:FlowBatch) {
  // Legacy numbers have no unique index. Serialize batches and reject stale snapshots
  // from another daemon even when a page carries no final checkpoint.
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:flow-sync',0))")
  if (batch.expected_watermark!==undefined) {
    // The state endpoint serializes PostgreSQL timestamps through millisecond JS Dates.
    const {rows:[current]}=await db.query(`SELECT date_trunc('milliseconds',max(cursor_ts))
      IS NOT DISTINCT FROM date_trunc('milliseconds',$1::timestamptz) ok
      FROM public.d4u_flow_sync_state WHERE stream_key<>'reconcile'`,[batch.expected_watermark])
    if (!current.ok) throw new AccountError(409,'FLOW_SNAPSHOT_STALE')
  }
  await syncFlowCustomers(db,batch.customers,batch.conflict_snapshot)
  await syncOrders(db,batch)
  if (batch.reconcile_summary) {
    const actual=await orderSummary(db), source=batch.reconcile_summary
    await db.query(`INSERT INTO public.d4u_flow_sync_state(stream_key,last_run_at,last_success_at,last_stats)
      VALUES ('reconcile',now(),now(),$1) ON CONFLICT(stream_key) DO UPDATE SET last_run_at=now(),
        last_success_at=now(),last_stats=excluded.last_stats,updated_at=now()`,
      [{...source,count_delta:actual.order_count-source.order_count,digest_match:actual.order_digest===source.order_digest}])
  }
  for (const cursor of batch.stream_cursors) {
    const {rows}=await db.query(`INSERT INTO public.d4u_flow_sync_state AS s
      (stream_key,cursor_ts,cursor_text,cursor_bigint,last_run_at,last_success_at,last_stats)
      VALUES ($1,$2,$3,$4,now(),now(),$5)
      ON CONFLICT(stream_key) DO UPDATE SET cursor_ts=greatest(s.cursor_ts,excluded.cursor_ts),cursor_text=excluded.cursor_text,
        cursor_bigint=excluded.cursor_bigint,last_run_at=now(),last_success_at=now(),last_stats=excluded.last_stats,
        last_error=NULL,consecutive_failures=0,updated_at=now()
      WHERE s.cursor_ts IS NULL OR date_trunc('milliseconds',s.cursor_ts)<=date_trunc('milliseconds',excluded.cursor_ts)
      RETURNING stream_key`,
      [cursor.stream_key,cursor.cursor_ts,cursor.cursor_text,cursor.cursor_bigint,{rows:cursor.rows??0}])
    if (!rows.length) throw new AccountError(409,'FLOW_SNAPSHOT_STALE')
  }
  return {ok:true}
}
