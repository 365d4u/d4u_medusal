import { accountEndpoint, accountActor } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const GET = accountEndpoint((s,r) => s.paymentRequests(accountActor(r),accountInput.orders(r.query)))
