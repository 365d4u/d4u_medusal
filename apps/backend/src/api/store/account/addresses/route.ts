import { accountEndpoint, accountActor } from '../../../../lib/account-http'
import { accountInput } from '../../../../shared/contracts'

export const AUTHENTICATE = false
export const GET = accountEndpoint((s,r) => s.addresses(accountActor(r)))
export const POST = accountEndpoint((s,r) => s.createAddress(accountActor(r),accountInput.createAddress(r.body)))
