import { accountEndpoint, limitPassword } from '../../../../../../lib/account-http'
import { accountInput } from '../../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => {
  const input = accountInput.login(r.body)
  limitPassword(r,input.email)
  return s.login(input)
})
