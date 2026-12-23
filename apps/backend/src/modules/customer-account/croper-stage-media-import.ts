import { randomBytes } from 'node:crypto'
import { z } from '@medusajs/framework/zod'
import type { Connection } from '../customization/store'
import { dualWriteMedia } from './order-stage-media'
import { studioMedia } from './flow-order-staging-projection'

const reportId = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/)
const productNumber = z.string().max(256).regex(/^[^\x00-\x1f\x7f-\x9f\ud800-\udfff]+$/u)
  .transform(value => value.trim().toUpperCase()).pipe(z.string().min(1))

function timestamp(value: string) {
  return /^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:0\d|1[0-5]):[0-5]\d)$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value.slice(0,10)).toISOString().slice(0,10) === value.slice(0,10)
}

const folder = z.enum(['flat','3d','prod'])
const item = z.object({
  source_report_id:reportId,
  product_no:productNumber,
  folder_type:folder,
  prod_subtype:z.enum(['wax','silver']).nullish(),
  media_type:z.enum(['image','video']),
  url:z.string(),
  crop_index:z.number().int().min(0).max(2147483647).nullish(),
  captured_at:z.string().refine(timestamp).nullish(),
  snapshot_at:z.string().refine(timestamp),
}).strict()

export function parseCroperMedia(input: unknown) {
  const parsed = item.safeParse(input)
  if (!parsed.success) return 'rejected_row'
  const {source_report_id, product_no, folder_type, prod_subtype, media_type, url,
    crop_index, captured_at, snapshot_at} = parsed.data
  if ((crop_index != null && folder_type !== '3d') ||
      (prod_subtype != null && folder_type !== 'prod')) return 'rejected_row'
  const gallery_kind = folder_type === 'flat' ? 'sketch' : folder_type === '3d' ? 'cad' :
    folder_type === 'prod' && prod_subtype === 'wax' ? 'wax' :
    folder_type === 'prod' && prod_subtype === 'silver' ? 'casting' : null
  if (!gallery_kind || media_type !== (gallery_kind === 'casting' ? 'video' : 'image')) return 'rejected_row'
  const media = studioMedia(url)
  if (!media || !media.url.startsWith('https://img.3654u.top/') || media.type !== media_type) return 'rejected_url'

  return {
    source_report_id, flow_product_no:product_no, gallery_kind, media_type:media.type, media_url:media.url,
    media_role:media.type === 'video' ? 'video' : crop_index == null ? 'orig' : 'crop',
    crop_index:crop_index ?? null, captured_at:captured_at ?? null, snapshot_at,
  } as const
}

type Candidate = Exclude<ReturnType<typeof parseCroperMedia>,string>
type RecordToWrite = Candidate & { staging_id:string | null, sort_order:number }

const upsert = `INSERT INTO public.d4u_flow_order_stage_media AS m
    (id,staging_id,flow_product_no,source_report_id,gallery_kind,media_type,media_role,media_url,
     crop_index,sort_order,captured_at,snapshot_at)
  SELECT id,staging_id,flow_product_no,source_report_id,gallery_kind,media_type,media_role,media_url,
         crop_index,sort_order,captured_at,snapshot_at
  FROM jsonb_populate_recordset(NULL::public.d4u_flow_order_stage_media,$1::jsonb)
  ON CONFLICT (source_system,source_report_id) DO UPDATE SET
    staging_id=excluded.staging_id,flow_product_no=excluded.flow_product_no,gallery_kind=excluded.gallery_kind,
    media_type=excluded.media_type,media_role=excluded.media_role,media_url=excluded.media_url,
    crop_index=excluded.crop_index,sort_order=excluded.sort_order,captured_at=excluded.captured_at,
    snapshot_at=excluded.snapshot_at,is_visible=true,updated_at=now()
  WHERE m.is_visible AND m.snapshot_at <= excluded.snapshot_at AND
    (m.staging_id,m.flow_product_no,m.gallery_kind,m.media_type,m.media_role,m.media_url,
      m.crop_index,m.sort_order,m.captured_at,m.snapshot_at,m.is_visible)
    IS DISTINCT FROM
    (excluded.staging_id,excluded.flow_product_no,excluded.gallery_kind,excluded.media_type,excluded.media_role,
      excluded.media_url,excluded.crop_index,excluded.sort_order,excluded.captured_at,excluded.snapshot_at,true)
  RETURNING id`

const folders = { flat:['sketch'], '3d':['cad'], prod:['wax','casting'] }
const hide = z.object({
  product_no:productNumber.optional(),
  folder_type:folder.optional(),
  source_report_ids:z.array(reportId).min(1).optional(),
}).strict().refine(value => !!value.source_report_ids || !!(value.product_no && value.folder_type))

const syncBody = z.object({
  source_system:z.literal('croper').optional(),
  items:z.array(z.unknown()).max(200).default([]),
  hides:z.array(hide).max(200).default([]),
}).strict().refine(body => body.items.length + body.hides.length > 0)

type Hide = z.infer<typeof hide>

// One set-based update for all selectors. Extra filters always narrow a report ID list.
async function hideMedia(db: Connection, hides: Hide[]) {
  const selectors = hides.map(h => ({
    product:h.product_no, kinds:h.folder_type && folders[h.folder_type], ids:h.source_report_ids,
  }))
  const { rows } = await db.query(`UPDATE public.d4u_flow_order_stage_media AS m
    SET is_visible=false,snapshot_at=greatest(m.snapshot_at,now()),updated_at=now()
    FROM jsonb_to_recordset($1::jsonb) AS h(product text,kinds text[],ids text[])
    WHERE m.source_system='croper' AND m.is_visible
      AND (h.product IS NULL OR m.flow_product_no=h.product)
      AND (h.kinds IS NULL OR m.gallery_kind=ANY(h.kinds))
      AND (h.ids IS NULL OR m.source_report_id=ANY(h.ids))
    RETURNING m.id`,[JSON.stringify(selectors)])
  return rows.map(row=>row.id)
}

async function writeBatch(db: Connection, batch: RecordToWrite[], hides: Hide[] = []) {
  const records = batch.map(row => ({ ...row, id:'FSM_' + randomBytes(16).toString('hex') }))
  const proposed = new Set(records.map(row => row.id))
  await db.query('BEGIN')
  try {
    const { rows } = records.length ? await db.query<{id:string}>(upsert,[JSON.stringify(records)]) : {rows:[]}
    const hiddenIds = hides.length ? await hideMedia(db,hides) : []
    // Include unchanged replays to attach pending reports after an order import.
    const reports = records.map(r=>r.source_report_id)
    const persisted = reports.length ? (await db.query(`SELECT id FROM public.d4u_flow_order_stage_media
      WHERE source_system='croper' AND source_report_id=ANY($1)`,[reports])).rows : []
    await dualWriteMedia(db,[...hiddenIds,...persisted.map(row=>row.id)])
    const hidden = hiddenIds.length
    await db.query('COMMIT')
    const inserted = rows.filter(row => proposed.has(row.id)).length
    return { inserted, updated:rows.length-inserted, unchanged:batch.length-rows.length, hidden }
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  }
}

async function prepare(db: Connection, input: AsyncIterable<unknown> | Iterable<unknown>, apply: boolean) {
  const summary = {
    mode:apply ? 'apply' : 'dry-run', total_input:0, matched_rows:0, matched_products:0,
    unmatched_products:0, unlinked_pending_staging:0, excluded_test:0, rejected_url:0, rejected_row:0,
    by_kind:{ sketch:0, cad:0, wax:0, casting:0 }, by_media_type:{ image:0, video:0 },
    inserted:0, updated:0, unchanged:0, hidden:0, hide_skipped:false,
  }
  const candidates: Candidate[] = []
  const reports = new Set<string>()
  const products = new Set<string>()
  const snapshots = new Set<string>()
  for await (const inputRow of input) {
    summary.total_input++
    const row = parseCroperMedia(inputRow)
    if (typeof row === 'string') { summary[row]++; continue }
    if (reports.has(row.source_report_id)) { summary.rejected_row++; continue }
    reports.add(row.source_report_id)
    snapshots.add(row.snapshot_at)
    if (row.flow_product_no.startsWith('TEST_WEB_')) { summary.excluded_test++; continue }
    products.add(row.flow_product_no)
    candidates.push(row)
  }
  // Product numbers are not unique in the schema. Never guess between two owners.
  const staging = new Map<string,string>()
  if (products.size) {
    const { rows } = await db.query<{ product:string, id:string }>(`
      SELECT upper(btrim(flow_product_no)) AS product,min(id) AS id FROM public.d4u_flow_order_staging
      WHERE upper(btrim(flow_product_no)) = ANY($1::text[]) GROUP BY 1 HAVING count(*)=1`, [[...products]])
    for (const row of rows) staging.set(row.product,row.id)
  }
  summary.matched_products = staging.size
  summary.unmatched_products = products.size - staging.size
  const records = candidates.map(row => {
    const staging_id = staging.get(row.flow_product_no) ?? null
    if (staging_id) summary.matched_rows++
    else summary.unlinked_pending_staging++
    summary.by_kind[row.gallery_kind]++
    summary.by_media_type[row.media_type]++
    // Stable across partial pushes. Original before crops (including index zero) for each capture.
    return { ...row, staging_id, sort_order:row.crop_index ?? -1 }
  })
  return { summary, records, reports, snapshots }
}

// Pin one connection for all batches. Validate the entire file before any write.
export async function importCroperMedia(db: Connection, input: AsyncIterable<unknown> | Iterable<unknown>,
  { apply = false, hideMissing = false } = {}) {
  const { summary, records, reports, snapshots } = await prepare(db,input,apply)
  if (apply) {
    for (let start = 0; start < records.length; start += 500) {
      const batch = await writeBatch(db,records.slice(start,start+500))
      summary.inserted += batch.inserted
      summary.updated += batch.updated
      summary.unchanged += batch.unchanged
    }
  }
  // Missing means absent across the entire export, including products with no remaining files.
  // Never use an empty, malformed or mixed snapshot as evidence of deletion.
  if (hideMissing) {
    summary.hide_skipped = !summary.matched_rows || snapshots.size !== 1 || !!(summary.rejected_row || summary.rejected_url)
    if (apply && !summary.hide_skipped) {
      await db.query('BEGIN')
      try {
        const { rows } = await db.query(`UPDATE public.d4u_flow_order_stage_media
          SET is_visible=false,snapshot_at=$1,updated_at=now()
          WHERE source_system='croper' AND is_visible AND snapshot_at <= $1
            AND NOT (source_report_id = ANY($2::text[])) RETURNING id`, [[...snapshots][0],[...reports]])
        await dualWriteMedia(db,rows.map(row=>row.id))
        await db.query('COMMIT')
        summary.hidden = rows.length
      } catch (error) {
        await db.query('ROLLBACK')
        throw error
      }
    }
  }
  return summary
}

export async function syncCroperMedia(db: Connection, body: unknown) {
  const parsed = syncBody.safeParse(body)
  if (!parsed.success) return null
  const { summary, records } = await prepare(db,parsed.data.items,true)
  if (summary.rejected_row) return null
  // The entire request fits in one transaction. Explicit hides take precedence.
  const batch = await writeBatch(db,records,parsed.data.hides)
  return { ok:true, ...batch, rejected_url:summary.rejected_url,
    unlinked_pending_staging:summary.unlinked_pending_staging }
}
