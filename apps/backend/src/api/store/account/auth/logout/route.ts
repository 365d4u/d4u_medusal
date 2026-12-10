import { accountEndpoint, accountActor } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => {
  const input = accountInput.logout(r.body)
  return s.logout(input,input.all_devices ? accountActor(r) : undefined)
})
