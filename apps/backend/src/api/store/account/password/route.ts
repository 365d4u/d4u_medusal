import { accountEndpoint, accountActor, limitPassword } from '../../../../lib/account-http'
import { accountInput } from '../../../../shared/contracts'

export const AUTHENTICATE = false
export const POST = accountEndpoint((s,r) => s.changePassword(accountActor(r),accountInput.changePassword(r.body),
  r.auth_context.app_metadata?.d4u_account_access === true ? r.auth_context.app_metadata.d4u_family_id : undefined,email => limitPassword(r,email)))
