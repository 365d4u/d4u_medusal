import type { Connection } from '../src/modules/customization/store'
import { importCroperMedia } from '../src/modules/customer-account/croper-stage-media-import'

const image = 'https://img.3654u.top/piece.webp'
const video = 'https://img.3654u.top/casting.mp4'

export const stageGalleries = [
  { kind:'cad', media:[{ type:'image', url:image }] },
  { kind:'casting', media:[{ type:'video', url:video }] },
]

export async function stageMediaFixture(db: Connection, product_no: string) {
  const row = { product_no, snapshot_at:'2026-12-23T00:00:00Z', media_type:'image', folder_type:'3d', url:image }
  await importCroperMedia(db,[
    { ...row,source_report_id:'1' },
    { ...row,source_report_id:'2',folder_type:'prod',prod_subtype:'silver',media_type:'video',url:video },
    { ...row,source_report_id:'3',url:'https://img.3654u.top/hidden.jpg' },
  ],{ apply:true })
  await db.query("UPDATE public.d4u_flow_order_stage_media SET is_visible=false WHERE source_report_id='3'")
}

// A staff upload followed by a PDS revision. Capture dates deliberately run
// backwards so the winning revision cannot depend on file chronology.
export async function seedSketchVersions(db:Connection,orderId:string) {
  await db.query(`INSERT INTO d4u_order_stage_version(id,order_id,stage_bucket,version_no,created_by,revision_note)
    SELECT 'OSV_'||upper(md5($1||n)), $1,'sketch',n,'staff-1','private revision' FROM generate_series(1,2) n`,[orderId])
  await db.query(`INSERT INTO d4u_order_stage_media(id,order_id,order_no,legacy_staging_id,source_system,
      source_report_id,gallery_kind,media_type,media_url,snapshot_at,sort_order,version_no,stage_version_id)
    SELECT v.id||n,o.id,o.order_no,
      (SELECT source_key FROM d4u_order_source WHERE order_id=o.id AND source_system='flow_staging' LIMIT 1),
      CASE WHEN v.version_no=1 THEN 'website_admin' ELSE 'pds_order_media' END,v.id||n,
      'sketch','image','https://img.3654u.top/sketch-'||v.version_no||'-'||n||'.jpg',
      now()-v.version_no*interval '1 day',n,v.version_no,v.id
    FROM d4u_order_stage_version v JOIN d4u_order o ON o.id=v.order_id
    CROSS JOIN LATERAL generate_series(1,v.version_no+3) n
    WHERE o.id=$1 AND v.stage_bucket='sketch' AND v.version_no<=2`,[orderId])
  await db.query("UPDATE d4u_order SET preview_url='https://img.3654u.top/sketch-1-1.jpg' WHERE id=$1",[orderId])
}
