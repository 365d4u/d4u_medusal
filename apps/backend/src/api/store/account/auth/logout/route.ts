import { accountEndpoint, accountActor } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => {
  const input = accountInput.logout(r.body)
  const meta = r.auth_context?.app_metadata
  return s.logout(input,input.all_devices || input.current_device ? accountActor(r) : undefined,
    meta?.d4u_account_access === true ? meta.d4u_family_id : undefined)
})
