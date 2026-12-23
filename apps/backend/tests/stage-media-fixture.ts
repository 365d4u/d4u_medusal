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
