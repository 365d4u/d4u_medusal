import { MedusaError } from '@medusajs/framework/utils'
import { feishuIdentity, feishuPermissions } from './feishu-access'
import { currentFeishuPermissions } from './staff-access'
// Recheck current grants on every request, including existing sessions after revocation.
export async function requireFeishuAccess(req:any,_res:any,next:any){
  if(req.auth_context?.auth_provider!=='feishu'){
    if(req.auth_context?.actor_type==='invoice_staff')throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Feishu authentication is required')
    return next()
  }
  if(process.env.STAFF_IAM_ENABLED==='true')throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Sign in with IAM')
  try{
    const user=req.auth_context.user_metadata?.feishu
    const permissions=req.auth_context.actor_type==='user'?await currentFeishuPermissions(user):feishuPermissions(user)
    if(req.auth_context.actor_type==='invoice_staff'&&(!permissions.invoice||req.auth_context.actor_id!==feishuIdentity(user)))throw new Error('Invoice access has been revoked')
    if(req.auth_context.actor_type==='user'&&permissions.admin_id!==req.auth_context.actor_id)throw new Error('Administrator access has been revoked')
    next()
  }catch{throw new MedusaError(MedusaError.Types.UNAUTHORIZED,'Feishu access is not authorized. Contact the administrator.')}
}
