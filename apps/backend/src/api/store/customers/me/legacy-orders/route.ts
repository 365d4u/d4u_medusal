import type { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { database } from "../../../../../modules/payment-shared/security"
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const customer=req.auth_context?.actor_id
  if(!customer)return res.status(401).json({message:"Authentication required"})
  const limit=Math.max(1,Math.min(100,Number(req.query.limit)||30)),offset=Math.max(0,Number(req.query.offset)||0)
  const rows=await database(process.env.DATABASE_URL!).query(`SELECT payload,count(*) OVER() AS count FROM d4u_content_record WHERE deleted_at IS NULL AND key LIKE 'order:%' AND payload->>'customer_id'=$1 ORDER BY (payload->>'id')::bigint DESC LIMIT $2 OFFSET $3`,[customer,limit,offset])
  res.json({orders:rows.rows.map(r=>{const p=r.payload;return {id:p.id,status:p.status,currency:p.currency,total:p.total_amount,created_at:p.date_created_gmt,items:p.items}}),count:Number(rows.rows[0]?.count||0)})
}
