import { randomBytes } from 'node:crypto'
import { repairFulfillment, withoutGenericLines } from './flow-fulfillment-repair'
import { flowProductType, type FlowBatch, type FlowPreviewBatch, type FlowRepairBatch, type FlowSyncState } from '../../shared/contracts'
import type { Connection } from '../customization/store'
import { AccountError } from './errors'
import { genericLine } from './order-products'
import { closePendingProgress } from './progress-queue'
import { flowOrderOwners,repairFlowOrders } from './flow-order-owners'
import { blockedFlowProfiles } from './flow-profile-guard'
import { syncFlowCustomers } from './flow-sync-customers'
import { acceptShippingMedia,pendingTransfers } from './flow-sync-media'

async function orderSummary(db:Connection) {
  return (await db.query<NonNullable<FlowSyncState['summary']>>(`SELECT count(*)::int order_count,
      encode(sha256(convert_to(coalesce(string_agg(no,chr(10) ORDER BY no COLLATE "C"),''),'UTF8')),'hex') order_digest
    FROM (SELECT upper(btrim(order_no)) no FROM public.d4u_order
      WHERE origin='legacy_flow' AND deleted_at IS NULL AND NOT is_test AND status NOT IN ('cancelled','canceled')) o`)).rows[0]
}

export async function syncState(db:Connection,limit:number,claim:boolean,reconcile:boolean,conflicts=false):Promise<FlowSyncState> {
  const {rows:streams}=await db.query<FlowSyncState['streams'][number]>(`SELECT stream_key,cursor_ts,cursor_text,
      cursor_bigint::text,last_run_at,last_success_at,consecutive_failures,last_stats
    FROM public.d4u_flow_sync_state ORDER BY stream_key`)
  const {rows:[counts]}=await db.query<{pending_media_jobs:number,failed_media_jobs:number}>(`SELECT
    count(*) FILTER (WHERE status='pending')::int pending_media_jobs,
    count(*) FILTER (WHERE status='failed')::int failed_media_jobs FROM public.d4u_media_transfer_job`)
  const conflict_emails=conflicts?(await db.query<{email_normalized:string}>(`SELECT DISTINCT email_normalized
    FROM public.d4u_customer_identity i WHERE status='conflict' OR
      (i.status='revoked' AND i.source='flow_shell_retired' AND NOT EXISTS (
        SELECT 1 FROM public.d4u_customer_identity live WHERE live.email_normalized=i.email_normalized AND live.status='active'))
    ORDER BY email_normalized`)).rows.map(r=>r.email_normalized):undefined
  return {streams,conflict_emails,...counts,media_jobs:await pendingTransfers(db,limit,claim),
    summary:reconcile?await orderSummary(db):undefined}
}

const terminal=new Set(['ready','shipping','shipped','delivered','completed','cancelled','canceled'])
async function findOrder(db:Connection,no:string) {
  const {rows}=await db.query<{id:string,customer_no:string|null,origin:string}>(`SELECT id,customer_no,origin FROM public.d4u_order
    WHERE upper(btrim(order_no))=$1 AND deleted_at IS NULL FOR UPDATE`,[no])
  if (rows.length>1) throw new AccountError(409,'FLOW_ORDER_AMBIGUOUS')
  return rows[0]
}

async function syncOrders(db:Connection,batch:FlowBatch) {
  const numbers=batch.orders.flatMap(o=>o.customer_no?[o.customer_no]:[])
  const blocked=numbers.length ? (await blockedFlowProfiles(db,numbers)).numbers : new Set<string>()
  const owners=await flowOrderOwners(db,numbers)
  let line:string|undefined
  for (const order of batch.orders) {
    const type=flowProductType(order.product_type)
    if (type==='unknown' || (type && type.fulfillment_mode!==order.fulfillment_mode))
      throw new AccountError(400,'FLOW_SYNC_INVALID')
    const existing=await findOrder(db,order.order_no)
    if (existing && existing.origin!=='legacy_flow') continue
    // Preserve an existing Flow assignment during review, but never grant a
    // new one or retain a number quarantined by the non-Flow lineage guard.
    const no=order.customer_no
    const owner=no && !blocked.has(no) && (owners.has(no) || existing?.customer_no===no)?no:null
    const bespoke=order.fulfillment_mode==='bespoke'
    if (bespoke) line??=JSON.stringify([await genericLine(db)])
    const id=existing?.id??'ORD_'+randomBytes(16).toString('hex').toUpperCase()
    const stage=order.current_stage
    const cancelled=['cancelled','canceled'].some(s=>s===order.status || s===stage)
    await db.query(`INSERT INTO public.d4u_order AS o
        (id,order_no,origin,fulfillment_mode,customer_no,title,current_stage,status,
          product_total_cents,shipping_fee_cents,grand_total_cents,total_paid_cents,line_items,detail_json,preview_url)
      VALUES ($1,$2,'legacy_flow',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
        CASE WHEN $4::text IS NULL OR $14 THEN
          (CASE WHEN $4 IS NULL THEN jsonb_build_object('flow_customer_no',$13::text) ELSE '{}'::jsonb END)
          || (CASE WHEN $14 THEN jsonb_build_object('flow_product_type',$15::text) ELSE '{}'::jsonb END)
        END,$16)
      ON CONFLICT(id) DO UPDATE SET fulfillment_mode=excluded.fulfillment_mode,
        preview_url=coalesce(excluded.preview_url,o.preview_url),
        customer_no=excluded.customer_no,title=excluded.title,current_stage=excluded.current_stage,status=excluded.status,
        product_total_cents=excluded.product_total_cents,shipping_fee_cents=excluded.shipping_fee_cents,
        grand_total_cents=excluded.grand_total_cents,total_paid_cents=excluded.total_paid_cents,
        line_items=CASE WHEN o.fulfillment_mode<>excluded.fulfillment_mode AND excluded.fulfillment_mode='standard'
          THEN ${withoutGenericLines} ELSE coalesce(nullif(o.line_items,'[]'::jsonb),excluded.line_items) END,
        detail_json=CASE WHEN excluded.detail_json IS NULL THEN o.detail_json-'flow_customer_no'
          ELSE (coalesce(o.detail_json,'{}')-'flow_customer_no')||excluded.detail_json END,
        version=o.version+1,updated_at=now()
      WHERE o.origin='legacy_flow' AND o.deleted_at IS NULL AND (
        (excluded.preview_url IS NOT NULL AND o.preview_url IS DISTINCT FROM excluded.preview_url) OR
        (nullif(o.line_items,'[]'::jsonb) IS NULL AND excluded.line_items IS NOT NULL) OR
        ($14 AND o.detail_json->'flow_product_type' IS DISTINCT FROM excluded.detail_json->'flow_product_type') OR
        (o.detail_json->'flow_customer_no' IS DISTINCT FROM excluded.detail_json->'flow_customer_no') OR
        (o.fulfillment_mode,o.customer_no,o.title,o.current_stage,o.status,o.product_total_cents,o.shipping_fee_cents,
          o.grand_total_cents,o.total_paid_cents) IS DISTINCT FROM ($3,$4,$5,$6,$7,$8,$9,$10,$11))`,
      [id,order.order_no,order.fulfillment_mode,owner,order.title,stage,cancelled?'cancelled':order.status,
        order.product_total_cents,order.shipping_total_cents,order.grand_total_cents,order.total_paid_cents,bespoke?line:null,no,
        order.product_type!==undefined,type?.product_type??null,order.preview_url??null])
    if (terminal.has(order.status) || terminal.has(stage??'')) await closePendingProgress(db,id,cancelled)
  }
  for (const no of batch.deleted_order_nos) {
    const order=await findOrder(db,no)
    if (order?.origin!=='legacy_flow') continue
    await db.query(`UPDATE public.d4u_order SET status='cancelled',updated_at=now(),version=version+1
      WHERE id=$1 AND origin='legacy_flow' AND deleted_at IS NULL AND status<>'cancelled'`,[order.id])
    await closePendingProgress(db,order.id,true)
  }
  for (const media of batch.shipping_media) {
    const order=await findOrder(db,media.order_no)
    if (!order) throw new AccountError(409,'FLOW_MEDIA_ORDER_MISSING')
    if (order.origin==='legacy_flow') await acceptShippingMedia(db,order.id,media)
  }
}

async function backfillPreviews(db:Connection,batch:FlowPreviewBatch) {
  // Match only unique live order numbers, including native rows in the ambiguity check.
  const candidates=`WITH matches AS (
    SELECT o.id,o.origin,o.is_test,o.preview_url previous,p.preview_url,
      count(*) OVER (PARTITION BY p.order_no) matches
    FROM jsonb_to_recordset($1::jsonb) p(order_no text,preview_url text)
    JOIN public.d4u_order o ON upper(btrim(o.order_no))=p.order_no AND o.deleted_at IS NULL
  ), changes AS (
    SELECT id,preview_url FROM matches WHERE matches=1 AND origin='legacy_flow' AND NOT is_test
      AND previous IS DISTINCT FROM preview_url
  )`
  const result=await db.query(candidates+(batch.apply?`
    UPDATE public.d4u_order o SET preview_url=c.preview_url,updated_at=now(),version=o.version+1
    FROM changes c WHERE o.id=c.id AND o.origin='legacy_flow' AND o.deleted_at IS NULL AND NOT o.is_test
      AND o.preview_url IS DISTINCT FROM c.preview_url RETURNING o.id`:' SELECT id FROM changes'),
    [JSON.stringify(batch.previews)])
  return {changed:result.rows.length}
}

export async function applyFlowBatch(db:Connection,batch:FlowBatch|FlowRepairBatch|FlowPreviewBatch) {
  // Legacy numbers have no unique index. Serialize batches and reject stale snapshots
  // from another daemon even when a page carries no final checkpoint.
  if ('action' in batch && !batch.apply) await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  else await db.query("SELECT pg_advisory_xact_lock(hashtextextended('d4u:flow-sync',0))")
  if (batch.expected_watermark!==undefined) {
    // The state endpoint serializes PostgreSQL timestamps through millisecond JS Dates.
    const {rows:[current]}=await db.query(`SELECT date_trunc('milliseconds',max(cursor_ts))
      IS NOT DISTINCT FROM date_trunc('milliseconds',$1::timestamptz) ok
      FROM public.d4u_flow_sync_state WHERE stream_key<>'reconcile'`,[batch.expected_watermark])
    if (!current.ok) throw new AccountError(409,'FLOW_SNAPSHOT_STALE')
  }
  if ('action' in batch) return batch.action==='backfill-preview'?backfillPreviews(db,batch):repairFulfillment(db,batch)
  await syncFlowCustomers(db,batch.customers,batch.conflict_snapshot,
    batch.orders.flatMap(o=>o.customer_no && !['cancelled','canceled'].includes(o.status)?[o.customer_no]:[]))
  await syncOrders(db,batch)
  if (batch.reconcile_summary) {
    const actual=await orderSummary(db), source=batch.reconcile_summary
    await db.query(`INSERT INTO public.d4u_flow_sync_state(stream_key,last_run_at,last_success_at,last_stats)
      VALUES ('reconcile',now(),now(),$1) ON CONFLICT(stream_key) DO UPDATE SET last_run_at=now(),
        last_success_at=now(),last_stats=excluded.last_stats,updated_at=now()`,
      [{...source,count_delta:actual.order_count-source.order_count,digest_match:actual.order_digest===source.order_digest}])
  }
  for (const cursor of batch.stream_cursors) {
    const repair_after=cursor.stream_key==='new_products'?await repairFlowOrders(db):undefined
    const {rows}=await db.query(`INSERT INTO public.d4u_flow_sync_state AS s
      (stream_key,cursor_ts,cursor_text,cursor_bigint,last_run_at,last_success_at,last_stats)
      VALUES ($1,$2,$3,$4,now(),now(),$5)
      ON CONFLICT(stream_key) DO UPDATE SET cursor_ts=greatest(s.cursor_ts,excluded.cursor_ts),cursor_text=excluded.cursor_text,
        cursor_bigint=excluded.cursor_bigint,last_run_at=now(),last_success_at=now(),last_stats=excluded.last_stats,
        last_error=NULL,consecutive_failures=0,updated_at=now()
      WHERE s.cursor_ts IS NULL OR date_trunc('milliseconds',s.cursor_ts)<=date_trunc('milliseconds',excluded.cursor_ts)
      RETURNING stream_key`,
      [cursor.stream_key,cursor.cursor_ts,cursor.cursor_text,cursor.cursor_bigint,{rows:cursor.rows??0,repair_after}])
    if (!rows.length) throw new AccountError(409,'FLOW_SNAPSHOT_STALE')
  }
  return {ok:true}
}
