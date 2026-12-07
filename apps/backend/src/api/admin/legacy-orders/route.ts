import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { database } from "../../../modules/payment-shared/security"
export async function GET(req:MedusaRequest,res:MedusaResponse){
  const limit=Math.max(1,Math.min(100,Number(req.query.limit)||30)),offset=Math.max(0,Number(req.query.offset)||0)
  const id=String(req.query.id||"").replace(/\D/g,"")
  const db=database(process.env.DATABASE_URL!)
  const where=`deleted_at IS NULL AND key LIKE 'order:%'${id?" AND key=$3":""}`
  const result=await db.query(`SELECT payload,count(*) OVER() AS count FROM d4u_content_record WHERE ${where} ORDER BY (payload->>'id')::bigint DESC LIMIT $1 OFFSET $2`,id?[limit,offset,`order:${id}`]:[limit,offset])
  res.json({orders:result.rows.map(r=>r.payload),count:Number(result.rows[0]?.count||0),limit,offset})
}
