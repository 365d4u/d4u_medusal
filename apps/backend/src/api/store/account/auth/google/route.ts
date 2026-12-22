import { accountEndpoint, limitAccountIp } from '../../../../../lib/account-http'
import { trackingClient } from '../../../../../lib/tracking/client'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r) => {
  await limitAccountIp(r,'google')
  return s.google(accountInput.google(r.body),trackingClient(r))
})
