import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { database } from "../../../modules/payment-shared/security"
import { WooRepository } from "../../../lib/woocommerce-repository"
export async function GET(req:MedusaRequest,res:MedusaResponse){
  const limit=Math.max(1,Math.min(100,Number(req.query.limit)||30)),offset=Math.max(0,Number(req.query.offset)||0)
  const id=String(req.query.id||"").replace(/\D/g,"")
  const db=database(process.env.DATABASE_URL!)
  const where=`deleted_at IS NULL AND key LIKE 'order:%'${id?" AND key=$3":""}`
  const result=await db.query(`SELECT payload,count(*) OVER() AS count FROM d4u_content_record WHERE ${where} ORDER BY (payload->>'id')::bigint DESC LIMIT $1 OFFSET $2`,id?[limit,offset,`order:${id}`]:[limit,offset])
  const orders=result.rows.map(r=>r.payload)
  const linked=orders.filter(o=>o.medusa_invoice_id)
  if(linked.length){
    const rows=await new WooRepository(req.scope).summaries(linked.map(o=>String(o.id)))
    for(const order of linked){
      const live=rows.find((row:any)=>row.id===order.medusa_invoice_id)
      if(live && !order.legacy_capture_id) order.status='wc-'+live.status
    }
  }
  res.json({orders,count:Number(result.rows[0]?.count||0),limit,offset})
}
