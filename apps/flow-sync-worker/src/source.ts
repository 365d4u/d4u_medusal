import { Client } from 'pg'
import { createHash } from 'node:crypto'
import { customer,key,order,preview,progress,shippingMedia,
  type PreviewRow,type DirectoryRow,type MediaRow,type ProductRow,type ProgressRow } from './projection'

export const streams=['new_customers','respond_merge','new_products','new_product_payment_detail_allocations',
  'new_product_media','new_business_action_events'] as const
type Stream=typeof streams[number]
export type Watermarks=Partial<Record<Stream,string|null>>

const compat='LEFT JOIN public.new_product_custom_type_compat c USING(product_no)'
const validProduct=`nullif(btrim(p.product_no),'') IS NOT NULL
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

export async function repairProducts(db:Client) {
  // Include blank types in the uniqueness check, even though only typed
  // products can be repaired. Do not select prices or customer fields.
  const {rows}=await db.query<{product_no:string,product_type:string|null}>(`
    SELECT p.product_no,p.product_type FROM public.new_products p
    WHERE ${validProduct} ORDER BY p.product_no COLLATE "C"`)
  return rows
}

export async function replayOrders(db:Client,since:Date) {
  const end:Date=(await db.query('SELECT transaction_timestamp() cutoff')).rows[0].cutoff
  if (!Number.isFinite(since.getTime()) || since>end) throw new Error('Invalid replay window')
  return productOrders(db,[since,end],[])
}

const previewFields=`p.preview_image_raw,
  (SELECT m.url FROM public.new_product_media m
    WHERE m.product_no=p.product_no AND m.category IN ('预览图','主图','preview')
    ORDER BY coalesce(m.updated_at,m.created_at) DESC NULLS LAST,m.id DESC LIMIT 1) media_preview`

export async function previewProducts(db:Client) {
  // Fetch raw attachments in bounded chunks, retaining only compact URL pairs.
  await db.query(`DECLARE covers NO SCROLL CURSOR FOR
    SELECT p.product_no,${previewFields} FROM public.new_products p
    WHERE ${validProduct} ORDER BY p.product_no`)
  const covers=new Map<string,string|null>()
  let scanned=0
  for (;;) {
    const {rows}=await db.query<PreviewRow>('FETCH 500 FROM covers')
    scanned+=rows.length
    for (const row of rows) {
      const no=key(row.product_no)
      if (no) covers.set(no,covers.has(no)?null:preview(row))
    }
    if (rows.length<500) break
  }
  await db.query('CLOSE covers')
  const previews=[...covers].flatMap(([order_no,preview_url])=>preview_url?[{order_no,preview_url}]:[])
  return {scanned,previews}
}

async function productOrders(db:Client,bounds:(string|Date)[],invalidated:string[]) {
  // Detail changes invalidate a whole product. Only the Flow work-fields view
  // knows the authoritative net amount, including non-allocation receipts.
  const {rows:products}=await db.query<ProductRow>(`SELECT p.product_no,p.customer_no,p.product_type,p.custom_type,c.custom_type compat_type,
      p.product_name title,${previewFields},${statusFields},
      round(p.total_price_amount*100) product,round(p.shipping_fee*100) shipping,
      round(p.total_received_amount*100) paid
    FROM public.new_products_with_work_fields p ${compat} ${statusJoin}
    WHERE ${validProduct} AND ((p.updated_at AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2
      OR c.migrated_at BETWEEN $1 AND $2 OR p.product_no=ANY($3::text[]))
    ORDER BY p.product_no`,[...bounds,invalidated])
  const orders=products.map(order).filter(r=>r!==null)
  return {orders,skipped:products.length-orders.length}
}

export async function snapshot(db:Client,marks:Watermarks,overlap:number,inventory:string[]=[]) {
  const end:Date=(await db.query('SELECT transaction_timestamp() cutoff')).rows[0].cutoff
  const bounds=(name:Stream)=>[marks[name]?new Date(Date.parse(marks[name]!)-overlap*60000):'-infinity',end]
  // Respond IDs are bigint in the feed but free text in the directory. Compare
  // as text, never cast user-entered data or round IDs through JS numbers.
  const {rows:merges}=await db.query<{old_no:string|null,new_no:string|null,unambiguous:boolean,changed:boolean}>(`WITH owners AS MATERIALIZED (
      SELECT btrim(respond_id) contact,min(customer_no) no,max(greatest(updated_at,deleted_at)) changed
      FROM public.new_customers WHERE nullif(btrim(respond_id),'') IS NOT NULL
      GROUP BY 1 HAVING count(DISTINCT customer_no)=1
    ), targets AS (
      SELECT merged_contact_id FROM public.respond_merge GROUP BY 1 HAVING count(DISTINCT final_primary_contact_id)=1
    )
    SELECT src.no old_no,dst.no new_no,t.merged_contact_id IS NOT NULL unambiguous,
      greatest(m.created_at,m.updated_at) BETWEEN $1 AND $2 OR src.changed BETWEEN $3 AND $4 AS changed
    FROM public.respond_merge m LEFT JOIN targets t USING(merged_contact_id)
    LEFT JOIN owners src ON src.contact=m.merged_contact_id::text
    LEFT JOIN owners dst ON dst.contact=m.final_primary_contact_id::text`,
    [...bounds('respond_merge'),...bounds('new_customers')])
  const mergeMap=new Map<string,string>()
  const changedMerges=new Set<string>()
  let skipped_merges=0
  for (const m of merges) {
    const from=key(m.old_no),to=key(m.new_no)
    if (!m.unambiguous || !from || !to || from===to) { if (m.changed) skipped_merges++; continue }
    mergeMap.set(from,to)
    if (m.changed) { changedMerges.add(from); changedMerges.add(to) }
  }
  // Use the same tokenization for the delta and the complete live directory.
  // In particular a trailing full stop must not turn a duplicate into a sole owner.
  const spaces='\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'
  const tokens=`regexp_split_to_table(coalesce(email,''),'[[:space:]${spaces},;/／，；、]+') WITH ORDINALITY a(addr,ord)`
  const normalized="lower(rtrim(addr,'.。'))"
  const mailbox="^[^@[:space:][:cntrl:]]+@[^@[:space:][:cntrl:]]+[.][^@[:space:][:cntrl:]]+$"
  const {rows:claims}=await db.query<{email:string,customer_nos:string[]}>(`WITH live AS (
      SELECT customer_no,${normalized} email FROM public.new_customers CROSS JOIN LATERAL ${tokens}
      WHERE NOT coalesce(is_deleted,false) AND deleted_at IS NULL AND merged_into_customer_no IS NULL
        AND NOT upper(btrim(customer_no))=ANY($1::text[])
    )
    SELECT email,array_agg(DISTINCT customer_no ORDER BY customer_no) customer_nos FROM live
    WHERE length(email) BETWEEN 3 AND 254 AND email ~ '${mailbox}'
    GROUP BY email HAVING count(DISTINCT customer_no)>1 OR email=ANY($2::text[])
    ORDER BY email`,[[...mergeMap.keys()],inventory])
  const ownership=new Map(inventory.map(email=>[email,[] as string[]]))
  const collisions=new Set<string>()
  for (const {email,customer_nos} of claims) {
    const nos=customer_nos.map(n=>key(n))
    if (nos.some(n=>!n) || new Set(nos).size!==nos.length) throw new Error('Ambiguous directory key')
    ownership.set(email,nos as string[])
    if (nos.length>1) collisions.add(email)
  }
  const conflict_snapshot={snapshot_at:end.toISOString(),conflict_emails:[...collisions],
    owners:[...ownership].map(([email,customer_nos])=>({email,customer_nos}))}
  const {rows:directory}=await db.query<DirectoryRow>(`SELECT customer_no,
      ARRAY(SELECT ${normalized} FROM ${tokens} WHERE ${normalized} ~ '${mailbox}' GROUP BY ${normalized} ORDER BY min(ord)) emails,
      coalesce(is_deleted,false) is_deleted,deleted_at,merged_into_customer_no,to_json(updated_at) updated_at,
      nullif(btrim(crm_id),'') crm_id,nullif(btrim(phone),'') phone,nullif(btrim(current_contact_channel),'') contact_channel
    FROM public.new_customers WHERE greatest(updated_at,deleted_at) BETWEEN $1 AND $2 OR customer_no=ANY($3::text[])
    ORDER BY customer_no`,[...bounds('new_customers'),[...changedMerges]])
  const customers=directory.map(row=>customer({...row,conflict_emails:row.emails.filter(e=>collisions.has(e))},mergeMap))
    .filter(r=>r!==null)

  const {rows:payments}=await db.query(`SELECT DISTINCT product_no FROM public.new_product_payment_detail_allocations
    WHERE greatest(updated_at,synced_at) BETWEEN $1 AND $2`,bounds('new_product_payment_detail_allocations'))
  const {rows:media}=await db.query<MediaRow & {category:string}>(`SELECT m.category,p.product_no order_no,m.id::text source_media_id,btrim(m.url) source_url
    FROM public.new_product_media m JOIN public.new_products p USING(product_no)
    WHERE m.category IN ('发货拍照','预览图','主图','缩略图','preview','thumbnail') AND ${validProduct}
      AND (coalesce(m.updated_at,m.created_at) AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2
    ORDER BY m.id`,bounds('new_product_media'))
  const shipping=media.filter(m=>m.category==='发货拍照' && m.source_url)
  const shipping_media=shipping.map(shippingMedia).filter(r=>r!==null)
  const dirtyOrderNos=new Set([...payments.map(r=>r.product_no),...media.map(r=>r.order_no)])
  const {orders,skipped:skippedOrders}=await productOrders(db,bounds('new_products'),[...dirtyOrderNos])
  const {rows:events}=await db.query(`SELECT DISTINCT btrim(n) no FROM public.new_business_action_events e
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.after_data->'deleted_product_nos')='array'
      THEN e.after_data->'deleted_product_nos' ELSE '[]'::jsonb END) n
    WHERE e.action='follow_up.product.delete' AND e.created_at BETWEEN $1 AND $2 AND btrim(n)<>''`,
    bounds('new_business_action_events'))
  const deleted_order_nos=events.length?(await db.query(`SELECT no FROM unnest($1::text[]) no
    WHERE NOT EXISTS (SELECT FROM public.new_products p WHERE upper(btrim(p.product_no))=upper(no))`,
    [events.map(r=>r.no)])).rows.map(r=>key(r.no)).filter(n=>n!==null):[]
  const counts=[customers.length,merges.filter(m=>m.changed).length,orders.length,payments.length,media.length,events.length]
  const stream_cursors=streams.map((stream_key,i)=>({stream_key,cursor_ts:end.toISOString(),rows:counts[i]}))
  const skipped={merges:skipped_merges,customers:directory.length-customers.length,
    orders:skippedOrders,shipping_media:shipping.length-shipping_media.length}
  return {conflict_snapshot,customers,orders,shipping_media,deleted_order_nos,stream_cursors,skipped}
}

export async function summary(db:Client) {
  const {rows}=await db.query<ProgressRow & {no:string}>(`SELECT upper(btrim(p.product_no)) no,${statusFields}
    FROM public.new_products p ${statusJoin} WHERE ${validProduct} ORDER BY upper(btrim(p.product_no)) COLLATE "C"`)
  const nos=rows.filter(p=>progress(p).status!=='cancelled').map(p=>p.no)
  return {order_count:nos.length,order_digest:createHash('sha256').update(nos.join('\n')).digest('hex')}
}
