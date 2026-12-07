import type { AuthenticatedMedusaRequest,MedusaResponse } from '@medusajs/framework/http'
export async function GET(req:AuthenticatedMedusaRequest,res:MedusaResponse){
  const user=req.auth_context.user_metadata?.feishu as any
  res.json({user:{name:user.name||'Feishu user',feishu:user,can_manage_payment_limit:false}})
}
