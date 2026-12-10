import { STAFF_PAGES,currentStaffGrant,automaticFeishuAccess } from '../../../../lib/staff-access'
export const AUTHENTICATE = false

export async function GET(req:any,res:any){
  const grant=await currentStaffGrant(req.auth_context.actor_id)
  res.json({grant,automatic:automaticFeishuAccess(),pages:STAFF_PAGES.map(({id,label,paths})=>({id,label,paths}))})
}
