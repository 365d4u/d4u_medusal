import { flowTransitionCapabilities } from '../../../../lib/flow-transition-guards'
import { staffIam } from '../../../../modules/staff-iam/http'
import { STAFF_PAGES,currentStaffGrant,automaticFeishuAccess } from '../../../../lib/staff-access'
export const AUTHENTICATE = false

export async function GET(req:any,res:any){
  const grant=req.staff_grant ?? await currentStaffGrant(req.auth_context.actor_id)
  const iam=staffIam(req)
  res.setHeader('Cache-Control','private, no-store')
  res.json({grant,transition_capabilities:flowTransitionCapabilities(),auth_provider:req.auth_context.auth_provider??null,iam_profile:iam?.profile??null,
    applications:iam?.applications,automatic:automaticFeishuAccess(),pages:STAFF_PAGES.map(({id,label,paths})=>({id,label,paths}))})
}
