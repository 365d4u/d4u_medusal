import { Client } from 'pg'
import { createHash } from 'node:crypto'
import { customer,key,order,progress,shippingMedia,
  type DirectoryRow,type MediaRow,type ProductRow,type ProgressRow } from './projection'

export const streams=['new_customers','respond_merge','new_products','new_product_payment_detail_allocations',
  'new_product_media','new_business_action_events'] as const
type Stream=typeof streams[number]
export type Watermarks=Partial<Record<Stream,string|null>>

// Plan A requires a classified primary type. A nonempty compatibility
// classification must independently resolve to the same mode.
const types="'定制品','高定品','半定品'"
const compat='LEFT JOIN public.new_product_custom_type_compat c USING(product_no)'
const bespoke=`btrim(p.custom_type) IN (${types})
  AND (nullif(btrim(c.custom_type),'') IS NULL OR btrim(c.custom_type) IN (${types}))
  AND btrim(p.product_no) !~* '^TEST_WEB_' AND coalesce(btrim(p.product_name),'') !~* '^\\[Test\\]'`
const statusJoin=`LEFT JOIN public.new_product_after_sale_status_cache a USING(product_no)
  LEFT JOIN LATERAL (
    SELECT o.english_label FROM public.new_product_all_status o
    WHERE o.is_active AND btrim(o.product_stage)=btrim(p.product_stage)
      AND CASE WHEN lower(btrim(o.current_stage_status)) IN ('none','null','nan') THEN ''
        ELSE coalesce(btrim(o.current_stage_status),'') END =
        CASE WHEN lower(btrim(p.current_stage_status)) IN ('none','null','nan') THEN ''
        ELSE coalesce(btrim(p.current_stage_status),'') END
      AND nullif(btrim(o.english_label),'') IS NOT NULL
    ORDER BY o.sort_order,o.option_id LIMIT 1
  ) label ON true`
const statusFields=`p.product_stage,p.current_stage_status,p.logistics_current_status,
  label.english_label,a.record_count>0 after_sale`

export async function readOnly<T>(url:string,read:(client:Client)=>Promise<T>) {
  const client=new Client({connectionString:url,connectionTimeoutMillis:10000,statement_timeout:90000})
  await client.connect()
  try {
    await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ')
    const data=await read(client)
    await client.query('COMMIT')
    return data
  } catch (err) {
    await client.query('ROLLBACK').catch(()=>{})
    throw err
  } finally { await client.end() }
}

export async function snapshot(db:Client,marks:Watermarks,overlap:number) {
  const end:Date=(await db.query('SELECT transaction_timestamp() cutoff')).rows[0].cutoff
  const bounds=(name:Stream)=>[marks[name]?new Date(Date.parse(marks[name]!)-overlap*60000):'-infinity',end]
  // Respond IDs are bigint in the feed but free text in the directory. Compare
  // as text, never cast user-entered data or round IDs through JS numbers.
  const {rows:merges}=await db.query<{old_no:string|null,new_no:string|null,unambiguous:boolean}>(`WITH owners AS MATERIALIZED (
      SELECT btrim(respond_id) contact,min(customer_no) no,max(greatest(updated_at,deleted_at)) changed
      FROM public.new_customers WHERE nullif(btrim(respond_id),'') IS NOT NULL
      GROUP BY 1 HAVING count(DISTINCT customer_no)=1
    ), targets AS (
      SELECT merged_contact_id FROM public.respond_merge GROUP BY 1 HAVING count(DISTINCT final_primary_contact_id)=1
    )
    SELECT src.no old_no,dst.no new_no,t.merged_contact_id IS NOT NULL unambiguous
    FROM public.respond_merge m LEFT JOIN targets t USING(merged_contact_id)
    LEFT JOIN owners src ON src.contact=m.merged_contact_id::text
    LEFT JOIN owners dst ON dst.contact=m.final_primary_contact_id::text
    WHERE greatest(m.created_at,m.updated_at) BETWEEN $1 AND $2 OR src.changed BETWEEN $3 AND $4`,
    [...bounds('respond_merge'),...bounds('new_customers')])
  const mergeMap=new Map<string,string>()
  let skipped_merges=0
  for (const m of merges) {
    const from=key(m.old_no),to=key(m.new_no)
    if (!m.unambiguous || !from || !to || from===to) { skipped_merges++; continue }
    mergeMap.set(from,to)
  }
  const {rows:directory}=await db.query<DirectoryRow>(`WITH directory AS MATERIALIZED (
      SELECT customer_no, ARRAY(SELECT lower(addr) FROM
        regexp_split_to_table(coalesce(email,''),'[[:space:],;/，；、]+') WITH ORDINALITY a(addr,ord)
        WHERE addr<>'' GROUP BY lower(addr) ORDER BY min(ord)) emails,
        coalesce(is_deleted,false) is_deleted,deleted_at,merged_into_customer_no,updated_at,
        nullif(btrim(crm_id),'') crm_id,nullif(btrim(phone),'') phone,nullif(btrim(current_contact_channel),'') contact_channel
      FROM public.new_customers
    ), collisions AS MATERIALIZED (
      SELECT e FROM directory CROSS JOIN LATERAL unnest(emails) e
      WHERE NOT is_deleted AND deleted_at IS NULL AND merged_into_customer_no IS NULL GROUP BY e HAVING count(*)>1
    )
    SELECT customer_no,emails,is_deleted,deleted_at,merged_into_customer_no,crm_id,phone,contact_channel,
      to_json(updated_at) AS updated_at,
      ARRAY(SELECT e FROM unnest(emails) e WHERE e IN (SELECT e FROM collisions)) conflict_emails
    FROM directory WHERE greatest(updated_at,deleted_at) BETWEEN $1 AND $2 OR customer_no=ANY($3::text[])
    ORDER BY customer_no`,[...bounds('new_customers'),[...mergeMap.keys(),...mergeMap.values()]])
  const customers=directory.map(row=>customer(row,mergeMap)).filter(r=>r!==null)

  const {rows:payments}=await db.query(`SELECT DISTINCT product_no FROM public.new_product_payment_detail_allocations
    WHERE greatest(updated_at,synced_at) BETWEEN $1 AND $2`,bounds('new_product_payment_detail_allocations'))
  const {rows:media}=await db.query<MediaRow>(`SELECT p.product_no order_no,m.id::text source_media_id,btrim(m.url) source_url
    FROM public.new_product_media m JOIN public.new_products p USING(product_no) ${compat}
    WHERE m.category='发货拍照' AND nullif(btrim(m.url),'') IS NOT NULL AND ${bespoke}
      AND (coalesce(m.updated_at,m.created_at) AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2
    ORDER BY m.id`,bounds('new_product_media'))
  const shipping_media=media.map(shippingMedia).filter(r=>r!==null)
  // Detail changes invalidate a whole product. Only the Flow work-fields view
  // knows the authoritative net amount, including non-allocation receipts.
  const {rows:products}=await db.query<ProductRow>(`SELECT p.product_no,p.customer_no,p.product_name title,${statusFields},
      round(p.total_price_amount*100) product,round(p.shipping_fee*100) shipping,
      round(p.total_received_amount*100) paid
    FROM public.new_products_with_work_fields p ${compat} ${statusJoin}
    WHERE ${bespoke} AND ((p.updated_at AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2
      OR c.migrated_at BETWEEN $1 AND $2 OR p.product_no=ANY($3::text[]))
    ORDER BY p.product_no`,[...bounds('new_products'),[...payments.map(r=>r.product_no),...media.map(r=>r.order_no)]])
  const orders=products.map(order).filter(r=>r!==null)
  const {rows:events}=await db.query(`SELECT DISTINCT btrim(n) no FROM public.new_business_action_events e
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.after_data->'deleted_product_nos')='array'
      THEN e.after_data->'deleted_product_nos' ELSE '[]'::jsonb END) n
    WHERE e.action='follow_up.product.delete' AND e.created_at BETWEEN $1 AND $2 AND btrim(n)<>''`,
    bounds('new_business_action_events'))
  const deleted_order_nos=events.length?(await db.query(`SELECT no FROM unnest($1::text[]) no
    WHERE NOT EXISTS (SELECT FROM public.new_products p WHERE upper(btrim(p.product_no))=upper(no))`,
    [events.map(r=>r.no)])).rows.map(r=>key(r.no)).filter(n=>n!==null):[]
  const counts=[customers.length,merges.length,orders.length,payments.length,shipping_media.length,events.length]
  const stream_cursors=streams.map((stream_key,i)=>({stream_key,cursor_ts:end.toISOString(),rows:counts[i]}))
  const skipped={merges:skipped_merges,customers:directory.length-customers.length,
    orders:products.length-orders.length,shipping_media:media.length-shipping_media.length}
  return {customers,orders,shipping_media,deleted_order_nos,stream_cursors,skipped}
}

export async function summary(db:Client) {
  const {rows}=await db.query<ProgressRow & {no:string}>(`SELECT upper(btrim(p.product_no)) no,${statusFields}
    FROM public.new_products p ${compat} ${statusJoin} WHERE ${bespoke} ORDER BY upper(btrim(p.product_no)) COLLATE "C"`)
  const nos=rows.filter(p=>progress(p).status!=='cancelled').map(p=>p.no)
  return {order_count:nos.length,order_digest:createHash('sha256').update(nos.join('\n')).digest('hex')}
}
