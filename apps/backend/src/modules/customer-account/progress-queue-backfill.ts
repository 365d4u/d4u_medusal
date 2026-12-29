import { ORDER_STAGE_MEDIA_BUCKETS } from '../../shared/contracts'
import { nativeProgressJoin } from './native-order-owner'
import type { Connection } from '../customization/store'
import { ownedMediaCtes } from './order-stage-media'
import { inProgress, queueRoots } from './progress-queue'

// This is intentionally independent of thresholds. A fully funded design
// still requires customer approval before production.
export async function backfillOrderProgressQueue(db:Connection,apply=false) {
  const {rows}=await db.query<{notify_bucket:string;count:number}>(`WITH RECURSIVE candidates AS (
      SELECT o.id,o.customer_no,native.owner_key native_key,o.current_stage,o.fulfillment_mode FROM public.d4u_order o ${nativeProgressJoin}
      WHERE ${inProgress} AND (o.fulfillment_mode='standard' OR o.current_stage IN ('sketch','cad','production'))
        AND NOT EXISTS (SELECT 1 FROM public.d4u_order_progress_queue q WHERE q.order_id=o.id)
        AND EXISTS (SELECT 1 FROM public.d4u_order_stage_media m WHERE m.order_id=o.id AND m.is_visible
          AND m.source_system <> 'pds_order_media')
      ORDER BY o.id ${apply?'FOR UPDATE OF o':''}
    ), ${queueRoots}, files AS (
      SELECT m.* FROM public.d4u_order_stage_media m JOIN candidates c ON c.id=m.order_id
      WHERE m.is_visible AND m.source_system <> 'pds_order_media'
        AND CASE WHEN c.fulfillment_mode='standard' THEN m.gallery_kind=ANY($1::text[])
        ELSE m.gallery_kind=c.current_stage OR
          (c.current_stage='production' AND m.gallery_kind IN ('wax','casting','finished')) END
    ), ${ownedMediaCtes}, selected AS (
      SELECT DISTINCT ON (m.order_id) m.order_id,r.customer_no,m.gallery_kind AS notify_bucket,
        m.stage_version_id,m.version_no,coalesce(m.captured_at,m.snapshot_at) AS latest_media_at
      FROM owned m JOIN candidates c ON c.id=m.order_id JOIN roots r ON r.member=coalesce(c.customer_no,c.native_key)
      ORDER BY m.order_id,CASE WHEN c.fulfillment_mode='standard' THEN coalesce(m.captured_at,m.snapshot_at) END DESC,
        CASE m.gallery_kind WHEN 'finished' THEN 2 WHEN 'casting' THEN 1 ELSE 0 END DESC,
        m.version_no DESC,coalesce(m.captured_at,m.snapshot_at) DESC,m.id DESC
    ), result AS (${apply?`
      INSERT INTO public.d4u_order_progress_queue
        (order_id,customer_no,notify_bucket,stage_version_id,version_no,latest_media_at,trigger_source)
      SELECT order_id,customer_no,notify_bucket,stage_version_id,version_no,latest_media_at,'backfill'
        FROM selected ORDER BY order_id
      ON CONFLICT(order_id) DO NOTHING RETURNING notify_bucket`:'SELECT notify_bucket FROM selected'})
    SELECT notify_bucket,count(*)::int AS count FROM result GROUP BY notify_bucket ORDER BY notify_bucket`,[ORDER_STAGE_MEDIA_BUCKETS])
  const count=rows.reduce((n,row)=>n+row.count,0)
  return {mode:apply?'apply':'dry-run',count,inserted:apply?count:0,
    by_bucket:Object.fromEntries(rows.map(r=>[r.notify_bucket,r.count]))}
}
