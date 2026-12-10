import { accountEndpoint } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => s.google(accountInput.google(r.body)))
