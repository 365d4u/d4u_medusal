import { accountEndpoint, accountActor, otpIp } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => {
  accountInput.empty(r.body ?? {})
  return s.passwordOtp(accountActor(r),otpIp(r))
})
