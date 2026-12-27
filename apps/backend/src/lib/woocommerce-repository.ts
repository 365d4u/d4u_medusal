import { plans } from '../modules/oceanpayment/installments'
import { businessEnvironment } from '../modules/payment-shared/environment'
import { installmentApprovedSql } from '../modules/payment-shared/ocean-finality'
import { hasUnifiedPayments } from '../modules/payment-shared/target'
import { isCustomNativeOrder, ordinaryOrderSql } from './custom-native-order'
import { database } from '../modules/payment-shared/security'
import { invoiceCompatKey } from './invoices'
import { legacyOrder, nativeOrder, orderSource, metaObject, wooError, wpDate } from './woocommerce-contract'

type OrderSearch = {
  term: string
  predicate: (term: string, params: any[]) => string
}

type ContactResolver = (pool:any, order:any, invoice:any, payments:any[]) =>
  Promise<{shipping_address:unknown, billing_address:unknown, email:string} | null>

const sqlLiteral = (value: string) => "'" + value.replace(/'/g, "''") + "'"

// Both namespaces retain their existing IDs. A collision fails closed; neither wins silently.
export function buildWooOrdersCTE(unifiedTablePresent: boolean, env = businessEnvironment()) {
  const unifiedApproved = unifiedTablePresent ? `, (
   SELECT u.provider_id FROM d4u_payment_intent u
   WHERE u.business_env=${sqlLiteral(env)}
     AND u.target_type='invoice' AND u.target_id=o.id
     AND u.status='awaiting_clearing'
     AND u.channel IN ('klarna','afterpay')
     AND u.clearing_kind='ocean_80000'
     AND u.amount_cents=round(coalesce((s.totals->>'current_order_total')::numeric,p.amount)*100)
     AND u.amount_cents=round(p.amount*100)
     AND lower(u.currency_code)=lower(o.currency_code)
   ORDER BY u.authorized_at DESC NULLS LAST,u.created_at DESC,u.id DESC LIMIT 1
 )` : ''
  return `WITH native AS (
 SELECT o.id,o.display_id::text AS number,'medusa'::text AS source,o.metadata,o.created_at,o.updated_at,
 COALESCE((s.totals->>'current_order_total')::numeric,p.amount,0) AS amount,
 COALESCE(p.captured,0) AS captured,COALESCE(p.refunded,0) AS refunded,COALESCE(p.authorized,0) AS authorized,
 o.status::text AS native_status,p.paid_at,p.installment_captured,
 -- Only the current, bound invoice approval may use the Woo paid display
 -- before capture. paid_at and transaction evidence remain capture-only.
 CASE WHEN o.metadata->>'is_invoice'='true' AND coalesce(p.captured,0)=0 AND coalesce(p.refunded,0)=0
 THEN COALESCE((
   SELECT a.provider_id FROM d4u_content_record i
   JOIN payment_session a ON a.payment_collection_id=i.payload->>'payment_collection_id' AND a.deleted_at IS NULL
   JOIN d4u_content_record r ON r.key='ocean-receipt:'||a.id AND r.deleted_at IS NULL
   JOIN order_payment_collection link ON link.order_id=o.id AND link.payment_collection_id=a.payment_collection_id
     AND link.deleted_at IS NULL
   WHERE i.key='invoice:'||o.display_id AND i.deleted_at IS NULL AND i.payload->>'order_id'=o.id
     AND a.data->>'invoice_number'=o.display_id::text AND a.data->>'mode'='installment'
     AND a.status NOT IN ('error','canceled')
     AND coalesce(a.data->>'invoice_payment_version','0')=coalesce(i.payload->>'payment_version','0')
     AND coalesce(i.payload->>'payment_provider',a.provider_id)=a.provider_id
     AND lower(r.payload->>'order_currency')=lower(o.currency_code)
     AND CASE WHEN ${installmentApprovedSql('r.payload','a')}
       THEN (r.payload->>'order_amount')::numeric=coalesce((s.totals->>'current_order_total')::numeric,p.amount)
         AND (r.payload->>'order_amount')::numeric=p.amount ELSE false END
   LIMIT 1
 )${unifiedApproved}) ELSE NULL END AS installment_approved_provider
 FROM "order" o
 LEFT JOIN order_summary s ON s.order_id=o.id AND s.version=o.version AND s.deleted_at IS NULL
 LEFT JOIN LATERAL (
   SELECT sum(c.amount) AS amount,sum(c.captured_amount) AS captured,sum(c.refunded_amount) AS refunded,sum(c.authorized_amount) AS authorized,max(pay.paid_at) AS paid_at,
     bool_or(pay.installment_captured) AS installment_captured
   FROM order_payment_collection l JOIN payment_collection c ON c.id=l.payment_collection_id AND c.deleted_at IS NULL
   LEFT JOIN LATERAL (SELECT max(captured_at) AS paid_at,
     bool_or(provider_id IN (${plans.map(p=>`'${p.id}'`).join(',')})) AS installment_captured
     FROM payment WHERE payment_collection_id=c.id AND deleted_at IS NULL AND captured_at IS NOT NULL) pay ON true
   WHERE l.order_id=o.id AND l.deleted_at IS NULL
 ) p ON true
 WHERE o.deleted_at IS NULL AND NOT o.is_draft_order
   AND ${ordinaryOrderSql}
), orders AS (
 SELECT id,number,source,metadata,created_at,updated_at,amount,
 CASE WHEN amount>0 AND captured>=amount THEN paid_at ELSE NULL END AS paid_at,
 CASE WHEN captured>0 AND refunded>=captured THEN 'refunded'
      WHEN native_status='canceled' THEN 'cancelled'
      WHEN amount>0 AND captured>=amount THEN CASE WHEN native_status='completed' THEN 'completed'
           WHEN installment_captured THEN 'paid' ELSE 'processing' END
      WHEN installment_approved_provider IS NOT NULL THEN 'paid'
      WHEN authorized>0 OR captured>0 THEN 'on-hold' ELSE 'pending' END AS status,
 installment_approved_provider,NULL::jsonb AS payload
 FROM native
 UNION ALL
 SELECT id,payload->>'id','wordpress',COALESCE(payload->'woo_rest','{}'::jsonb),
 NULLIF(COALESCE(payload->'woo_rest'->>'date_created_gmt',payload->>'date_created_gmt'),'')::timestamp AT TIME ZONE 'UTC',
 NULLIF(COALESCE(payload->'woo_rest'->>'date_modified_gmt',payload->>'date_updated_gmt'),'')::timestamp AT TIME ZONE 'UTC',
 COALESCE(payload->'woo_rest'->>'total',payload->>'total_amount','0')::numeric,
 NULLIF(COALESCE(payload->'woo_rest'->>'date_paid_gmt',payload->>'payment_date'),'')::timestamp AT TIME ZONE 'UTC',
 replace(COALESCE(payload->'woo_rest'->>'status',payload->>'status','pending'),'wc-',''),
 NULL::text AS installment_approved_provider,payload
 FROM d4u_content_record WHERE key LIKE 'order:%' AND deleted_at IS NULL AND COALESCE(payload->>'type','shop_order')='shop_order'
 AND payload->>'medusa_invoice_id' IS NULL
)`
}

export const wooOrdersCTE = buildWooOrdersCTE(false)

export async function queryWithWooOrdersCTE<T = any>(
  client: any,
  buildSql: (cte: string) => string,
  params: any[]
): Promise<{ rows: T[] }> {
  const unified = await hasUnifiedPayments(client)
  try {
    return await client.query(buildSql(buildWooOrdersCTE(unified)), params)
  } catch (error) {
    if (unified && (error as { code?: string }).code === '42P01') {
      return await client.query(buildSql(buildWooOrdersCTE(false)), params)
    }
    throw error
  }
}

export class WooRepository {
  constructor(private scope:any,private pool:any=database(process.env.DATABASE_URL!),private zone=process.env.WOO_COMPAT_TIMEZONE||'UTC',
    private readonly resolveContact?: ContactResolver){}
  private async assertUnique(client:any,ids?:string[],mobileStaffId?:string){
    const params:any[]=ids?[ids]:[]
    const visible=mobileStaffId===undefined?'':` AND bool_or(owner=$${params.push(mobileStaffId)})`
    // A number check does not require payment totals, timestamps or order snapshots.
    const result=await client.query(`SELECT number FROM (
      SELECT display_id::text AS number,COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by') AS owner FROM "order" o WHERE NOT o.is_draft_order AND o.deleted_at IS NULL AND ${ordinaryOrderSql}
      UNION ALL SELECT payload->>'id',NULL FROM d4u_content_record WHERE key LIKE 'order:%' AND deleted_at IS NULL AND COALESCE(payload->>'type','shop_order')='shop_order' AND payload->>'medusa_invoice_id' IS NULL
      ) numbers ${ids?'WHERE number=ANY($1::text[])':''} GROUP BY number HAVING count(*)>1${visible} LIMIT 1`,params)
    if(result.rows.length)throw wooError('woocommerce_order_id_conflict','An order number exists in both order sources. Resolve the mapping before serving this number.',409)
  }
  async summaries(ids:string[],mobileStaffId?:string){
    if(!ids.length)return []
    await this.assertUnique(this.pool,ids,mobileStaffId)
    const where=mobileStaffId===undefined?'':" AND source='medusa' AND COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by')=$2"
    return (await queryWithWooOrdersCTE(this.pool,cte=>cte+' SELECT * FROM orders WHERE number=ANY($1::text[])'+where,mobileStaffId===undefined?[ids]:[ids,mobileStaffId])).rows
  }
  async status(ids:string[]){
    const rows=await this.summaries(ids),byId=new Map(rows.map(r=>[r.number,r]))
    return Object.fromEntries(ids.map(id=>{
      const r:any=byId.get(id)
      const meta=r?.source==='wordpress'?metaObject(r.payload.woo_rest?.meta_data||r.payload.meta_data):r?.metadata
      return [id,r?{status:r.status,source_type:orderSource(meta,r.payload?.origin||''),exists:true}:{status:null,source_type:'',exists:false}]
    }))
  }
  async detail(id:string, mobileStaffId?:string){
    const [row]=await this.summaries([id],mobileStaffId)
    if(!row)throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
    return this.serialize(row)
  }
  async list(options:any, mobileStaffId?:string, search?:OrderSearch){
    const {status,after,before,page,per_page,order,orderby}=options
    const column=orderby==='id'?'number::bigint':orderby==='modified'?'updated_at':'created_at'
    let where=`($1='any' OR status=ANY(string_to_array($1,','))) AND ($2::timestamptz IS NULL OR created_at>$2) AND ($3::timestamptz IS NULL OR created_at<$3)`
    const params:any[]=[status,after,before]
    if(mobileStaffId !== undefined){
      where+=" AND source='medusa' AND COALESCE(metadata->>'woo_mobile_staff_id',metadata->>'invoice_created_by')=$4"
      params.push(mobileStaffId)
    }
    if(options.modifiedAfter)where+=` AND updated_at>$${params.push(options.modifiedAfter)}::timestamptz`
    if(options.include?.length)where+=` AND number=ANY($${params.push(options.include)}::text[])`
    if(options.exclude?.length)where+=` AND NOT (number=ANY($${params.push(options.exclude)}::text[]))`
    if(search?.term)where+=' AND '+search.predicate(search.term,params)
    const direction=order==='asc'?'ASC':'DESC'
    const exact=search && /^\d+$/.test(search.term)?'$'+params.push(search.term):null
    const sorted=(prefix:string)=>`${prefix}${column} ${direction} NULLS LAST, ${prefix}number::bigint ${direction}`
    // Staff entering an existing order number expect that single order. A number
    // found only in another employee's orders must not suppress visible phone or postcode hits.
    const visibleResults=exact?'preferred':'filtered'
    const exactLookup=exact?`, preferred AS (
      SELECT * FROM filtered WHERE number=${exact} OR NOT EXISTS (SELECT 1 FROM filtered WHERE number=${exact})
    )`:''
    const client=await this.pool.connect()
    let rows:any[],total:number
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
      await this.assertUnique(client,undefined,mobileStaffId)
      // Match once for both totals and pagination. Only the requested page needs
      // archived documents. Android's first (timestamp-only) pass needs none.
      const unified = await hasUnifiedPayments(client)
      const pageRows=await client.query(buildWooOrdersCTE(unified)+`, filtered AS MATERIALIZED (
          SELECT id,number,source,created_at,updated_at,amount,status,paid_at,installment_approved_provider,
            source='wordpress' AND NOT (payload ? 'woo_rest') AS partial FROM orders WHERE ${where}
        )${exactLookup} SELECT page.*, counts.total AS match_count ${options.summaryOnly?'':', archive.payload'}
        FROM (SELECT count(*) AS total FROM ${visibleResults}) counts
        LEFT JOIN LATERAL (SELECT * FROM ${visibleResults} ORDER BY ${sorted('')}
          LIMIT $${params.length+1} OFFSET $${params.length+2}) page ON true
        ${options.summaryOnly?'':"LEFT JOIN d4u_content_record archive ON page.source='wordpress' AND archive.id=page.id AND archive.deleted_at IS NULL"}
        ORDER BY ${sorted('page.')}`,
        [...params,per_page,options.offset??(page-1)*per_page])
      total=Number(pageRows.rows[0].match_count)
      rows=pageRows.rows.filter((row:any)=>row.id!=null)
      await client.query('COMMIT')
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    const serialized:{order:any,partial:boolean}[]=[]
    for(const row of rows!)serialized.push(options.summaryOnly
      ? {order:{id:Number(row.number),date_created_gmt:wpDate(row.created_at),date_modified_gmt:wpDate(row.updated_at)},partial:row.partial}
      : await this.serialize(row))
    return {orders:serialized.map(s=>s.order),partial:serialized.some(s=>s.partial),total:total!,pages:Math.ceil(total!/per_page)}
  }
  private async serialize(row:any){
    if(row.source==='wordpress')return {order:legacyOrder(row.payload,this.zone),partial:!row.payload.woo_rest}
    const {data}=await this.scope.resolve('query').graph({entity:'order',filters:{id:row.id},fields:['id','display_id','status','created_at','updated_at','email','customer_id','currency_code','total','tax_total','discount_total','shipping_total','metadata','items.*','items.tax_lines.*','items.adjustments.*','shipping_methods.*','shipping_methods.tax_lines.*','shipping_methods.adjustments.*','credit_lines.*','summary.*','shipping_address.*','billing_address.*']})
    if(!data[0]||isCustomNativeOrder(data[0].metadata))throw wooError('woocommerce_rest_shop_order_invalid_id','Invalid ID.',404)
    const invoice=(await this.pool.query("SELECT payload FROM d4u_content_record WHERE key=$1 AND deleted_at IS NULL",['invoice:'+row.number])).rows[0]?.payload
    const payments=(await this.pool.query(`SELECT p.*,COALESCE(r.refunds,'[]'::jsonb) AS refunds FROM payment p
      JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id AND l.deleted_at IS NULL
      LEFT JOIN LATERAL (SELECT jsonb_agg(jsonb_build_object('id',id,'amount',amount,'note',note)) AS refunds FROM refund WHERE payment_id=p.id AND deleted_at IS NULL) r ON true
      WHERE l.order_id=$1 AND p.deleted_at IS NULL ORDER BY p.captured_at DESC NULLS LAST,p.created_at DESC,p.id`,[row.id])).rows
    const contact = this.resolveContact && invoice ? await this.resolveContact(this.pool,data[0],invoice,payments) : null
    const order = contact ? {...data[0],...contact} : data[0]
    return {order:nativeOrder(order,row,invoice,payments,invoice?invoiceCompatKey(invoice.token):'',process.env.STOREFRONT_URL||'',this.zone),partial:false}
  }
}
