// Standalone SQL mode reuses an existing draft. Medusa exec can also provision it.
import type { ExecArgs } from '@medusajs/framework/types'
import { Modules } from '@medusajs/framework/utils'
import { ensureGenericCustomProduct } from '../lib/generic-custom-product'
import { withoutGenericLines } from '../modules/customer-account/flow-fulfillment-repair'
import { backfillProducts } from '../modules/customer-account/order-products'
import { parseArgs } from 'node:util'
import { Client } from 'pg'
import type { Connection } from '../modules/customization/store'
import { resolveRootCustomer } from '../modules/customer-account/customer-root'
import { backfillNativeOrders } from '../modules/customer-account/native-order-backfill'
import { syncOrderMonthlySequences } from '../modules/customer-account/order-master'
import { mirrorOrderMedia } from '../modules/customer-account/order-stage-media'
import { studioStages } from '../shared/contracts/studio-order'

type Mapping = {id:string,mapped:boolean}
const sources = {
  flow: ['d4u_flow_order_staging','flow_staging'],
  custom: ['d4u_custom_order','legacy_custom_order'],
  media: ['d4u_flow_order_stage_media','croper'],
} as const

// The source projection accepts both calendar dates and ISO instants.
// Interpret date-only values at Beijing midnight and ignore malformed snapshots.
function instant(field:string) {
  return `CASE WHEN pg_input_is_valid(`+field+`,'timestamptz') AND (`+field+`) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}($|T)'
    THEN (`+field+`)::timestamptz END`
}
const times = studioStages.map(stage=>{
  const at = instant("f.detail_json #>> '{stage_updates,"+stage+"}'")
  return stage==='shipping' ? 'coalesce('+at+','+instant("f.detail_json #>> '{shipment,shipped_at}'")+')' : at
})

// Batched equivalent of Phase 1's customer-number lookup. Hold, CRM mismatch,
// missing roots and cyclic/overlong chains leave the historical piece unowned.
const flow = `WITH RECURSIVE batch AS MATERIALIZED (
    SELECT f.*,f.detail_json#>'{stage_updates,classification}' classification
    FROM public.d4u_flow_order_staging f WHERE id=ANY($1)
      AND f.detail_json#>>'{stage_updates,classification,fulfillment_mode}' IN ('standard','bespoke') FOR SHARE
  ), lineage AS (
    SELECT f.id,p.customer_no,p.status,p.merged_into_customer_no,p.crm_id,1 AS depth FROM batch f
    JOIN public.d4u_customer_profile p ON p.customer_no=upper(btrim(f.flow_cus_id))
      OR (f.flow_cus_id IS NULL AND f.crm_id=p.crm_id AND p.status='active')
    WHERE f.link_source<>'hold' AND p.source='legacy_flow_migration'
    UNION ALL
    SELECT l.id,p.customer_no,p.status,p.merged_into_customer_no,p.crm_id,l.depth+1
    FROM lineage l JOIN public.d4u_customer_profile p ON p.customer_no=l.merged_into_customer_no
    WHERE l.depth<64 AND p.source='legacy_flow_migration'
  ), inserted AS (
    INSERT INTO public.d4u_order(id,order_no,legacy_order_no,customer_no,origin,fulfillment_mode,
      title,status,preview_url,product_total_cents,grand_total_cents,total_paid_cents,current_stage,
      sketch_at,cad_at,production_at,ready_at,shipping_at,delivered_at,shipping_carrier,tracking_number,
      is_test,spec_json,detail_json,created_at,updated_at)
    SELECT 'ORD_'||substr(f.id,4),f.order_no,f.order_no,l.customer_no,'legacy_flow',f.classification->>'fulfillment_mode',
      f.title,f.status,f.preview_url,f.total_cents,f.total_cents,greatest(f.paid_cents,0),
      CASE WHEN f.detail_json->>'current_stage'=ANY($2) THEN f.detail_json->>'current_stage' END,
      `+times.join(',')+`,f.detail_json #>> '{shipment,carrier}',f.detail_json #>> '{shipment,tracking_number}',
      starts_with(f.flow_product_no,'TEST_WEB_') AND starts_with(f.title,'[Test]'),
      CASE WHEN f.paid_cents IS NULL OR f.paid_cents<0
        THEN jsonb_build_object('legacy_paid_cents',f.paid_cents::text) END,
      (f.detail_json#-'{stage_updates,classification}')||jsonb_build_object('classification',f.classification,'payment_basis','snapshot'),f.created_at,f.updated_at
    FROM batch f LEFT JOIN lineage l ON l.id=f.id AND l.status='active'
      AND (f.crm_id IS NULL OR f.crm_id=l.crm_id)
    RETURNING id
  )
  INSERT INTO public.d4u_order_source(id,source_system,source_key,order_id,legacy_id,legacy_order_no,snapshot_at)
    SELECT 'flow:'||f.id,'flow_staging',f.id,i.id,f.id,f.order_no,f.last_synced_at
    FROM batch f JOIN inserted i ON i.id='ORD_'||substr(f.id,4)
  RETURNING order_id`

async function custom(db:Connection,ids:string[]) {
  const {rows} = await db.query(`SELECT id,customer_id,customer_email FROM public.d4u_custom_order
    WHERE id=ANY($1) ORDER BY id FOR SHARE`,[ids])
  const owners:Record<string,string> = Object.create(null)
  const roots = new Map<string,Awaited<ReturnType<typeof resolveRootCustomer>>>()
  for (const row of rows) {
    if (!roots.has(row.customer_id))
      roots.set(row.customer_id,await resolveRootCustomer(db,{medusa_customer_id:row.customer_id}))
    const root = roots.get(row.customer_id)
    if (root?.active_emails.includes(row.customer_email.trim().toLowerCase()))
      owners[row.id] = root.root_customer_no
  }
  return db.query(`WITH inserted AS (
      INSERT INTO public.d4u_order(id,order_no,legacy_order_no,customer_no,medusa_order_id,origin,fulfillment_mode,
        title,status,currency_code,product_total_cents,shipping_fee_cents,grand_total_cents,total_paid_cents,
        threshold_policy_code,threshold_policy_snapshot_json,custom_stage_thresholds_json,spec_json,
        current_stage,shipping_at,delivered_at,shipping_carrier,tracking_number,tracking_url,
        created_at,updated_at,deleted_at)
      SELECT id,order_no,order_no,$2::jsonb->>id,CASE WHEN deleted_at IS NULL THEN medusa_order_id END,
        'legacy_custom','bespoke',title,status,currency_code,product_total_cents,shipping_fee_cents,
        product_total_cents::bigint+shipping_fee_cents,paid_total_cents-refunded_total_cents,
        threshold_policy_code,threshold_policy_snapshot_json,custom_stage_thresholds_json,spec_json,
        CASE WHEN status='completed' THEN 'delivered' WHEN status='shipped' THEN 'shipping'
          WHEN stage_started THEN (ARRAY['sketch','cad','production','ready'])[current_stage] END,
        shipped_at,completed_at,shipping_carrier,tracking_number,tracking_url,created_at,updated_at,deleted_at
      FROM public.d4u_custom_order WHERE id=ANY($1) RETURNING id,order_no,updated_at
    )
    INSERT INTO public.d4u_order_source(id,source_system,source_key,order_id,legacy_id,legacy_order_no,snapshot_at)
      SELECT 'custom:'||id,'legacy_custom_order',id,id,id,order_no,updated_at FROM inserted
    RETURNING order_id`,[ids,JSON.stringify(owners)])
}

async function migrate(db:Connection,kind:keyof typeof sources,apply:boolean,repair=false) {
  const [table,system] = sources[kind]
  const stats = {scanned:0,unmapped:0,inserted:0,updated:0}
  const match = kind==='media'
    ? 'SELECT 1 FROM public.d4u_order_stage_media m WHERE m.source_system=b.source_system AND m.source_report_id=b.source_report_id'
    : "SELECT 1 FROM public.d4u_order_source s WHERE s.source_system='"+system+"' AND s.source_key=b.id"
  let cursor:string|null = null
  for (;;) {
    const batch:Mapping[] = (await db.query<Mapping>('SELECT b.id,EXISTS ('+match+
      ') AS mapped FROM public.'+table+' b WHERE ($1::text IS NULL OR b.id>$1)'+
      (kind==='custom'?' AND ($2::timestamptz IS NULL OR b.created_at<$2)':'')+' ORDER BY b.id LIMIT 500',
      kind==='custom'?[cursor,process.env.PAID_ORDER_CUTOVER_AT]:[cursor])).rows
    if (!batch.length) return stats
    cursor = batch[batch.length-1].id
    stats.scanned += batch.length
    stats.unmapped += batch.filter(b=>!b.mapped).length
    // Orders are insert-only. Revisit media to resolve pending keys without
    // overwriting newer snapshots, hidden reports or manual order revisions.
    const ids = batch.filter(b=>kind==='media'||!b.mapped).map(b=>b.id)
    if (!apply || (!ids.length && !repair)) continue
    await db.query('BEGIN')
    try {
      if (kind==='flow' && repair) {
        const fixed=await db.query(`WITH candidates AS MATERIALIZED (
          SELECT o.id,o.version,f.detail_json#>'{stage_updates,classification}' c
          FROM d4u_flow_order_staging f JOIN d4u_order_source s ON s.source_system='flow_staging' AND s.source_key=f.id
          JOIN d4u_order o ON o.id=s.order_id WHERE f.id=ANY($1) AND o.origin='legacy_flow' AND o.deleted_at IS NULL)
          UPDATE d4u_order o SET detail_json=coalesce(o.detail_json,'{}')||jsonb_build_object('classification',a.c),
            line_items=CASE WHEN a.c->>'fulfillment_mode'='standard' THEN ${withoutGenericLines} ELSE o.line_items END,
            fulfillment_mode=coalesce(a.c->>'fulfillment_mode',o.fulfillment_mode),version=o.version+1,updated_at=now()
          FROM candidates a WHERE o.id=a.id AND o.version=a.version AND a.c IS NOT NULL
            -- A staging snapshot must never undo a live classification or its explicit fallback.
            AND NOT coalesce(o.detail_json ? 'flow_product_type',false)
            AND o.detail_json->'classification' IS DISTINCT FROM a.c RETURNING o.id`,[batch.map(b=>b.id)])
        stats.updated+=fixed.rows.length
      }
      if (kind==='media') {
        const changes = await mirrorOrderMedia(db,ids)
        stats.inserted += changes.inserted
        stats.updated += changes.updated
      } else {
        const result = kind==='flow' ? await db.query(flow,[ids,studioStages]) : await custom(db,ids)
        stats.inserted += result.rows.length
      }
      await db.query('COMMIT')
    } catch (error) {
      await db.query('ROLLBACK')
      throw error
    }
  }
}

export async function backfillOrderMaster(args:string[]) {
  const {values} = parseArgs({args,options:{'repair-classification':{type:'boolean'},apply:{type:'boolean'},'dry-run':{type:'boolean'}}})
  if (!process.env.DATABASE_URL || (values.apply && values['dry-run'])) throw new Error('Invalid arguments')
  const apply = !!values.apply
  const db = new Client({connectionString:process.env.DATABASE_URL})
  try {
    await db.connect()
    await db.query("SET TIME ZONE 'Asia/Shanghai'")
    if (apply) await db.query("SELECT pg_advisory_lock(hashtextextended('d4u:order-backfill',0))")
    else await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const result = {mode:apply?'apply':'dry-run',flow:await migrate(db,'flow',apply,values['repair-classification']),
      custom:await migrate(db,'custom',apply),native:await backfillNativeOrders(db,apply),
      media:await migrate(db,'media',apply),products:await backfillProducts(db,apply)}
    if (apply) await syncOrderMonthlySequences(db)
    else await db.query('COMMIT')
    return result
  } finally { await db.end() }
}

export default async function run({container,args}:ExecArgs) {
  args=args.map(arg=>arg==='apply'?'--apply':arg)
  if (args.includes('--apply') && !args.includes('--dry-run'))
    await ensureGenericCustomProduct(container.resolve(Modules.PRODUCT))
  console.log(JSON.stringify(await backfillOrderMaster(args)))
}

if (require.main===module) backfillOrderMaster(process.argv.slice(2))
  .then(summary=>console.log(JSON.stringify(summary)))
  .catch(()=>{console.error(JSON.stringify({error:'ORDER_BACKFILL_FAILED'}));process.exitCode=1})
