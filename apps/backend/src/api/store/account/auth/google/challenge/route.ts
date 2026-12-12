import { accountEndpoint, limitAccountIp } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint(async (s,r) => {
  await limitAccountIp(r,'google-challenge')
  accountInput.googleChallenge(r.body ?? {})
  return s.googleChallenge()
})
