import { accountActor, accountEndpoint } from '../../../../../lib/account-http'

export const AUTHENTICATE = false
export const GET = accountEndpoint((service,req)=>{
  const actor = req.auth_context?.actor_id ? accountActor(req) : undefined
  return req.query?.guest==='1' ? service.guestInfo(req.params.token,actor) : service.chatNotice(req.params.token,actor)
})
