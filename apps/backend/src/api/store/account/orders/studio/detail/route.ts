import { accountActor, accountEndpoint } from '../../../../../../lib/account-http'
import { AccountError } from '../../../../../../modules/customer-account/errors'
import { studioOrderNumber } from '../../../../../../shared/contracts/studio-order'

export const AUTHENTICATE = false
export const GET = accountEndpoint((service, req) => {
  const id = accountActor(req)
  const number = req.query.order_no
  if (Object.keys(req.query).length !== 1 || typeof number !== 'string' || !studioOrderNumber.test(number))
    throw new AccountError(400, 'INVALID_INPUT')
  const meta = req.auth_context.app_metadata
  return service.studioOrder(id, meta?.d4u_account_access === true ? meta.d4u_family_id : undefined, number)
})
