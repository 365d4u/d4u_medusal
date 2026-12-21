import { accountActor, accountEndpoint } from '../../../../../lib/account-http'
import { AccountError } from '../../../../../modules/customer-account/errors'

export const AUTHENTICATE = false
export const GET = accountEndpoint((service, req) => {
  const id = accountActor(req)
  if (Object.keys(req.query).length) throw new AccountError(400, 'INVALID_INPUT')
  const meta = req.auth_context.app_metadata
  return service.studioOrders(id, meta?.d4u_account_access === true ? meta.d4u_family_id : undefined)
})
