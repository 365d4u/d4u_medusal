import { accountEndpoint, accountActor } from '../../../../lib/account-http'
import { accountInput } from '../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => s.changePassword(accountActor(r),accountInput.changePassword(r.body)))
