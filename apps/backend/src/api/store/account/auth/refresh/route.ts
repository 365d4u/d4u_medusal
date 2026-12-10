import { accountEndpoint } from '../../../../../lib/account-http'
import { accountInput } from '../../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => s.refresh(accountInput.refresh(r.body)))
