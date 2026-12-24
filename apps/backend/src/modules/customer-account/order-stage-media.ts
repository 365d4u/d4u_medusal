import type { Connection } from '../customization/store'
import type { UnifiedOrderStageMedia } from '../../shared/contracts'

// Both queries supply a batch with legacy_staging_id and order_no. A staging
// key is authoritative, even if the displayed number differs. An unresolved key
// must wait for backfill. Scan staging once per batch of fallback numbers, since
// the legacy product column has no normalized index.
const owners = `unique_numbers AS MATERIALIZED (
    SELECT upper(btrim(order_no)) AS number,min(id) AS order_id FROM public.d4u_order
    WHERE upper(btrim(order_no)) IN (
      SELECT upper(btrim(order_no)) FROM batch WHERE legacy_staging_id IS NULL
    ) GROUP BY 1 HAVING count(*)=1
  ), ambiguous AS (
    SELECT DISTINCT u.number FROM unique_numbers u
    JOIN public.d4u_flow_order_staging f ON upper(btrim(f.flow_product_no))=u.number
    LEFT JOIN public.d4u_order_source src ON src.source_system='flow_staging' AND src.source_key=f.id
    WHERE src.order_id IS DISTINCT FROM u.order_id
  ), resolved AS (
    SELECT b.*,s.legacy_order_no,CASE WHEN a.number IS NULL THEN coalesce(s.order_id,u.order_id) END AS owner_id
    FROM batch b
    LEFT JOIN public.d4u_order_source s ON s.source_system='flow_staging' AND s.source_key=b.legacy_staging_id
    LEFT JOIN unique_numbers u ON b.legacy_staging_id IS NULL AND u.number=upper(btrim(b.order_no))
    LEFT JOIN ambiguous a ON a.number=u.number
  )`

// An additional historical duplicate may arrive after a live push. Require
// both the persisted link and a unique current owner before returning a file.
export async function visibleOrderMedia(db:Connection,id:string) {
  return (await visibleOrderMediaBatch(db,[id])).map(({order_id,...media})=>media)
}

export async function visibleOrderMediaBatch(db:Connection,ids:string[]) {
  const {rows} = await db.query<UnifiedOrderStageMedia & {order_id:string}>(`WITH batch AS (
      SELECT * FROM public.d4u_order_stage_media WHERE order_id=ANY($1::text[]) AND is_visible
    ), ${owners}
    SELECT order_id,id,gallery_kind,media_type,media_role,media_url,crop_index,sort_order,captured_at,snapshot_at
    FROM resolved WHERE owner_id=order_id ORDER BY order_id,gallery_kind,captured_at NULLS FIRST,sort_order,id`,[ids])
  return rows
}

const fields = ['order_id','legacy_staging_id','order_no','gallery_kind','media_type','media_role','media_url',
  'crop_index','sort_order','is_visible','captured_at','snapshot_at']
const assignments = fields.map(k=>k+'=excluded.'+k).join(',')
const tuple = (alias:string)=>'('+fields.map(k=>alias+'.'+k).join(',')+')'

// Read the persisted post-hide state. Hold source rows in the same transaction
// so an older backfill cannot win a race with a live hide.
export async function mirrorOrderMedia(db:Connection,ids:string[]) {
  if (!ids.length) return {inserted:0,updated:0}
  const {rows} = await db.query(`WITH batch AS (
      SELECT *,staging_id AS legacy_staging_id,flow_product_no AS order_no
      FROM public.d4u_flow_order_stage_media WHERE id=ANY($1) ORDER BY id FOR SHARE
    ), ${owners}
    INSERT INTO public.d4u_order_stage_media AS m
      (id,source_system,source_report_id,${fields.join(',')})
    SELECT id,source_system,source_report_id,owner_id,legacy_staging_id,coalesce(legacy_order_no,order_no),
      gallery_kind,media_type,
      media_role,media_url,crop_index,sort_order,is_visible,captured_at,snapshot_at FROM resolved
    ON CONFLICT (source_system,source_report_id) DO UPDATE SET ${assignments},updated_at=now()
      WHERE m.snapshot_at<=excluded.snapshot_at AND (m.is_visible OR NOT excluded.is_visible)
        AND ${tuple('m')} IS DISTINCT FROM ${tuple('excluded')}
    RETURNING xmax=0 AS inserted`,[ids])
  const inserted = rows.filter(row=>row.inserted).length
  return {inserted,updated:rows.length-inserted}
}

// During rolling upgrades the old endpoint must also work before the additive migration.
export async function dualWriteMedia(db:Connection,ids:string[]) {
  if (ids.length && (await db.query(`SELECT to_regclass('public.d4u_order_stage_media') AS ready`)).rows[0].ready)
    await mirrorOrderMedia(db,ids)
}
