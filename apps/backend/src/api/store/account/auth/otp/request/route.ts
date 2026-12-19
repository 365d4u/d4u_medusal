import { accountEndpoint, limitAccountIp } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r) => s.requestOtp(accountInput.requestOtp(r.body),await limitAccountIp(r,'request')))
