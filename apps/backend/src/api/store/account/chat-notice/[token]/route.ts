import { accountActor, accountEndpoint } from '../../../../../lib/account-http'

export const AUTHENTICATE = false
export const GET = accountEndpoint((s,r)=>s.chatNotice(r.params.token,r.auth_context?.actor_id ? accountActor(r) : undefined))
