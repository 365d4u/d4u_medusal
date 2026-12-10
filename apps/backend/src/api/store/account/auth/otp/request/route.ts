import { accountEndpoint, otpIp } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => s.requestOtp(accountInput.requestOtp(r.body),otpIp(r)))
