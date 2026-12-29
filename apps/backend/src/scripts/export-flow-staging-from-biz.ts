// From apps/backend on a Biz-authorized workstation:
// node -r ts-node/register src/scripts/export-flow-staging-from-biz.ts --output <new-private-path>
// The 0600 NDJSON contains customer identifiers. Keep it outside the checkout and logs.
// Biz pages are separate reads. A changed product/customer watermark requires a fresh export.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { link, open, unlink } from 'node:fs/promises'
import { parseArgs, promisify } from 'node:util'
import { snapshotMedia, type FlowProduct } from '../modules/customer-account/flow-order-staging-projection'

const limit = 500
const execute = promisify(execFile)

// Only fixed identifiers and an integer offset are passed to Biz. No mailbox or product keys in argv.
function attachments(category: string, column: string) {
  return `ARRAY(
    SELECT btrim(url) FROM public.new_product_media m
    WHERE m.product_no=p.product_no AND m.category='${category}' ORDER BY m.id
  ) || ARRAY(
    SELECT coalesce(nullif(item->>'url',''),nullif(item->>'media_url',''),item->>'link')
    FROM jsonb_array_elements(CASE WHEN pg_input_is_valid(p.${column},'jsonb')
      THEN CASE WHEN jsonb_typeof(p.${column}::jsonb)='array' THEN p.${column}::jsonb ELSE '[]'::jsonb END
      ELSE '[]'::jsonb END) AS item
    WHERE coalesce(item->>'url',item->>'media_url',item->>'link') IS NOT NULL
  )`
}

// Flow's website compatibility projection uses the after-sale override, then the English
// stage/status pair, then a Chinese label. Do not reinterpret Completed or Cancelled.
const label = `CASE WHEN a.record_count > 0 THEN CASE btrim(a.after_sale_current_status)
    WHEN '售后反馈' THEN 'After-Sales Feedback'
    WHEN '退回物流' THEN 'Return Shipping'
    WHEN '返修处理' THEN 'Repair Processing'
    WHEN '完成返修入库' THEN 'Repair Completed & Received'
    WHEN '售后：物流创单' THEN 'After-Sales: Create Shipment'
    WHEN '售后：安排发货' THEN 'After-Sales: Arrange Shipment'
    WHEN '售后：打包出货' THEN 'After-Sales: Pack & Ship'
    WHEN '售后：发货审核' THEN 'After-Sales: Shipment Review'
    WHEN '售后：更新转单号' THEN 'After-Sales: Update Tracking Number'
    WHEN '售后：已通知签收' THEN 'After-Sales: Delivery Notification Sent'
    WHEN '售后：已签收' THEN 'After-Sales: Delivered'
    ELSE 'After-Sales:Processing' END
  ELSE coalesce((
    SELECT btrim(o.english_label) FROM public.new_product_all_status o
    WHERE o.is_active AND s.phase<>'' AND btrim(o.product_stage)=s.phase
      AND (CASE WHEN lower(btrim(o.current_stage_status)) IN ('none','null','nan') THEN ''
                ELSE coalesce(btrim(o.current_stage_status),'') END)=s.state
      AND nullif(btrim(o.english_label),'') IS NOT NULL
    ORDER BY o.sort_order,o.option_id LIMIT 1
  ), CASE WHEN s.phase='' AND s.state='' THEN '' ELSE s.phase||'-'||s.state END) END`

export function flowPageSql(offset: number) {
  if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Invalid page')
  return `SELECT k.total,k.watermark,
    jsonb_build_object(
      'is_website_order_raw',coalesce(to_jsonb(p)->>'is_website_order_raw',k.website),
      'product_type',p.product_type,
      'custom_type',coalesce(to_jsonb(p)->>'custom_type',k.custom_type),
      'compat',jsonb_build_object('custom_type',coalesce(to_jsonb(p)#>>'{compat,custom_type}',k.compat_type)),
      'product_no',p.product_no,'product_name',p.product_name,'customer_no',p.customer_no,
      'email',c.email,'multi_cus_same_email',conflicts.customer_no IS NOT NULL,
      'status',${label},'product_stage',s.phase,
      'total_price_amount',p.total_price_amount::text,'total_received_amount',p.total_received_amount::text,
      'preview_urls',${attachments('预览图','preview_image_raw')},
      'reference_urls',${attachments('参考图/视频','reference_media_raw')},
      'source_updated_at',to_char(k.updated_at AT TIME ZONE 'Asia/Shanghai' AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'detail_json',jsonb_build_object(
        'stage_updates',(SELECT jsonb_object_agg(stage,day) FROM (
          SELECT CASE h.product_stage WHEN '首稿阶段' THEN 'sketch' WHEN '3D阶段' THEN 'cad'
            WHEN '生产阶段' THEN 'production' WHEN '库存阶段' THEN 'ready' WHEN '物流阶段' THEN 'shipping'
            END AS stage, max(h.requested_at)::date AS day
          FROM public.new_product_status_change h
          WHERE h.product_no=p.product_no AND h.requested_at IS NOT NULL
            AND (h.source IN ('new_products_trigger','scan_imager_status_batch_api','requirement_workbench',
                'requirement_workbench_save_fallback','silver_weight_approval') OR h.status IN ('updated','finished'))
            AND (h.product_stage IS DISTINCT FROM h.previous_product_stage
              OR h.current_stage_status IS DISTINCT FROM h.previous_current_stage_status)
          GROUP BY 1
        ) changes WHERE stage IS NOT NULL),
        'galleries',e.published_media,
        'payments',(SELECT jsonb_agg(jsonb_build_object('paid_at',pay.paid_at::date,'amount',b.allocated_amount::text)
                      ORDER BY pay.paid_at,b.allocation_id)
          FROM public.new_product_payment_detail_allocations b
          JOIN public.new_payments pay ON pay.payment_id=b.payment_id AND pay.customer_no=p.customer_no
          WHERE b.product_no=p.product_no AND b.allocated_amount>0 AND pay.currency='USD'
            AND pay.source_status IN ('已处理','已确认') AND pay.paid_at IS NOT NULL),
        'shipment',jsonb_build_object('carrier',p.shipping_company,'tracking_number',p.tracking_no,
          'shipped_at',p.shipped_at_raw,'estimated_delivery',p.logistics_estimated_arrival)
      )
    ) AS product
  FROM (
    SELECT product_no,updated_at,count(*) OVER()::int AS total,
      to_jsonb(new_products)->>'is_website_order_raw' AS website,to_jsonb(new_products)->>'custom_type' AS custom_type,
      to_jsonb(new_products)#>>'{compat,custom_type}' AS compat_type,
      concat(max(updated_at) OVER(),'/',(SELECT max(updated_at) FROM public.new_customers)) AS watermark
    FROM public.new_products ORDER BY product_no COLLATE "C" LIMIT ${limit} OFFSET ${offset}
  ) k
  JOIN public.new_products_with_work_fields p USING (product_no)
  LEFT JOIN public.active_customers c ON c.customer_no=p.customer_no
  LEFT JOIN public.new_product_after_sale_status_cache a ON a.product_no=p.product_no
  LEFT JOIN public.new_storefront_order_extras e ON e.product_no=p.product_no AND e.customer_no=p.customer_no
  CROSS JOIN LATERAL (
    SELECT CASE WHEN lower(btrim(p.product_stage)) IN ('none','null','nan') THEN ''
                ELSE coalesce(btrim(p.product_stage),'') END phase,
           CASE WHEN lower(btrim(p.current_stage_status)) IN ('none','null','nan') THEN ''
                ELSE coalesce(btrim(p.current_stage_status),'') END state
  ) s
  LEFT JOIN (
    SELECT DISTINCT customer_no FROM (
      SELECT customer_no,count(*) OVER (PARTITION BY addr) AS owners FROM (
        SELECT DISTINCT ac.customer_no,lower(part) AS addr
        FROM public.active_customers ac
        CROSS JOIN LATERAL regexp_split_to_table(coalesce(ac.email,''),'[[:space:],\\x3b/，；、]+') part
        WHERE part ~ '^[^@]+@[^@]+[.][^@]+$'
      ) addresses
    ) duplicates WHERE owners>1
  ) conflicts ON conflicts.customer_no=p.customer_no
  ORDER BY k.product_no COLLATE "C"`
}

type PageRow = { total:number, watermark:string, product:FlowProduct }
async function bizPage(sql: string, signal?: AbortSignal): Promise<PageRow[]> {
  const { stdout } = await execute('biz',[
    'db','query','feishuorders','--project','flow_system','--max-rows',String(limit+1),'--sql',sql,
  ], {maxBuffer:32*1024*1024,timeout:120_000,signal})
  const result = JSON.parse(stdout)
  if (result.ok !== true || !Array.isArray(result.data?.rows) || result.data.truncated) {
    throw new Error('Invalid Biz response')
  }
  return result.data.rows
}

// Publish only a complete file, without replacing an existing snapshot or following a symlink.
export async function exportSnapshot(output: string, read: typeof bizPage, signal?: AbortSignal) {
  const temp = output + '.' + randomUUID() + '.part'
  const file = await open(temp,'wx',0o600)
  const keys = new Set<string>()
  let total = 0, watermark = ''
  try {
    do {
      signal?.throwIfAborted()
      const page = await read(flowPageSql(keys.size),signal)
      signal?.throwIfAborted()
      if (!page.length) throw new Error('Empty Biz page')
      if (!keys.size) {
        total = page[0].total
        watermark = page[0].watermark
      }
      if (!Number.isSafeInteger(total) || !watermark || page.length !== Math.min(limit,total-keys.size)) {
        throw new Error('Incomplete Biz page')
      }
      const lines = page.map(row => {
        const value = row.product
        if (row.total !== total || row.watermark !== watermark || typeof value?.product_no !== 'string'
            || typeof value.multi_cus_same_email !== 'boolean' || keys.has(value.product_no)) {
          throw new Error('Flow snapshot changed or is incomplete')
        }
        keys.add(value.product_no)
        return JSON.stringify({...value,...snapshotMedia(value)})
      })
      await file.writeFile(lines.join('\n') + '\n')
    } while (keys.size < total)
    await file.sync()
    signal?.throwIfAborted()
    await link(temp,output)
    return { exported:keys.size }
  } finally {
    await file.close()
    await unlink(temp)
  }
}

async function main() {
  const { values } = parseArgs({options:{output:{type:'string'}}})
  if (!values.output) throw new Error('Missing output')
  const stop = new AbortController()
  const cancel = () => stop.abort()
  process.once('SIGINT',cancel)
  process.once('SIGTERM',cancel)
  try {
    return await exportSnapshot(values.output,bizPage,stop.signal)
  } finally {
    process.off('SIGINT',cancel)
    process.off('SIGTERM',cancel)
  }
}

if (require.main === module) {
  main().then(summary => console.log(JSON.stringify(summary))).catch(() => {
    // Never echo a subprocess error, SQL response, filename or source row.
    console.error('Flow export failed. Check Biz access, snapshot consistency and a new --output path.')
    process.exitCode = 1
  })
}
