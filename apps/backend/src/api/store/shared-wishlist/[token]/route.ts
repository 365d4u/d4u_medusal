import type { MedusaRequest,MedusaResponse } from "@medusajs/framework/http"
import { LEGACY_CONTENT } from "../../../../modules/legacy-content"
export async function GET(req:MedusaRequest,res:MedusaResponse){
  if(!/^[\da-f-]{36}$/i.test(req.params.token))return res.status(404).json({message:"Share link not found"})
  const content:any=req.scope.resolve(LEGACY_CONTENT),[row]=await content.listContentRecords({key:`share:${req.params.token}`})
  if(!row||row.payload.expires_at<Date.now())return res.status(404).json({message:"This share link has expired"})
  res.json({ids:row.payload.ids})
}
