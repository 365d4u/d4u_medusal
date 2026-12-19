import { accountEndpoint, accountActor } from '../../../../lib/account-http'
import { accountInput } from '../../../../shared/contracts'

export const AUTHENTICATE = false
export const GET = accountEndpoint((s,r) => s.profile(accountActor(r)))
export const PATCH = accountEndpoint((s,r) => s.updateProfile(accountActor(r),accountInput.profile(r.body)))
