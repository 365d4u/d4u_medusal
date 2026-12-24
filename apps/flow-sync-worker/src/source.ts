import { Client } from 'pg'
import { createHash } from 'node:crypto'

export const streams=['new_customers','respond_merge','new_products','new_product_payment_detail_allocations',
  'new_product_media','new_business_action_events'] as const
type Stream=typeof streams[number]
export type Watermarks=Partial<Record<Stream,string|null>>

// Never send unclassified rows or conflicting standard classifications.
async function productFilter(db:Client) {
  // Avoid serializing large descriptions and attachments just to probe optional compatibility fields.
  const columns=new Set((await db.query(`SELECT attname FROM pg_attribute
    WHERE attrelid='public.new_products'::regclass AND attnum>0 AND NOT attisdropped`)).rows.map(r=>r.attname))
  const types="'定制品','高定品','半定品','bespoke'"
  const clauses:string[]=[]
  if (columns.has('custom_type')) clauses.push(`lower(btrim(p.custom_type)) IN (${types})`)
  if (columns.has('fulfillment_mode')) clauses.push("lower(btrim(p.fulfillment_mode))='bespoke'")
  if (!clauses.length) throw new Error('Missing product classification')
  if (columns.has('compat')) clauses.push(`coalesce(nullif(lower(btrim(p.compat->>'custom_type')),''),'bespoke') IN (${types})`)
  return clauses.join(' AND ')
}
const stages:Record<string,string>={
  '首稿阶段':'sketch','3D阶段':'cad','生产阶段':'production','库存阶段':'ready','物流阶段':'shipping',
  '已签收':'delivered','已完成':'completed','完成阶段':'completed','已取消':'cancelled','取消订单':'cancelled',
}
function stage(value:string|null) {
  const s=value?.trim()||''
  return Object.hasOwn(stages,s)?stages[s]:s.toLowerCase()
}
function status(phase:string,state:string) {
  const terminal=['cancelled','canceled','completed','delivered','shipping','ready','shipped']
  const value=stage(state)
  if (terminal.includes(value)) return value
  return terminal.includes(stage(phase))?stage(phase):'active'
}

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
  const bespoke=await productFilter(db)
  const end:Date=(await db.query('SELECT transaction_timestamp() cutoff')).rows[0].cutoff
  const bounds=(name:Stream)=>[marks[name]?new Date(Date.parse(marks[name]!)-overlap*60000):'-infinity',end]
  // Some installations record respond_merge only as new_customers.delete_reason.
  // When a separate merge feed exists, re-read the authoritative customer snapshots.
  const hasFeed=(await db.query("SELECT to_regclass('public.respond_merge') IS NOT NULL present")).rows[0].present
  const merges=hasFeed?(await db.query(`SELECT coalesce(j->>'from_customer_no',j->>'customer_no') old_no,
      coalesce(j->>'to_customer_no',j->>'merged_into_customer_no') new_no
    FROM (SELECT to_jsonb(m) j FROM public.respond_merge m) events
    WHERE coalesce(j->>'updated_at',j->>'created_at')::timestamptz BETWEEN $1 AND $2
    ORDER BY coalesce(j->>'updated_at',j->>'created_at')::timestamptz`,bounds('respond_merge'))).rows:
    (await db.query(`SELECT customer_no old_no,merged_into_customer_no new_no FROM public.new_customers
      WHERE merged_into_customer_no IS NOT NULL AND greatest(updated_at,deleted_at) BETWEEN $1 AND $2`,
      bounds('respond_merge'))).rows
  if (merges.some(r=>!r.old_no || !r.new_no)) throw new Error('Incomplete merge feed')
  const mergeMap=new Map(merges.map(r=>[r.old_no,r.new_no]))
  const {rows:customers}=await db.query(`WITH directory AS MATERIALIZED (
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
      ARRAY(SELECT e FROM unnest(emails) e WHERE e IN (SELECT e FROM collisions)) conflict_emails
    FROM directory WHERE greatest(updated_at,deleted_at) BETWEEN $1 AND $2 OR customer_no=ANY($3::text[])
    ORDER BY customer_no`,[...bounds('new_customers'),merges.flatMap(m=>[m.old_no,m.new_no])])
  for (const row of customers) row.merged_into_customer_no ||= mergeMap.get(row.customer_no)??null

  const {rows:payments}=await db.query(`SELECT DISTINCT product_no FROM public.new_product_payment_detail_allocations
    WHERE greatest(updated_at,synced_at) BETWEEN $1 AND $2`,bounds('new_product_payment_detail_allocations'))
  const {rows:shipping_media}=await db.query(`SELECT p.product_no order_no,m.id::text source_media_id,btrim(m.url) source_url
    FROM public.new_product_media m JOIN public.new_products p USING(product_no)
    WHERE m.category='发货拍照' AND nullif(btrim(m.url),'') IS NOT NULL AND ${bespoke}
      AND (coalesce(m.updated_at,m.created_at) AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2
    ORDER BY m.id`,bounds('new_product_media'))
  // Read every allocation for affected products, including changes unrelated to product.updated_at.
  const {rows:products}=await db.query(`WITH changed AS MATERIALIZED (
      SELECT p.product_no,p.customer_no,coalesce(nullif(btrim(p.product_name),''),'Custom jewelry') title,
        p.product_stage,p.current_stage_status,round(coalesce(p.total_price_amount,0)*100) product,
        round(coalesce(p.shipping_fee,0)*100) shipping
      FROM public.new_products p WHERE ${bespoke} AND
        ((p.updated_at AT TIME ZONE 'Asia/Shanghai') BETWEEN $1 AND $2 OR p.product_no=ANY($3::text[]))
    ), totals AS (
      SELECT a.product_no,round(sum(a.allocated_amount)*100) paid
      FROM public.new_product_payment_detail_allocations a JOIN changed USING(product_no) GROUP BY a.product_no
    )
    SELECT * FROM changed LEFT JOIN totals USING(product_no) ORDER BY product_no`,
    [...bounds('new_products'),[...payments.map(r=>r.product_no),...shipping_media.map(r=>r.order_no)]])
  const orders=products.map(p=>({
    order_no:p.product_no,customer_no:p.customer_no,fulfillment_mode:'bespoke',title:p.title,
    current_stage:stage(p.product_stage)||null,status:status(p.product_stage,p.current_stage_status),
    product_total_cents:Number(p.product),shipping_total_cents:Number(p.shipping),
    grand_total_cents:Number(p.product)+Number(p.shipping),total_paid_cents:Number(p.paid??0),
  }))
  const {rows:events}=await db.query(`SELECT DISTINCT btrim(n) no FROM public.new_business_action_events e
    CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(e.after_data->'deleted_product_nos')='array'
      THEN e.after_data->'deleted_product_nos' ELSE '[]'::jsonb END) n
    WHERE e.action='follow_up.product.delete' AND e.created_at BETWEEN $1 AND $2 AND btrim(n)<>''`,
    bounds('new_business_action_events'))
  const deleted_order_nos=events.length?(await db.query(`SELECT no FROM unnest($1::text[]) no
    WHERE NOT EXISTS (SELECT FROM public.new_products p WHERE upper(btrim(p.product_no))=upper(no))`,
    [events.map(r=>r.no)])).rows.map(r=>r.no):[]
  const counts=[customers.length,merges.length,orders.length,payments.length,shipping_media.length,events.length]
  const stream_cursors=streams.map((stream_key,i)=>({stream_key,cursor_ts:end.toISOString(),rows:counts[i]}))
  return {customers,orders,shipping_media,deleted_order_nos,stream_cursors}
}

export async function summary(db:Client) {
  const bespoke=await productFilter(db)
  const {rows}=await db.query(`SELECT upper(btrim(product_no)) no,product_stage,current_stage_status
    FROM public.new_products p WHERE ${bespoke} ORDER BY upper(btrim(product_no)) COLLATE "C"`)
  const nos=rows.filter(p=>!['cancelled','canceled'].includes(status(p.product_stage,p.current_stage_status))).map(p=>p.no)
  return {order_count:nos.length,order_digest:createHash('sha256').update(nos.join('\n')).digest('hex')}
}
