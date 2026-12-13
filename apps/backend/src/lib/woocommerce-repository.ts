import { isCustomNativeOrder, legacyNativeOrderSql } from './custom-native-order'
import { database } from '../modules/payment-shared/security'
import { invoiceCompatKey } from './invoices'
import { legacyOrder, nativeOrder, orderSource, metaObject, wooError } from './woocommerce-contract'

// Both namespaces retain their existing IDs. A collision fails closed; neither wins silently.
export const wooOrdersCTE=`WITH native AS (
 SELECT o.id,o.display_id::text AS number,'medusa'::text AS source,o.metadata,o.created_at,o.updated_at,
 COALESCE((s.totals->>'current_order_total')::numeric,p.amount,0) AS amount,
 COALESCE(p.captured,0) AS captured,COALESCE(p.refunded,0) AS refunded,COALESCE(p.authorized,0) AS authorized,
 o.status::text AS native_status,p.paid_at
 FROM "order" o
 LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
 LEFT JOIN LATERAL (
   SELECT sum(c.amount) AS amount,sum(c.captured_amount) AS captured,sum(c.refunded_amount) AS refunded,sum(c.authorized_amount) AS authorized,max(pay.paid_at) AS paid_at
   FROM order_payment_collection l JOIN payment_collection c ON c.id=l.payment_collection_id AND c.deleted_at IS NULL
   LEFT JOIN LATERAL (SELECT max(captured_at) AS paid_at FROM payment WHERE payment_collection_id=c.id AND deleted_at IS NULL) pay ON true
   WHERE l.order_id=o.id AND l.deleted_at IS NULL
 ) p ON true
 WHERE o.deleted_at IS NULL AND NOT o.is_draft_order
   AND ${legacyNativeOrderSql}
), orders AS (
 SELECT id,number,source,metadata,created_at,updated_at,amount,
 CASE WHEN amount>0 AND captured>=amount THEN paid_at ELSE NULL END AS paid_at,
 CASE WHEN captured>0 AND refunded>=captured THEN 'refunded'
      WHEN native_status='canceled' THEN 'cancelled'
      WHEN amount>0 AND captured>=amount THEN CASE WHEN native_status='completed' THEN 'completed' ELSE 'processing' END
      WHEN authorized>0 OR captured>0 THEN 'on-hold' ELSE 'pending' END AS status,NULL::jsonb AS payload
 FROM native
 UNION ALL
 SELECT id,payload->>'id','wordpress',COALESCE(payload->'woo_rest','{}'::jsonb),
 NULLIF(COALESCE(payload->'woo_rest'->>'date_created_gmt',payload->>'date_created_gmt'),'')::timestamp AT TIME ZONE 'UTC',
 NULLIF(COALESCE(payload->'woo_rest'->>'date_modified_gmt',payload->>'date_updated_gmt'),'')::timestamp AT TIME ZONE 'UTC',
 COALESCE(payload->'woo_rest'->>'total',payload->>'total_amount','0')::numeric,
 NULLIF(COALESCE(payload->'woo_rest'->>'date_paid_gmt',payload->>'payment_date'),'')::timestamp AT TIME ZONE 'UTC',
 replace(COALESCE(payload->'woo_rest'->>'status',payload->>'status','pending'),'wc-',''),payload
 FROM d4u_content_record WHERE key LIKE 'order:%' AND deleted_at IS NULL AND COALESCE(payload->>'type','shop_order')='shop_order'
)`

export class WooRepository {
  constructor(private scope:any,private pool:any=database(process.env.DATABASE_URL!),private zone=process.env.WOO_COMPAT_TIMEZONE||'UTC'){}
  private async assertUnique(client:any,ids?:string[]){
    const result=await client.query(wooOrdersCTE+` SELECT number FROM orders ${ids?'WHERE number=ANY($1::text[])':''} GROUP BY number HAVING count(*)>1 LIMIT 1`,ids?[ids]:[])
    if(result.rows.length)throw wooError('woocommerce_order_id_conflict','An order number exists in both order sources. Resolve the mapping before serving this number.',409)
  }
  async summaries(ids:string[]){
    if(!ids.length)return []
    await this.assertUnique(this.pool,ids)
    return (await this.pool.query(wooOrdersCTE+' SELECT * FROM orders WHERE number=ANY($1::text[])',[ids])).rows
  }
  async status(ids:string[]){
    const rows=await this.summaries(ids),byId=new Map(rows.map(r=>[r.number,r]))
    return Object.fromEntries(ids.map(id=>{
      const r:any=byId.get(id)
      const meta=r?.source==='wordpress'?metaObject(r.payload.woo_rest?.meta_data||r.payload.meta_data):r?.metadata
      return [id,r?{status:r.status,source_type:orderSource(meta,r.payload?.origin||''),exists:true}:{status:null,source_type:'',exists:false}]
    }))
  }
  async detail(id:string){
    const [row]=await this.summaries([id])
    if(!row)throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
    return this.serialize(row)
  }
  async list(options:any){
    const {status,after,before,page,per_page,order,orderby}=options
    const column=orderby==='id'?'number::bigint':orderby==='modified'?'updated_at':'created_at'
    const where=`($1='any' OR status=$1) AND ($2::timestamptz IS NULL OR created_at>$2) AND ($3::timestamptz IS NULL OR created_at<$3)`
    const params=[status,after,before],client=await this.pool.connect()
    let rows:any[],total:number
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      await this.assertUnique(client)
      total=Number((await client.query(wooOrdersCTE+` SELECT count(*) AS total FROM orders WHERE ${where}`,params)).rows[0].total)
      rows=(await client.query(wooOrdersCTE+` SELECT * FROM orders WHERE ${where} ORDER BY ${column} ${order==='asc'?'ASC':'DESC'} NULLS LAST,number::bigint ${order==='asc'?'ASC':'DESC'} LIMIT $4 OFFSET $5`,[...params,per_page,(page-1)*per_page])).rows
      await client.query('COMMIT')
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    const serialized:{order:any,partial:boolean}[]=[]
    for(const row of rows!)serialized.push(await this.serialize(row))
    return {orders:serialized.map(s=>s.order),partial:serialized.some(s=>s.partial),total:total!,pages:Math.ceil(total!/per_page)}
  }
  private async serialize(row:any){
    if(row.source==='wordpress')return {order:legacyOrder(row.payload,this.zone),partial:!row.payload.woo_rest}
    const {data}=await this.scope.resolve('query').graph({entity:'order',filters:{id:row.id},fields:['id','display_id','status','created_at','updated_at','email','currency_code','total','tax_total','discount_total','shipping_total','metadata','items.*','items.tax_lines.*','items.adjustments.*','shipping_methods.*','shipping_methods.tax_lines.*','shipping_methods.adjustments.*','credit_lines.*','summary.*','shipping_address.*','billing_address.*']})
    if(!data[0]||isCustomNativeOrder(data[0].metadata))throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
    const invoice=(await this.pool.query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",['invoice:'+row.number])).rows[0]?.payload
    const payments=(await this.pool.query(`SELECT p.*,COALESCE(r.refunds,'[]'::jsonb) AS refunds FROM payment p
      JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id AND l.deleted_at IS NULL
      LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id',id,'amount',amount,'note',note)) AS refunds FROM refund WHERE payment_id=p.id AND deleted_at IS NULL) r ON true
      WHERE l.order_id=$1 AND p.deleted_at IS NULL ORDER BY p.captured_at DESC NULLS LAST,p.created_at DESC,p.id`,[row.id])).rows
    return {order:nativeOrder(data[0],row,invoice,payments,invoice?invoiceCompatKey(invoice.token):'',process.env.STOREFRONT_URL||'',this.zone),partial:false}
  }
}
