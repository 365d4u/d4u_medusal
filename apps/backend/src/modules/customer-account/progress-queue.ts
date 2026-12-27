import { nativeProgressJoin } from './native-order-owner'
import { progressLinks, nativePrefix } from './native-progress'
import { safeOrderProfile } from './order-visibility'
import { customKeys, lockTarget } from '../payment-shared/target'
import { assertCustomWritable, CustomizationError, type Connection } from '../customization/store'
import type { LatestProgressStatus, OrderProgressNotifyBucket } from '../../shared/contracts'
import { progressEligible } from './progress-owner'

// Start from the current formal owner, never the stale customer_no cached at enqueue.
export const queueRoots = `lineage AS (
    SELECT DISTINCT customer_no AS member, customer_no, 1 AS depth FROM candidates WHERE native_key IS NULL
    UNION ALL
    SELECT l.member,p.merged_into_customer_no,l.depth+1
    FROM lineage l JOIN public.d4u_customer_profile p USING(customer_no)
    WHERE p.status='merged' AND l.depth<64 AND ${safeOrderProfile}
  ), roots AS (
    SELECT l.member,p.customer_no,p.display_name FROM lineage l
    JOIN public.d4u_customer_profile p USING(customer_no) WHERE p.status='active' AND ${safeOrderProfile}
    UNION ALL SELECT DISTINCT native_key,native_key,NULL FROM candidates WHERE native_key IS NOT NULL
  )`

export const inProgress = `${progressEligible}
    AND lower(btrim(o.status)) NOT IN ('delivered','completed')
    AND lower(btrim(coalesce(o.current_stage,''))) NOT IN ('delivered','completed')
    AND (o.fulfillment_mode='standard' OR (
      lower(btrim(o.status)) NOT IN ('ready','shipping','shipped')
      AND coalesce(o.current_stage,'') NOT IN ('ready','shipping')))`

export async function enqueueProgressMedia(db:Connection,id:string,bucket:OrderProgressNotifyBucket,
  versionId:string|null,version:number,preserveNotice=false) {
  await db.query(`WITH RECURSIVE candidates AS (
      SELECT o.customer_no,native.owner_key native_key FROM public.d4u_order o ${nativeProgressJoin} WHERE o.id=$1 AND ${inProgress}
        AND (o.fulfillment_mode='bespoke' OR $2='finished')
    ), ${queueRoots}
    INSERT INTO public.d4u_order_progress_queue
      (order_id,customer_no,notify_bucket,stage_version_id,version_no,trigger_source,latest_media_at)
    SELECT $1,customer_no,$2,$3,$4,$5,now() FROM roots
    ON CONFLICT(order_id) DO UPDATE SET customer_no=excluded.customer_no,notify_bucket=excluded.notify_bucket,
      stage_version_id=excluded.stage_version_id,version_no=excluded.version_no,trigger_source=excluded.trigger_source,
      status='pending',latest_media_at=now(),updated_at=now(),latest_link_id=NULL,notified_at=NULL,
      confirmed_at=NULL,dismissed_at=NULL,dismissed_by=NULL
    WHERE NOT $6 OR d4u_order_progress_queue.status='pending'`,
    [id,bucket,versionId,version,version>1?'new_version':'stage_media_commit',preserveNotice])
}

export async function closePendingProgress(db:Connection,id:string,cancelled:boolean) {
  await db.query(`UPDATE public.d4u_order_progress_queue SET updated_at=now(),
      status=CASE WHEN $2 THEN 'dismissed' ELSE 'confirmed' END,
      dismissed_at=CASE WHEN $2 THEN now() END,confirmed_at=CASE WHEN NOT $2 THEN now() END
    WHERE order_id=$1 AND status='pending'`,[id,cancelled])
}

// Both customer confirmation and verified capture/replay can close the current notice.
// A delayed response from an older link must never close the next revision.
export async function confirmProgressQueue(db:Connection,selection:{link:string;ids:string[]}|{card:string}) {
  const byCard='card' in selection
  await db.query(`UPDATE public.d4u_order_progress_queue q SET status='confirmed',confirmed_at=now(),updated_at=now()
    FROM public.d4u_order_progress_link_item i
    WHERE q.order_id=i.order_id AND q.latest_link_id=i.link_id AND q.status='notified'
      AND ${byCard?'i.payment_card_id=$1 AND i.paid_at IS NOT NULL':'i.link_id=$1 AND i.id=ANY($2::text[])'}`,
    byCard?[selection.card]:[selection.link,selection.ids])
}

// Caller holds the parent link lock. Serialize re-pricing and revocation
// against every open card before acquiring individual card / item row locks.
export async function assertProgressWritable(tx:Connection,link:string) {
  const linked=await tx.query(`SELECT c.id AS card,i.id FROM public.d4u_order_progress_link_item i
    JOIN d4u_custom_payment_card c ON i.payment_card_id=c.id WHERE i.link_id=$1 AND c.paid_at IS NULL`,[link])
  if (!linked.rows.length) return
  await lockTarget(tx,linked.rows.flatMap(r=>customKeys(r.card,[r.id])))
  for (const r of linked.rows) await assertCustomWritable(tx,r.card,[r.id])
}

// Both the progress history and the short-link manager can revoke a bearer.
export async function revokeProgressNotice(db:Connection,key:'id'|'short_code',value:string) {
  const link=await db.query(`SELECT id FROM public.d4u_order_progress_link WHERE ${key}=$1 FOR UPDATE`,[value])
  if (link.rows.length) await assertProgressWritable(db,link.rows[0].id)
  const {rows}=await db.query<{id:string;revoked_at:Date;short_code:string|null}>(`WITH formal AS (
      UPDATE public.d4u_order_progress_link SET revoked_at=coalesce(revoked_at,now()),updated_at=now()
      WHERE ${key}=$1 RETURNING id,revoked_at,short_code
    ), local_notice AS (
      UPDATE public.d4u_content_record SET updated_at=now(),
        payload=jsonb_set(payload,'{revoked_at}',coalesce(payload->'revoked_at',to_jsonb(now())))
      WHERE key LIKE '${nativePrefix}%' AND deleted_at IS NULL AND payload->>'${key}'=$1
      RETURNING id,(payload->>'revoked_at')::timestamptz revoked_at,payload->>'short_code' short_code
    ), revoked AS (SELECT * FROM formal UNION ALL SELECT * FROM local_notice), requeued AS (
      UPDATE public.d4u_order_progress_queue q SET status='pending',notified_at=NULL,latest_link_id=NULL,updated_at=now()
      FROM revoked r WHERE q.latest_link_id=r.id AND q.status='notified'
    ) SELECT * FROM revoked`,[value])
  return rows[0]
}

export async function dismissProgressQueue(db:Connection,id:string,actor:string) {
  const {rows}=await db.query(`UPDATE public.d4u_order_progress_queue SET status='dismissed',
    dismissed_at=now(),dismissed_by=$2,updated_at=now() WHERE order_id=$1 AND status='pending'
    RETURNING order_id,status AS queue_status`,[id,actor])
  if (!rows.length) throw new CustomizationError(409,'PROGRESS_NOT_PENDING','Refresh the pending queue')
  return rows[0]
}

export const progressStatusColumns = `q.status queue_status,q.notify_bucket,q.version_no,q.latest_link_id,
  l.short_url latest_short_url,q.notified_at,q.confirmed_at`

export async function latestProgressStatus(db:Connection,id:string) {
  const {rows}=await db.query<LatestProgressStatus>(`SELECT ${progressStatusColumns}
    FROM public.d4u_order_progress_queue q LEFT JOIN ${progressLinks} l ON l.id=q.latest_link_id
    WHERE q.order_id=$1`,[id])
  return rows[0]??null
}
