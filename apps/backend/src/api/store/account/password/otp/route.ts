import { accountEndpoint, accountActor, limitAccountIp } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r) => {
  accountInput.empty(r.body ?? {})
  return s.passwordOtp(accountActor(r),await limitAccountIp(r,'request'))
})
