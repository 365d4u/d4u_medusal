import {managementDb,bad,contentRecord} from './store-management'
import {invoiceOrder} from './invoices'
import {invoiceStaffDetail,paymentDetails} from './invoice-reporting'
import {ordinaryOrderSql,isCustomNativeOrder} from './custom-native-order'
import {oceanCapturedSql,oceanDeclinedSql} from '../modules/payment-shared/ocean-finality'
import {businessEnvironment} from '../modules/payment-shared/environment'

// This compatibility report has no custom ledger columns. Keep both its rows
// and its detail/PDF routes restricted to ordinary orders and legacy history.
export const orderReportCTE=`WITH native AS (
 SELECT o.id,o.display_id::text AS number,'medusa'::text AS source,o.email,
 o.created_at,pc.paid_at,COALESCE((s.totals->>'current_order_total')::numeric,pc.amount,0) AS amount,o.currency_code,
 o.status::text AS native_status,o.is_draft_order,COALESCE(pc.captured,0) AS captured,COALESCE(pc.refunded,0) AS refunded,
 COALESCE(pay.provider_id,'') AS method,COALESCE(pay.transaction_id,'') AS transaction_id,
 COALESCE(o.metadata->>'cd_no',o.metadata->>'cdNo','') AS cd_no,COALESCE(o.metadata->>'delivery_no','') AS delivery_no,
 COALESCE(o.metadata->>'source_type',CASE WHEN o.metadata->>'is_invoice'='true' THEN 'Invoice' ELSE 'Storefront' END) AS origin,
 COALESCE(o.metadata->>'export_status','') AS export_status,
 latest.failed
 FROM "order" o LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
 LEFT JOIN LATERAL(SELECT sum(c.amount) AS amount,sum(c.captured_amount) AS captured,sum(c.refunded_amount) AS refunded,max(p.paid_at) AS paid_at FROM order_payment_collection l JOIN payment_collection c ON c.id=l.payment_collection_id AND c.deleted_at IS NULL LEFT JOIN LATERAL(SELECT max(captured_at) AS paid_at FROM payment WHERE payment_collection_id=c.id AND deleted_at IS NULL) p ON true WHERE l.order_id=o.id AND l.deleted_at IS NULL) pc ON true
 LEFT JOIN LATERAL(SELECT p.provider_id,COALESCE(p.data->>'capture_id',p.data->>'ocean_payment_id',r.payload->>'payment_id') AS transaction_id FROM order_payment_collection l JOIN payment p ON p.payment_collection_id=l.payment_collection_id AND p.deleted_at IS NULL LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||p.payment_session_id AND r.deleted_at IS NULL WHERE l.order_id=o.id AND l.deleted_at IS NULL ORDER BY p.captured_at DESC NULLS LAST,p.created_at DESC LIMIT 1) pay ON true
 LEFT JOIN LATERAL (
   SELECT ps.status NOT IN ('authorized','captured') AND ${oceanDeclinedSql('r.payload')} AND NOT EXISTS (
     SELECT 1 FROM order_payment_collection bound
     JOIN payment_session winner ON winner.payment_collection_id=bound.payment_collection_id
     LEFT JOIN d4u_payment_gateway_evidence e ON e.session_id=winner.id
       AND e.business_env='${businessEnvironment()==='production'?'production':'test'}' AND e.allocation_status<>'resolved'
     LEFT JOIN d4u_content_record receipt ON receipt.key='ocean-receipt:'||winner.id AND receipt.deleted_at IS NULL
     WHERE bound.order_id=o.id AND bound.deleted_at IS NULL
       AND (e.session_id IS NOT NULL OR ${oceanCapturedSql('receipt.payload')})
   ) AS failed
   FROM order_payment_collection l JOIN payment_session ps ON ps.payment_collection_id=l.payment_collection_id
   LEFT JOIN d4u_content_record r ON r.key='ocean-receipt:'||ps.id AND r.deleted_at IS NULL
   LEFT JOIN d4u_content_record i ON i.key='invoice:'||o.display_id AND i.deleted_at IS NULL
   WHERE l.order_id=o.id AND l.deleted_at IS NULL AND ps.deleted_at IS NULL AND ps.status<>'canceled'
     AND (i.payload IS NULL OR (coalesce(i.payload->>'payment_version','0')=coalesce(ps.data->>'invoice_payment_version','0')
       AND (i.payload->>'payment_provider' IS NULL OR i.payload->>'payment_provider'=ps.provider_id)))
   ORDER BY ps.created_at DESC,ps.id DESC LIMIT 1
 ) latest ON true
 WHERE o.deleted_at IS NULL AND ${ordinaryOrderSql}
), all_orders AS (
 SELECT id,number,source,email,created_at,paid_at,amount,currency_code,CASE WHEN native_status='canceled' THEN 'canceled' WHEN is_draft_order THEN 'draft' WHEN captured>0 AND refunded>=captured THEN 'refunded' WHEN refunded>0 THEN 'partially_refunded' WHEN amount>0 AND captured>=amount THEN 'paid' WHEN captured=0 AND failed THEN 'failed' ELSE 'pending' END AS status,method,transaction_id,cd_no,delivery_no,origin,export_status FROM native
 UNION ALL
 SELECT 'legacy:'||(payload->>'id'),payload->>'id','wordpress',payload->>'billing_email',(payload->>'date_created_gmt')::timestamp AT TIME ZONE 'UTC',NULLIF(payload->>'payment_date','')::timestamptz,(payload->>'total_amount')::numeric,lower(payload->>'currency'),
 CASE WHEN payload->>'status' IN ('wc-paid','wc-processing','wc-completed') THEN 'paid' WHEN payload->>'status' IN ('wc-cancelled','wc-canceled') THEN 'canceled' WHEN payload->>'status'='wc-checkout-draft' THEN 'draft' ELSE replace(payload->>'status','wc-','') END,
 COALESCE(payload->>'payment_method',''),COALESCE(payload->>'transaction_id',''),COALESCE(payload->>'cd_no',''),COALESCE(payload->>'delivery_no',''),COALESCE(payload->>'origin','WordPress'),COALESCE(payload->>'export_status','')
 FROM d4u_content_record WHERE key LIKE 'order:%' AND deleted_at IS NULL AND payload->>'type'='shop_order'
)`
export function reportFilter(q:any){
 const search=String(q.q||'').trim().slice(0,200),status=String(q.status||''),source=String(q.source||''),method=String(q.method||''),from=String(q.from||''),to=String(q.to||'')
 for(const date of [from,to])if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))))throw bad('Invalid date filter.')
 const params=[search,status,source,method,from||null,to||null,String(q.date_field)==='paid'?'paid':'created']
 const where=`($1='' OR number=$1 OR email ILIKE '%'||$1||'%' OR transaction_id ILIKE '%'||$1||'%' OR delivery_no ILIKE '%'||$1||'%' OR cd_no ILIKE '%'||$1||'%') AND ($2='' OR status=$2) AND ($3='' OR source=$3) AND ($4='' OR method=$4) AND ($5::date IS NULL OR (CASE WHEN $7='paid' THEN paid_at ELSE created_at END AT TIME ZONE 'Asia/Shanghai')::date >= $5::date) AND ($6::date IS NULL OR (CASE WHEN $7='paid' THEN paid_at ELSE created_at END AT TIME ZONE 'Asia/Shanghai')::date <= $6::date)`
 return {params,where}
}
export async function listAdminOrders(q:any){
 const {where,params}=reportFilter(q),limit=Math.min(100,Math.max(1,Math.trunc(Number(q.limit)||25))),offset=Math.max(0,Math.trunc(Number(q.offset)||0))
 const sort=q.sort==='amount'?'amount':q.sort==='number'?'number::bigint':q.sort==='created'?'created_at':'paid_at',direction=q.direction==='asc'?'ASC':'DESC'
 const [page,count,counts,methods]=await Promise.all([
  managementDb().query(orderReportCTE+` SELECT * FROM all_orders WHERE ${where} ORDER BY ${sort} ${direction} NULLS LAST,created_at DESC,number::bigint DESC LIMIT $8 OFFSET $9`,[...params,limit,offset]),
  managementDb().query(orderReportCTE+` SELECT count(*) AS count FROM all_orders WHERE ${where}`,params),
  managementDb().query(orderReportCTE+` SELECT status,count(*) AS count FROM all_orders WHERE ($1='' OR source=$1) GROUP BY status`,[params[2]]),
  managementDb().query(orderReportCTE+` SELECT DISTINCT method FROM all_orders WHERE method<>'' ORDER BY method`)
 ])
 return {orders:page.rows,count:Number(count.rows[0].count),counts:Object.fromEntries(counts.rows.map(r=>[r.status,Number(r.count)])),methods:methods.rows.map(r=>r.method),limit,offset,time_zone:'Asia/Shanghai'}
}
export async function adminOrderDetail(scope:any,id:string){
 if(id.startsWith('legacy:')){
  const record=await contentRecord('order:'+id.slice(7));if(!record)throw bad('Order not found.')
  return {legacy:true,order:{id,display_id:record.id,status:record.status,created_at:record.date_created_gmt?record.date_created_gmt.replace(' ','T')+'Z':null,email:record.billing_email,total:record.total_amount,currency_code:record.currency,metadata:{cd_no:record.cd_no,delivery_no:record.delivery_no,origin:record.origin,export_status:record.export_status},shipping_address:record.addresses.find((a:any)=>a.address_type==='shipping'),billing_address:record.addresses.find((a:any)=>a.address_type==='billing'),items:record.items.filter((i:any)=>['line_item','fee'].includes(i.type)).map((i:any)=>({title:i.name,quantity:Number(i.metadata._qty||1),unit_price:Number(i.metadata._line_total||i.metadata._fee_amount||0)/Number(i.metadata._qty||1)}))},note:record.customer_note,payments:[{provider_id:record.payment_method,transaction_id:record.transaction_id,captured_at:record.payment_date}],history:{events:record.notes||[]}}
 }
 const raw=await invoiceOrder(scope,{order_id:id})
 if(isCustomNativeOrder(raw.metadata)||(await managementDb().query(
  'SELECT 1 FROM d4u_custom_order WHERE medusa_order_id=$1 AND deleted_at IS NULL',[id])).rows.length)
  throw bad('Order not found.')
 const {payment_collections,payment_settings,...order}=raw
 if(order.metadata?.is_invoice)return {order,...await invoiceStaffDetail(scope,String(order.display_id)),legacy:false}
 const rows=await managementDb().query(`SELECT p.* FROM payment p JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id WHERE l.order_id=$1 AND l.deleted_at IS NULL AND p.deleted_at IS NULL`,[id])
 return {order,legacy:false,payments:rows.rows.map(p=>paymentDetails(p)),history:{events:[]}}
}
