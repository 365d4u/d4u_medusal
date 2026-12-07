import type { AuthenticatedMedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { randomUUID } from "node:crypto"
import { Modules } from "@medusajs/framework/utils"
import { database } from "../../../../../modules/payment-shared/security"
import { LEGACY_CONTENT } from "../../../../../modules/legacy-content"

export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const content:any=req.scope.resolve(LEGACY_CONTENT)
  const [row]=await content.listContentRecords({key:`wishlist:${req.auth_context.actor_id}`})
  res.json({ids:row?.payload?.ids||[]})
}
export async function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const body=req.body as any,customer=req.auth_context.actor_id,content:any=req.scope.resolve(LEGACY_CONTENT)
  if(body.action==="share"){
    const [row]=await content.listContentRecords({key:`wishlist:${customer}`}),ids=row?.payload?.ids||[]
    if(!ids.length)return res.status(400).json({message:"Your wishlist is empty"})
    const token=randomUUID(),expires_at=Date.now()+7*86400000
    await content.createContentRecords({key:`share:${token}`,payload:{ids,expires_at}})
    return res.json({token,expires_at})
  }
  const id=String(body.product_id||"")
  if(!(await req.scope.resolve(Modules.PRODUCT).listProducts({id,status:"published"})).length)return res.status(404).json({message:"Product not found"})
  const db=database(process.env.DATABASE_URL!),key=`wishlist:${customer}`
  await db.query(`INSERT INTO d4u_content_record (id,key,payload,created_at,updated_at) VALUES ($1,$2,'{"ids":[]}',now(),now()) ON CONFLICT (key) WHERE deleted_at IS NULL DO NOTHING`,[`wish_${customer}`,key])
  const rows=await db.query(`UPDATE d4u_content_record SET payload=jsonb_build_object('ids',CASE WHEN payload->'ids' ? $2 THEN (payload->'ids') - $2 ELSE (payload->'ids') || jsonb_build_array($2::text) END),updated_at=now() WHERE key=$1 AND deleted_at IS NULL RETURNING payload`,[key,id])
  return res.json(rows.rows[0].payload)
}
