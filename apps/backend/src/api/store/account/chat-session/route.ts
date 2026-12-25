import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { accountActor, accountEndpoint } from '../../../../lib/account-http'

export const AUTHENTICATE = false
const session = accountEndpoint((service,req) => {
  const id = accountActor(req)
  const meta = req.auth_context.app_metadata
  return service.chatSession(id,meta?.d4u_account_access === true ? meta.d4u_family_id : undefined)
})

export function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  return session(req,res)
}
