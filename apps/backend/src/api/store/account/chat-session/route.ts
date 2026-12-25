import type { AuthenticatedMedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { revoked } from '../../../../modules/customer-account/errors'
import { accountActor, accountEndpoint } from '../../../../lib/account-http'

export const AUTHENTICATE = false
const session = accountEndpoint((service,req) => {
  const id = accountActor(req)
  const meta = req.auth_context.app_metadata
  if (meta?.d4u_account_access === true) {
    if (!meta.d4u_family_id) throw revoked()
    return service.chatSession(id,meta.d4u_family_id)
  }
  if (!req.auth_context.auth_identity_id) throw revoked()
  return service.chatSession(id,undefined)
})

export function POST(req:AuthenticatedMedusaRequest,res:MedusaResponse) {
  res.setHeader('Cache-Control','private, no-store')
  return session(req,res)
}
