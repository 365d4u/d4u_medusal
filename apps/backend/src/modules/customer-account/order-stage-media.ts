import type { Connection } from '../customization/store'
import { evaluateOrderStageMediaAccess, type OrderStageMediaGroup, type OrderStageMediaResponse,
  type OrderStageMediaVersion, type StageMediaOrder } from '../../shared/contracts'

// Both queries supply a batch with legacy_staging_id and order_no. A staging
// key is authoritative, even if the displayed number differs. An unresolved key
// must wait for backfill. Scan staging once per batch of fallback numbers, since
// the legacy product column has no normalized index.
export const stageMediaOwners = `unique_numbers AS MATERIALIZED (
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

export const mediaColumns = `id,gallery_kind,media_type,media_role,media_url,crop_index,sort_order,
  captured_at,snapshot_at,version_no,stage_version_id,uploaded_by,is_visible`
export const versionColumns = 'id,stage_bucket,version_no,revision_note,created_by,created_at'

type OwnedMedia = Omit<OrderStageMediaResponse['media'],'gallery_kind'> & {gallery_kind:string}

// Only imported media need disambiguation by staging link or unique display number.
// Staff uploads are bound directly to the formal order ID even if a display number is reused.
export async function ownedOrderMedia(db:Connection,id:string,includeHidden=false) {
  const rows = await ownedOrderMediaBatch(db,[id],includeHidden)
  return rows.map(({order_id,...media})=>media)
}

export function visibleOrderMediaBatch(db:Connection,ids:string[]) {
  return ownedOrderMediaBatch(db,ids,false)
}

// Reuse the exact same ownership checks during cold start. The caller supplies files.
export const ownedMediaCtes = `batch AS (
    SELECT * FROM files WHERE source_system<>'website_admin'
  ), ${stageMediaOwners}, owned AS (
    SELECT order_id,${mediaColumns} FROM resolved WHERE owner_id=order_id
    UNION ALL SELECT order_id,${mediaColumns} FROM files WHERE source_system='website_admin'
  )`

async function ownedOrderMediaBatch(db:Connection,ids:string[],includeHidden:boolean) {
  const {rows} = await db.query<OwnedMedia & {order_id:string}>(`WITH files AS (
      SELECT m.* FROM public.d4u_order_stage_media m JOIN public.d4u_order o ON o.id=m.order_id
      WHERE m.order_id=ANY($1::text[]) AND (m.is_visible OR $2)
        AND (o.fulfillment_mode='bespoke' OR m.gallery_kind='finished')
    ), ${ownedMediaCtes}
    SELECT * FROM owned ORDER BY order_id,gallery_kind,captured_at NULLS FIRST,sort_order,id`,[ids,includeHidden])
  return rows
}

export async function listOrderStageMediaGroups(db:Connection,order:StageMediaOrder & {id:string},
  files?:OwnedMedia[]):Promise<OrderStageMediaGroup[]> {
  const media = files ?? await ownedOrderMedia(db,order.id,true)
  const {rows:versions} = await db.query<OrderStageMediaVersion>(`SELECT ${versionColumns}
    FROM public.d4u_order_stage_version WHERE order_id=$1 ORDER BY version_no DESC`,[order.id])
  return evaluateOrderStageMediaAccess(order,media,versions).map(access => {
    const bucket = access.bucket
    const history = versions.filter(v=>v.stage_bucket===bucket)
    if (!history.some(v=>v.version_no===1)) history.push({id:null,stage_bucket:bucket,
      version_no:1,revision_note:null,created_by:null,created_at:null})
    const grouped = new Map<number,OrderStageMediaResponse['media'][]>()
    for (const file of media) if (file.gallery_kind===bucket) {
      const items = grouped.get(file.version_no) ?? []
      items.push({...file,gallery_kind:bucket})
      grouped.set(file.version_no,items)
    }
    return {...access,versions:history.map(v=>({...v,media:grouped.get(v.version_no) ?? []}))}
  })
}

const fields = ['order_id','legacy_staging_id','order_no','gallery_kind','media_type','media_role','media_url',
  'crop_index','sort_order','is_visible','captured_at','snapshot_at']
const assignments = fields.map(k=>k+'=excluded.'+k).join(',')
const tuple = (alias:string)=>'('+fields.map(k=>alias+'.'+k).join(',')+')'
// The upstream staging table's source_system default and the sync writer's selector.
export const mirroredMediaSource = 'croper'

// Read the persisted post-hide state. Hold source rows in the same transaction
// so an older backfill cannot win a race with a live hide.
export async function mirrorOrderMedia(db:Connection,ids:string[]) {
  if (!ids.length) return {inserted:0,updated:0}
  const batch = `WITH batch AS (
      SELECT *,staging_id AS legacy_staging_id,flow_product_no AS order_no
      FROM public.d4u_flow_order_stage_media WHERE id=ANY($1) ORDER BY id FOR SHARE
    ), ${stageMediaOwners}`
  // Serialize with imports. A replay (including an unchanged upstream report)
  // must take a fresh snapshot after the lock, or it could resurrect replaced media.
  await db.query(`${batch} SELECT id FROM public.d4u_order WHERE id IN
    (SELECT owner_id FROM resolved) ORDER BY id FOR UPDATE`,[ids])
  const {rows} = await db.query(`${batch}
    INSERT INTO public.d4u_order_stage_media AS m
      (id,source_system,source_report_id,${fields.join(',')})
    SELECT id,source_system,source_report_id,
      CASE WHEN gallery_kind='finished' OR EXISTS (
        SELECT 1 FROM public.d4u_order o WHERE o.id=resolved.owner_id AND o.fulfillment_mode='bespoke'
      ) THEN owner_id END,legacy_staging_id,coalesce(legacy_order_no,order_no),
      gallery_kind,media_type,
      media_role,media_url,crop_index,sort_order,is_visible,captured_at,snapshot_at FROM resolved
    WHERE source_system<>$2 OR NOT EXISTS (
      SELECT 1 FROM public.d4u_order_stage_media p WHERE p.source_system='pds_order_media'
        AND p.order_id=resolved.owner_id AND p.gallery_kind=resolved.gallery_kind)
    ON CONFLICT (source_system,source_report_id) DO UPDATE SET ${assignments},updated_at=now()
      WHERE m.snapshot_at<=excluded.snapshot_at AND (m.is_visible OR NOT excluded.is_visible)
        AND ${tuple('m')} IS DISTINCT FROM ${tuple('excluded')}
    RETURNING xmax=0 AS inserted`,[ids,mirroredMediaSource])
  const inserted = rows.filter(row=>row.inserted).length
  return {inserted,updated:rows.length-inserted}
}

// During rolling upgrades the old endpoint must also work before the additive migration.
export async function dualWriteMedia(db:Connection,ids:string[]) {
  if (ids.length && (await db.query(`SELECT to_regclass('public.d4u_order_stage_media') AS ready`)).rows[0].ready)
    await mirrorOrderMedia(db,ids)
}
